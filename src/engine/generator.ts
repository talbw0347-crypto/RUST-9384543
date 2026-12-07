import { normalizeAndRepairBlueprint } from './normalizer';
import { pascalToSnake } from './rules';
import {
  BlueprintSpec,
  EntitySpec,
  FieldSpec,
  GeneratedFile,
  GenerationResult,
  OperationSpec,
  ParsedFieldType,
  RelationSpec,
  StudioLang,
  UiLayoutSpec,
  containsArabicText,
  isNumericType,
  parseFieldType,
  toRustType,
} from './types';
import { validateBlueprint } from './validator';

function parseMarkerId(line: string, prefix: string): string | null {
  const start = line.indexOf(prefix);
  if (start < 0) return null;
  const rest = line.slice(start + prefix.length);
  const end = rest.indexOf(']');
  if (end < 0) return null;
  const id = rest.slice(0, end).trim();
  return id || null;
}

function parseUserStartKey(line: string): string | null {
  const codeId = parseMarkerId(line, '[USER-CODE-START:');
  if (codeId) return `CODE:${codeId}`;
  const uiId = parseMarkerId(line, '[USER-UI-START:');
  if (uiId) return `UI:${uiId}`;
  return null;
}

function parseUserEndKey(line: string): string | null {
  const codeId = parseMarkerId(line, '[USER-CODE-END:');
  if (codeId) return `CODE:${codeId}`;
  const uiId = parseMarkerId(line, '[USER-UI-END:');
  if (uiId) return `UI:${uiId}`;
  return null;
}

export function extractUserBlocks(content: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let activeKey: string | null = null;
  let buffer: string[] = [];

  for (const line of content.split('\n')) {
    if (activeKey !== null) {
      if (parseUserEndKey(line) === activeKey) {
        map.set(activeKey, buffer);
        activeKey = null;
        buffer = [];
      } else {
        buffer.push(line);
      }
    } else {
      const startKey = parseUserStartKey(line);
      if (startKey !== null) {
        activeKey = startKey;
        buffer = [];
      }
    }
  }

  return map;
}

export function mergeUserBlocks(
  newContent: string,
  existingContent: string,
): { merged: string; preservedCount: number } {
  const existingBlocks = extractUserBlocks(existingContent);
  if (existingBlocks.size === 0) {
    return { merged: newContent, preservedCount: 0 };
  }

  const out: string[] = [];
  const lines = newContent.split('\n');
  let preservedCount = 0;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    out.push(line);

    const blockKey = parseUserStartKey(line);
    if (blockKey !== null && existingBlocks.has(blockKey)) {
      const savedLines = existingBlocks.get(blockKey) ?? [];
      i += 1;
      while (i < lines.length) {
        const inner = lines[i];
        if (parseUserEndKey(inner) === blockKey) {
          for (const saved of savedLines) {
            out.push(saved);
          }
          out.push(inner);
          preservedCount += 1;
          break;
        }
        i += 1;
      }
    }
    i += 1;
  }

  return { merged: out.join('\n'), preservedCount };
}

function renderCargoToml(spec: BlueprintSpec): string {
  const lines = [
    '# [GENERATED-START: cargo_manifest]',
    '[package]',
    `name = "${spec.project.name}"`,
    `version = "${spec.project.version}"`,
    'edition = "2021"',
    '',
    '[dependencies]',
  ];
  if (spec.red_line_rules.allowed_dependencies.length === 0) {
    lines.push('# Zero external dependencies: builds 100% offline using Rust std only.');
  } else {
    for (const dep of spec.red_line_rules.allowed_dependencies) {
      lines.push(`${dep} = "*"`);
    }
  }
  lines.push('# [GENERATED-END: cargo_manifest]', '');
  return lines.join('\n');
}

function renderLintHeader(spec: BlueprintSpec): string {
  const lines: string[] = [];
  if (spec.red_line_rules.forbid_unsafe) {
    lines.push('#![forbid(unsafe_code)]');
  }
  if (spec.red_line_rules.forbid_unwrap_in_app_logic) {
    lines.push('#![deny(clippy::unwrap_used, clippy::expect_used)]');
  }
  return lines.join('\n');
}

function renderErrorRs(spec: BlueprintSpec): string {
  const seen = new Set<string>();
  const customVariants: string[] = [];
  for (const op of spec.operations) {
    if (['Validation', 'LimitExceeded', 'Config', 'Io'].includes(op.error_variant)) continue;
    if (!seen.has(op.error_variant)) {
      seen.add(op.error_variant);
      customVariants.push(op.error_variant);
    }
  }

  const lines = [
    'use std::fmt;',
    'use std::io;',
    '',
    '// [GENERATED-START: app_error]',
    '#[derive(Debug, Clone, PartialEq, Eq)]',
    'pub enum AppError {',
    '    Validation(String),',
    '    LimitExceeded(String),',
    '    Config(String),',
    '    Io(String),',
    ...customVariants.map((v) => `    ${v}(String),`),
    '}',
    '',
    'impl fmt::Display for AppError {',
    '    fn fmt(&self, f: &mut fmt::Formatter<\'_>) -> fmt::Result {',
    '        match self {',
    '            Self::Validation(msg) => write!(f, "validation error: {msg}"),',
    '            Self::LimitExceeded(msg) => write!(f, "limit exceeded: {msg}"),',
    '            Self::Config(msg) => write!(f, "config error: {msg}"),',
    '            Self::Io(msg) => write!(f, "io error: {msg}"),',
    ...customVariants.map(
      (v) => `            Self::${v}(msg) => write!(f, "${v} error: {msg}"),`,
    ),
    '        }',
    '    }',
    '}',
    '',
    'impl std::error::Error for AppError {}',
    '',
    'impl From<io::Error> for AppError {',
    '    fn from(err: io::Error) -> Self {',
    '        Self::Io(err.to_string())',
    '    }',
    '}',
    '// [GENERATED-END: app_error]',
    '',
    '// [USER-CODE-START: custom_error_helpers]',
    '// Add custom error conversion helpers here.',
    '// [USER-CODE-END: custom_error_helpers]',
    '',
  ];
  return lines.join('\n');
}

function renderConfigRs(spec: BlueprintSpec): string {
  const rules = spec.red_line_rules;
  const behavior = spec.project.behavior_profile ?? 'balanced';
  const numbering = spec.project.numbering_mode ?? 'sequential';
  const unit = (spec.project.default_unit ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return [
    'use crate::error::AppError;',
    '',
    '// [GENERATED-START: runtime_config]',
    `pub const BEHAVIOR_PROFILE: &str = "${behavior}";`,
    `pub const NUMBERING_MODE: &str = "${numbering}";`,
    `pub const DEFAULT_UNIT: &str = "${unit}";`,
    '',
    '#[derive(Debug, Clone, PartialEq, Eq)]',
    'pub struct RuntimeConfig {',
    '    pub max_input_bytes: u64,',
    '    pub max_depth_or_items: usize,',
    '    pub offline_only: bool,',
    '    pub sanitize_inputs: bool,',
    '}',
    '',
    'impl Default for RuntimeConfig {',
    '    fn default() -> Self {',
    '        Self {',
    `            max_input_bytes: ${rules.max_input_bytes},`,
    `            max_depth_or_items: ${rules.max_depth_or_items},`,
    `            offline_only: ${spec.project.offline_only},`,
    `            sanitize_inputs: ${rules.sanitize_inputs},`,
    '        }',
    '    }',
    '}',
    '',
    'impl RuntimeConfig {',
    '    pub fn behavior_profile(&self) -> &\'static str {',
    '        BEHAVIOR_PROFILE',
    '    }',
    '',
    '    pub fn numbering_mode(&self) -> &\'static str {',
    '        NUMBERING_MODE',
    '    }',
    '',
    '    pub fn validate(&self) -> Result<(), AppError> {',
    '        if self.max_input_bytes == 0 {',
    '            return Err(AppError::Config("max_input_bytes must be > 0".to_string()));',
    '        }',
    '        if self.max_depth_or_items == 0 {',
    '            return Err(AppError::Config("max_depth_or_items must be > 0".to_string()));',
    '        }',
    '        Ok(())',
    '    }',
    '}',
    '',
    'pub fn sanitize_text(input: &str, max_bytes: usize) -> Result<String, AppError> {',
    '    if input.len() > max_bytes {',
    '        return Err(AppError::LimitExceeded(format!("input length {} exceeds {max_bytes} bytes", input.len())));',
    '    }',
    '    let cleaned: String = input.chars().filter(|c| !c.is_control() || *c == \'\\n\' || *c == \'\\t\').collect();',
    '    Ok(cleaned)',
    '}',
    '',
    'pub fn check_collection_limit(len: usize, max_items: usize, label: &str) -> Result<(), AppError> {',
    '    if len > max_items {',
    '        return Err(AppError::LimitExceeded(format!("{label} count {len} exceeds max {max_items}")));',
    '    }',
    '    Ok(())',
    '}',
    '// [GENERATED-END: runtime_config]',
    '',
    '// [USER-CODE-START: custom_config]',
    '// Add project-specific configuration loaders here.',
    '// [USER-CODE-END: custom_config]',
    '',
  ].join('\n');
}

function formatNumericLiteral(ft: ParsedFieldType, value: number): string {
  if (ft.kind === 'U64') {
    return value <= 0 ? '0u64' : `${Math.trunc(value)}u64`;
  }
  if (ft.kind === 'I64') {
    return `${Math.trunc(value)}i64`;
  }
  if (ft.kind === 'F64') {
    return Number.isInteger(value) ? `${value.toFixed(1)}` : `${value}`;
  }
  return `${value}`;
}

function renderStructEntity(entity: EntitySpec): string[] {
  const lines: string[] = [];
  if (entity.description) {
    lines.push(`/// ${entity.description}`);
  }
  lines.push('#[derive(Debug, Clone, PartialEq, Default)]');
  lines.push(`pub struct ${entity.name} {`);
  for (const field of entity.fields) {
    const parsed = parseFieldType(field.field_type);
    lines.push(`    pub ${field.name}: ${toRustType(parsed)},`);
  }
  lines.push('}', '', `impl ${entity.name} {`);
  lines.push('    pub fn validate(&self, config: &RuntimeConfig) -> Result<(), AppError> {');
  lines.push('        config.validate()?;');

  for (const field of entity.fields) {
    const fname = field.name;
    const c = field.constraints;
    const parsed = parseFieldType(field.field_type);

    if (parsed.kind === 'String') {
      if (c.non_empty) {
        lines.push(
          `        if self.${fname}.trim().is_empty() { return Err(AppError::Validation("${entity.name}.${fname} must not be empty".to_string())); }`,
        );
      }
      if (c.min_len !== null) {
        lines.push(
          `        if self.${fname}.len() < ${c.min_len} { return Err(AppError::Validation("${entity.name}.${fname} length must be >= ${c.min_len}".to_string())); }`,
        );
      }
      if (c.max_len !== null) {
        lines.push(
          `        if self.${fname}.len() > ${c.max_len} { return Err(AppError::Validation("${entity.name}.${fname} length must be <= ${c.max_len}".to_string())); }`,
        );
      }
      lines.push(
        `        if u64::try_from(self.${fname}.len()).unwrap_or(u64::MAX) > config.max_input_bytes { return Err(AppError::LimitExceeded("${entity.name}.${fname} exceeds max_input_bytes".to_string())); }`,
      );
    } else if (parsed.kind === 'U64' || parsed.kind === 'I64' || parsed.kind === 'F64') {
      if (parsed.kind === 'F64') {
        lines.push(
          `        if !self.${fname}.is_finite() { return Err(AppError::Validation("${entity.name}.${fname} must be finite".to_string())); }`,
        );
      }
      if (c.range_min !== null) {
        const skipU64Zero = parsed.kind === 'U64' && Math.trunc(c.range_min) <= 0;
        if (!skipU64Zero) {
          const lit = formatNumericLiteral(parsed, c.range_min);
          lines.push(
            `        if self.${fname} < ${lit} { return Err(AppError::Validation("${entity.name}.${fname} must be >= ${lit}".to_string())); }`,
          );
        }
      }
      if (c.range_max !== null) {
        const lit = formatNumericLiteral(parsed, c.range_max);
        lines.push(
          `        if self.${fname} > ${lit} { return Err(AppError::Validation("${entity.name}.${fname} must be <= ${lit}".to_string())); }`,
        );
      }
    } else if (parsed.kind === 'Vec') {
      lines.push(
        `        check_collection_limit(self.${fname}.len(), config.max_depth_or_items, "${entity.name}.${fname}")?;`,
      );
      if (c.non_empty) {
        lines.push(
          `        if self.${fname}.is_empty() { return Err(AppError::Validation("${entity.name}.${fname} must not be empty".to_string())); }`,
        );
      }
      if (c.min_len !== null) {
        lines.push(
          `        if self.${fname}.len() < ${c.min_len} { return Err(AppError::Validation("${entity.name}.${fname} item count must be >= ${c.min_len}".to_string())); }`,
        );
      }
      if (c.max_len !== null) {
        lines.push(
          `        if self.${fname}.len() > ${c.max_len} { return Err(AppError::Validation("${entity.name}.${fname} item count must be <= ${c.max_len}".to_string())); }`,
        );
      }
    } else if (parsed.kind === 'Option') {
      if (field.required) {
        lines.push(
          `        if self.${fname}.is_none() { return Err(AppError::Validation("${entity.name}.${fname} is required".to_string())); }`,
        );
      }
      if (parsed.inner.kind === 'String' && c.max_len !== null) {
        lines.push(
          `        if let Some(ref val) = self.${fname} { if val.len() > ${c.max_len} { return Err(AppError::Validation("${entity.name}.${fname} length must be <= ${c.max_len}".to_string())); } }`,
        );
      }
    }
  }

  lines.push('        Ok(())', '    }', '}', '');
  return lines;
}

function renderEnumEntity(entity: EntitySpec): string[] {
  const lines: string[] = [];
  if (entity.description) {
    lines.push(`/// ${entity.description}`);
  }
  lines.push('#[derive(Debug, Clone, Copy, PartialEq, Eq)]');
  lines.push(`pub enum ${entity.name} {`);
  for (const variant of entity.variants) {
    lines.push(`    ${variant},`);
  }
  lines.push('}', '');
  if (entity.variants.length > 0) {
    lines.push(`impl Default for ${entity.name} {`);
    lines.push('    fn default() -> Self {');
    lines.push(`        Self::${entity.variants[0]}`);
    lines.push('    }', '}', '');
  }
  return lines;
}

function innermostBaseParsedType(ft: ParsedFieldType): ParsedFieldType {
  let cur = ft;
  while (cur.kind === 'Option' || cur.kind === 'Vec') {
    cur = cur.inner;
  }
  return cur;
}

function renderRelationMatchExpr(
  srcVar: string,
  srcField: FieldSpec,
  tgtVar: string,
  tgtField: FieldSpec,
): [string, string] {
  const sf = srcField.name;
  const tf = tgtField.name;
  const srcParsed = parseFieldType(srcField.field_type);
  const tgtParsed = parseFieldType(tgtField.field_type);
  const srcBase = innermostBaseParsedType(srcParsed);
  const tgtBase = innermostBaseParsedType(tgtParsed);
  const srcOpt = srcParsed.kind === 'Option';
  const tgtOpt = tgtParsed.kind === 'Option';

  if (srcParsed.kind === 'Vec' || tgtParsed.kind === 'Vec') {
    return ['false', 'true'];
  }

  const srcPresent = srcOpt
    ? `${srcVar}.${sf}.is_some()`
    : srcBase.kind === 'String'
      ? `!${srcVar}.${sf}.trim().is_empty()`
      : 'true';

  const srcStrExpr =
    srcOpt && srcBase.kind === 'String'
      ? `${srcVar}.${sf}.as_deref().unwrap_or("").trim()`
      : srcBase.kind === 'String'
        ? `${srcVar}.${sf}.trim()`
        : srcOpt
          ? `${srcVar}.${sf}.map(|v| v.to_string()).unwrap_or_default()`
          : `${srcVar}.${sf}.to_string()`;

  let matchExpr: string;
  if (srcBase.kind === 'String' && tgtBase.kind === 'String' && !tgtOpt) {
    matchExpr = `${tgtVar}.${tf}.trim() == ${srcStrExpr}`;
  } else if (srcBase.kind === 'String' && tgtBase.kind === 'String' && tgtOpt) {
    matchExpr = `${tgtVar}.${tf}.as_deref().map(str::trim) == Some(${srcStrExpr})`;
  } else if (tgtBase.kind === 'String' && !tgtOpt) {
    matchExpr = `${tgtVar}.${tf}.trim() == ${srcStrExpr}`;
  } else if (tgtBase.kind === 'String' && tgtOpt) {
    matchExpr = `${tgtVar}.${tf}.as_deref().map(str::trim) == Some(${srcStrExpr}.as_str())`;
  } else if (srcBase.kind === 'String' && !tgtOpt) {
    matchExpr = `${tgtVar}.${tf}.to_string() == ${srcStrExpr}`;
  } else if (srcBase.kind === 'String' && tgtOpt) {
    matchExpr = `${tgtVar}.${tf}.map(|v| v.to_string()).as_deref() == Some(${srcStrExpr})`;
  } else if (
    (srcBase.kind === 'U64' || srcBase.kind === 'I64') &&
    srcBase.kind === tgtBase.kind &&
    !srcOpt &&
    !tgtOpt
  ) {
    matchExpr = `${tgtVar}.${tf} == ${srcVar}.${sf}`;
  } else if (
    (srcBase.kind === 'U64' || srcBase.kind === 'I64') &&
    srcBase.kind === tgtBase.kind &&
    srcOpt &&
    !tgtOpt
  ) {
    matchExpr = `Some(${tgtVar}.${tf}) == ${srcVar}.${sf}`;
  } else if (
    (srcBase.kind === 'U64' || srcBase.kind === 'I64') &&
    srcBase.kind === tgtBase.kind &&
    !srcOpt &&
    tgtOpt
  ) {
    matchExpr = `${tgtVar}.${tf} == Some(${srcVar}.${sf})`;
  } else if (srcOpt && tgtOpt && srcBase.kind === tgtBase.kind) {
    matchExpr = `${tgtVar}.${tf} == ${srcVar}.${sf}`;
  } else {
    const tgtS = tgtOpt
      ? `${tgtVar}.${tf}.map(|v| v.to_string()).unwrap_or_default()`
      : `${tgtVar}.${tf}.to_string()`;
    matchExpr = `${tgtS} == ${srcStrExpr}`;
  }

  return [srcPresent, matchExpr];
}

interface UsableRelationEntry {
  fnSuffix: string;
  rel: RelationSpec;
  srcEnt: EntitySpec;
  tgtEnt: EntitySpec;
  srcField: FieldSpec;
  tgtField: FieldSpec;
  hasEffect: boolean;
}

function usableStructRelations(spec: BlueprintSpec): UsableRelationEntry[] {
  const out: UsableRelationEntry[] = [];
  const emittedNames = new Set<string>();

  for (const rel of spec.relations ?? []) {
    const srcEnt = spec.entities.find((e) => e.kind === 'struct' && e.name === rel.source_entity);
    const tgtEnt = spec.entities.find((e) => e.kind === 'struct' && e.name === rel.target_entity);
    if (!srcEnt || !tgtEnt) continue;
    const srcField = srcEnt.fields.find((f) => f.name === rel.source_field);
    const tgtField = tgtEnt.fields.find((f) => f.name === rel.target_field);
    if (!srcField || !tgtField) continue;

    let fnSuffix = rel.name;
    while (emittedNames.has(fnSuffix)) {
      fnSuffix += '_rel';
    }
    emittedNames.add(fnSuffix);

    let hasEffect = false;
    if (
      (rel.effect === 'decrement_target' || rel.effect === 'increment_target') &&
      rel.source_delta_field &&
      rel.target_value_field
    ) {
      const sd = srcEnt.fields.find((f) => f.name === rel.source_delta_field);
      const tv = tgtEnt.fields.find((f) => f.name === rel.target_value_field);
      if (sd && tv) {
        try {
          const sdParsed = parseFieldType(sd.field_type);
          const tvParsed = parseFieldType(tv.field_type);
          hasEffect =
            sdParsed.kind !== 'Option' &&
            sdParsed.kind !== 'Vec' &&
            tvParsed.kind !== 'Option' &&
            tvParsed.kind !== 'Vec' &&
            isNumericType(sdParsed) &&
            isNumericType(tvParsed);
        } catch {
          hasEffect = false;
        }
      }
    }

    out.push({ fnSuffix, rel, srcEnt, tgtEnt, srcField, tgtField, hasEffect });
  }
  return out;
}

function entityStoreFieldName(name: string): string {
  return `${pascalToSnake(name)}_records`;
}

function renderRelationHelpers(
  spec: BlueprintSpec,
  usableRels: UsableRelationEntry[],
): string[] {
  const lines: string[] = [];

  for (const { fnSuffix, rel, srcEnt, tgtEnt, srcField, tgtField, hasEffect } of usableRels) {
    const [srcPresent, matchExpr] = renderRelationMatchExpr('source', srcField, 'target', tgtField);
    const srcParsed = parseFieldType(srcField.field_type);
    const optionalRef = !srcField.required || srcParsed.kind === 'Option';

    lines.push(
      `pub fn validate_rel_${fnSuffix}(source: &${srcEnt.name}, targets: &[${tgtEnt.name}]) -> Result<(), AppError> {`,
    );
    if (optionalRef) {
      lines.push(`    if !(${srcPresent}) { return Ok(()); }`);
    } else {
      lines.push(
        `    if !(${srcPresent}) { return Err(AppError::Validation("${srcEnt.name}.${srcField.name} must reference a valid ${tgtEnt.name}".to_string())); }`,
      );
    }
    lines.push(
      `    let Some(matched) = targets.iter().find(|target| ${matchExpr}) else {`,
      `        return Err(AppError::Validation("${srcEnt.name}.${srcField.name} references missing ${tgtEnt.name}.${tgtField.name}".to_string()));`,
      '    };',
    );

    if (rel.effect === 'decrement_target' && rel.source_delta_field && rel.target_value_field && hasEffect) {
      const sdf = rel.source_delta_field;
      const tvf = rel.target_value_field;
      const sd = srcEnt.fields.find((f) => f.name === sdf);
      const tv = tgtEnt.fields.find((f) => f.name === tvf);
      if (sd && tv) {
        const sdParsed = parseFieldType(sd.field_type);
        const tvParsed = parseFieldType(tv.field_type);
        if (sdParsed.kind === tvParsed.kind) {
          lines.push(
            `    if matched.${tvf} < source.${sdf} { return Err(AppError::Validation("${tgtEnt.name}.${tvf} insufficient for ${srcEnt.name}.${sdf}".to_string())); }`,
          );
        } else {
          lines.push(
            `    if (matched.${tvf} as f64) < (source.${sdf} as f64) { return Err(AppError::Validation("${tgtEnt.name}.${tvf} insufficient for ${srcEnt.name}.${sdf}".to_string())); }`,
          );
        }
      }
    }
    lines.push('    let _ = matched;', '    Ok(())', '}', '');

    if (hasEffect && rel.source_delta_field && rel.target_value_field) {
      const sdf = rel.source_delta_field;
      const tvf = rel.target_value_field;
      const sd = srcEnt.fields.find((f) => f.name === sdf);
      const tv = tgtEnt.fields.find((f) => f.name === tvf);
      if (sd && tv) {
        const sdParsed = parseFieldType(sd.field_type);
        const tvParsed = parseFieldType(tv.field_type);
        const cast = tvParsed.kind === 'U64' ? 'as u64' : tvParsed.kind === 'I64' ? 'as i64' : '';

        lines.push(
          `pub fn apply_rel_${fnSuffix}(source: &${srcEnt.name}, target: &mut ${tgtEnt.name}) -> Result<(), AppError> {`,
        );
        if (rel.effect === 'decrement_target') {
          if (tvParsed.kind === 'U64' && sdParsed.kind === 'U64') {
            lines.push(
              `    target.${tvf} = target.${tvf}.checked_sub(source.${sdf}).ok_or_else(|| AppError::Validation("${tgtEnt.name}.${tvf} insufficient".to_string()))?;`,
            );
          } else if (tvParsed.kind === 'I64' && sdParsed.kind === 'I64') {
            lines.push(
              `    if target.${tvf} < source.${sdf} { return Err(AppError::Validation("${tgtEnt.name}.${tvf} insufficient".to_string())); }`,
              `    target.${tvf} = target.${tvf}.saturating_sub(source.${sdf});`,
            );
          } else {
            lines.push(
              `    if (target.${tvf} as f64) < (source.${sdf} as f64) { return Err(AppError::Validation("${tgtEnt.name}.${tvf} insufficient".to_string())); }`,
            );
            if (cast) {
              lines.push(`    target.${tvf} = ((target.${tvf} as f64) - (source.${sdf} as f64)) ${cast};`);
            } else {
              lines.push(`    target.${tvf} = (target.${tvf} as f64) - (source.${sdf} as f64);`);
            }
          }
        } else if (
          (tvParsed.kind === 'U64' && sdParsed.kind === 'U64') ||
          (tvParsed.kind === 'I64' && sdParsed.kind === 'I64')
        ) {
          lines.push(`    target.${tvf} = target.${tvf}.saturating_add(source.${sdf});`);
        } else if (cast) {
          lines.push(`    target.${tvf} = ((target.${tvf} as f64) + (source.${sdf} as f64)) ${cast};`);
        } else {
          lines.push(`    target.${tvf} = (target.${tvf} as f64) + (source.${sdf} as f64);`);
        }
        lines.push('    Ok(())', '}', '');

        lines.push(
          `pub fn reverse_rel_${fnSuffix}(source: &${srcEnt.name}, target: &mut ${tgtEnt.name}) -> Result<(), AppError> {`,
        );
        if (rel.effect === 'decrement_target') {
          if (
            (tvParsed.kind === 'U64' && sdParsed.kind === 'U64') ||
            (tvParsed.kind === 'I64' && sdParsed.kind === 'I64')
          ) {
            lines.push(`    target.${tvf} = target.${tvf}.saturating_add(source.${sdf});`);
          } else if (cast) {
            lines.push(`    target.${tvf} = ((target.${tvf} as f64) + (source.${sdf} as f64)) ${cast};`);
          } else {
            lines.push(`    target.${tvf} = (target.${tvf} as f64) + (source.${sdf} as f64);`);
          }
        } else if (tvParsed.kind === 'U64' && sdParsed.kind === 'U64') {
          lines.push(
            `    target.${tvf} = target.${tvf}.checked_sub(source.${sdf}).ok_or_else(|| AppError::Validation("${tgtEnt.name}.${tvf} would become negative on reversal".to_string()))?;`,
          );
        } else if (tvParsed.kind === 'I64' && sdParsed.kind === 'I64') {
          lines.push(`    let next = target.${tvf}.saturating_sub(source.${sdf});`);
          if (tv.constraints.range_min !== null) {
            const lit = formatNumericLiteral(tvParsed, tv.constraints.range_min);
            lines.push(
              `    if next < ${lit} { return Err(AppError::Validation("${tgtEnt.name}.${tvf} below minimum on reversal".to_string())); }`,
            );
          }
          lines.push(`    target.${tvf} = next;`);
        } else {
          const minBound =
            tv.constraints.range_min !== null
              ? tv.constraints.range_min
              : tvParsed.kind === 'U64'
                ? 0.0
                : -Infinity;
          lines.push(`    let next_f = (target.${tvf} as f64) - (source.${sdf} as f64);`);
          if (Number.isFinite(minBound)) {
            lines.push(
              `    if next_f < ${minBound.toFixed(1)} { return Err(AppError::Validation("${tgtEnt.name}.${tvf} below minimum on reversal".to_string())); }`,
            );
          }
          if (cast) {
            lines.push(`    target.${tvf} = next_f ${cast};`);
          } else {
            lines.push(`    target.${tvf} = next_f;`);
          }
        }
        lines.push('    Ok(())', '}', '');
      }
    }

    lines.push(
      `pub fn check_delete_${fnSuffix}(target: &${tgtEnt.name}, sources: &[${srcEnt.name}]) -> Result<usize, AppError> {`,
      `    let ref_count = sources.iter().filter(|source| (${srcPresent}) && (${matchExpr})).count();`,
    );
    if (rel.on_delete === 'restrict') {
      lines.push(
        `    if ref_count > 0 { return Err(AppError::Validation(format!("cannot delete ${tgtEnt.name} referenced by {ref_count} ${srcEnt.name} record(s)"))); }`,
      );
    }
    lines.push('    Ok(ref_count)', '}', '');
  }

  const structEntities = spec.entities.filter((e) => e.kind === 'struct');
  if (structEntities.length === 0) return lines;

  lines.push('#[derive(Debug, Clone, PartialEq, Default)]', 'pub struct DomainStore {');
  for (const ent of structEntities) {
    lines.push(`    pub ${entityStoreFieldName(ent.name)}: Vec<${ent.name}>,`);
  }
  lines.push('}', '');

  lines.push('#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]', 'enum CascadeKey {');
  for (const ent of structEntities) {
    lines.push(`    ${ent.name}(usize),`);
  }
  lines.push('}', '');

  lines.push(
    'fn collect_delete_closure(store: &DomainStore, root: CascadeKey) -> Result<(Vec<CascadeKey>, BTreeSet<CascadeKey>, usize), AppError> {',
    '    let mut queue = vec![root];',
    '    let mut visited = BTreeSet::new();',
    '    visited.insert(root);',
    '    let mut cursor = 0usize;',
    '    while cursor < queue.len() {',
    '        let current = queue[cursor];',
    '        cursor += 1;',
    '        match current {',
  );
  for (const ent of structEntities) {
    const tField = entityStoreFieldName(ent.name);
    const cascadeIn = usableRels.filter(
      (u) => u.tgtEnt.name === ent.name && u.rel.on_delete === 'cascade',
    );
    if (cascadeIn.length === 0) {
      lines.push(`            CascadeKey::${ent.name}(_) => {}`);
    } else {
      lines.push(
        `            CascadeKey::${ent.name}(t_idx) => {`,
        `                let target = &store.${tField}[t_idx];`,
      );
      for (const { srcEnt, srcField, tgtField } of cascadeIn) {
        const sField = entityStoreFieldName(srcEnt.name);
        const [srcPresent, matchExpr] = renderRelationMatchExpr('source', srcField, 'target', tgtField);
        lines.push(
          `                for (s_idx, source) in store.${sField}.iter().enumerate() {`,
          `                    if (${srcPresent}) && (${matchExpr}) {`,
          `                        let next_key = CascadeKey::${srcEnt.name}(s_idx);`,
          '                        if visited.insert(next_key) { queue.push(next_key); }',
          '                    }',
          '                }',
        );
      }
      lines.push('            }');
    }
  }
  lines.push('        }', '    }', '    let mut total_refs = 0usize;', '    for node in &queue {', '        match *node {');
  for (const ent of structEntities) {
    const tField = entityStoreFieldName(ent.name);
    const incoming = usableRels.filter((u) => u.tgtEnt.name === ent.name);
    if (incoming.length === 0) {
      lines.push(`            CascadeKey::${ent.name}(_) => {}`);
    } else {
      lines.push(
        `            CascadeKey::${ent.name}(t_idx) => {`,
        `                let target = &store.${tField}[t_idx];`,
      );
      for (const { fnSuffix, srcEnt } of incoming) {
        const sField = entityStoreFieldName(srcEnt.name);
        lines.push(
          `                let active_sources: Vec<${srcEnt.name}> = store.${sField}.iter().enumerate().filter(|(s_idx, _)| !visited.contains(&CascadeKey::${srcEnt.name}(*s_idx))).map(|(_, r)| r.clone()).collect();`,
          `                let refs = check_delete_${fnSuffix}(target, &active_sources)?;`,
          '                total_refs = total_refs.saturating_add(refs);',
        );
      }
      lines.push('            }');
    }
  }
  lines.push('        }', '    }', '    Ok((queue, visited, total_refs))', '}', '');

  lines.push(
    'fn apply_delete_closure(store: &mut DomainStore, root: CascadeKey) -> Result<usize, AppError> {',
    '    let (queue, visited, _refs) = collect_delete_closure(store, root)?;',
    '    let mut trial = store.clone();',
    '    for node in &queue {',
    '        match *node {',
  );
  for (const ent of structEntities) {
    const tField = entityStoreFieldName(ent.name);
    const nullifyIn = usableRels.filter(
      (u) => u.tgtEnt.name === ent.name && u.rel.on_delete === 'nullify',
    );
    const effOut = usableRels.filter((u) => u.srcEnt.name === ent.name && u.hasEffect);
    if (nullifyIn.length === 0 && effOut.length === 0) {
      lines.push(`            CascadeKey::${ent.name}(_) => {}`);
    } else {
      lines.push(
        `            CascadeKey::${ent.name}(n_idx) => {`,
        `                let deleted_row = store.${tField}[n_idx].clone();`,
      );
      for (const { srcEnt, srcField, tgtField } of nullifyIn) {
        const sField = entityStoreFieldName(srcEnt.name);
        const sf = srcField.name;
        const sfParsed = parseFieldType(srcField.field_type);
        const [, matchExpr] = renderRelationMatchExpr('source', srcField, 'target', tgtField);
        lines.push(
          '                let target = &deleted_row;',
          `                for (s_idx, source) in trial.${sField}.iter_mut().enumerate() {`,
          `                    if !visited.contains(&CascadeKey::${srcEnt.name}(s_idx)) && (${matchExpr}) {`,
        );
        if (sfParsed.kind === 'Option') {
          lines.push(`                        source.${sf} = None;`);
        } else if (sfParsed.kind === 'String') {
          lines.push(`                        source.${sf}.clear();`);
        } else if (sfParsed.kind === 'Bool') {
          lines.push(`                        source.${sf} = false;`);
        } else {
          lines.push(`                        source.${sf} = 0;`);
        }
        lines.push('                    }', '                }');
      }
      for (const { fnSuffix, tgtEnt, srcField, tgtField } of effOut) {
        const tgtStoreField = entityStoreFieldName(tgtEnt.name);
        const [srcPresent, matchExpr] = renderRelationMatchExpr('source', srcField, 'target', tgtField);
        lines.push(
          '                let source = &deleted_row;',
          `                if ${srcPresent} {`,
          `                    for (t_i, target) in trial.${tgtStoreField}.iter_mut().enumerate() {`,
          `                        if !visited.contains(&CascadeKey::${tgtEnt.name}(t_i)) && (${matchExpr}) {`,
          `                            reverse_rel_${fnSuffix}(source, target)?;`,
          '                            break;',
          '                        }',
          '                    }',
          '                }',
        );
      }
      lines.push('            }');
    }
  }
  lines.push('        }', '    }');

  for (const ent of structEntities) {
    const fName = entityStoreFieldName(ent.name);
    lines.push(
      `    let mut rm_${fName}: Vec<usize> = visited.iter().filter_map(|k| if let CascadeKey::${ent.name}(i) = k {{ Some(*i) }} else {{ None }}).collect();`,
      `    rm_${fName}.sort_unstable_by(|a, b| b.cmp(a));`,
      `    for rm_i in rm_${fName} {`,
      `        trial.${fName}.remove(rm_i);`,
      '    }',
    );
  }
  lines.push('    *store = trial;', '    Ok(queue.len())', '}', '');

  for (const ent of structEntities) {
    const entSnake = pascalToSnake(ent.name);
    const storeField = entityStoreFieldName(ent.name);
    lines.push(
      `pub fn check_delete_${entSnake}(store: &DomainStore, idx: usize) -> Result<usize, AppError> {`,
      `    if idx >= store.${storeField}.len() { return Err(AppError::Validation("${ent.name} index out of bounds".to_string())); }`,
      `    let (_q, _v, refs) = collect_delete_closure(store, CascadeKey::${ent.name}(idx))?;`,
      '    Ok(refs)',
      '}',
      '',
      `pub fn apply_delete_${entSnake}(store: &mut DomainStore, idx: usize) -> Result<usize, AppError> {`,
      `    if idx >= store.${storeField}.len() { return Err(AppError::Validation("${ent.name} index out of bounds".to_string())); }`,
      `    apply_delete_closure(store, CascadeKey::${ent.name}(idx))`,
      '}',
      '',
    );
  }

  return lines;
}

function renderModelsRs(spec: BlueprintSpec): string {
  const hasStructs = spec.entities.some((e) => e.kind === 'struct');
  const usableRels = usableStructRelations(spec);
  const hasUsableRels = usableRels.length > 0;
  const hasVecField = spec.entities.some(
    (e) =>
      e.kind === 'struct' &&
      e.fields.some((f) => {
        try {
          return parseFieldType(f.field_type).kind === 'Vec';
        } catch {
          return false;
        }
      }),
  );

  const lines: string[] = [];
  if (hasUsableRels) {
    lines.push('use std::collections::BTreeSet;');
  }
  if (hasVecField) {
    lines.push('use crate::config::{check_collection_limit, RuntimeConfig};');
  } else if (hasStructs) {
    lines.push('use crate::config::RuntimeConfig;');
  }
  if (hasStructs || hasUsableRels) {
    lines.push('use crate::error::AppError;', '');
  }

  lines.push('// [GENERATED-START: domain_models]');
  if (spec.entities.length === 0) {
    lines.push('// No entities defined in blueprint.');
  }
  for (const entity of spec.entities) {
    lines.push(
      ...(entity.kind === 'struct' ? renderStructEntity(entity) : renderEnumEntity(entity)),
    );
  }
  if (hasUsableRels) {
    lines.push(...renderRelationHelpers(spec, usableRels));
  }
  lines.push(
    '// [GENERATED-END: domain_models]',
    '',
    '// [USER-CODE-START: custom_model_methods]',
    '// Add custom domain methods or trait impls here.',
    '// [USER-CODE-END: custom_model_methods]',
    '',
  );
  return lines.join('\n');
}

function defaultReturnExpr(outputType: string): string {
  const trimmed = outputType.trim();
  switch (trimmed) {
    case '()':
      return '()';
    case 'String':
      return 'String::new()';
    case 'bool':
      return 'false';
    case 'u64':
    case 'i64':
    case 'usize':
    case 'isize':
    case 'u32':
    case 'i32':
      return '0';
    case 'f64':
    case 'f32':
      return '0.0';
    default:
      return trimmed.includes('<') ? 'Default::default()' : `${trimmed}::default()`;
  }
}

function renderSingleOperation(spec: BlueprintSpec, op: OperationSpec): string[] {
  const lines: string[] = [];
  if (op.description) lines.push(`/// ${op.description}`);
  for (const pre of op.preconditions) lines.push(`/// Precondition: ${pre}`);
  for (const post of op.postconditions) lines.push(`/// Postcondition: ${post}`);

  const args = ['config: &RuntimeConfig'];
  if (op.input_entity) args.push(`input: &${op.input_entity}`);
  for (const param of op.params) {
    const parsed = parseFieldType(param.param_type);
    const ty = parsed.kind === 'String' ? '&str' : toRustType(parsed);
    args.push(`${param.name}: ${ty}`);
  }

  lines.push(`pub fn ${op.name}(${args.join(', ')}) -> Result<${op.output_type}, AppError> {`);
  lines.push('    config.validate()?;');
  if (op.input_entity) {
    lines.push('    input.validate(config)?;');
  }
  for (const param of op.params) {
    const parsed = parseFieldType(param.param_type);
    if (spec.red_line_rules.sanitize_inputs && parsed.kind === 'String') {
      lines.push(
        `    let _${param.name} = sanitize_text(${param.name}, usize::try_from(config.max_input_bytes).unwrap_or(usize::MAX))?;`,
      );
    } else {
      lines.push(`    let _ = &${param.name};`);
    }
  }
  lines.push(`    // [USER-CODE-START: op_${op.name}]`);
  lines.push(`    // Implement deterministic business logic for '${op.name}' here.`);
  lines.push(`    Ok(${defaultReturnExpr(op.output_type)})`);
  lines.push(`    // [USER-CODE-END: op_${op.name}]`);
  lines.push('}', '');
  return lines;
}

function renderOperationsRs(spec: BlueprintSpec): string {
  const hasOps = spec.operations.length > 0;
  const usableRels = usableStructRelations(spec);
  const hasUsableRels = usableRels.length > 0;
  const structEntities = spec.entities.filter((e) => e.kind === 'struct');
  const needsSanitize =
    spec.red_line_rules.sanitize_inputs &&
    spec.operations.some((op) =>
      op.params.some((p) => {
        try {
          return parseFieldType(p.param_type).kind === 'String';
        } catch {
          return false;
        }
      }),
    );

  const imported = new Set<string>();
  for (const op of spec.operations) {
    if (op.input_entity) imported.add(op.input_entity);
    const outTokens = op.output_type.split(/[^a-zA-Z0-9_]+/);
    for (const ent of spec.entities) {
      if (op.output_type === ent.name || outTokens.includes(ent.name)) {
        imported.add(ent.name);
      }
    }
  }
  if (hasUsableRels) {
    imported.add('DomainStore');
    for (const ent of structEntities) {
      imported.add(ent.name);
      const entSnake = pascalToSnake(ent.name);
      imported.add(`apply_delete_${entSnake}`);
      imported.add(`check_delete_${entSnake}`);
    }
    for (const u of usableRels) {
      imported.add(`validate_rel_${u.fnSuffix}`);
      if (u.hasEffect) {
        imported.add(`apply_rel_${u.fnSuffix}`);
        imported.add(`reverse_rel_${u.fnSuffix}`);
      }
    }
  }

  const lines: string[] = [];
  if (hasOps || hasUsableRels) {
    if (needsSanitize) {
      lines.push('use crate::config::{RuntimeConfig, sanitize_text};');
    } else {
      lines.push('use crate::config::RuntimeConfig;');
    }
    lines.push('use crate::error::AppError;');
  }
  if (imported.size > 0) {
    lines.push(`use crate::models::{${Array.from(imported).sort().join(', ')}};`);
  }
  if (lines.length > 0) lines.push('');

  lines.push('// [GENERATED-START: operations_signatures]');
  if (!hasOps && !hasUsableRels) {
    lines.push('// No operations defined in blueprint.');
  }
  for (const op of spec.operations) {
    lines.push(...renderSingleOperation(spec, op));
  }

  if (hasUsableRels) {
    for (const ent of structEntities) {
      const entSnake = pascalToSnake(ent.name);
      const entField = entityStoreFieldName(ent.name);
      const outRels = usableRels.filter((u) => u.srcEnt.name === ent.name);
      const effOutRels = outRels.filter((u) => u.hasEffect);

      lines.push(
        `pub fn create_${entSnake}_record(store: &mut DomainStore, config: &RuntimeConfig, input: ${ent.name}) -> Result<usize, AppError> {`,
        '    input.validate(config)?;',
      );
      for (const u of outRels) {
        const tgtFieldName = entityStoreFieldName(u.tgtEnt.name);
        lines.push(`    validate_rel_${u.fnSuffix}(&input, &store.${tgtFieldName})?;`);
      }
      if (effOutRels.length === 0) {
        lines.push(
          `    store.${entField}.push(input);`,
          `    Ok(store.${entField}.len().saturating_sub(1))`,
        );
      } else {
        lines.push('    let mut trial = store.clone();');
        for (const u of effOutRels) {
          const tgtFieldName = entityStoreFieldName(u.tgtEnt.name);
          const [srcPresent, matchExpr] = renderRelationMatchExpr('source', u.srcField, 'target', u.tgtField);
          lines.push(
            '    {',
            '        let source = &input;',
            `        if ${srcPresent} {`,
            `            if let Some(target) = trial.${tgtFieldName}.iter_mut().find(|target| ${matchExpr}) {`,
            `                apply_rel_${u.fnSuffix}(source, target)?;`,
            '            }',
            '        }',
            '    }',
          );
        }
        lines.push(
          `    trial.${entField}.push(input);`,
          '    *store = trial;',
          `    Ok(store.${entField}.len().saturating_sub(1))`,
        );
      }
      lines.push('}', '');

      lines.push(
        `pub fn update_${entSnake}_record(store: &mut DomainStore, config: &RuntimeConfig, idx: usize, input: ${ent.name}) -> Result<(), AppError> {`,
        '    input.validate(config)?;',
        `    if idx >= store.${entField}.len() { return Err(AppError::Validation("${ent.name} index out of bounds".to_string())); }`,
      );
      if (outRels.length === 0) {
        lines.push(`    store.${entField}[idx] = input;`, '    Ok(())');
      } else {
        lines.push('    let mut trial = store.clone();');
        if (effOutRels.length > 0) {
          lines.push(`    let prev = trial.${entField}[idx].clone();`);
          for (const u of effOutRels) {
            const tgtFieldName = entityStoreFieldName(u.tgtEnt.name);
            const [srcPresent, matchExpr] = renderRelationMatchExpr('source', u.srcField, 'target', u.tgtField);
            lines.push(
              '    {',
              '        let source = &prev;',
              `        if ${srcPresent} {`,
              `            if let Some(target) = trial.${tgtFieldName}.iter_mut().find(|target| ${matchExpr}) {`,
              `                reverse_rel_${u.fnSuffix}(source, target)?;`,
              '            }',
              '        }',
              '    }',
            );
          }
        }
        for (const u of outRels) {
          const tgtFieldName = entityStoreFieldName(u.tgtEnt.name);
          lines.push(`    validate_rel_${u.fnSuffix}(&input, &trial.${tgtFieldName})?;`);
        }
        for (const u of effOutRels) {
          const tgtFieldName = entityStoreFieldName(u.tgtEnt.name);
          const [srcPresent, matchExpr] = renderRelationMatchExpr('source', u.srcField, 'target', u.tgtField);
          lines.push(
            '    {',
            '        let source = &input;',
            `        if ${srcPresent} {`,
            `            if let Some(target) = trial.${tgtFieldName}.iter_mut().find(|target| ${matchExpr}) {`,
            `                apply_rel_${u.fnSuffix}(source, target)?;`,
            '            }',
            '        }',
            '    }',
          );
        }
        lines.push(
          `    trial.${entField}[idx] = input;`,
          '    *store = trial;',
          '    Ok(())',
        );
      }
      lines.push('}', '');

      lines.push(
        `pub fn delete_${entSnake}_record(store: &mut DomainStore, config: &RuntimeConfig, idx: usize) -> Result<usize, AppError> {`,
        '    config.validate()?;',
        `    let _ = check_delete_${entSnake}(store, idx)?;`,
        `    apply_delete_${entSnake}(store, idx)`,
        '}',
        '',
      );
    }

    for (const op of spec.operations) {
      if (!op.input_entity) continue;
      const ent = structEntities.find((e) => e.name === op.input_entity);
      if (!ent) continue;
      const entSnake = pascalToSnake(ent.name);
      const sigArgs = [
        'store: &mut DomainStore',
        'config: &RuntimeConfig',
        'target_idx: Option<usize>',
        `input: &${ent.name}`,
      ];
      const callArgs = ['config', 'input'];
      for (const param of op.params) {
        const parsed = parseFieldType(param.param_type);
        const ty = parsed.kind === 'String' ? '&str' : toRustType(parsed);
        sigArgs.push(`${param.name}: ${ty}`);
        callArgs.push(param.name);
      }
      lines.push(
        `pub fn ${op.name}_in_store(${sigArgs.join(', ')}) -> Result<${op.output_type}, AppError> {`,
      );
      if (op.name.startsWith('create_') || op.name.startsWith('add_')) {
        lines.push(
          '    let _ = target_idx;',
          `    let _ = create_${entSnake}_record(store, config, input.clone())?;`,
        );
      } else if (op.name.startsWith('update_') || op.name.startsWith('edit_')) {
        lines.push(
          `    update_${entSnake}_record(store, config, target_idx.unwrap_or(0), input.clone())?;`,
        );
      } else if (op.name.startsWith('delete_') || op.name.startsWith('remove_')) {
        lines.push(
          `    let _ = delete_${entSnake}_record(store, config, target_idx.unwrap_or(0))?;`,
        );
      } else {
        lines.push('    let _ = target_idx;');
        for (const u of usableRels) {
          if (u.srcEnt.name === ent.name) {
            const tgtFieldName = entityStoreFieldName(u.tgtEnt.name);
            lines.push(`    validate_rel_${u.fnSuffix}(input, &store.${tgtFieldName})?;`);
          }
        }
        lines.push('    let _ = store;');
      }
      lines.push(`    ${op.name}(${callArgs.join(', ')})`, '}', '');
    }
  }

  lines.push('// [GENERATED-END: operations_signatures]', '');
  return lines.join('\n');
}

function renderLibRs(spec: BlueprintSpec): string {
  const header = renderLintHeader(spec);
  return [
    ...(header ? [header] : []),
    '// [GENERATED-START: lib_modules]',
    'pub mod config;',
    'pub mod error;',
    'pub mod models;',
    'pub mod operations;',
    '// [GENERATED-END: lib_modules]',
    '',
    '// [USER-CODE-START: custom_lib_tests]',
    '#[cfg(test)]',
    'mod tests {',
    '    use super::config::RuntimeConfig;',
    '    #[test]',
    '    fn default_config_is_valid() {',
    '        assert!(RuntimeConfig::default().validate().is_ok());',
    '    }',
    '}',
    '// [USER-CODE-END: custom_lib_tests]',
    '',
  ].join('\n');
}

function defaultParamExpr(ft: ParsedFieldType): string {
  switch (ft.kind) {
    case 'String':
      return '""';
    case 'U64':
      return '0u64';
    case 'I64':
      return '0i64';
    case 'F64':
      return '0.0f64';
    case 'Bool':
      return 'false';
    case 'Option':
      return 'None';
    case 'Vec':
      return 'Vec::new()';
  }
}

function renderMainRs(spec: BlueprintSpec, isModular: boolean): string {
  const header = renderLintHeader(spec);
  const usableRels = usableStructRelations(spec);
  const hasUsableRels = usableRels.length > 0;
  const structEntities = spec.entities.filter((e) => e.kind === 'struct');
  const enumEntities = spec.entities.filter((e) => e.kind === 'enum');

  const lines: string[] = [];
  if (header) lines.push(header);
  if (isModular) {
    lines.push(`use ${spec.project.name}::config::RuntimeConfig;`);
    lines.push(`use ${spec.project.name}::error::AppError;`);
    if (hasUsableRels) {
      const mImports = Array.from(
        new Set(['DomainStore', ...structEntities.map((e) => e.name)]),
      ).sort();
      lines.push(`use ${spec.project.name}::models::{${mImports.join(', ')}};`);
      const oImports = new Set<string>();
      for (const ent of structEntities) {
        const s = pascalToSnake(ent.name);
        oImports.add(`create_${s}_record`);
        oImports.add(`update_${s}_record`);
        oImports.add(`delete_${s}_record`);
      }
      for (const op of spec.operations) {
        if (op.input_entity && structEntities.some((e) => e.name === op.input_entity)) {
          oImports.add(`${op.name}_in_store`);
        }
      }
      lines.push(
        `use ${spec.project.name}::operations::{${Array.from(oImports).sort().join(', ')}};`,
      );
    }
    lines.push('');
  } else {
    lines.push('mod config;', 'mod error;');
    if (hasUsableRels) {
      lines.push('mod models;', 'mod operations;', '');
    } else {
      lines.push(
        '#[allow(dead_code)]',
        'mod models;',
        '#[allow(dead_code)]',
        'mod operations;',
        '',
      );
    }
    lines.push('use config::RuntimeConfig;', 'use error::AppError;');
    if (hasUsableRels) {
      const mImports = Array.from(
        new Set([
          'DomainStore',
          ...structEntities.map((e) => e.name),
          ...enumEntities.map((e) => e.name),
        ]),
      ).sort();
      lines.push(`use models::{${mImports.join(', ')}};`);
      const oImports = new Set<string>();
      for (const ent of structEntities) {
        const s = pascalToSnake(ent.name);
        oImports.add(`create_${s}_record`);
        oImports.add(`update_${s}_record`);
        oImports.add(`delete_${s}_record`);
      }
      for (const op of spec.operations) {
        if (op.input_entity && structEntities.some((e) => e.name === op.input_entity)) {
          oImports.add(`${op.name}_in_store`);
        } else {
          oImports.add(op.name);
        }
      }
      lines.push(`use operations::{${Array.from(oImports).sort().join(', ')}};`);
    }
    lines.push('');
  }

  lines.push('// [GENERATED-START: main_entrypoint]');
  lines.push('fn run() -> Result<(), AppError> {');
  lines.push('    let config = RuntimeConfig::default();');
  lines.push('    config.validate()?;');

  if (spec.project.archetype === 'cli_tool') {
    lines.push('    let args: Vec<String> = std::env::args().collect();');
    lines.push('    if args.iter().any(|a| a == "--version" || a == "-V") {');
    lines.push(`        println!("${spec.project.name} ${spec.project.version}");`);
    lines.push('        return Ok(());');
    lines.push('    }');
  } else if (spec.project.archetype === 'web_service') {
    lines.push('    // Offline-first local service dispatcher (zero external network calls).');
    lines.push(
      '    let _bind_addr = if config.offline_only { "127.0.0.1:0" } else { "0.0.0.0:8080" };',
    );
  } else {
    lines.push('    let steps = config.max_depth_or_items.min(10);');
    lines.push('    for _step in 0..steps {');
    lines.push('        // Bounded deterministic simulation step');
    lines.push('    }');
  }

  if (hasUsableRels) {
    lines.push('    if std::env::args().any(|a| a == "--verify-relations") {');
    lines.push('        let mut store = DomainStore::default();');
    for (const ent of structEntities) {
      const s = pascalToSnake(ent.name);
      lines.push(
        `        if create_${s}_record(&mut store, &config, ${ent.name}::default()).is_ok() {}`,
        `        if update_${s}_record(&mut store, &config, 0, ${ent.name}::default()).is_ok() {}`,
      );
    }
    for (const op of spec.operations) {
      if (op.input_entity && structEntities.some((e) => e.name === op.input_entity)) {
        const args = ['&mut store', '&config', 'None', `&${op.input_entity}::default()`];
        for (const p of op.params) {
          args.push(defaultParamExpr(parseFieldType(p.param_type)));
        }
        lines.push(`        if ${op.name}_in_store(${args.join(', ')}).is_ok() {}`);
        continue;
      }
      if (!isModular) {
        lines.push(`        let _ = ${op.name};`);
      }
    }
    for (const ent of structEntities) {
      const s = pascalToSnake(ent.name);
      lines.push(`        if delete_${s}_record(&mut store, &config, 0).is_ok() {}`);
    }
    if (!isModular) {
      for (const ent of enumEntities) {
        if (ent.variants.length > 0) {
          lines.push(`        match ${ent.name}::${ent.variants[0]} {`);
          for (const v of ent.variants) {
            lines.push(`            ${ent.name}::${v} => {}`);
          }
          lines.push('        }');
        }
      }
    }
    lines.push('        return Ok(());', '    }');
  }

  lines.push('    // [USER-CODE-START: main_run_logic]');
  lines.push(
    `    println!("${spec.project.name} initialized offline (max_input_bytes={}, max_items={})", config.max_input_bytes, config.max_depth_or_items);`,
  );
  lines.push('    // [USER-CODE-END: main_run_logic]');
  lines.push('    Ok(())', '}', '');
  lines.push('fn main() -> std::process::ExitCode {');
  lines.push('    match run() {');
  lines.push('        Ok(()) => std::process::ExitCode::SUCCESS,');
  lines.push('        Err(err) => {');
  lines.push('            eprintln!("fatal: {err}");');
  lines.push('            std::process::ExitCode::FAILURE');
  lines.push('        }');
  lines.push('    }', '}', '// [GENERATED-END: main_entrypoint]', '');
  return lines.join('\n');
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isUiRtl(ui: UiLayoutSpec, lang: StudioLang): boolean {
  if (ui.direction === 'rtl') return true;
  if (ui.direction === 'ltr') return false;
  if (lang === 'ar') return true;
  if (containsArabicText(ui.title)) return true;
  return ui.regions.some((r) => containsArabicText(r.id) || containsArabicText(r.role));
}

export function resolveUiRtl(spec: BlueprintSpec, ui: UiLayoutSpec, lang: StudioLang): boolean {
  if (ui.direction === 'rtl') return true;
  if (ui.direction === 'ltr') return false;
  if (isUiRtl(ui, lang)) return true;
  return (
    spec.entities.some((e) => containsArabicText(e.description)) ||
    spec.operations.some((o) => containsArabicText(o.description))
  );
}

function unwrapBaseParsedType(ft: ParsedFieldType): ParsedFieldType {
  if (ft.kind === 'Option' || ft.kind === 'Vec') {
    return unwrapBaseParsedType(ft.inner);
  }
  return ft;
}

export function renderUiCss(ui: UiLayoutSpec, lang: StudioLang = 'en'): string {
  const rtl = isUiRtl(ui, lang);
  const border = ui.palette.border || '#334155';
  const lines = [
    '/* [GENERATED-START: ui_palette_and_grid] */',
    ':root {',
    `  --color-primary: ${ui.palette.primary};`,
    `  --color-secondary: ${ui.palette.secondary};`,
    `  --color-background: ${ui.palette.background};`,
    `  --color-surface: ${ui.palette.surface};`,
    `  --color-text: ${ui.palette.text};`,
    `  --color-border: ${border};`,
    `  --canvas-width: ${ui.canvas_width}px;`,
    `  --canvas-height: ${ui.canvas_height}px;`,
    '}',
    '',
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    '',
    'body {',
    '  background-color: var(--color-background);',
    '  color: var(--color-text);',
    '  font-family: "Segoe UI", "Tahoma", "Noto Sans Arabic", system-ui, sans-serif;',
    `  direction: ${rtl ? 'rtl' : 'ltr'};`,
    `  text-align: ${rtl ? 'right' : 'left'};`,
    '  min-height: 100vh;',
    '}',
    '',
    '.studio-canvas {',
    '  position: relative;',
    '  width: var(--canvas-width);',
    '  height: var(--canvas-height);',
    '  margin: 0 auto;',
    '  background-color: var(--color-background);',
    '  overflow: hidden;',
    '}',
    '',
    '.studio-region {',
    '  position: absolute;',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-border);',
    '  padding: 12px;',
    '  overflow: auto;',
    '}',
    '',
    '.studio-region[data-role="header"] {',
    '  border-bottom: 2px solid var(--color-primary);',
    '}',
    '',
  ];
  for (const region of ui.regions) {
    lines.push(
      `#region-${region.id} {`,
      `  left: ${region.x}px;`,
      `  top: ${region.y}px;`,
      `  width: ${region.width}px;`,
      `  height: ${region.height}px;`,
      '}',
      '',
    );
  }
  lines.push(
    '/* [GENERATED-END: ui_palette_and_grid] */',
    '',
    '/* [USER-UI-START: custom_ui_styles] */',
    '/* Add deterministic custom CSS overrides here. */',
    '/* [USER-UI-END: custom_ui_styles] */',
    '',
  );
  return lines.join('\n');
}

export function renderProjectUiCss(
  spec: BlueprintSpec,
  ui: UiLayoutSpec,
  lang: StudioLang = 'en',
): string {
  const rtl = resolveUiRtl(spec, ui, lang);
  const align = rtl ? 'right' : 'left';
  const border = ui.palette.border || '#334155';
  const lines = [
    '/* [GENERATED-START: ui_palette_and_layout] */',
    ':root {',
    `  --color-primary: ${ui.palette.primary};`,
    `  --color-secondary: ${ui.palette.secondary};`,
    `  --color-background: ${ui.palette.background};`,
    `  --color-surface: ${ui.palette.surface};`,
    `  --color-text: ${ui.palette.text};`,
    `  --color-border: ${border};`,
    '  --color-muted: #94A3B8;',
    '  --color-danger: #DC2626;',
    '  --color-ok: #16A34A;',
    '  --color-warn: #D97706;',
    `  --canvas-width: ${ui.canvas_width}px;`,
    `  --canvas-height: ${ui.canvas_height}px;`,
    '  --radius: 10px;',
    '  --ease-ui: cubic-bezier(0.16, 1, 0.3, 1);',
    '}',
    '',
    '[data-theme-switched="true"][data-theme="light"] {',
    '  --color-background: #F8FAFC;',
    '  --color-surface: #FFFFFF;',
    '  --color-text: #0F172A;',
    '  --color-border: #CBD5E1;',
    '  --color-muted: #64748B;',
    '}',
    '',
    '[data-theme-switched="true"][data-theme="dark"] {',
    '  --color-background: #0F172A;',
    '  --color-surface: #1E293B;',
    '  --color-text: #F8FAFC;',
    '  --color-border: #334155;',
    '  --color-muted: #94A3B8;',
    '}',
    '',
    '[data-theme="high_contrast"] {',
    '  --radius: 4px;',
    '  --color-danger: #FF5555;',
    '  --color-ok: #4ADE80;',
    '  --color-warn: #FACC15;',
    '}',
    '',
    'html[data-font-scale="small"] { font-size: 14px; }',
    'html[data-font-scale="large"] { font-size: 17px; }',
    'html[data-density="compact"] .app-shell { gap: 10px; padding: 12px; }',
    'html[data-density="compact"] .app-card { padding: 14px; }',
    'html[data-density="spacious"] .app-shell { gap: 22px; padding: 28px; }',
    'html[data-density="spacious"] .app-card { padding: 26px; }',
    'html[data-motion="calm"] .app-card, html[data-motion="calm"] .entity-form { transition-duration: 280ms; animation-duration: 320ms; }',
    'html[data-motion="snappy"] *, html[data-motion="snappy"] *::before, html[data-motion="snappy"] *::after { transition-duration: 110ms !important; animation-duration: 140ms !important; }',
    'html[data-motion="none"] *, html[data-motion="none"] *::before, html[data-motion="none"] *::after { animation: none !important; transition: none !important; }',
    '',
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    '',
    'body {',
    '  background-color: var(--color-background);',
    '  color: var(--color-text);',
    '  font-family: "Segoe UI", "Tahoma", "Noto Sans Arabic", system-ui, sans-serif;',
    `  direction: ${rtl ? 'rtl' : 'ltr'};`,
    `  text-align: ${align};`,
    '  min-height: 100vh;',
    '  line-height: 1.6;',
    '  transition: background-color 220ms ease, color 220ms ease;',
    '}',
    '',
    '@keyframes uiFadeIn {',
    '  from { opacity: 0; transform: translateY(6px); }',
    '  to { opacity: 1; transform: translateY(0); }',
    '}',
    '',
    '@keyframes uiRowEnter {',
    '  from { opacity: 0; transform: translateY(4px); }',
    '  to { opacity: 1; transform: translateY(0); }',
    '}',
    '',
    '@keyframes uiRowFlash {',
    '  0% { background-color: rgba(29, 78, 216, 0.22); }',
    '  100% { background-color: transparent; }',
    '}',
    '',
    '.is-hidden { display: none !important; }',
    '',
    '.app-shell {',
    '  max-width: min(var(--canvas-width), 1240px);',
    '  margin: 0 auto;',
    '  padding: 20px;',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 16px;',
    '}',
    '',
    '.app-header {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 12px;',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: var(--radius);',
    '  padding: 14px 20px;',
    '  transition: background-color 220ms ease, border-color 220ms ease;',
    '}',
    '',
    '.app-title {',
    '  font-size: 1.2rem;',
    '  font-weight: 700;',
    '  letter-spacing: -0.01em;',
    '}',
    '',
    '.header-actions {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  gap: 8px;',
    '}',
    '',
    '.theme-toggle-btn, .header-btn {',
    '  background-color: var(--color-background);',
    '  color: var(--color-text);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  padding: 7px 12px;',
    '  font-size: 0.82rem;',
    '  font-weight: 600;',
    '  cursor: pointer;',
    '  white-space: nowrap;',
    '  transition: transform 160ms var(--ease-ui), background-color 180ms ease, border-color 180ms ease;',
    '}',
    '.theme-toggle-btn:hover, .header-btn:hover { border-color: var(--color-primary); transform: translateY(-1px); }',
    '.theme-toggle-btn:active, .header-btn:active { transform: scale(0.98); }',
    '',
    '.kpi-strip {',
    '  display: grid;',
    '  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));',
    '  gap: 12px;',
    '}',
    '.kpi-card {',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: var(--radius);',
    '  padding: 14px 16px;',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 4px;',
    '  transition: border-color 180ms ease, background-color 220ms ease;',
    '}',
    '.kpi-card:hover { border-color: var(--color-primary); }',
    '.kpi-label { font-size: 0.8rem; color: var(--color-muted); font-weight: 600; }',
    '.kpi-value { font-size: 1.35rem; font-weight: 700; font-variant-numeric: tabular-nums; }',
    '',
    '.studio-shell { display: grid; gap: 16px; align-items: start; }',
    '.preset-sidebar_dashboard { grid-template-columns: 220px 1fr; }',
    '.preset-split_workspace { grid-template-columns: 1fr; }',
    '.preset-form_table { grid-template-columns: 1fr; }',
    '.preset-card_grid { grid-template-columns: 1fr; }',
    '.preset-compact_topbar { grid-template-columns: 1fr; gap: 12px; }',
    '.preset-compact_topbar .app-tabs { padding: 6px 8px; gap: 4px; }',
    '@media (max-width: 860px) { .preset-sidebar_dashboard { grid-template-columns: 1fr; } }',
    '',
    '.app-nav {',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: var(--radius);',
    '  padding: 10px;',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 4px;',
    '  transition: background-color 220ms ease, border-color 220ms ease;',
    '}',
    '.app-tabs {',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: var(--radius);',
    '  padding: 8px 10px;',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  gap: 6px;',
    '}',
    '.nav-link {',
    '  display: flex;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 8px;',
    '  width: 100%;',
    '  background: transparent;',
    '  border: 1px solid transparent;',
    '  padding: 9px 12px;',
    '  border-radius: 8px;',
    '  color: var(--color-text);',
    '  text-decoration: none;',
    '  font-size: 0.88rem;',
    '  font-weight: 600;',
    '  cursor: pointer;',
    `  text-align: ${align};`,
    '  transition: background-color 160ms ease, color 160ms ease, border-color 160ms ease;',
    '}',
    '.app-tabs .nav-link { width: auto; }',
    '.nav-link:hover { background-color: var(--color-background); color: var(--color-primary); }',
    '.nav-link.is-active { background-color: var(--color-primary); color: #FFFFFF; }',
    '.nav-badge { font-size: 0.75rem; opacity: 0.8; font-variant-numeric: tabular-nums; }',
    '',
    '.app-main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }',
    '.app-card {',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: var(--radius);',
    '  padding: 20px;',
    '  animation: uiFadeIn 220ms var(--ease-ui) both;',
    '  transition: background-color 220ms ease, border-color 220ms ease;',
    '}',
    '.card-head {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 12px;',
    '  margin-bottom: 16px;',
    '  padding-bottom: 12px;',
    '  border-bottom: 1px solid var(--color-border);',
    '}',
    '.card-head-title { display: flex; align-items: baseline; gap: 10px; }',
    '.card-head h2 { font-size: 1.05rem; font-weight: 700; }',
    '.item-count { font-size: 0.82rem; color: var(--color-muted); font-variant-numeric: tabular-nums; }',
    '.preset-split_workspace .entity-workspace { display: grid; grid-template-columns: minmax(280px, 370px) 1fr; gap: 20px; align-items: start; }',
    '@media (max-width: 900px) { .preset-split_workspace .entity-workspace { grid-template-columns: 1fr; } }',
    '.entity-form {',
    '  background-color: var(--color-background);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  padding: 16px;',
    '  margin-bottom: 16px;',
    '  transition: opacity 200ms ease, transform 200ms var(--ease-ui), background-color 220ms ease, border-color 180ms ease;',
    '}',
    '.entity-form.is-editing { border-color: var(--color-primary); }',
    '.entity-form.is-collapsed { display: none; }',
    '.form-title { font-size: 0.92rem; font-weight: 700; margin-bottom: 12px; }',
    '.form-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 12px; margin-bottom: 14px; }',
    '.field-group { display: flex; flex-direction: column; gap: 6px; }',
    '.field-group label { font-size: 0.84rem; font-weight: 600; }',
    '.field-group input[type="text"], .field-group input[type="number"], .search-input, .filter-select, .op-select {',
    '  background-color: var(--color-surface);',
    '  color: var(--color-text);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  padding: 8px 12px;',
    '  font-size: 0.88rem;',
    '  width: 100%;',
    '  transition: border-color 160ms ease, background-color 220ms ease;',
    '}',
    '.field-group input:focus-visible, .search-input:focus-visible, .filter-select:focus-visible, .op-select:focus-visible, button:focus-visible {',
    '  outline: 2px solid var(--color-primary);',
    '  outline-offset: 2px;',
    '}',
    '.field-check { flex-direction: row; align-items: center; gap: 8px; padding-top: 22px; }',
    '.field-check input[type="checkbox"] { width: 17px; height: 17px; accent-color: var(--color-primary); cursor: pointer; }',
    '.form-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }',
    '.submit-btn, .op-btn, .ghost-btn, .row-edit-btn, .row-del-btn, .toast-undo-btn {',
    '  border-radius: 8px;',
    '  padding: 8px 14px;',
    '  font-size: 0.85rem;',
    '  font-weight: 600;',
    '  cursor: pointer;',
    '  white-space: nowrap;',
    '  transition: transform 160ms var(--ease-ui), opacity 160ms ease, background-color 160ms ease, border-color 160ms ease;',
    '}',
    '.submit-btn {',
    '  background-color: var(--color-primary);',
    '  color: #FFFFFF;',
    '  border: 1px solid transparent;',
    '}',
    '.submit-btn:hover { opacity: 0.92; transform: translateY(-1px); }',
    '.submit-btn:active { transform: scale(0.98); }',
    '.op-btn, .ghost-btn {',
    '  background-color: var(--color-background);',
    '  color: var(--color-text);',
    '  border: 1px solid var(--color-border);',
    '}',
    '.op-btn:hover, .ghost-btn:hover { border-color: var(--color-primary); transform: translateY(-1px); }',
    '.op-btn:active, .ghost-btn:active { transform: scale(0.98); }',
    '.row-actions { display: inline-flex; align-items: center; gap: 6px; }',
    '.row-edit-btn {',
    '  background-color: transparent;',
    '  color: var(--color-primary);',
    '  border: 1px solid var(--color-border);',
    '  padding: 4px 10px;',
    '  font-size: 0.78rem;',
    '}',
    '.row-edit-btn:hover { border-color: var(--color-primary); background-color: rgba(29, 78, 216, 0.08); }',
    '.row-del-btn {',
    '  background-color: transparent;',
    '  color: var(--color-danger);',
    '  border: 1px solid var(--color-border);',
    '  padding: 4px 10px;',
    '  font-size: 0.78rem;',
    '}',
    '.row-del-btn:hover { border-color: var(--color-danger); background-color: rgba(220, 38, 38, 0.08); }',
    '.status-toggle-btn {',
    '  border-radius: 6px;',
    '  padding: 3px 10px;',
    '  font-size: 0.78rem;',
    '  font-weight: 600;',
    '  cursor: pointer;',
    '  border: 1px solid var(--color-border);',
    '  transition: background-color 150ms ease, border-color 150ms ease;',
    '}',
    '.status-toggle-btn.is-yes { background-color: rgba(22, 163, 74, 0.14); color: var(--color-ok); border-color: rgba(22, 163, 74, 0.35); }',
    '.status-toggle-btn.is-no { background-color: rgba(148, 163, 184, 0.14); color: var(--color-muted); }',
    '.list-toolbar {',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  align-items: center;',
    '  justify-content: space-between;',
    '  gap: 10px;',
    '  margin-bottom: 12px;',
    '}',
    '.search-filter-group { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex: 1 1 260px; }',
    '.search-wrap { flex: 1 1 180px; max-width: 300px; }',
    '.filter-wrap { flex: 0 1 155px; }',
    '.ops-bar { display: flex; flex-wrap: wrap; gap: 8px; }',
    '.form-feedback { margin-top: 10px; font-size: 0.85rem; min-height: 1.25em; transition: opacity 180ms ease; }',
    '.form-feedback.is-error { color: var(--color-danger); }',
    '.form-feedback.is-ok { color: var(--color-ok); }',
    '.table-wrap { overflow-x: auto; }',
    '.entity-table { width: 100%; border-collapse: collapse; font-size: 0.88rem; }',
    `.entity-table th, .entity-table td { border-bottom: 1px solid var(--color-border); padding: 10px 12px; text-align: ${align}; font-variant-numeric: tabular-nums; }`,
    '.entity-table th { color: var(--color-muted); font-size: 0.8rem; font-weight: 600; }',
    '.entity-table tbody tr { transition: background-color 150ms ease; }',
    '.entity-table tbody tr:hover { background-color: var(--color-background); }',
    '.row-enter { animation: uiRowEnter 200ms var(--ease-ui) both; }',
    '.row-updated { animation: uiRowFlash 600ms ease both; }',
    '.sort-col-btn {',
    '  background: transparent;',
    '  border: none;',
    '  color: inherit;',
    '  font: inherit;',
    '  font-weight: 700;',
    '  cursor: pointer;',
    '  display: inline-flex;',
    '  align-items: center;',
    '  gap: 5px;',
    '  padding: 2px 0;',
    '}',
    '.sort-col-btn:hover { color: var(--color-primary); }',
    '.sort-ind { font-size: 0.72rem; color: var(--color-primary); }',
    '.sort-select, .category-filter-select {',
    '  background-color: var(--color-surface);',
    '  color: var(--color-text);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  padding: 8px 10px;',
    '  font-size: 0.85rem;',
    '}',
    '.export-box {',
    '  background-color: var(--color-surface);',
    '  border: 1px solid var(--color-primary);',
    '  border-radius: var(--radius);',
    '  padding: 14px;',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 10px;',
    '  animation: uiFadeIn 180ms var(--ease-ui) both;',
    '}',
    '.export-box-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }',
    '.export-pre {',
    '  background-color: var(--color-background);',
    '  color: var(--color-text);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  padding: 12px;',
    '  font-family: ui-monospace, monospace;',
    '  font-size: 0.78rem;',
    '  max-height: 220px;',
    '  overflow: auto;',
    '  direction: ltr;',
    '  text-align: left;',
    '  white-space: pre;',
    '}',
    '.entity-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; }',
    '.entity-card {',
    '  border: 1px solid var(--color-border);',
    '  background-color: var(--color-background);',
    '  border-radius: 8px;',
    '  padding: 14px;',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 8px;',
    '  transition: transform 160ms var(--ease-ui), border-color 160ms ease;',
    '}',
    '.entity-card:hover { transform: translateY(-2px); border-color: var(--color-primary); }',
    '.entity-card-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 0.88rem; }',
    '.entity-card-label { color: var(--color-muted); }',
    '.entity-summary-bar {',
    '  margin-top: 12px;',
    '  padding: 10px 14px;',
    '  background-color: var(--color-background);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  font-size: 0.84rem;',
    '  color: var(--color-muted);',
    '  display: flex;',
    '  flex-wrap: wrap;',
    '  gap: 16px;',
    '  font-variant-numeric: tabular-nums;',
    '}',
    '.entity-summary-bar strong { color: var(--color-text); }',
    '.overview-grid, .ops-runner-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 14px; }',
    '.overview-entity-card, .op-runner-card {',
    '  background-color: var(--color-background);',
    '  border: 1px solid var(--color-border);',
    '  border-radius: 8px;',
    '  padding: 16px;',
    '  display: flex;',
    '  flex-direction: column;',
    '  gap: 10px;',
    '  transition: border-color 160ms ease, transform 160ms var(--ease-ui);',
    '}',
    '.overview-entity-card:hover { border-color: var(--color-primary); transform: translateY(-2px); }',
    '.op-result-box {',
    '  margin-top: 14px;',
    '  padding: 12px 14px;',
    '  border-radius: 8px;',
    '  border: 1px solid var(--color-border);',
    '  background-color: var(--color-background);',
    '  font-size: 0.88rem;',
    '}',
    '.empty-state { padding: 20px 12px; text-align: center; color: var(--color-muted); font-size: 0.88rem; }',
    '.app-toast {',
    '  position: fixed;',
    '  bottom: 20px;',
    '  inset-inline-end: 20px;',
    '  background-color: var(--color-surface);',
    '  color: var(--color-text);',
    '  border: 1px solid var(--color-primary);',
    '  border-radius: 8px;',
    '  padding: 10px 14px;',
    '  font-size: 0.86rem;',
    '  font-weight: 600;',
    '  display: flex;',
    '  align-items: center;',
    '  gap: 10px;',
    '  opacity: 0;',
    '  transform: translateY(8px);',
    '  pointer-events: none;',
    '  transition: opacity 200ms ease, transform 200ms var(--ease-ui);',
    '  z-index: 50;',
    '}',
    '.app-toast.is-visible { opacity: 1; transform: translateY(0); pointer-events: auto; }',
    '.toast-undo-btn { background-color: var(--color-primary); color: #FFFFFF; border: none; padding: 4px 10px; font-size: 0.78rem; }',
    '[dir="rtl"] .studio-shell { direction: rtl; }',
    '[dir="rtl"] .entity-table th, [dir="rtl"] .entity-table td { text-align: right; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  *, *::before, *::after {',
    '    animation: none !important;',
    '    transition: none !important;',
    '  }',
    '}',
    '',
    '/* [GENERATED-END: ui_palette_and_layout] */',
    '',
    '/* [USER-UI-START: custom_ui_styles] */',
    '/* Add deterministic custom CSS overrides here. */',
    '/* [USER-UI-END: custom_ui_styles] */',
    '',
  ];
  return lines.join('\n');
}

function humanizeEntityLabel(raw: string, rtl: boolean): string {
  if (rtl) {
    const map: Record<string, string> = {
      Product: 'المنتجات',
      Order: 'الطلبات',
      Invoice: 'الفواتير',
      Customer: 'العملاء',
      Task: 'المهام',
      User: 'المستخدمون',
      WarehouseItem: 'المخزون',
      InventoryItem: 'المخزون',
      Item: 'المخزون',
      ItemCondition: 'حالة الصنف',
      LedgerEntry: 'السجلات',
      EntryStatus: 'حالات السجل',
      OrderStatus: 'حالات الطلب',
      TaskStatus: 'حالات المهمة',
      PaymentStatus: 'حالات الدفع',
      Status: 'الحالات',
      Employee: 'الموظفون',
      Book: 'الكتب',
      Student: 'الطلاب',
      Patient: 'المرضى',
      Ticket: 'التذاكر',
      Particle: 'العناصر',
      BodyState: 'العناصر',
      RecordItem: 'السجلات',
    };
    if (map[raw]) return map[raw];
  } else {
    const map: Record<string, string> = {
      WarehouseItem: 'Warehouse Items',
      LedgerEntry: 'Ledger Entries',
      RecordItem: 'Records',
      BodyState: 'Body States',
    };
    if (map[raw]) return map[raw];
  }
  return raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

function humanizeEntitySingularAr(raw: string): string {
  const map: Record<string, string> = {
    product: 'منتج',
    order: 'طلب',
    invoice: 'فاتورة',
    customer: 'عميل',
    task: 'مهمة',
    user: 'مستخدم',
    item: 'عنصر',
    warehouse_item: 'عنصر',
    inventory_item: 'عنصر',
    entry: 'سجل',
    ledger_entry: 'سجل',
    employee: 'موظف',
    book: 'كتاب',
    student: 'طالب',
    patient: 'مريض',
    ticket: 'تذكرة',
  };
  return map[raw] || 'عنصر';
}

function splitSnakeToWords(raw: string): string {
  return raw
    .split('_')
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(' ');
}

function humanizeFieldLabel(raw: string, rtl: boolean): string {
  if (rtl) {
    const map: Record<string, string> = {
      name: 'الاسم',
      full_name: 'الاسم',
      title: 'العنوان',
      price: 'السعر',
      amount: 'المبلغ',
      amount_cents: 'المبلغ',
      total: 'الإجمالي',
      quantity: 'الكمية',
      stock: 'الكمية',
      count: 'الكمية',
      status: 'الحالة',
      is_active: 'نشط',
      active: 'نشط',
      enabled: 'نشط',
      completed: 'مكتمل',
      is_completed: 'مكتمل',
      done: 'مكتمل',
      description: 'الوصف',
      notes: 'ملاحظات',
      sku: 'الرمز',
      code: 'الرمز',
      operator_code: 'الرمز',
      id: 'المعرّف',
      entry_id: 'المعرّف',
      body_id: 'المعرّف',
      email: 'البريد الإلكتروني',
      phone: 'رقم الهاتف',
      address: 'العنوان',
      category: 'الفئة',
      tags: 'الوسوم',
      date: 'التاريخ',
      created_at: 'التاريخ',
      weight: 'الوزن',
      mass_kg: 'الوزن',
      speed: 'السرعة',
      velocity: 'السرعة',
    };
    if (map[raw]) return map[raw];
  }
  return splitSnakeToWords(raw);
}

function humanizeOperationLabel(raw: string, rtl: boolean): string {
  if (rtl) {
    if (raw.startsWith('create_') || raw.startsWith('add_')) {
      const rest = raw.replace(/^(create_|add_)/, '');
      return `إضافة ${humanizeEntitySingularAr(rest)}`;
    }
    if (raw.startsWith('delete_') || raw.startsWith('remove_')) {
      const rest = raw.replace(/^(delete_|remove_)/, '');
      return `حذف ${humanizeEntitySingularAr(rest)}`;
    }
    if (raw.startsWith('update_') || raw.startsWith('edit_')) {
      const rest = raw.replace(/^(update_|edit_)/, '');
      return `تحديث ${humanizeEntitySingularAr(rest)}`;
    }
    if (
      raw.startsWith('find_') ||
      raw.startsWith('search_') ||
      raw.startsWith('list_') ||
      raw.startsWith('get_')
    ) {
      const rest = raw.replace(/^(find_|search_|list_|get_)/, '');
      return `بحث ${humanizeEntitySingularAr(rest)}`;
    }
    if (raw.startsWith('record_') || raw.startsWith('save_')) {
      const rest = raw.replace(/^(record_|save_)/, '');
      return `حفظ ${humanizeEntitySingularAr(rest)}`;
    }
    if (raw.startsWith('verify_') || raw.startsWith('validate_')) {
      const rest = raw.replace(/^(verify_|validate_)/, '');
      return `فحص ${humanizeEntitySingularAr(rest)}`;
    }
  }
  return splitSnakeToWords(raw);
}

function humanizeEntitySingularLabel(raw: string, rtl: boolean): string {
  if (rtl) {
    const snake = raw.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
    return humanizeEntitySingularAr(snake);
  }
  return raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

function renderFieldInputHtml(
  entityName: string,
  field: FieldSpec,
  relation: RelationSpec | undefined,
  rtl: boolean,
): string[] {
  const parsed = parseFieldType(field.field_type);
  const base = unwrapBaseParsedType(parsed);
  const inputId = escapeHtml(`field-${entityName}-${field.name}`);
  const escName = escapeHtml(field.name);
  const label = escapeHtml(humanizeFieldLabel(field.name, rtl));

  if (relation) {
    const escSrc = escapeHtml(relation.source_entity);
    const escTgt = escapeHtml(relation.target_entity);
    const escTf = escapeHtml(relation.target_field);
    const reqAttr = field.required && parsed.kind !== 'Option' && parsed.kind !== 'Vec' ? ' required' : '';
    return [
      '                <div class="field-group">',
      `                  <label for="${inputId}">${label}</label>`,
      `                  <select id="${inputId}" name="${escName}" class="op-select relation-select" data-relation-source="${escSrc}" data-relation-field="${escName}" data-relation-target="${escTgt}" data-relation-target-field="${escTf}"${reqAttr}></select>`,
      '                </div>',
    ];
  }

  if (parsed.kind === 'Vec') {
    const placeholder = rtl ? 'قيم مفصولة بفاصلة' : 'Comma-separated items';
    return [
      '                <div class="field-group">',
      `                  <label for="${inputId}">${label}</label>`,
      `                  <input id="${inputId}" name="${escName}" type="text" placeholder="${placeholder}" />`,
      '                </div>',
    ];
  }

  if (base.kind === 'Bool') {
    return [
      '                <div class="field-group field-check">',
      `                  <input id="${inputId}" name="${escName}" type="checkbox" checked />`,
      `                  <label for="${inputId}">${label}</label>`,
      '                </div>',
    ];
  }

  const attrs: string[] = [];
  if (base.kind === 'U64') {
    attrs.push('type="number"', 'step="1"', `min="${Math.max(0, field.constraints.range_min ?? 0)}"`);
    if (field.constraints.range_max !== null) attrs.push(`max="${field.constraints.range_max}"`);
    attrs.push('placeholder="0"');
  } else if (base.kind === 'I64') {
    attrs.push('type="number"', 'step="1"');
    if (field.constraints.range_min !== null) attrs.push(`min="${field.constraints.range_min}"`);
    if (field.constraints.range_max !== null) attrs.push(`max="${field.constraints.range_max}"`);
    attrs.push('placeholder="0"');
  } else if (base.kind === 'F64') {
    attrs.push('type="number"', 'step="any"');
    if (field.constraints.range_min !== null) attrs.push(`min="${field.constraints.range_min}"`);
    if (field.constraints.range_max !== null) attrs.push(`max="${field.constraints.range_max}"`);
    attrs.push('placeholder="0.00"');
  } else {
    attrs.push('type="text"');
    if (field.constraints.min_len !== null) attrs.push(`minlength="${field.constraints.min_len}"`);
    if (field.constraints.max_len !== null) attrs.push(`maxlength="${field.constraints.max_len}"`);
    attrs.push(`placeholder="${label}"`);
  }
  if (field.required && parsed.kind !== 'Option') {
    attrs.push('required');
  }

  return [
    '                <div class="field-group">',
    `                  <label for="${inputId}">${label}</label>`,
    `                  <input id="${inputId}" name="${escName}" ${attrs.join(' ')} />`,
    '                </div>',
  ];
}

export function renderProjectUiHtml(
  spec: BlueprintSpec,
  ui: UiLayoutSpec,
  lang: StudioLang = 'en',
): string {
  const rtl = resolveUiRtl(spec, ui, lang);
  const htmlLang = rtl ? 'ar' : 'en';
  const dir = rtl ? 'rtl' : 'ltr';
  const escTitle = escapeHtml(ui.title);
  const escTheme = escapeHtml(ui.theme_mode || 'dark');
  const escPreset = escapeHtml(ui.layout_preset || 'sidebar_dashboard');
  const escColorTheme = escapeHtml(ui.color_theme || 'ocean_slate');
  const escFontScale = escapeHtml(ui.font_scale || 'medium');
  const escDensity = escapeHtml(ui.density || 'comfortable');
  const escMotion = escapeHtml(ui.motion_style || 'calm');
  const escBehavior = escapeHtml(spec.project.behavior_profile ?? 'balanced');
  const escProj = escapeHtml(spec.project.name);

  const allEntities = spec.entities;
  const relations = spec.relations ?? [];
  const themeBtnLabel =
    ui.theme_mode === 'light'
      ? rtl
        ? 'داكن'
        : 'Dark'
      : rtl
        ? 'فاتح'
        : 'Light';

  const lines = [
    '<!DOCTYPE html>',
    `<html lang="${htmlLang}" dir="${dir}" data-theme="${escTheme}" data-preset="${escPreset}" data-color-theme="${escColorTheme}" data-font-scale="${escFontScale}" data-density="${escDensity}" data-motion="${escMotion}" data-behavior-profile="${escBehavior}">`,
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `  <title>${escTitle}</title>`,
    '  <link rel="stylesheet" href="layout.css" />',
    '  <script src="app.js" defer></script>',
    '</head>',
    '<body>',
    '  <!-- [GENERATED-START: ui_layout_markup] -->',
    `  <div class="app-shell" data-title="${escTitle}" data-project="${escProj}">`,
    '    <header class="app-header">',
    `      <h1 class="app-title">${escTitle}</h1>`,
    '      <div class="header-actions">',
    `        <button type="button" id="export-json-btn" class="header-btn">${rtl ? 'تصدير' : 'Export'}</button>`,
    `        <button type="button" id="import-json-btn" class="header-btn">${rtl ? 'استيراد' : 'Import'}</button>`,
    '        <input type="file" id="import-json-input" accept=".json,application/json" class="is-hidden" />',
    `        <button type="button" id="reset-demo-btn" class="header-btn">${rtl ? 'إعادة ضبط' : 'Reset'}</button>`,
    `        <button type="button" id="theme-toggle-btn" class="theme-toggle-btn">${themeBtnLabel}</button>`,
    '      </div>',
    '    </header>',
    '    <section id="export-json-box" class="export-box is-hidden">',
    '      <div class="export-box-head">',
    `        <strong>${rtl ? 'بيانات التصدير' : 'Export Data'}</strong>`,
    '        <div class="header-actions">',
    `          <button type="button" id="copy-export-btn" class="ghost-btn">${rtl ? 'نسخ' : 'Copy'}</button>`,
    `          <button type="button" id="close-export-btn" class="ghost-btn">${rtl ? 'إغلاق' : 'Close'}</button>`,
    '        </div>',
    '      </div>',
    '      <pre id="export-json-pre" class="export-pre"></pre>',
    '    </section>',
    '    <section id="kpi-strip" class="kpi-strip"></section>',
    `    <div class="studio-shell preset-${escPreset}">`,
  ];

  const navClass = ui.layout_preset === 'sidebar_dashboard' ? 'app-nav' : 'app-tabs';
  lines.push(`      <nav class="${navClass}">`);
  allEntities.forEach((entity, idx) => {
    const escEnt = escapeHtml(entity.name);
    const label = escapeHtml(humanizeEntityLabel(entity.name, rtl));
    const activeCls = idx === 0 ? ' is-active' : '';
    lines.push(
      `        <button type="button" class="nav-link${activeCls}" data-nav-target="entity:${escEnt}"><span>${label}</span><span class="nav-badge" data-nav-count="${escEnt}">0</span></button>`,
    );
  });
  const overviewActive = allEntities.length === 0 ? ' is-active' : '';
  lines.push(
    `        <button type="button" class="nav-link${overviewActive}" data-nav-target="overview"><span>${rtl ? 'نظرة عامة' : 'Overview'}</span></button>`,
  );
  if (spec.operations.length > 0) {
    lines.push(
      `        <button type="button" class="nav-link" data-nav-target="operations"><span>${rtl ? 'العمليات' : 'Operations'}</span><span class="nav-badge">${spec.operations.length}</span></button>`,
    );
  }
  lines.push('      </nav>', '      <main class="app-main">');

  const unlinkedOps = spec.operations.filter(
    (op) => !op.input_entity || !allEntities.some((e) => e.name === op.input_entity),
  );

  if (unlinkedOps.length > 0 && allEntities.length === 0) {
    lines.push('        <section class="app-card">', '          <div class="ops-bar">');
    for (const op of unlinkedOps) {
      const escOp = escapeHtml(op.name);
      const opLabel = escapeHtml(humanizeOperationLabel(op.name, rtl));
      lines.push(
        `            <button type="button" class="op-btn" data-op="${escOp}">${opLabel}</button>`,
      );
    }
    lines.push('          </div>', '        </section>');
  }

  allEntities.forEach((entity, idx) => {
    const escEnt = escapeHtml(entity.name);
    const entityLabel = escapeHtml(humanizeEntityLabel(entity.name, rtl));
    const singularLabel = escapeHtml(humanizeEntitySingularLabel(entity.name, rtl));
    const hiddenCls = idx === 0 ? '' : ' is-hidden';
    const entityOps = [
      ...spec.operations.filter((op) => op.input_entity === entity.name),
      ...(idx === 0 ? unlinkedOps : []),
    ];

    if (entity.kind === 'enum') {
      const nameLabel = rtl ? 'القيمة' : 'Value';
      const activeLabel = rtl ? 'نشط' : 'Active';
      lines.push(
        `        <section id="section-${escEnt}" class="app-card${hiddenCls}" data-entity-section="${escEnt}" data-panel="entity:${escEnt}">`,
        '          <div class="card-head">',
        '            <div class="card-head-title">',
        `              <h2>${entityLabel}</h2>`,
        `              <span class="item-count" data-count-for="${escEnt}">0</span>`,
        '            </div>',
        `            <button type="button" class="ghost-btn toggle-form-btn" data-toggle-form="${escEnt}">${rtl ? 'إخفاء' : 'Hide'}</button>`,
        '          </div>',
        '          <div class="entity-workspace">',
        `            <form class="entity-form" data-entity="${escEnt}" novalidate>`,
        `              <div class="form-title" data-form-title-for="${escEnt}">${rtl ? 'إضافة خيار' : 'Add Option'}</div>`,
        '              <div class="form-grid">',
        '                <div class="field-group">',
        `                  <label for="field-${escEnt}-label">${nameLabel}</label>`,
        `                  <input id="field-${escEnt}-label" name="label" type="text" placeholder="${nameLabel}" required />`,
        '                </div>',
        '                <div class="field-group field-check">',
        `                  <input id="field-${escEnt}-is_active" name="is_active" type="checkbox" checked />`,
        `                  <label for="field-${escEnt}-is_active">${activeLabel}</label>`,
        '                </div>',
        '              </div>',
        '              <div class="form-actions">',
        `                <button type="submit" class="submit-btn" data-submit-for="${escEnt}">${rtl ? 'إضافة' : 'Add'}</button>`,
        `                <button type="button" class="ghost-btn cancel-edit-btn is-hidden" data-cancel-edit="${escEnt}">${rtl ? 'إلغاء' : 'Cancel'}</button>`,
        `                <button type="reset" class="ghost-btn">${rtl ? 'مسح' : 'Clear'}</button>`,
        '              </div>',
        `              <div class="form-feedback" data-error-for="${escEnt}" role="alert"></div>`,
        '            </form>',
        '            <div class="entity-list-panel">',
        '              <div class="list-toolbar">',
        '                <div class="search-filter-group">',
        '                  <div class="search-wrap">',
        `                    <input type="search" class="search-input" data-search-for="${escEnt}" placeholder="${rtl ? 'بحث' : 'Search'}" />`,
        '                  </div>',
        '                  <div class="filter-wrap">',
        `                    <select class="filter-select" data-filter-for="${escEnt}">`,
        `                      <option value="all">${rtl ? 'الكل' : 'All'}</option>`,
        `                      <option value="true">${rtl ? 'نشط' : 'Active'}</option>`,
        `                      <option value="false">${rtl ? 'غير نشط' : 'Inactive'}</option>`,
        '                    </select>',
        '                  </div>',
      );
      if (ui.layout_preset === 'card_grid') {
        lines.push(
          '                  <div class="filter-wrap">',
          `                    <select class="sort-select" data-sort-select="${escEnt}">`,
          `                      <option value="">${rtl ? 'ترتيب' : 'Sort'}</option>`,
          `                      <option value="label:asc">${nameLabel} ↑</option>`,
          `                      <option value="label:desc">${nameLabel} ↓</option>`,
          `                      <option value="is_active:asc">${activeLabel} ↑</option>`,
          `                      <option value="is_active:desc">${activeLabel} ↓</option>`,
          '                    </select>',
          '                  </div>',
        );
      }
      lines.push('                </div>');
      if (entityOps.length > 0) {
        lines.push('                <div class="ops-bar">');
        for (const op of entityOps) {
          const escOp = escapeHtml(op.name);
          const opLabel = escapeHtml(humanizeOperationLabel(op.name, rtl));
          lines.push(
            `                  <button type="button" class="op-btn" data-op="${escOp}">${opLabel}</button>`,
          );
        }
        lines.push('                </div>');
      }
      lines.push('              </div>');
      if (ui.layout_preset === 'card_grid') {
        lines.push(`              <div class="entity-cards" data-entity-cards="${escEnt}"></div>`);
      } else {
        lines.push(
          '              <div class="table-wrap">',
          `                <table class="entity-table" data-entity-table="${escEnt}">`,
          '                  <thead><tr>',
          `                    <th><button type="button" class="sort-col-btn" data-sort-entity="${escEnt}" data-sort-field="label"><span>${nameLabel}</span><span class="sort-ind" data-sort-ind="${escEnt}:label"></span></button></th>`,
          `                    <th><button type="button" class="sort-col-btn" data-sort-entity="${escEnt}" data-sort-field="is_active"><span>${activeLabel}</span><span class="sort-ind" data-sort-ind="${escEnt}:is_active"></span></button></th>`,
          `                    <th>${rtl ? 'إجراءات' : 'Actions'}</th>`,
          '                  </tr></thead>',
          '                  <tbody></tbody>',
          '                </table>',
          '              </div>',
        );
      }
      lines.push(
        `              <div class="empty-state" data-empty-for="${escEnt}">${rtl ? 'لا توجد سجلات' : 'No records'}</div>`,
        `              <div class="entity-summary-bar is-hidden" data-summary-for="${escEnt}"></div>`,
        '            </div>',
        '          </div>',
        '        </section>',
      );
      return;
    }

    const hasBool = entity.fields.some(
      (f) => unwrapBaseParsedType(parseFieldType(f.field_type)).kind === 'Bool',
    );
    const catField = entity.fields.find(
      (f) =>
        unwrapBaseParsedType(parseFieldType(f.field_type)).kind === 'String' &&
        (f.name === 'status' || f.name === 'category'),
    );

    lines.push(
      `        <section id="section-${escEnt}" class="app-card${hiddenCls}" data-entity-section="${escEnt}" data-panel="entity:${escEnt}">`,
      '          <div class="card-head">',
      '            <div class="card-head-title">',
      `              <h2>${entityLabel}</h2>`,
      `              <span class="item-count" data-count-for="${escEnt}">0</span>`,
      '            </div>',
      `            <button type="button" class="ghost-btn toggle-form-btn" data-toggle-form="${escEnt}">${rtl ? 'إخفاء' : 'Hide'}</button>`,
      '          </div>',
      '          <div class="entity-workspace">',
      `            <form class="entity-form" data-entity="${escEnt}" novalidate>`,
      `              <div class="form-title" data-form-title-for="${escEnt}">${rtl ? `إضافة ${singularLabel}` : `Add ${singularLabel}`}</div>`,
      '              <div class="form-grid">',
    );

    for (const field of entity.fields) {
      const rel = relations.find(
        (r) => r.source_entity === entity.name && r.source_field === field.name,
      );
      lines.push(...renderFieldInputHtml(entity.name, field, rel, rtl));
    }

    lines.push(
      '              </div>',
      '              <div class="form-actions">',
      `                <button type="submit" class="submit-btn" data-submit-for="${escEnt}">${rtl ? 'إضافة' : 'Add'}</button>`,
      `                <button type="button" class="ghost-btn cancel-edit-btn is-hidden" data-cancel-edit="${escEnt}">${rtl ? 'إلغاء' : 'Cancel'}</button>`,
      `                <button type="reset" class="ghost-btn">${rtl ? 'مسح' : 'Clear'}</button>`,
      '              </div>',
      `              <div class="form-feedback" data-error-for="${escEnt}" role="alert"></div>`,
      '            </form>',
      '            <div class="entity-list-panel">',
      '              <div class="list-toolbar">',
      '                <div class="search-filter-group">',
      '                  <div class="search-wrap">',
      `                    <input type="search" class="search-input" data-search-for="${escEnt}" placeholder="${rtl ? 'بحث' : 'Search'}" />`,
      '                  </div>',
    );
    if (hasBool) {
      lines.push(
        '                  <div class="filter-wrap">',
        `                    <select class="filter-select" data-filter-for="${escEnt}">`,
        `                      <option value="all">${rtl ? 'الكل' : 'All'}</option>`,
        `                      <option value="true">${rtl ? 'نشط' : 'Active'}</option>`,
        `                      <option value="false">${rtl ? 'غير نشط' : 'Inactive'}</option>`,
        '                    </select>',
        '                  </div>',
      );
    }
    if (catField) {
      const escCf = escapeHtml(catField.name);
      lines.push(
        '                  <div class="filter-wrap">',
        `                    <select class="category-filter-select" data-cat-filter="${escEnt}" data-cat-field="${escCf}">`,
        `                      <option value="all">${rtl ? 'الكل' : 'All'}</option>`,
        '                    </select>',
        '                  </div>',
      );
    }
    if (ui.layout_preset === 'card_grid') {
      lines.push(
        '                  <div class="filter-wrap">',
        `                    <select class="sort-select" data-sort-select="${escEnt}">`,
        `                      <option value="">${rtl ? 'ترتيب' : 'Sort'}</option>`,
        ...entity.fields.flatMap((field) => {
          const escF = escapeHtml(field.name);
          const fLabel = escapeHtml(humanizeFieldLabel(field.name, rtl));
          return [
            `                      <option value="${escF}:asc">${fLabel} ↑</option>`,
            `                      <option value="${escF}:desc">${fLabel} ↓</option>`,
          ];
        }),
        '                    </select>',
        '                  </div>',
      );
    }
    lines.push('                </div>');

    if (entityOps.length > 0) {
      lines.push('                <div class="ops-bar">');
      for (const op of entityOps) {
        const escOp = escapeHtml(op.name);
        const opLabel = escapeHtml(humanizeOperationLabel(op.name, rtl));
        lines.push(
          `                  <button type="button" class="op-btn" data-op="${escOp}">${opLabel}</button>`,
        );
      }
      lines.push('                </div>');
    }
    lines.push('              </div>');

    if (ui.layout_preset === 'card_grid') {
      lines.push(`              <div class="entity-cards" data-entity-cards="${escEnt}"></div>`);
    } else {
      lines.push(
        '              <div class="table-wrap">',
        `                <table class="entity-table" data-entity-table="${escEnt}">`,
        '                  <thead><tr>',
        ...entity.fields.map((f) => {
          const escF = escapeHtml(f.name);
          const fLabel = escapeHtml(humanizeFieldLabel(f.name, rtl));
          return `                    <th><button type="button" class="sort-col-btn" data-sort-entity="${escEnt}" data-sort-field="${escF}"><span>${fLabel}</span><span class="sort-ind" data-sort-ind="${escEnt}:${escF}"></span></button></th>`;
        }),
        `                    <th>${rtl ? 'إجراءات' : 'Actions'}</th>`,
        '                  </tr></thead>',
        '                  <tbody></tbody>',
        '                </table>',
        '              </div>',
      );
    }

    lines.push(
      `              <div class="empty-state" data-empty-for="${escEnt}">${rtl ? 'لا توجد سجلات' : 'No records'}</div>`,
      `              <div class="entity-summary-bar is-hidden" data-summary-for="${escEnt}"></div>`,
      '            </div>',
      '          </div>',
      '        </section>',
    );
  });

  const overviewHidden = allEntities.length === 0 ? '' : ' is-hidden';
  lines.push(
    `        <section id="section-overview" class="app-card${overviewHidden}" data-panel="overview">`,
    '          <div class="card-head">',
    `            <h2>${rtl ? 'نظرة عامة' : 'Overview'}</h2>`,
    '          </div>',
    '          <div id="overview-grid" class="overview-grid"></div>',
    '        </section>',
  );

  if (spec.operations.length > 0) {
    lines.push(
      '        <section id="section-operations" class="app-card is-hidden" data-panel="operations">',
      '          <div class="card-head">',
      `            <h2>${rtl ? 'العمليات' : 'Operations'}</h2>`,
      '          </div>',
      '          <div class="ops-runner-grid">',
    );
    for (const op of spec.operations) {
      const escOp = escapeHtml(op.name);
      const opLabel = escapeHtml(humanizeOperationLabel(op.name, rtl));
      const targetEntity = op.input_entity || allEntities[0]?.name || '';
      const escTarget = escapeHtml(targetEntity);
      lines.push(
        `            <div class="op-runner-card" data-op-card="${escOp}">`,
        `              <strong>${opLabel}</strong>`,
      );
      if (targetEntity) {
        const targetLabel = escapeHtml(humanizeEntityLabel(targetEntity, rtl));
        lines.push(
          `              <div class="field-group"><label>${targetLabel}</label><select class="op-select" data-op-record="${escOp}" data-op-entity="${escTarget}"></select></div>`,
        );
      }
      for (const param of op.params) {
        const escP = escapeHtml(param.name);
        const pLabel = escapeHtml(humanizeFieldLabel(param.name, rtl));
        const inputType = isNumericType(parseFieldType(param.param_type)) ? 'number' : 'text';
        lines.push(
          `              <div class="field-group"><label>${pLabel}</label><input type="${inputType}" data-op-param="${escOp}:${escP}" placeholder="${pLabel}" /></div>`,
        );
      }
      lines.push(
        `              <button type="button" class="submit-btn op-run-btn" data-op-run="${escOp}">${rtl ? 'تنفيذ' : 'Run'}</button>`,
        '            </div>',
      );
    }
    lines.push(
      '          </div>',
      '          <div id="op-result-box" class="op-result-box is-hidden" aria-live="polite"></div>',
      '        </section>',
    );
  }

  lines.push(
    '      </main>',
    '    </div>',
    `    <div id="app-toast" class="app-toast" aria-live="polite"><span id="app-toast-msg"></span><button type="button" id="app-toast-undo" class="toast-undo-btn is-hidden">${rtl ? 'تراجع' : 'Undo'}</button></div>`,
    '  </div>',
    '  <!-- [GENERATED-END: ui_layout_markup] -->',
    '  <!-- [USER-UI-START: custom_ui_markup] -->',
    '  <!-- Add offline custom HTML markup here. -->',
    '  <!-- [USER-UI-END: custom_ui_markup] -->',
    '</body>',
    '</html>',
    '',
  );
  return lines.join('\n');
}

export function renderProjectUiJs(
  spec: BlueprintSpec,
  ui: UiLayoutSpec,
  lang: StudioLang = 'en',
): string {
  const rtl = resolveUiRtl(spec, ui, lang);
  const escJs = (s: string) =>
    s
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .replace(/\n/g, '\\n')
      .replace(/\r/g, '\\r')
      .replace(/</g, '\\u003C')
      .replace(/>/g, '\\u003E');

  const lines = [
    '// [GENERATED-START: ui_offline_runtime]',
    '(function () {',
    "  'use strict';",
    `  const IS_RTL = ${rtl};`,
    `  const PROJECT_NAME = "${escJs(spec.project.name)}";`,
    `  const PRESET = "${escJs(ui.layout_preset || 'sidebar_dashboard')}";`,
    '  const ENTITIES = {',
  ];

  for (const entity of spec.entities) {
    lines.push(`    "${escJs(entity.name)}": [`);
    if (entity.kind === 'struct') {
      for (const field of entity.fields) {
        const parsed = parseFieldType(field.field_type);
        const base = unwrapBaseParsedType(parsed);
        const kind =
          base.kind === 'Bool'
            ? 'bool'
            : base.kind === 'U64'
              ? 'u64'
              : base.kind === 'I64'
                ? 'i64'
                : base.kind === 'F64'
                  ? 'f64'
                  : 'string';
        const label = humanizeFieldLabel(field.name, rtl);
        lines.push(
          `      { name: "${escJs(field.name)}", label: "${escJs(label)}", kind: "${kind}", required: ${field.required}, nonEmpty: ${field.constraints.non_empty}, isVec: ${parsed.kind === 'Vec'}, isOption: ${parsed.kind === 'Option'}, minLen: ${field.constraints.min_len ?? 'null'}, maxLen: ${field.constraints.max_len ?? 'null'}, rangeMin: ${field.constraints.range_min ?? 'null'}, rangeMax: ${field.constraints.range_max ?? 'null'} },`,
        );
      }
    } else {
      const valLabel = rtl ? 'القيمة' : 'Value';
      const actLabel = rtl ? 'نشط' : 'Active';
      lines.push(
        `      { name: "label", label: "${valLabel}", kind: "string", required: true, nonEmpty: true, isVec: false, isOption: false, minLen: 1, maxLen: 64, rangeMin: null, rangeMax: null },`,
        `      { name: "is_active", label: "${actLabel}", kind: "bool", required: false, nonEmpty: false, isVec: false, isOption: false, minLen: null, maxLen: null, rangeMin: null, rangeMax: null },`,
      );
    }
    lines.push('    ],');
  }

  lines.push('  };', '  const ENUM_SEEDS = {');
  for (const entity of spec.entities) {
    if (entity.kind !== 'enum') continue;
    const items = entity.variants.map((v) => `"${escJs(v)}"`).join(', ');
    lines.push(`    "${escJs(entity.name)}": [${items}],`);
  }

  lines.push('  };', '  const ENTITY_LABELS = {');
  for (const entity of spec.entities) {
    const plural = humanizeEntityLabel(entity.name, rtl);
    const singular =
      entity.kind === 'enum'
        ? rtl
          ? 'خيار'
          : 'Option'
        : humanizeEntitySingularLabel(entity.name, rtl);
    lines.push(
      `    "${escJs(entity.name)}": { plural: "${escJs(plural)}", singular: "${escJs(singular)}" },`,
    );
  }

  lines.push('  };', '  const OPERATIONS = {');
  for (const op of spec.operations) {
    const label = humanizeOperationLabel(op.name, rtl);
    lines.push(
      `    "${escJs(op.name)}": { inputEntity: "${escJs(op.input_entity ?? '')}", label: "${escJs(label)}" },`,
    );
  }

  lines.push('  };', '  const RELATIONS = [');
  for (const rel of spec.relations ?? []) {
    const sdf = rel.source_delta_field ? `"${escJs(rel.source_delta_field)}"` : 'null';
    const tvf = rel.target_value_field ? `"${escJs(rel.target_value_field)}"` : 'null';
    lines.push(
      `    { name: "${escJs(rel.name)}", sourceEntity: "${escJs(rel.source_entity)}", sourceField: "${escJs(rel.source_field)}", targetEntity: "${escJs(rel.target_entity)}", targetField: "${escJs(rel.target_field)}", onDelete: "${rel.on_delete}", effect: "${rel.effect}", sourceDeltaField: ${sdf}, targetValueField: ${tvf} },`,
    );
  }
  lines.push('  ];');

  const jsRuntime = `
  const STORAGE_KEY = 'drs_app_state_' + PROJECT_NAME;
  const ENTITY_NAMES = Object.keys(ENTITIES);
  const state = {
    records: {},
    queries: {},
    boolFilters: {},
    catFilters: {},
    sortBy: {},
    editingUid: {},
    lastUpdatedUid: {},
    nextUid: 1,
    activeNav: ENTITY_NAMES.length > 0 ? ('entity:' + ENTITY_NAMES[0]) : 'overview'
  };

  function safeReadStorage() {
    try {
      var raw = window.localStorage ? window.localStorage.getItem(STORAGE_KEY) : null;
      if (raw) return JSON.parse(raw);
    } catch (_err) {}
    if (window.__DRS_INITIAL_STATE__ && typeof window.__DRS_INITIAL_STATE__ === 'object') {
      return window.__DRS_INITIAL_STATE__;
    }
    return null;
  }

  function safeWriteStorage() {
    var payload = { records: state.records, nextUid: state.nextUid };
    try {
      if (window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      }
    } catch (_err) {}
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'drs-preview-save', key: STORAGE_KEY, payload: payload }, '*');
      }
    } catch (_err) {}
  }

  function clampNumber(val, f) {
    var v = val;
    if (f.kind === 'u64' && v < 0) v = 0;
    if (f.rangeMin !== null && v < f.rangeMin) v = f.rangeMin;
    if (f.rangeMax !== null && v > f.rangeMax) v = f.rangeMax;
    if (f.kind === 'u64' || f.kind === 'i64') v = Math.round(v);
    return v;
  }

  function fitString(val, f) {
    var s = String(val || '');
    while (f.minLen !== null && s.length < f.minLen) {
      s = s + '0';
    }
    if (f.maxLen !== null && s.length > f.maxLen) {
      s = s.slice(0, f.maxLen);
    }
    return s;
  }

  function parseVecItems(rawVal, f) {
    var list = Array.isArray(rawVal)
      ? rawVal.map(function (v) { return String(v === undefined || v === null ? '' : v).trim(); })
      : String(rawVal === undefined || rawVal === null ? '' : rawVal)
          .split(/[\\n,]+/)
          .map(function (s) { return s.trim(); });
    list = list.filter(function (s) { return s.length > 0; });
    if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
      var nums = [];
      for (var i = 0; i < list.length; i += 1) {
        var n = Number(list[i]);
        if (!Number.isFinite(n)) {
          return { error: (IS_RTL ? 'رقم غير صحيح: ' : 'Invalid number: ') + (f.label || f.name) };
        }
        if ((f.kind === 'u64' || f.kind === 'i64') && !Number.isInteger(n)) {
          return { error: (IS_RTL ? 'عدد صحيح فقط: ' : 'Integer only: ') + (f.label || f.name) };
        }
        if (f.kind === 'u64' && n < 0) {
          return { error: (IS_RTL ? 'قيمة غير سالبة: ' : 'Non-negative: ') + (f.label || f.name) };
        }
        nums.push(n);
      }
      return { items: nums };
    }
    if (f.kind === 'bool') {
      return {
        items: list.map(function (s) {
          var l = s.toLowerCase();
          return l === 'true' || l === '1' || l === 'yes' || s === 'نعم';
        })
      };
    }
    return { items: list };
  }

  function pickSeedSamples(entityName) {
    if (Object.prototype.hasOwnProperty.call(ENUM_SEEDS, entityName)) {
      return ENUM_SEEDS[entityName].map(function (v) {
        return { label: v, is_active: true };
      });
    }
    var lower = entityName.toLowerCase();
    if (IS_RTL) {
      if (lower.indexOf('product') !== -1) {
        return [
          { name: 'لوحة مفاتيح ميكانيكية', price: 245, quantity: 18, category: 'إلكترونيات', status: 'متوفر', is_active: true, sku: 'PRD-101' },
          { name: 'شاشة عمل 27 بوصة', price: 1190, quantity: 7, category: 'شاشات', status: 'متوفر', is_active: true, sku: 'PRD-102' },
          { name: 'فأرة لاسلكية مريحة', price: 135, quantity: 32, category: 'ملحقات', status: 'متوفر', is_active: true, sku: 'PRD-103' },
          { name: 'سماعة عزل ضوضاء', price: 420, quantity: 2, category: 'صوتيات', status: 'محدود', is_active: false, sku: 'PRD-104' }
        ];
      }
      if (lower.indexOf('customer') !== -1 || lower.indexOf('client') !== -1) {
        return [
          { name: 'خالد المنصور', phone: '0504812930', email: 'khaled@example.local', address: 'الرياض', is_active: true },
          { name: 'سارة العتيبي', phone: '0559184721', email: 'sara@example.local', address: 'جدة', is_active: true },
          { name: 'عبدالله القحطاني', phone: '0543309812', email: 'abdullah@example.local', address: 'الدمام', is_active: true },
          { name: 'نورة الدوسري', phone: '0567741205', email: 'noura@example.local', address: 'الخبر', is_active: false }
        ];
      }
      if (lower.indexOf('order') !== -1 || lower.indexOf('invoice') !== -1) {
        return [
          { name: 'لوحة مفاتيح ميكانيكية', title: 'طلب مكتبي', quantity: 2, price: 245, total: 490, amount: 490, status: 'مكتمل', is_active: true },
          { name: 'شاشة عمل 27 بوصة', title: 'طلب قسم التصميم', quantity: 1, price: 1190, total: 1190, amount: 1190, status: 'قيد التنفيذ', is_active: true },
          { name: 'فأرة لاسلكية مريحة', title: 'طلب ملحقات', quantity: 4, price: 135, total: 540, amount: 540, status: 'مكتمل', is_active: true }
        ];
      }
      if (lower.indexOf('task') !== -1) {
        return [
          { title: 'جرد المستودع', name: 'جرد المستودع', completed: true, is_active: true, notes: 'تمت المطابقة', tags: 'جرد' },
          { title: 'تحديث الأسعار', name: 'تحديث الأسعار', completed: false, is_active: true, notes: 'قيد المراجعة', tags: 'مبيعات' },
          { title: 'التقرير المالي', name: 'التقرير المالي', completed: true, is_active: true, notes: 'معتمد', tags: 'مالية' },
          { title: 'شحنات العملاء', name: 'شحنات العملاء', completed: false, is_active: false, notes: 'مجدول', tags: 'شحن' }
        ];
      }
      if (lower.indexOf('ledger') !== -1 || lower.indexOf('entry') !== -1) {
        return [
          { entry_id: 'REF-1001', name: 'أجهزة مكتبية', amount_cents: 45000, tags: 'مشتريات', is_active: true },
          { entry_id: 'REF-1002', name: 'مبيعات التجزئة', amount_cents: 82500, tags: 'إيرادات', is_active: true },
          { entry_id: 'REF-1003', name: 'صيانة أجهزة', amount_cents: 19000, tags: 'تشغيل', is_active: true }
        ];
      }
      if (lower.indexOf('employee') !== -1) {
        return [
          { name: 'أحمد السالم', phone: '0501122334', email: 'ahmed@example.local', status: 'نشط', is_active: true },
          { name: 'ريم الحربي', phone: '0552233445', email: 'reem@example.local', status: 'نشط', is_active: true },
          { name: 'فيصل الشمري', phone: '0543344556', email: 'faisal@example.local', status: 'إجازة', is_active: false }
        ];
      }
      if (lower.indexOf('book') !== -1) {
        return [
          { title: 'هندسة البرمجيات', name: 'د. طارق منصور', price: 95, quantity: 12, is_active: true },
          { title: 'تصميم الأنظمة', name: 'م. هدى الشريف', price: 120, quantity: 8, is_active: true },
          { title: 'مدخل الخوارزميات', name: 'د. مازن العلي', price: 140, quantity: 5, is_active: true }
        ];
      }
      return [
        { name: 'سجل رئيسي', title: 'بيان أول', entry_id: 'REC-101', price: 350, amount: 350, quantity: 12, weight: 2.5, speed: 15, is_active: true, completed: true, status: 'نشط' },
        { name: 'سجل ثاني', title: 'بيان ثاني', entry_id: 'REC-102', price: 620, amount: 620, quantity: 6, weight: 4.0, speed: 22, is_active: true, completed: false, status: 'نشط' },
        { name: 'سجل ثالث', title: 'بيان ثالث', entry_id: 'REC-103', price: 180, amount: 180, quantity: 20, weight: 1.8, speed: 9, is_active: false, completed: true, status: 'مؤرشف' }
      ];
    }

    if (lower.indexOf('product') !== -1) {
      return [
        { name: 'Mechanical Keyboard', price: 129, quantity: 18, category: 'Peripherals', status: 'In Stock', is_active: true, sku: 'PRD-101' },
        { name: '27-inch Monitor', price: 449, quantity: 7, category: 'Displays', status: 'In Stock', is_active: true, sku: 'PRD-102' },
        { name: 'Wireless Mouse', price: 65, quantity: 32, category: 'Accessories', status: 'In Stock', is_active: true, sku: 'PRD-103' },
        { name: 'Studio Headset', price: 199, quantity: 2, category: 'Audio', status: 'Low Stock', is_active: false, sku: 'PRD-104' }
      ];
    }
    if (lower.indexOf('task') !== -1) {
      return [
        { title: 'Audit inventory', name: 'Audit inventory', completed: true, is_active: true, notes: 'Verified', tags: 'ops' },
        { title: 'Update price sheet', name: 'Update price sheet', completed: false, is_active: true, notes: 'Pending', tags: 'sales' },
        { title: 'Quarterly report', name: 'Quarterly report', completed: true, is_active: true, notes: 'Ready', tags: 'finance' }
      ];
    }
    return [
      { name: 'Record Alpha', title: 'Entry Alpha', entry_id: 'REC-101', price: 240, amount: 240, amount_cents: 24000, quantity: 12, phone: '555-0141', email: 'ops@example.local', is_active: true, completed: true, tags: 'core' },
      { name: 'Record Beta', title: 'Entry Beta', entry_id: 'REC-102', price: 510, amount: 510, amount_cents: 51000, quantity: 6, phone: '555-0182', email: 'audit@example.local', is_active: true, completed: false, tags: 'audit' },
      { name: 'Record Gamma', title: 'Entry Gamma', entry_id: 'REC-103', price: 120, amount: 120, amount_cents: 12000, quantity: 20, phone: '555-0199', email: 'archive@example.local', is_active: false, completed: true, tags: 'archive' }
    ];
  }

  function defaultFieldValue(f, idx) {
    var key = f.name;
    if (f.isVec) {
      var seedItem;
      if (f.kind === 'bool') seedItem = idx < 2;
      else if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') seedItem = clampNumber((idx + 1) * 10, f);
      else seedItem = fitString((f.label || (IS_RTL ? 'عنصر' : 'Tag')) + ' ' + String(idx + 1), f);
      var targetLen = f.minLen !== null && f.minLen > 1 ? f.minLen : 1;
      var arr = [];
      for (var k = 0; k < targetLen; k += 1) arr.push(seedItem);
      return arr;
    }
    if (f.kind === 'bool') return idx < 2;
    if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
      if (key === 'id') return clampNumber(idx + 1, f);
      if (key.indexOf('price') !== -1 || key.indexOf('amount') !== -1 || key.indexOf('total') !== -1) {
        return clampNumber((idx + 1) * 150, f);
      }
      if (key.indexOf('qty') !== -1 || key.indexOf('quantity') !== -1 || key.indexOf('stock') !== -1 || key.indexOf('count') !== -1) {
        return clampNumber((idx + 1) * 5, f);
      }
      return clampNumber((idx + 1) * 10, f);
    }
    if (key.indexOf('phone') !== -1) return fitString('050123456' + String(idx + 1), f);
    if (key.indexOf('email') !== -1) return fitString('user' + String(idx + 1) + '@example.local', f);
    if (key.indexOf('id') !== -1 || key.indexOf('code') !== -1 || key.indexOf('sku') !== -1) {
      return fitString('REF-' + String(101 + idx), f);
    }
    return fitString((f.label || (IS_RTL ? 'بيان' : 'Item')) + ' ' + String(idx + 1), f);
  }

  function buildSeedRecords(entityName) {
    var fields = ENTITIES[entityName] || [];
    var samples = pickSeedSamples(entityName);
    return samples.map(function (sample, idx) {
      var rec = { _uid: state.nextUid++ };
      fields.forEach(function (f) {
        var key = f.name;
        if (Object.prototype.hasOwnProperty.call(sample, key)) {
          if (f.isVec) {
            var vecRes = parseVecItems(sample[key], f);
            rec[key] = vecRes.items || [];
          } else if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
            rec[key] = clampNumber(Number(sample[key]), f);
          } else if (f.kind === 'bool') {
            rec[key] = Boolean(sample[key]);
          } else {
            rec[key] = fitString(sample[key], f);
          }
          return;
        }
        rec[key] = defaultFieldValue(f, idx);
      });
      return rec;
    });
  }

  function reconcileSeedRelations() {
    if (RELATIONS.length === 0) return;
    RELATIONS.forEach(function (rel) {
      var targetRows = state.records[rel.targetEntity] || [];
      var sourceRows = state.records[rel.sourceEntity] || [];
      if (targetRows.length === 0 || sourceRows.length === 0) return;
      sourceRows.forEach(function (row, idx) {
        var cur = row[rel.sourceField];
        var curKey = cur === undefined || cur === null ? '' : String(cur).trim();
        var exists = curKey !== '' && targetRows.some(function (t) {
          return String(t[rel.targetField] === undefined || t[rel.targetField] === null ? '' : t[rel.targetField]).trim() === curKey;
        });
        if (!exists) {
          var chosen = targetRows[idx % targetRows.length];
          row[rel.sourceField] = chosen[rel.targetField];
        }
      });
    });

    ENTITY_NAMES.forEach(function (entityName) {
      var outRels = RELATIONS.filter(function (r) { return r.sourceEntity === entityName; });
      if (outRels.length === 0) return;
      var srcFields = ENTITIES[entityName] || [];
      var rows = state.records[entityName] || [];
      rows.forEach(function (row) {
        outRels.forEach(function (rel) {
          if (rel.effect === 'decrement_target' && rel.sourceDeltaField && rel.targetValueField) {
            var targetRows = state.records[rel.targetEntity] || [];
            var srcDeltaDef = srcFields.find(function (f) { return f.name === rel.sourceDeltaField; });
            var tgtValDef = (ENTITIES[rel.targetEntity] || []).find(function (f) { return f.name === rel.targetValueField; });
            var minNeed = srcDeltaDef && srcDeltaDef.rangeMin !== null ? Math.max(0, srcDeltaDef.rangeMin) : 0;
            var curDelta = Number(row[rel.sourceDeltaField] || 0);
            if (!Number.isFinite(curDelta) || curDelta < 0) curDelta = 0;

            var tgtRow = findTargetRowByKey(rel.targetEntity, rel.targetField, row[rel.sourceField]);
            var avail = tgtRow ? Number(tgtRow[rel.targetValueField] || 0) : 0;
            if (!tgtRow || avail < curDelta) {
              var alt = targetRows.find(function (t) { return Number(t[rel.targetValueField] || 0) >= curDelta; });
              if (alt) {
                row[rel.sourceField] = alt[rel.targetField];
              } else if (tgtRow && avail >= minNeed) {
                row[rel.sourceDeltaField] = srcDeltaDef ? clampNumber(avail, srcDeltaDef) : avail;
              } else if (tgtRow && minNeed > 0) {
                var bumped = Math.max(avail, Math.max(curDelta, minNeed));
                tgtRow[rel.targetValueField] = tgtValDef ? clampNumber(bumped, tgtValDef) : bumped;
              }
            }
          }
        });
        applyRelationSideEffects(entityName, row, true, null);
      });
    });
  }

  function resetAllSeedData(notify) {
    state.nextUid = 1;
    ENTITY_NAMES.forEach(function (name) {
      state.records[name] = buildSeedRecords(name);
      state.queries[name] = '';
      state.boolFilters[name] = 'all';
      state.catFilters[name] = 'all';
      state.sortBy[name] = null;
      state.editingUid[name] = null;
    });
    reconcileSeedRelations();
    safeWriteStorage();
    renderAll();
    if (notify) {
      showToast(IS_RTL ? 'تمت إعادة الضبط' : 'Data reset');
    }
  }

  function initState() {
    var saved = safeReadStorage();
    var loadedAny = false;
    if (saved && saved.records && typeof saved.records === 'object') {
      var maxUid = Number(saved.nextUid) || 1;
      ENTITY_NAMES.forEach(function (name) {
        var fields = ENTITIES[name] || [];
        if (Array.isArray(saved.records[name])) {
          loadedAny = true;
          state.records[name] = saved.records[name].map(function (r, idx) {
            var copy = Object.assign({}, r);
            if (!copy._uid) copy._uid = maxUid++;
            else if (Number(copy._uid) >= maxUid) maxUid = Number(copy._uid) + 1;
            fields.forEach(function (f) {
              if (!Object.prototype.hasOwnProperty.call(copy, f.name)) {
                copy[f.name] = defaultFieldValue(f, idx);
              } else if (f.isVec && !Array.isArray(copy[f.name])) {
                copy[f.name] = parseVecItems(copy[f.name], f).items || [];
              }
            });
            return copy;
          });
        } else {
          state.records[name] = buildSeedRecords(name);
        }
        state.queries[name] = '';
        state.boolFilters[name] = 'all';
        state.catFilters[name] = 'all';
        state.sortBy[name] = null;
        state.editingUid[name] = null;
      });
      state.nextUid = Math.max(state.nextUid, maxUid);
    }
    if (!loadedAny) {
      resetAllSeedData(false);
    }
  }

  var toastTimer = null;
  var undoHandler = null;
  function showToast(msg, onUndo) {
    var toastEl = document.getElementById('app-toast');
    var msgEl = document.getElementById('app-toast-msg');
    var undoBtn = document.getElementById('app-toast-undo');
    if (!toastEl || !msgEl) return;
    msgEl.textContent = msg;
    undoHandler = typeof onUndo === 'function' ? onUndo : null;
    if (undoBtn) {
      if (undoHandler) undoBtn.classList.remove('is-hidden');
      else undoBtn.classList.add('is-hidden');
    }
    toastEl.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
      undoHandler = null;
    }, onUndo ? 4800 : 2400);
  }

  var undoBtnEl = document.getElementById('app-toast-undo');
  if (undoBtnEl) {
    undoBtnEl.addEventListener('click', function () {
      if (undoHandler) {
        var fn = undoHandler;
        undoHandler = null;
        fn();
        var toastEl = document.getElementById('app-toast');
        if (toastEl) toastEl.classList.remove('is-visible');
      }
    });
  }

  function formatNumber(n) {
    if (!Number.isFinite(n)) return '0';
    if (Number.isInteger(n)) return n.toLocaleString('en-US');
    return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function formatCellValue(field, value) {
    if (field.isVec && Array.isArray(value)) {
      return value.join(', ');
    }
    if (field.kind === 'bool') {
      if (IS_RTL) return value ? 'نعم' : 'لا';
      return value ? 'Yes' : 'No';
    }
    return String(value === undefined || value === null ? '' : value);
  }

  function computeEntityMetrics(entityName, rows) {
    var fields = ENTITIES[entityName] || [];
    var priceField = fields.find(function (f) { return f.name === 'price' || f.name === 'amount' || f.name === 'total' || f.name === 'amount_cents'; });
    var qtyField = fields.find(function (f) { return f.name === 'quantity' || f.name === 'stock' || f.name === 'count'; });
    var boolField = fields.find(function (f) { return f.kind === 'bool'; });

    var totalValue = 0;
    var totalQty = 0;
    var activeCount = 0;
    var lowStock = 0;

    rows.forEach(function (row) {
      var p = priceField ? Number(row[priceField.name] || 0) : 0;
      var q = qtyField ? Number(row[qtyField.name] || 0) : 1;
      if (priceField) {
        totalValue += qtyField && priceField.name === 'price' ? (p * q) : p;
      }
      if (qtyField) {
        totalQty += q;
        if (q <= 3) lowStock += 1;
      }
      if (boolField && row[boolField.name]) activeCount += 1;
    });

    return {
      count: rows.length,
      hasValue: Boolean(priceField),
      totalValue: totalValue,
      hasQty: Boolean(qtyField),
      totalQty: totalQty,
      lowStock: lowStock,
      hasBool: Boolean(boolField),
      activeCount: activeCount
    };
  }

  function renderKpiStrip() {
    var strip = document.getElementById('kpi-strip');
    if (!strip) return;
    strip.textContent = '';

    var totalRecords = 0;
    var grandValue = 0;
    var hasAnyValue = false;
    var totalActive = 0;
    var totalWithBool = 0;
    var totalLowStock = 0;
    var hasAnyQty = false;

    ENTITY_NAMES.forEach(function (name) {
      var rows = state.records[name] || [];
      totalRecords += rows.length;
      var m = computeEntityMetrics(name, rows);
      if (m.hasValue) {
        hasAnyValue = true;
        grandValue += m.totalValue;
      }
      if (m.hasQty) {
        hasAnyQty = true;
        totalLowStock += m.lowStock;
      }
      if (m.hasBool) {
        totalActive += m.activeCount;
        totalWithBool += m.count;
      }
    });

    var cards = [
      { label: IS_RTL ? 'إجمالي السجلات' : 'Total Records', value: formatNumber(totalRecords) }
    ];
    if (hasAnyValue) {
      cards.push({ label: IS_RTL ? 'القيمة الإجمالية' : 'Total Value', value: formatNumber(grandValue) });
    }
    if (totalWithBool > 0) {
      cards.push({
        label: IS_RTL ? 'العناصر النشطة' : 'Active Items',
        value: formatNumber(totalActive) + ' / ' + formatNumber(totalWithBool)
      });
    }
    if (hasAnyQty) {
      cards.push({ label: IS_RTL ? 'نقص المخزون' : 'Low Stock', value: formatNumber(totalLowStock) });
    } else {
      cards.push({ label: IS_RTL ? 'الأقسام' : 'Sections', value: formatNumber(ENTITY_NAMES.length) });
    }

    cards.forEach(function (c) {
      var card = document.createElement('div');
      card.className = 'kpi-card';
      var lbl = document.createElement('span');
      lbl.className = 'kpi-label';
      lbl.textContent = c.label;
      var val = document.createElement('strong');
      val.className = 'kpi-value';
      val.textContent = c.value;
      card.appendChild(lbl);
      card.appendChild(val);
      strip.appendChild(card);
    });
  }

  function renderOverviewPanel() {
    var grid = document.getElementById('overview-grid');
    if (!grid) return;
    grid.textContent = '';

    ENTITY_NAMES.forEach(function (name) {
      var rows = state.records[name] || [];
      var m = computeEntityMetrics(name, rows);
      var card = document.createElement('div');
      card.className = 'overview-entity-card';

      var title = document.createElement('strong');
      title.textContent = (ENTITY_LABELS[name] && ENTITY_LABELS[name].plural) || name;
      card.appendChild(title);

      var line1 = document.createElement('div');
      line1.className = 'entity-card-row';
      var l1a = document.createElement('span');
      l1a.className = 'entity-card-label';
      l1a.textContent = IS_RTL ? 'العدد' : 'Count';
      var l1b = document.createElement('strong');
      l1b.textContent = formatNumber(m.count);
      line1.appendChild(l1a);
      line1.appendChild(l1b);
      card.appendChild(line1);

      if (m.hasValue) {
        var line2 = document.createElement('div');
        line2.className = 'entity-card-row';
        var l2a = document.createElement('span');
        l2a.className = 'entity-card-label';
        l2a.textContent = IS_RTL ? 'المجموع' : 'Total';
        var l2b = document.createElement('strong');
        l2b.textContent = formatNumber(m.totalValue);
        line2.appendChild(l2a);
        line2.appendChild(l2b);
        card.appendChild(line2);
      }

      if (m.hasBool) {
        var line3 = document.createElement('div');
        line3.className = 'entity-card-row';
        var l3a = document.createElement('span');
        l3a.className = 'entity-card-label';
        l3a.textContent = IS_RTL ? 'نشط' : 'Active';
        var l3b = document.createElement('strong');
        l3b.textContent = formatNumber(m.activeCount);
        line3.appendChild(l3a);
        line3.appendChild(l3b);
        card.appendChild(line3);
      }

      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ghost-btn';
      openBtn.textContent = IS_RTL ? 'فتح' : 'Open';
      openBtn.addEventListener('click', function () {
        setActiveNav('entity:' + name);
      });
      card.appendChild(openBtn);
      grid.appendChild(card);
    });
  }

  function populateOperationSelects() {
    document.querySelectorAll('select[data-op-record]').forEach(function (sel) {
      var entityName = sel.getAttribute('data-op-entity') || '';
      var rows = state.records[entityName] || [];
      var fields = ENTITIES[entityName] || [];
      var displayField = fields.find(function (f) { return f.kind === 'string'; }) || fields[0];
      var prevVal = sel.value;
      sel.textContent = '';

      if (rows.length === 0) {
        var emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = IS_RTL ? 'لا توجد سجلات' : 'No records';
        sel.appendChild(emptyOpt);
        return;
      }

      rows.forEach(function (row, idx) {
        var opt = document.createElement('option');
        opt.value = String(row._uid);
        var label = displayField ? String(row[displayField.name] || '') : '';
        opt.textContent = label || ('#' + String(idx + 1));
        sel.appendChild(opt);
      });
      if (prevVal) sel.value = prevVal;
    });
  }

  function syncRelationSelects() {
    document.querySelectorAll('select.relation-select').forEach(function (sel) {
      var srcEntity = sel.getAttribute('data-relation-source') || '';
      var srcField = sel.getAttribute('data-relation-field') || '';
      var targetEntity = sel.getAttribute('data-relation-target') || '';
      var targetField = sel.getAttribute('data-relation-target-field') || '';
      var rel = RELATIONS.find(function (r) {
        return r.sourceEntity === srcEntity && r.sourceField === srcField;
      });
      var rows = state.records[targetEntity] || [];
      var fields = ENTITIES[targetEntity] || [];
      var displayField = fields.find(function (f) {
        return f.kind === 'string' && f.name !== targetField;
      }) || fields.find(function (f) { return f.kind === 'string'; }) || fields[0];
      var prevVal = sel.value;
      sel.textContent = '';

      var placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = IS_RTL ? '-- اختر --' : '-- Select --';
      sel.appendChild(placeholder);

      rows.forEach(function (row, idx) {
        var optVal = row[targetField] === undefined || row[targetField] === null ? '' : String(row[targetField]);
        if (!optVal) return;
        var opt = document.createElement('option');
        opt.value = optVal;
        var labelText = displayField ? String(row[displayField.name] || '').trim() : '';
        if (!labelText || labelText === optVal) {
          labelText = optVal;
        } else {
          labelText = labelText + ' (' + optVal + ')';
        }
        if (rel && rel.targetValueField && Object.prototype.hasOwnProperty.call(row, rel.targetValueField)) {
          labelText = labelText + ' [' + formatNumber(Number(row[rel.targetValueField] || 0)) + ']';
        }
        opt.textContent = labelText || ('#' + String(idx + 1));
        sel.appendChild(opt);
      });

      if (prevVal && Array.from(sel.options).some(function (o) { return o.value === prevVal; })) {
        sel.value = prevVal;
      } else {
        sel.value = '';
      }
    });
  }

  function startEditRecord(entityName, uid) {
    var rows = state.records[entityName] || [];
    var row = rows.find(function (r) { return r._uid === uid; });
    var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
    if (!row || !form) return;

    syncRelationSelects();
    state.editingUid[entityName] = uid;
    form.classList.remove('is-collapsed');
    form.classList.add('is-editing');

    var toggleBtn = document.querySelector('.toggle-form-btn[data-toggle-form="' + entityName + '"]');
    if (toggleBtn) toggleBtn.textContent = IS_RTL ? 'إخفاء' : 'Hide';

    var fields = ENTITIES[entityName] || [];
    fields.forEach(function (f) {
      var input = form.elements.namedItem(f.name);
      if (!input) return;
      if (f.kind === 'bool' && !f.isVec) {
        input.checked = Boolean(row[f.name]);
      } else {
        var rawVal = row[f.name];
        var strVal = Array.isArray(rawVal)
          ? rawVal.join(', ')
          : (rawVal === undefined || rawVal === null ? '' : String(rawVal));
        if (input.tagName === 'SELECT' && strVal && !Array.from(input.options).some(function (o) { return o.value === strVal; })) {
          var fallbackOpt = document.createElement('option');
          fallbackOpt.value = strVal;
          fallbackOpt.textContent = strVal;
          input.appendChild(fallbackOpt);
        }
        input.value = strVal;
      }
    });

    var singular = (ENTITY_LABELS[entityName] && ENTITY_LABELS[entityName].singular) || entityName;
    var titleEl = document.querySelector('[data-form-title-for="' + entityName + '"]');
    if (titleEl) titleEl.textContent = (IS_RTL ? 'تعديل ' : 'Edit ') + singular;

    var submitBtn = document.querySelector('[data-submit-for="' + entityName + '"]');
    if (submitBtn) submitBtn.textContent = IS_RTL ? 'حفظ التعديل' : 'Update';

    var cancelBtn = document.querySelector('[data-cancel-edit="' + entityName + '"]');
    if (cancelBtn) cancelBtn.classList.remove('is-hidden');

    var fbEl = form.querySelector('.form-feedback');
    if (fbEl) {
      fbEl.className = 'form-feedback';
      fbEl.textContent = '';
    }
    setActiveNav('entity:' + entityName);
    var firstInput = form.querySelector('input, select');
    if (firstInput) firstInput.focus();
  }

  function cancelEditRecord(entityName) {
    var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
    state.editingUid[entityName] = null;
    if (!form) return;
    form.classList.remove('is-editing');
    form.reset();

    var singular = (ENTITY_LABELS[entityName] && ENTITY_LABELS[entityName].singular) || entityName;
    var titleEl = document.querySelector('[data-form-title-for="' + entityName + '"]');
    if (titleEl) titleEl.textContent = (IS_RTL ? 'إضافة ' : 'Add ') + singular;

    var submitBtn = document.querySelector('[data-submit-for="' + entityName + '"]');
    if (submitBtn) submitBtn.textContent = IS_RTL ? 'إضافة' : 'Add';

    var cancelBtn = document.querySelector('[data-cancel-edit="' + entityName + '"]');
    if (cancelBtn) cancelBtn.classList.add('is-hidden');
  }

  function findTargetRowByKey(targetEntity, targetField, keyVal) {
    var needle = keyVal === undefined || keyVal === null ? '' : String(keyVal).trim();
    if (!needle) return null;
    var rows = state.records[targetEntity] || [];
    return rows.find(function (t) {
      var tv = t[targetField] === undefined || t[targetField] === null ? '' : String(t[targetField]).trim();
      return tv === needle;
    }) || null;
  }

  function deleteRecordWithUndo(entityName, uid) {
    var rows = state.records[entityName] || [];
    var idx = rows.findIndex(function (r) { return r._uid === uid; });
    if (idx === -1) return;
    var candidate = rows[idx];

    function nodeKey(e, u) {
      return e + ':' + String(u);
    }

    // Phase 1a: Multi-level BFS across cascade incoming edges with visited cycle guard
    var visited = {};
    var deleteQueue = [{ entity: entityName, uid: uid, row: candidate }];
    visited[nodeKey(entityName, uid)] = true;
    var qCursor = 0;

    while (qCursor < deleteQueue.length) {
      var curNode = deleteQueue[qCursor];
      qCursor += 1;
      var incCascade = RELATIONS.filter(function (r) {
        return r.targetEntity === curNode.entity && r.onDelete === 'cascade';
      });
      incCascade.forEach(function (rel) {
        var targetKey = curNode.row[rel.targetField] === undefined || curNode.row[rel.targetField] === null
          ? ''
          : String(curNode.row[rel.targetField]).trim();
        if (!targetKey) return;
        (state.records[rel.sourceEntity] || []).forEach(function (c) {
          var cv = c[rel.sourceField] === undefined || c[rel.sourceField] === null ? '' : String(c[rel.sourceField]).trim();
          if (cv === targetKey && !visited[nodeKey(rel.sourceEntity, c._uid)]) {
            visited[nodeKey(rel.sourceEntity, c._uid)] = true;
            deleteQueue.push({ entity: rel.sourceEntity, uid: c._uid, row: c });
          }
        });
      });
    }

    // Phase 1b: Restrict guard across ALL nodes in deleteQueue (ignoring rows already queued for cascade deletion)
    for (var qi = 0; qi < deleteQueue.length; qi += 1) {
      var checkNode = deleteQueue[qi];
      var incRestrict = RELATIONS.filter(function (r) {
        return r.targetEntity === checkNode.entity && r.onDelete === 'restrict';
      });
      for (var ri = 0; ri < incRestrict.length; ri += 1) {
        var rRel = incRestrict[ri];
        var tKey = checkNode.row[rRel.targetField] === undefined || checkNode.row[rRel.targetField] === null
          ? ''
          : String(checkNode.row[rRel.targetField]).trim();
        if (!tKey) continue;
        var blockingCount = (state.records[rRel.sourceEntity] || []).filter(function (c) {
          if (visited[nodeKey(rRel.sourceEntity, c._uid)]) return false;
          var cv = c[rRel.sourceField] === undefined || c[rRel.sourceField] === null ? '' : String(c[rRel.sourceField]).trim();
          return cv === tKey;
        }).length;
        if (blockingCount > 0) {
          showToast(
            (IS_RTL ? 'لا يمكن الحذف لوجود سجلات مرتبطة (' : 'Cannot delete: referenced by ')
            + String(blockingCount)
            + (IS_RTL ? ')' : ' record(s)')
          );
          return;
        }
      }
    }

    // Phase 1c: Aggregate numeric reversals on third-party surviving targets and validate bounds BEFORE mutation
    var targetAggMap = {};
    var targetAggList = [];
    deleteQueue.forEach(function (delNode) {
      var outRels = RELATIONS.filter(function (r) { return r.sourceEntity === delNode.entity; });
      outRels.forEach(function (rel) {
        if ((rel.effect !== 'decrement_target' && rel.effect !== 'increment_target') || !rel.sourceDeltaField || !rel.targetValueField) return;
        var tgtRow = findTargetRowByKey(rel.targetEntity, rel.targetField, delNode.row[rel.sourceField]);
        if (!tgtRow || visited[nodeKey(rel.targetEntity, tgtRow._uid)]) return;
        var delta = Number(delNode.row[rel.sourceDeltaField] || 0);
        if (!Number.isFinite(delta) || delta === 0) return;
        var aggKey = nodeKey(rel.targetEntity, tgtRow._uid) + ':' + rel.targetValueField;
        var adj = rel.effect === 'decrement_target' ? delta : -delta;
        if (!targetAggMap[aggKey]) {
          targetAggMap[aggKey] = {
            targetEntity: rel.targetEntity,
            row: tgtRow,
            field: rel.targetValueField,
            netAdj: 0,
            hasDecrementReversal: false
          };
          targetAggList.push(targetAggMap[aggKey]);
        }
        targetAggMap[aggKey].netAdj += adj;
        if (rel.effect === 'decrement_target') targetAggMap[aggKey].hasDecrementReversal = true;
      });
    });

    for (var ai = 0; ai < targetAggList.length; ai += 1) {
      var agg = targetAggList[ai];
      var curVal = Number(agg.row[agg.field] || 0);
      var nextVal = curVal + agg.netAdj;
      var tgtFieldDef = (ENTITIES[agg.targetEntity] || []).find(function (f) { return f.name === agg.field; });
      if (tgtFieldDef && tgtFieldDef.kind === 'u64' && nextVal < 0) {
        showToast(IS_RTL ? 'تعذر الحذف: رصيد الكيان المرتبط سيصبح سالباً' : 'Cannot delete: linked balance would become negative');
        return;
      }
      if (tgtFieldDef && tgtFieldDef.rangeMin !== null && nextVal < tgtFieldDef.rangeMin) {
        showToast(IS_RTL ? 'تعذر الحذف: رصيد الكيان المرتبط أقل من الحد الأدنى' : 'Cannot delete: linked balance below minimum');
        return;
      }
      if (tgtFieldDef && tgtFieldDef.rangeMax !== null && nextVal > tgtFieldDef.rangeMax) {
        showToast(IS_RTL ? 'تعذر الحذف: رصيد الكيان المرتبط يتجاوز الحد الأقصى' : 'Cannot delete: linked balance exceeds maximum');
        return;
      }
      agg.nextVal = tgtFieldDef ? clampNumber(nextVal, tgtFieldDef) : nextVal;
    }

    // Phase 2: Commit nullify, target delta reversals, and queued record removals with full Undo support
    var nullified = [];
    var seenNullify = {};
    deleteQueue.forEach(function (delNode) {
      var incNullify = RELATIONS.filter(function (r) {
        return r.targetEntity === delNode.entity && r.onDelete === 'nullify';
      });
      incNullify.forEach(function (rel) {
        var targetKey = delNode.row[rel.targetField] === undefined || delNode.row[rel.targetField] === null
          ? ''
          : String(delNode.row[rel.targetField]).trim();
        if (!targetKey) return;
        var childRows = state.records[rel.sourceEntity] || [];
        var srcFieldDef = (ENTITIES[rel.sourceEntity] || []).find(function (f) { return f.name === rel.sourceField; });
        var emptyVal = (srcFieldDef && (srcFieldDef.kind === 'u64' || srcFieldDef.kind === 'i64' || srcFieldDef.kind === 'f64') && !srcFieldDef.isOption) ? 0 : '';
        childRows.forEach(function (c) {
          if (visited[nodeKey(rel.sourceEntity, c._uid)]) return;
          var cv = c[rel.sourceField] === undefined || c[rel.sourceField] === null ? '' : String(c[rel.sourceField]).trim();
          var nKey = nodeKey(rel.sourceEntity, c._uid) + ':' + rel.sourceField;
          if (cv === targetKey && !seenNullify[nKey]) {
            seenNullify[nKey] = true;
            nullified.push({ row: c, field: rel.sourceField, prevVal: c[rel.sourceField] });
            c[rel.sourceField] = emptyVal;
          }
        });
      });
    });

    var restoredTargetDeltas = [];
    targetAggList.forEach(function (agg) {
      var prevTargetVal = agg.row[agg.field];
      var prevActive = Object.prototype.hasOwnProperty.call(agg.row, 'is_active') ? agg.row.is_active : undefined;
      agg.row[agg.field] = agg.nextVal;
      if (prevActive !== undefined && agg.hasDecrementReversal && Number(agg.nextVal) > 0) {
        agg.row.is_active = true;
      }
      restoredTargetDeltas.push({
        row: agg.row,
        field: agg.field,
        prevVal: prevTargetVal,
        prevActive: prevActive
      });
    });

    var removedEntries = [];
    ENTITY_NAMES.forEach(function (eName) {
      var list = state.records[eName] || [];
      for (var i = list.length - 1; i >= 0; i -= 1) {
        if (visited[nodeKey(eName, list[i]._uid)]) {
          var rem = list.splice(i, 1)[0];
          if (state.editingUid[eName] === rem._uid) {
            cancelEditRecord(eName);
          }
          removedEntries.push({ entity: eName, index: i, row: rem });
        }
      }
    });

    safeWriteStorage();
    renderAll();

    showToast(IS_RTL ? 'تم الحذف' : 'Deleted', function () {
      for (var k = removedEntries.length - 1; k >= 0; k -= 1) {
        var rEntry = removedEntries[k];
        var rList = state.records[rEntry.entity] || [];
        rList.splice(Math.min(rEntry.index, rList.length), 0, rEntry.row);
      }
      nullified.forEach(function (entry) {
        entry.row[entry.field] = entry.prevVal;
      });
      restoredTargetDeltas.forEach(function (adj) {
        adj.row[adj.field] = adj.prevVal;
        if (adj.prevActive !== undefined) {
          adj.row.is_active = adj.prevActive;
        }
      });
      state.lastUpdatedUid[entityName] = candidate._uid;
      safeWriteStorage();
      renderAll();
      showToast(IS_RTL ? 'تم التراجع' : 'Restored');
    });
  }

  function syncCategoryFilterOptions(entityName, rows) {
    var catSel = document.querySelector('[data-cat-filter="' + entityName + '"]');
    if (!catSel) return;
    var fieldName = catSel.getAttribute('data-cat-field') || '';
    if (!fieldName) return;
    var prev = state.catFilters[entityName] || 'all';
    var seen = {};
    var values = [];
    rows.forEach(function (r) {
      var val = String(r[fieldName] || '').trim();
      if (val && !seen[val]) {
        seen[val] = true;
        values.push(val);
      }
    });
    catSel.textContent = '';
    var allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = IS_RTL ? 'الكل' : 'All';
    catSel.appendChild(allOpt);
    values.forEach(function (v) {
      var opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      catSel.appendChild(opt);
    });
    catSel.value = seen[prev] ? prev : 'all';
    if (!seen[prev]) state.catFilters[entityName] = 'all';
  }

  function sortRows(rows, fields, sortSpec) {
    if (!sortSpec || !sortSpec.field) return rows;
    var fieldDef = fields.find(function (f) { return f.name === sortSpec.field; });
    var mult = sortSpec.dir === 'desc' ? -1 : 1;
    var sorted = rows.slice();
    sorted.sort(function (a, b) {
      var va = a[sortSpec.field];
      var vb = b[sortSpec.field];
      if (fieldDef && (fieldDef.kind === 'u64' || fieldDef.kind === 'i64' || fieldDef.kind === 'f64')) {
        var na = Number(va || 0);
        var nb = Number(vb || 0);
        return (na - nb) * mult;
      }
      if (fieldDef && fieldDef.kind === 'bool') {
        return ((va ? 1 : 0) - (vb ? 1 : 0)) * mult;
      }
      return String(va === undefined || va === null ? '' : va)
        .localeCompare(String(vb === undefined || vb === null ? '' : vb), IS_RTL ? 'ar' : 'en') * mult;
    });
    return sorted;
  }

  function renderEntityView(entityName) {
    var fields = ENTITIES[entityName] || [];
    var rows = state.records[entityName] || [];
    syncCategoryFilterOptions(entityName, rows);

    var q = (state.queries[entityName] || '').trim().toLowerCase();
    var bFilter = state.boolFilters[entityName] || 'all';
    var cFilter = state.catFilters[entityName] || 'all';
    var primaryBool = fields.find(function (f) { return f.kind === 'bool'; });
    var catEl = document.querySelector('[data-cat-filter="' + entityName + '"]');
    var catFieldName = catEl ? (catEl.getAttribute('data-cat-field') || '') : '';

    var navBadge = document.querySelector('[data-nav-count="' + entityName + '"]');
    if (navBadge) navBadge.textContent = String(rows.length);

    var filtered = rows.filter(function (row) {
      if (primaryBool && bFilter !== 'all') {
        if (Boolean(row[primaryBool.name]) !== (bFilter === 'true')) return false;
      }
      if (catFieldName && cFilter !== 'all') {
        if (String(row[catFieldName] || '').trim() !== cFilter) return false;
      }
      if (!q) return true;
      return fields.some(function (f) {
        return formatCellValue(f, row[f.name]).toLowerCase().indexOf(q) !== -1;
      });
    });

    var sortSpec = state.sortBy[entityName];
    filtered = sortRows(filtered, fields, sortSpec);

    document.querySelectorAll('[data-sort-ind^="' + entityName + ':"]').forEach(function (ind) {
      var parts = (ind.getAttribute('data-sort-ind') || '').split(':');
      var fName = parts[1] || '';
      if (sortSpec && sortSpec.field === fName) {
        ind.textContent = sortSpec.dir === 'asc' ? '▲' : '▼';
      } else {
        ind.textContent = '';
      }
    });

    var countEl = document.querySelector('[data-count-for="' + entityName + '"]');
    if (countEl) countEl.textContent = formatNumber(filtered.length);

    var emptyEl = document.querySelector('[data-empty-for="' + entityName + '"]');
    if (emptyEl) emptyEl.style.display = filtered.length === 0 ? 'block' : 'none';

    var summaryEl = document.querySelector('[data-summary-for="' + entityName + '"]');
    if (summaryEl) {
      var metrics = computeEntityMetrics(entityName, filtered);
      var summaryItems = [];
      if (metrics.hasValue) {
        summaryItems.push({ label: IS_RTL ? 'الإجمالي: ' : 'Total: ', val: formatNumber(metrics.totalValue) });
      }
      if (metrics.hasQty) {
        summaryItems.push({ label: IS_RTL ? 'الكمية: ' : 'Qty: ', val: formatNumber(metrics.totalQty) });
      }
      if (metrics.hasBool) {
        summaryItems.push({ label: IS_RTL ? 'نشط: ' : 'Active: ', val: formatNumber(metrics.activeCount) });
      }
      summaryEl.textContent = '';
      if (summaryItems.length > 0 && filtered.length > 0) {
        summaryItems.forEach(function (item, idx) {
          if (idx > 0) summaryEl.appendChild(document.createTextNode(' · '));
          var wrapSpan = document.createElement('span');
          wrapSpan.appendChild(document.createTextNode(item.label));
          var strongEl = document.createElement('strong');
          strongEl.textContent = item.val;
          wrapSpan.appendChild(strongEl);
          summaryEl.appendChild(wrapSpan);
        });
        summaryEl.classList.remove('is-hidden');
      } else {
        summaryEl.classList.add('is-hidden');
      }
    }

    var updatedUid = state.lastUpdatedUid[entityName];

    function buildBoolToggle(f, row) {
      var badge = document.createElement('button');
      badge.type = 'button';
      var isYes = Boolean(row[f.name]);
      badge.className = 'status-toggle-btn ' + (isYes ? 'is-yes' : 'is-no');
      badge.textContent = formatCellValue(f, isYes);
      badge.addEventListener('click', function () {
        row[f.name] = !Boolean(row[f.name]);
        state.lastUpdatedUid[entityName] = row._uid;
        safeWriteStorage();
        renderAll();
        showToast(IS_RTL ? 'تم التحديث' : 'Updated');
      });
      return badge;
    }

    function buildActions(row) {
      var wrap = document.createElement('div');
      wrap.className = 'row-actions';
      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'row-edit-btn';
      editBtn.textContent = IS_RTL ? 'تعديل' : 'Edit';
      editBtn.addEventListener('click', function () {
        startEditRecord(entityName, row._uid);
      });
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'row-del-btn';
      delBtn.textContent = IS_RTL ? 'حذف' : 'Delete';
      delBtn.addEventListener('click', function () {
        deleteRecordWithUndo(entityName, row._uid);
      });
      wrap.appendChild(editBtn);
      wrap.appendChild(delBtn);
      return wrap;
    }

    if (PRESET === 'card_grid') {
      var grid = document.querySelector('[data-entity-cards="' + entityName + '"]');
      if (!grid) return;
      grid.textContent = '';
      filtered.forEach(function (row) {
        var card = document.createElement('article');
        card.className = 'entity-card row-enter' + (row._uid === updatedUid ? ' row-updated' : '');
        fields.forEach(function (f) {
          var rowEl = document.createElement('div');
          rowEl.className = 'entity-card-row';
          var lbl = document.createElement('span');
          lbl.className = 'entity-card-label';
          lbl.textContent = f.label || f.name;
          rowEl.appendChild(lbl);
          if (f.kind === 'bool') {
            rowEl.appendChild(buildBoolToggle(f, row));
          } else {
            var val = document.createElement('strong');
            val.textContent = formatCellValue(f, row[f.name]);
            rowEl.appendChild(val);
          }
          card.appendChild(rowEl);
        });
        card.appendChild(buildActions(row));
        grid.appendChild(card);
      });
      state.lastUpdatedUid[entityName] = null;
      return;
    }

    var tbody = document.querySelector('[data-entity-table="' + entityName + '"] tbody');
    if (!tbody) return;
    tbody.textContent = '';
    filtered.forEach(function (row) {
      var tr = document.createElement('tr');
      tr.className = 'row-enter' + (row._uid === updatedUid ? ' row-updated' : '');
      fields.forEach(function (f) {
        var td = document.createElement('td');
        if (f.kind === 'bool') {
          td.appendChild(buildBoolToggle(f, row));
        } else {
          td.textContent = formatCellValue(f, row[f.name]);
        }
        tr.appendChild(td);
      });
      var actionTd = document.createElement('td');
      actionTd.appendChild(buildActions(row));
      tr.appendChild(actionTd);
      tbody.appendChild(tr);
    });
    state.lastUpdatedUid[entityName] = null;
  }

  function renderAll() {
    ENTITY_NAMES.forEach(renderEntityView);
    renderKpiStrip();
    renderOverviewPanel();
    populateOperationSelects();
    syncRelationSelects();
  }

  function setActiveNav(target) {
    state.activeNav = target;
    document.querySelectorAll('[data-nav-target]').forEach(function (btn) {
      if (btn.getAttribute('data-nav-target') === target) btn.classList.add('is-active');
      else btn.classList.remove('is-active');
    });
    document.querySelectorAll('[data-panel]').forEach(function (sec) {
      if (sec.getAttribute('data-panel') === target) sec.classList.remove('is-hidden');
      else sec.classList.add('is-hidden');
    });
  }

  function applyRelationSideEffects(entityName, record, isNew, prevRecord) {
    var matchingRels = RELATIONS.filter(function (r) { return r.sourceEntity === entityName; });
    if (matchingRels.length > 0) {
      var srcFields = ENTITIES[entityName] || [];
      var plan = [];

      for (var i = 0; i < matchingRels.length; i += 1) {
        var rel = matchingRels[i];
        var fDef = srcFields.find(function (f) { return f.name === rel.sourceField; });
        var rawKey = record[rel.sourceField];
        var keyStr = rawKey === undefined || rawKey === null ? '' : String(rawKey).trim();
        if (!keyStr) {
          if (fDef && fDef.required && !fDef.isOption) {
            return { error: IS_RTL ? 'يرجى اختيار العنصر المرتبط' : 'Select a linked record' };
          }
          continue;
        }
        var targetRow = findTargetRowByKey(rel.targetEntity, rel.targetField, keyStr);
        if (!targetRow) {
          return { error: IS_RTL ? 'السجل المرتبط غير موجود' : 'Referenced record not found' };
        }

        var oldTargetRow = null;
        var oldDelta = 0;
        if (!isNew && prevRecord) {
          var prevKey = prevRecord[rel.sourceField];
          if (prevKey !== undefined && prevKey !== null && String(prevKey).trim() !== '') {
            oldTargetRow = findTargetRowByKey(rel.targetEntity, rel.targetField, prevKey);
          }
          if (rel.sourceDeltaField) {
            oldDelta = Number(prevRecord[rel.sourceDeltaField] || 0);
            if (!Number.isFinite(oldDelta)) oldDelta = 0;
          }
        }

        if ((rel.effect === 'decrement_target' || rel.effect === 'increment_target') && rel.sourceDeltaField && rel.targetValueField) {
          var newDelta = Number(record[rel.sourceDeltaField] || 0);
          if (!Number.isFinite(newDelta) || newDelta < 0) {
            return { error: IS_RTL ? 'الكمية غير صالحة' : 'Invalid amount' };
          }
          if (rel.effect === 'decrement_target') {
            if (oldTargetRow && oldTargetRow === targetRow) {
              var netNeed = newDelta - oldDelta;
              var curAvail = Number(targetRow[rel.targetValueField] || 0);
              if (netNeed > 0 && curAvail < netNeed) {
                return {
                  error: IS_RTL
                    ? 'الكمية المتوفرة غير كافية (' + String(curAvail) + ')'
                    : 'Insufficient available amount (' + String(curAvail) + ')'
                };
              }
            } else {
              var avail = Number(targetRow[rel.targetValueField] || 0);
              if (avail < newDelta) {
                return {
                  error: IS_RTL
                    ? 'الكمية المتوفرة غير كافية (' + String(avail) + ')'
                    : 'Insufficient available amount (' + String(avail) + ')'
                };
              }
            }
          } else if (rel.effect === 'increment_target') {
            var tgtFieldInc = (ENTITIES[rel.targetEntity] || []).find(function (f) { return f.name === rel.targetValueField; });
            if (tgtFieldInc && tgtFieldInc.kind === 'u64' && oldTargetRow && oldTargetRow !== targetRow) {
              if (Number(oldTargetRow[rel.targetValueField] || 0) < oldDelta) {
                return { error: IS_RTL ? 'تعذر تعديل المرجع السابق' : 'Cannot revert previous target' };
              }
            }
          }
          plan.push({
            rel: rel,
            targetRow: targetRow,
            oldTargetRow: oldTargetRow,
            newDelta: newDelta,
            oldDelta: oldDelta
          });
        } else {
          plan.push({ rel: rel, targetRow: targetRow, oldTargetRow: oldTargetRow, newDelta: 0, oldDelta: 0 });
        }
      }

      var mutatedTarget = null;
      plan.forEach(function (step) {
        var r = step.rel;
        if ((r.effect === 'decrement_target' || r.effect === 'increment_target') && r.targetValueField) {
          var tgtField = (ENTITIES[r.targetEntity] || []).find(function (f) { return f.name === r.targetValueField; });
          if (step.oldTargetRow && step.oldTargetRow === step.targetRow) {
            var diff = step.newDelta - step.oldDelta;
            var cur = Number(step.targetRow[r.targetValueField] || 0);
            var nextVal = r.effect === 'decrement_target' ? (cur - diff) : (cur + diff);
            step.targetRow[r.targetValueField] = tgtField ? clampNumber(nextVal, tgtField) : nextVal;
          } else {
            if (step.oldTargetRow && step.oldDelta !== 0) {
              var oldCur = Number(step.oldTargetRow[r.targetValueField] || 0);
              var reverted = r.effect === 'decrement_target' ? (oldCur + step.oldDelta) : (oldCur - step.oldDelta);
              step.oldTargetRow[r.targetValueField] = tgtField ? clampNumber(reverted, tgtField) : reverted;
              if (Number(step.oldTargetRow[r.targetValueField]) > 0 && Object.prototype.hasOwnProperty.call(step.oldTargetRow, 'is_active')) {
                step.oldTargetRow.is_active = true;
              }
            }
            var curNew = Number(step.targetRow[r.targetValueField] || 0);
            var applied = r.effect === 'decrement_target' ? (curNew - step.newDelta) : (curNew + step.newDelta);
            step.targetRow[r.targetValueField] = tgtField ? clampNumber(applied, tgtField) : applied;
          }
          if (Number(step.targetRow[r.targetValueField]) <= 0 && Object.prototype.hasOwnProperty.call(step.targetRow, 'is_active')) {
            step.targetRow.is_active = false;
          }
          mutatedTarget = r.targetEntity;
        }
        var rateField = (ENTITIES[r.targetEntity] || []).find(function (f) {
          return (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') &&
            (f.name === 'price' || f.name === 'unit_price' || f.name === 'rate' || f.name === 'cost');
        });
        var unitPrice = rateField ? Number(step.targetRow[rateField.name] || 0) : 0;
        if (unitPrice > 0 && r.sourceDeltaField && step.newDelta > 0) {
          ['total', 'amount', 'total_price', 'subtotal'].forEach(function (totKey) {
            if (Object.prototype.hasOwnProperty.call(record, totKey) && (!record[totKey] || Number(record[totKey]) === 0)) {
              record[totKey] = unitPrice * step.newDelta;
            }
          });
        }
      });

      return mutatedTarget ? { updatedTarget: mutatedTarget } : null;
    }

    if (RELATIONS.length > 0 || !isNew) return null;
    var srcLower = entityName.toLowerCase();
    if (srcLower !== 'order' && srcLower !== 'orderitem' && srcLower !== 'invoice') return null;
    var prodEntity = ENTITY_NAMES.find(function (n) {
      var l = n.toLowerCase();
      return l === 'product' || l === 'item' || l === 'warehouseitem' || l === 'inventoryitem';
    });
    if (!prodEntity) return null;
    var products = state.records[prodEntity] || [];
    if (products.length === 0) return null;

    var orderQty = Number(record.quantity || record.qty || record.count || 1);
    if (!Number.isFinite(orderQty) || orderQty <= 0) orderQty = 1;

    var searchName = String(record.product || record.name || record.title || '').trim().toLowerCase();
    var targetProd = products.find(function (p) {
      var pn = String(p.name || p.title || '').trim().toLowerCase();
      return searchName && pn && (pn.indexOf(searchName) !== -1 || searchName.indexOf(pn) !== -1);
    }) || products[0];

    if (!targetProd) return null;
    var qtyKey = Object.prototype.hasOwnProperty.call(targetProd, 'quantity') ? 'quantity'
      : Object.prototype.hasOwnProperty.call(targetProd, 'stock') ? 'stock' : null;
    if (qtyKey) {
      var available = Number(targetProd[qtyKey] || 0);
      if (available < orderQty) {
        return {
          error: IS_RTL
            ? 'المخزون غير كافٍ (' + String(available) + ')'
            : 'Insufficient stock (' + String(available) + ')'
        };
      }
      targetProd[qtyKey] = available - orderQty;
      if (targetProd[qtyKey] === 0 && Object.prototype.hasOwnProperty.call(targetProd, 'is_active')) {
        targetProd.is_active = false;
      }
    }
    var unitPrice = Number(targetProd.price || 0);
    if (unitPrice > 0) {
      if (Object.prototype.hasOwnProperty.call(record, 'total') && (!record.total || Number(record.total) === 0)) {
        record.total = unitPrice * orderQty;
      }
      if (Object.prototype.hasOwnProperty.call(record, 'amount') && (!record.amount || Number(record.amount) === 0)) {
        record.amount = unitPrice * orderQty;
      }
    }
    return { updatedProduct: targetProd.name || prodEntity };
  }

  function applyOrderInventorySideEffects(entityName, record, isNew, prevRecord) {
    return applyRelationSideEffects(entityName, record, isNew, prevRecord);
  }

  function validateRecordObject(entityName, rawObj, existingRows) {
    var fields = ENTITIES[entityName] || [];
    var record = {};
    for (var i = 0; i < fields.length; i += 1) {
      var f = fields[i];
      var fname = f.label || f.name;
      if (f.isVec) {
        var vecRes = parseVecItems(rawObj[f.name], f);
        if (vecRes.error) return vecRes;
        var items = vecRes.items;
        if ((f.required || f.nonEmpty) && !f.isOption && items.length === 0) {
          return { error: (IS_RTL ? 'يرجى إدخال عنصر واحد على الأقل: ' : 'Enter at least one item: ') + fname };
        }
        if (f.minLen !== null && items.length > 0 && items.length < f.minLen) {
          return { error: fname + (IS_RTL ? ' عدد العناصر أقل من ' : ' item count < ') + String(f.minLen) };
        }
        if (f.maxLen !== null && items.length > f.maxLen) {
          return { error: fname + (IS_RTL ? ' عدد العناصر أكبر من ' : ' item count > ') + String(f.maxLen) };
        }
        record[f.name] = items;
        continue;
      }
      if (f.kind === 'bool') {
        record[f.name] = Boolean(rawObj[f.name]);
        continue;
      }
      var raw = String(rawObj[f.name] === undefined || rawObj[f.name] === null ? '' : rawObj[f.name]).trim();
      if (f.name === 'id' && raw.length === 0 && (f.kind === 'u64' || f.kind === 'i64')) {
        var maxId = existingRows.reduce(function (acc, r) { return Math.max(acc, Number(r.id || 0)); }, 0);
        record[f.name] = maxId + 1;
        continue;
      }
      if (f.required && !f.isOption && raw.length === 0) {
        return { error: (IS_RTL ? 'يرجى إدخال ' : 'Enter ') + fname };
      }
      if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
        if (raw.length === 0) {
          record[f.name] = 0;
          continue;
        }
        var num = Number(raw);
        if (!Number.isFinite(num)) {
          return { error: (IS_RTL ? 'رقم غير صحيح: ' : 'Invalid number: ') + fname };
        }
        if ((f.kind === 'u64' || f.kind === 'i64') && !Number.isInteger(num)) {
          return { error: (IS_RTL ? 'عدد صحيح فقط: ' : 'Integer only: ') + fname };
        }
        if (f.kind === 'u64' && num < 0) {
          return { error: (IS_RTL ? 'قيمة غير سالبة: ' : 'Non-negative: ') + fname };
        }
        if (f.rangeMin !== null && num < f.rangeMin) {
          return { error: fname + ' ≥ ' + String(f.rangeMin) };
        }
        if (f.rangeMax !== null && num > f.rangeMax) {
          return { error: fname + ' ≤ ' + String(f.rangeMax) };
        }
        record[f.name] = num;
      } else {
        if (f.nonEmpty && raw.length === 0) {
          return { error: (IS_RTL ? 'مطلوب: ' : 'Required: ') + fname };
        }
        if (f.minLen !== null && raw.length > 0 && raw.length < f.minLen) {
          return { error: fname + (IS_RTL ? ' قصير جداً' : ' too short') };
        }
        if (f.maxLen !== null && raw.length > f.maxLen) {
          return { error: fname + (IS_RTL ? ' طويل جداً' : ' too long') };
        }
        record[f.name] = raw;
      }
    }
    return { record: record };
  }

  function validateAndBuildRecord(form, entityName) {
    var fields = ENTITIES[entityName] || [];
    var rows = state.records[entityName] || [];
    var rawObj = {};
    fields.forEach(function (f) {
      var input = form.elements.namedItem(f.name);
      if (!input) return;
      rawObj[f.name] = (f.kind === 'bool' && !f.isVec) ? Boolean(input.checked) : input.value;
    });
    return validateRecordObject(entityName, rawObj, rows);
  }

  function showOpResult(text) {
    var box = document.getElementById('op-result-box');
    if (box) {
      box.textContent = text;
      box.classList.remove('is-hidden');
    }
  }

  function executeOperation(opName, targetUid, paramInputs) {
    var meta = OPERATIONS[opName] || { inputEntity: '', label: opName };
    var entityName = meta.inputEntity || ENTITY_NAMES[0] || '';
    var rows = state.records[entityName] || [];
    var fields = ENTITIES[entityName] || [];
    var hasParamValues = paramInputs && Object.keys(paramInputs).some(function (k) {
      return String(paramInputs[k] || '').trim().length > 0;
    });

    if (opName.indexOf('create_') === 0 || opName.indexOf('add_') === 0) {
      if (hasParamValues && entityName) {
        var newObj = Object.assign({}, paramInputs);
        var built = validateRecordObject(entityName, newObj, rows);
        if (built.error) {
          showOpResult(built.error);
          showToast(built.error);
          return;
        }
        var se = applyRelationSideEffects(entityName, built.record, true, null);
        if (se && se.error) {
          showOpResult(se.error);
          showToast(se.error);
          return;
        }
        var createdUid = state.nextUid++;
        state.records[entityName].push(Object.assign({ _uid: createdUid }, built.record));
        state.lastUpdatedUid[entityName] = createdUid;
        safeWriteStorage();
        renderAll();
        var addMsg = se ? (IS_RTL ? 'تم الحفظ وتحديث الرصيد' : 'Saved & updated') : (IS_RTL ? 'تمت الإضافة' : 'Added');
        showOpResult(addMsg);
        showToast(addMsg);
        return;
      }
      setActiveNav('entity:' + entityName);
      cancelEditRecord(entityName);
      var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
      if (form) {
        form.classList.remove('is-collapsed');
        var firstInput = form.querySelector('input, select');
        if (firstInput) firstInput.focus();
      }
      return;
    }

    if (opName.indexOf('find_') === 0 || opName.indexOf('search_') === 0 || opName.indexOf('list_') === 0 || opName.indexOf('get_') === 0) {
      setActiveNav('entity:' + entityName);
      var searchEl = document.querySelector('.search-input[data-search-for="' + entityName + '"]');
      var queryText = '';
      if (hasParamValues) {
        queryText = String(paramInputs[Object.keys(paramInputs)[0]] || '').trim();
        state.queries[entityName] = queryText;
        if (searchEl) searchEl.value = queryText;
        renderEntityView(entityName);
      }
      var matchCount = rows.filter(function (row) {
        if (!queryText) return true;
        var ql = queryText.toLowerCase();
        return fields.some(function (f) { return formatCellValue(f, row[f.name]).toLowerCase().indexOf(ql) !== -1; });
      }).length;
      showOpResult((IS_RTL ? 'النتائج: ' : 'Matches: ') + formatNumber(matchCount));
      if (searchEl) searchEl.focus();
      return;
    }

    if (opName.indexOf('update_') === 0 || opName.indexOf('edit_') === 0) {
      var editTarget = rows.find(function (r) { return r._uid === targetUid; }) || rows[0];
      if (!editTarget) {
        showToast(IS_RTL ? 'لا توجد سجلات' : 'No records');
        return;
      }
      if (hasParamValues) {
        var mergedObj = Object.assign({}, editTarget, paramInputs);
        var updated = validateRecordObject(entityName, mergedObj, rows);
        if (updated.error) {
          showOpResult(updated.error);
          showToast(updated.error);
          return;
        }
        var updEffect = applyRelationSideEffects(entityName, updated.record, false, editTarget);
        if (updEffect && updEffect.error) {
          showOpResult(updEffect.error);
          showToast(updEffect.error);
          return;
        }
        var targetIdx = rows.findIndex(function (r) { return r._uid === editTarget._uid; });
        if (targetIdx !== -1) {
          rows[targetIdx] = Object.assign({ _uid: editTarget._uid }, updated.record);
          state.lastUpdatedUid[entityName] = editTarget._uid;
        }
        safeWriteStorage();
        renderAll();
        var updMsg = IS_RTL ? 'تم التحديث' : 'Updated';
        showOpResult(updMsg);
        showToast(updMsg);
        return;
      }
      startEditRecord(entityName, editTarget._uid);
      return;
    }

    if (opName.indexOf('delete_') === 0 || opName.indexOf('remove_') === 0) {
      var delTarget = rows.find(function (r) { return r._uid === targetUid; }) || rows[rows.length - 1];
      if (!delTarget) {
        showToast(IS_RTL ? 'لا توجد سجلات' : 'No records');
        return;
      }
      deleteRecordWithUndo(entityName, delTarget._uid);
      return;
    }

    if (opName.indexOf('verify_') === 0 || opName.indexOf('validate_') === 0 || opName.indexOf('check_') === 0) {
      var invalidCount = 0;
      rows.forEach(function (r) {
        fields.forEach(function (f) {
          if (f.isVec) {
            var arr = Array.isArray(r[f.name]) ? r[f.name] : [];
            if ((f.nonEmpty || f.required) && !f.isOption && arr.length === 0) invalidCount += 1;
            if (f.minLen !== null && arr.length > 0 && arr.length < f.minLen) invalidCount += 1;
            if (f.maxLen !== null && arr.length > f.maxLen) invalidCount += 1;
          } else {
            if (f.nonEmpty && !String(r[f.name] || '').trim()) invalidCount += 1;
            if (f.kind === 'u64' && Number(r[f.name] || 0) < 0) invalidCount += 1;
          }
        });
      });
      var msg = invalidCount === 0
        ? (IS_RTL ? 'السجلات سليمة' : 'All valid')
        : ((IS_RTL ? 'ملاحظات: ' : 'Issues: ') + String(invalidCount));
      showOpResult(msg);
      showToast(msg);
      return;
    }

    var activeRow = rows.find(function (r) { return r._uid === targetUid; }) || rows[0];
    if (activeRow && hasParamValues) {
      var candidateObj = Object.assign({}, activeRow);
      var appliedNamed = false;
      Object.keys(paramInputs).forEach(function (pKey) {
        var matchedField = fields.find(function (f) { return f.name === pKey; });
        if (matchedField) {
          candidateObj[matchedField.name] = paramInputs[pKey];
          appliedNamed = true;
        }
      });
      if (!appliedNamed) {
        var firstParam = paramInputs[Object.keys(paramInputs)[0]];
        var delta = Number(firstParam);
        if (Number.isFinite(delta)) {
          var primaryNumField = fields.find(function (f) {
            return (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') && !f.isVec &&
              ['quantity', 'stock', 'count', 'amount', 'total', 'balance', 'price', 'value'].indexOf(f.name) !== -1;
          }) || fields.find(function (f) {
            return (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') && !f.isVec && f.name !== 'id';
          });
          if (primaryNumField) {
            candidateObj[primaryNumField.name] = Number(activeRow[primaryNumField.name] || 0) + delta;
          }
        }
      }
      var validatedOp = validateRecordObject(entityName, candidateObj, rows);
      if (validatedOp.error) {
        showOpResult(validatedOp.error);
        showToast(validatedOp.error);
        return;
      }
      var opSideEff = applyRelationSideEffects(entityName, validatedOp.record, false, activeRow);
      if (opSideEff && opSideEff.error) {
        showOpResult(opSideEff.error);
        showToast(opSideEff.error);
        return;
      }
      var opRowIdx = rows.findIndex(function (r) { return r._uid === activeRow._uid; });
      if (opRowIdx !== -1) {
        rows[opRowIdx] = Object.assign({ _uid: activeRow._uid }, validatedOp.record);
      }
      state.lastUpdatedUid[entityName] = activeRow._uid;
      safeWriteStorage();
      renderAll();
    }

    var metrics = computeEntityMetrics(entityName, rows);
    var summaryMsg = IS_RTL
      ? meta.label + ' — ' + formatNumber(metrics.count) + (metrics.hasValue ? ' · ' + formatNumber(metrics.totalValue) : '')
      : meta.label + ' — ' + formatNumber(metrics.count) + (metrics.hasValue ? ' · ' + formatNumber(metrics.totalValue) : '');
    showOpResult(summaryMsg);
    showToast(IS_RTL ? 'تم التنفيذ' : 'Done');
  }

  var themeBtn = document.getElementById('theme-toggle-btn');
  function syncThemeButton() {
    if (!themeBtn) return;
    var current = document.documentElement.getAttribute('data-theme') || 'dark';
    var isLight = current === 'light';
    themeBtn.textContent = isLight
      ? (IS_RTL ? 'داكن' : 'Dark')
      : (IS_RTL ? 'فاتح' : 'Light');
  }
  if (themeBtn) {
    syncThemeButton();
    themeBtn.addEventListener('click', function () {
      var current = document.documentElement.getAttribute('data-theme') || 'dark';
      var next = current === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      document.documentElement.setAttribute('data-theme-switched', 'true');
      syncThemeButton();
    });
  }

  var resetBtn = document.getElementById('reset-demo-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      resetAllSeedData(true);
    });
  }

  var exportBox = document.getElementById('export-json-box');
  var exportPre = document.getElementById('export-json-pre');
  var copyExportBtn = document.getElementById('copy-export-btn');
  var closeExportBtn = document.getElementById('close-export-btn');
  if (closeExportBtn && exportBox) {
    closeExportBtn.addEventListener('click', function () {
      exportBox.classList.add('is-hidden');
    });
  }
  if (copyExportBtn && exportPre) {
    copyExportBtn.addEventListener('click', function () {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(exportPre.textContent || '').then(function () {
          showToast(IS_RTL ? 'تم النسخ' : 'Copied');
        }).catch(function () {});
      }
    });
  }

  var exportBtn = document.getElementById('export-json-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', function () {
      var clean = {};
      ENTITY_NAMES.forEach(function (name) {
        clean[name] = (state.records[name] || []).map(function (row) {
          var copy = Object.assign({}, row);
          delete copy._uid;
          return copy;
        });
      });
      var jsonStr = JSON.stringify(clean, null, 2);
      if (exportPre && exportBox) {
        exportPre.textContent = jsonStr;
        exportBox.classList.remove('is-hidden');
      }
      try {
        var blob = new Blob([jsonStr], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = PROJECT_NAME + '-data.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (_err) {}
      showToast(IS_RTL ? 'تم التصدير' : 'Exported');
    });
  }

  var importBtn = document.getElementById('import-json-btn');
  var importInput = document.getElementById('import-json-input');
  if (importBtn && importInput) {
    importBtn.addEventListener('click', function () { importInput.click(); });
    importInput.addEventListener('change', function () {
      var file = importInput.files && importInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var parsed = JSON.parse(String(reader.result || '{}'));
          if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
          var importedAny = false;
          ENTITY_NAMES.forEach(function (name) {
            if (Array.isArray(parsed[name])) {
              importedAny = true;
              state.records[name] = parsed[name].map(function (r) {
                return Object.assign({}, r, { _uid: state.nextUid++ });
              });
            }
          });
          if (!importedAny) throw new Error('no matching entities');
          safeWriteStorage();
          renderAll();
          showToast(IS_RTL ? 'تم الاستيراد' : 'Imported');
        } catch (_err) {
          showToast(IS_RTL ? 'ملف غير صالح' : 'Invalid file');
        }
        importInput.value = '';
      };
      reader.readAsText(file);
    });
  }

  document.querySelectorAll('[data-nav-target]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = btn.getAttribute('data-nav-target') || '';
      if (target) setActiveNav(target);
    });
  });

  document.querySelectorAll('.toggle-form-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var entityName = btn.getAttribute('data-toggle-form') || '';
      var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
      if (!form) return;
      var collapsed = form.classList.toggle('is-collapsed');
      btn.textContent = collapsed
        ? (IS_RTL ? 'نموذج' : 'Form')
        : (IS_RTL ? 'إخفاء' : 'Hide');
    });
  });

  document.querySelectorAll('[data-cancel-edit]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var entityName = btn.getAttribute('data-cancel-edit') || '';
      cancelEditRecord(entityName);
    });
  });

  document.querySelectorAll('.search-input').forEach(function (input) {
    input.addEventListener('input', function () {
      var entityName = input.getAttribute('data-search-for') || '';
      state.queries[entityName] = input.value || '';
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.filter-select').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var entityName = sel.getAttribute('data-filter-for') || '';
      state.boolFilters[entityName] = sel.value || 'all';
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.category-filter-select').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var entityName = sel.getAttribute('data-cat-filter') || '';
      state.catFilters[entityName] = sel.value || 'all';
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.sort-col-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var entityName = btn.getAttribute('data-sort-entity') || '';
      var fieldName = btn.getAttribute('data-sort-field') || '';
      if (!entityName || !fieldName) return;
      var cur = state.sortBy[entityName];
      if (cur && cur.field === fieldName) {
        if (cur.dir === 'asc') state.sortBy[entityName] = { field: fieldName, dir: 'desc' };
        else state.sortBy[entityName] = null;
      } else {
        state.sortBy[entityName] = { field: fieldName, dir: 'asc' };
      }
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.sort-select').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var entityName = sel.getAttribute('data-sort-select') || '';
      var val = sel.value || '';
      if (!val) {
        state.sortBy[entityName] = null;
      } else {
        var parts = val.split(':');
        state.sortBy[entityName] = { field: parts[0], dir: parts[1] === 'desc' ? 'desc' : 'asc' };
      }
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.entity-form').forEach(function (form) {
    form.addEventListener('submit', function (evt) {
      evt.preventDefault();
      var entityName = form.getAttribute('data-entity') || '';
      var fbEl = form.querySelector('.form-feedback');
      var res = validateAndBuildRecord(form, entityName);
      if (res.error) {
        if (fbEl) {
          fbEl.className = 'form-feedback is-error';
          fbEl.textContent = res.error;
        }
        return;
      }

      var editUid = state.editingUid[entityName];
      if (editUid) {
        var rows = state.records[entityName] || [];
        var idx = rows.findIndex(function (r) { return r._uid === editUid; });
        if (idx !== -1) {
          var editEffect = applyRelationSideEffects(entityName, res.record, false, rows[idx]);
          if (editEffect && editEffect.error) {
            if (fbEl) {
              fbEl.className = 'form-feedback is-error';
              fbEl.textContent = editEffect.error;
            }
            return;
          }
          rows[idx] = Object.assign({ _uid: editUid }, res.record);
          state.lastUpdatedUid[entityName] = editUid;
        }
        cancelEditRecord(entityName);
        if (fbEl) {
          fbEl.className = 'form-feedback is-ok';
          fbEl.textContent = IS_RTL ? 'تم التحديث' : 'Updated';
        }
        safeWriteStorage();
        renderAll();
        showToast(IS_RTL ? 'تم التحديث' : 'Updated');
        return;
      }

      var sideEffect = applyRelationSideEffects(entityName, res.record, true, null);
      if (sideEffect && sideEffect.error) {
        if (fbEl) {
          fbEl.className = 'form-feedback is-error';
          fbEl.textContent = sideEffect.error;
        }
        return;
      }

      var newUid = state.nextUid++;
      state.records[entityName].push(Object.assign({ _uid: newUid }, res.record));
      state.lastUpdatedUid[entityName] = newUid;
      if (fbEl) {
        fbEl.className = 'form-feedback is-ok';
        fbEl.textContent = sideEffect
          ? (IS_RTL ? 'تم الحفظ وتحديث الرصيد' : 'Saved & updated')
          : (IS_RTL ? 'تمت الإضافة' : 'Added');
      }
      safeWriteStorage();
      renderAll();
      showToast(sideEffect
        ? (IS_RTL ? 'تم الحفظ وتحديث الرصيد' : 'Saved & updated')
        : (IS_RTL ? 'تمت الإضافة' : 'Added'));
      form.reset();
      syncRelationSelects();
    });
  });

  document.querySelectorAll('.op-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var opName = btn.getAttribute('data-op') || '';
      executeOperation(opName, null, null);
    });
  });

  document.querySelectorAll('.op-run-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var opName = btn.getAttribute('data-op-run') || '';
      var sel = document.querySelector('select[data-op-record="' + opName + '"]');
      var targetUid = sel && sel.value ? Number(sel.value) : null;
      var paramValues = {};
      document.querySelectorAll('[data-op-param^="' + opName + ':"]').forEach(function (inp) {
        var key = (inp.getAttribute('data-op-param') || '').split(':')[1];
        if (key) paramValues[key] = inp.value;
      });
      executeOperation(opName, targetUid, paramValues);
    });
  });

  initState();
  renderAll();`;

  lines.push(
    jsRuntime,
    '  // [USER-UI-START: custom_ui_logic]',
    '  // Add custom offline UI handlers here.',
    '  // [USER-UI-END: custom_ui_logic]',
    '})();',
    '// [GENERATED-END: ui_offline_runtime]',
    '',
  );
  return lines.join('\n');
}

export function renderUiHtml(ui: UiLayoutSpec, lang: StudioLang = 'en'): string {
  const rtl = isUiRtl(ui, lang);
  const escapedTitle = escapeHtml(ui.title);
  const lines = [
    '<!DOCTYPE html>',
    rtl ? '<html lang="ar" dir="rtl">' : '<html lang="en" dir="ltr">',
    '<head>',
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    `  <title>${escapedTitle}</title>`,
    '  <link rel="stylesheet" href="layout.css" />',
    '</head>',
    '<body>',
    '  <!-- [GENERATED-START: ui_layout_markup] -->',
    `  <div class="studio-canvas" data-title="${escapedTitle}">`,
  ];
  for (const region of ui.regions) {
    const tag =
      region.role === 'header'
        ? 'header'
        : region.role === 'sidebar'
          ? 'nav'
          : region.role === 'main'
            ? 'main'
            : region.role === 'footer'
              ? 'footer'
              : 'section';
    const escId = escapeHtml(region.id);
    const escRole = escapeHtml(region.role);
    lines.push(
      `    <${tag} id="region-${escId}" class="studio-region" data-role="${escRole}">`,
      `      <h2>${escId}</h2>`,
      `    </${tag}>`,
    );
  }
  lines.push(
    '  </div>',
    '  <!-- [GENERATED-END: ui_layout_markup] -->',
    '  <!-- [USER-UI-START: custom_ui_markup] -->',
    '  <!-- Add offline static widgets here. -->',
    '  <!-- [USER-UI-END: custom_ui_markup] -->',
    '</body>',
    '</html>',
    '',
  );
  return lines.join('\n');
}

export function generateProject(
  spec: BlueprintSpec,
  existingFiles: Map<string, string> = new Map(),
  lang: StudioLang = spec.project.language ?? 'en',
): GenerationResult {
  const { spec: normalizedSpec, report: repairReport } = normalizeAndRepairBlueprint(spec, lang);
  const report = validateBlueprint(normalizedSpec, lang);
  if (!report.valid) {
    return {
      files: [],
      totalPreservedBlocks: 0,
      report,
      repairReport,
    };
  }

  const planned: Array<[string, string]> = [
    ['Cargo.toml', renderCargoToml(normalizedSpec)],
    ['src/error.rs', renderErrorRs(normalizedSpec)],
    ['src/config.rs', renderConfigRs(normalizedSpec)],
    ['src/models.rs', renderModelsRs(normalizedSpec)],
    ['src/operations.rs', renderOperationsRs(normalizedSpec)],
  ];

  if (normalizedSpec.project.architecture_style === 'modular') {
    planned.push(['src/lib.rs', renderLibRs(normalizedSpec)]);
    planned.push(['src/main.rs', renderMainRs(normalizedSpec, true)]);
  } else {
    planned.push(['src/main.rs', renderMainRs(normalizedSpec, false)]);
  }

  if (normalizedSpec.ui_layout_spec && normalizedSpec.ui_layout_spec.enabled !== false) {
    planned.push([
      'ui/layout.css',
      renderProjectUiCss(normalizedSpec, normalizedSpec.ui_layout_spec, lang),
    ]);
    planned.push([
      'ui/index.html',
      renderProjectUiHtml(normalizedSpec, normalizedSpec.ui_layout_spec, lang),
    ]);
    planned.push([
      'ui/app.js',
      renderProjectUiJs(normalizedSpec, normalizedSpec.ui_layout_spec, lang),
    ]);
  }

  const files: GeneratedFile[] = [];
  let totalPreservedBlocks = 0;

  for (const [path, newContent] of planned) {
    const existing = existingFiles.get(path);
    if (normalizedSpec.file_protection.preserve_user_blocks && existing !== undefined) {
      const { merged, preservedCount } = mergeUserBlocks(newContent, existing);
      totalPreservedBlocks += preservedCount;
      files.push({ path, content: merged, preservedBlocks: preservedCount });
    } else {
      files.push({ path, content: newContent, preservedBlocks: 0 });
    }
  }

  return { files, totalPreservedBlocks, report, repairReport };
}
