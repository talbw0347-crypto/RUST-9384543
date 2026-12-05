import {
  BlueprintSpec,
  EntitySpec,
  GeneratedFile,
  GenerationResult,
  OperationSpec,
  ParsedFieldType,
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
  return [
    'use crate::error::AppError;',
    '',
    '// [GENERATED-START: runtime_config]',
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

function renderModelsRs(spec: BlueprintSpec): string {
  const hasStructs = spec.entities.some((e) => e.kind === 'struct');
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
  if (hasVecField) {
    lines.push('use crate::config::{check_collection_limit, RuntimeConfig};');
  } else if (hasStructs) {
    lines.push('use crate::config::RuntimeConfig;');
  }
  if (hasStructs) {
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
  const lines: string[] = [];
  if (hasOps) {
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
  if (!hasOps) {
    lines.push('// No operations defined in blueprint.');
  }
  for (const op of spec.operations) {
    lines.push(...renderSingleOperation(spec, op));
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

function renderMainRs(spec: BlueprintSpec, isModular: boolean): string {
  const header = renderLintHeader(spec);
  const lines: string[] = [];
  if (header) lines.push(header);
  if (isModular) {
    lines.push(`use ${spec.project.name}::config::RuntimeConfig;`);
    lines.push(`use ${spec.project.name}::error::AppError;`, '');
  } else {
    lines.push(
      'mod config;',
      'mod error;',
      '#[allow(dead_code)]',
      'mod models;',
      '#[allow(dead_code)]',
      'mod operations;',
      '',
    );
    lines.push('use config::RuntimeConfig;', 'use error::AppError;', '');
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
    '[data-theme="light"] {',
    '  --color-background: #F8FAFC;',
    '  --color-surface: #FFFFFF;',
    '  --color-text: #0F172A;',
    '  --color-border: #E2E8F0;',
    '  --color-muted: #64748B;',
    '}',
    '',
    '[data-theme="dark"] {',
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
  const escProj = escapeHtml(spec.project.name);

  const structEntities = spec.entities.filter((e) => e.kind === 'struct');
  const themeBtnLabel =
    ui.theme_mode === 'light'
      ? rtl
        ? 'الوضع الداكن'
        : 'Dark Mode'
      : rtl
        ? 'الوضع الفاتح'
        : 'Light Mode';

  const lines = [
    '<!DOCTYPE html>',
    `<html lang="${htmlLang}" dir="${dir}" data-theme="${escTheme}" data-preset="${escPreset}">`,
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
    '    <section id="kpi-strip" class="kpi-strip"></section>',
    `    <div class="studio-shell preset-${escPreset}">`,
  ];

  const navClass = ui.layout_preset === 'sidebar_dashboard' ? 'app-nav' : 'app-tabs';
  lines.push(`      <nav class="${navClass}">`);
  structEntities.forEach((entity, idx) => {
    const escEnt = escapeHtml(entity.name);
    const label = escapeHtml(humanizeEntityLabel(entity.name, rtl));
    const activeCls = idx === 0 ? ' is-active' : '';
    lines.push(
      `        <button type="button" class="nav-link${activeCls}" data-nav-target="entity:${escEnt}"><span>${label}</span><span class="nav-badge" data-nav-count="${escEnt}">0</span></button>`,
    );
  });
  const overviewActive = structEntities.length === 0 ? ' is-active' : '';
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
    (op) => !op.input_entity || !structEntities.some((e) => e.name === op.input_entity),
  );

  if (unlinkedOps.length > 0 && structEntities.length === 0) {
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

  structEntities.forEach((entity, idx) => {
    const escEnt = escapeHtml(entity.name);
    const entityLabel = escapeHtml(humanizeEntityLabel(entity.name, rtl));
    const singularLabel = escapeHtml(humanizeEntitySingularLabel(entity.name, rtl));
    const hiddenCls = idx === 0 ? '' : ' is-hidden';
    const entityOps = [
      ...spec.operations.filter((op) => op.input_entity === entity.name),
      ...(idx === 0 ? unlinkedOps : []),
    ];
    const hasBool = entity.fields.some(
      (f) => unwrapBaseParsedType(parseFieldType(f.field_type)).kind === 'Bool',
    );

    lines.push(
      `        <section id="section-${escEnt}" class="app-card${hiddenCls}" data-entity-section="${escEnt}" data-panel="entity:${escEnt}">`,
      '          <div class="card-head">',
      '            <div class="card-head-title">',
      `              <h2>${entityLabel}</h2>`,
      `              <span class="item-count" data-count-for="${escEnt}">${rtl ? '0 عناصر' : '0 items'}</span>`,
      '            </div>',
      `            <button type="button" class="ghost-btn toggle-form-btn" data-toggle-form="${escEnt}">${rtl ? 'إخفاء النموذج' : 'Hide Form'}</button>`,
      '          </div>',
      '          <div class="entity-workspace">',
      `            <form class="entity-form" data-entity="${escEnt}" novalidate>`,
      `              <div class="form-title" data-form-title-for="${escEnt}">${rtl ? `إضافة ${singularLabel}` : `Add ${singularLabel}`}</div>`,
      '              <div class="form-grid">',
    );

    for (const field of entity.fields) {
      const parsed = parseFieldType(field.field_type);
      const base = unwrapBaseParsedType(parsed);
      const inputId = escapeHtml(`field-${entity.name}-${field.name}`);
      const escName = escapeHtml(field.name);
      const label = escapeHtml(humanizeFieldLabel(field.name, rtl));

      if (base.kind === 'Bool') {
        lines.push(
          '                <div class="field-group field-check">',
          `                  <input id="${inputId}" name="${escName}" type="checkbox" checked />`,
          `                  <label for="${inputId}">${label}</label>`,
          '                </div>',
        );
      } else {
        const attrs: string[] = [];
        if (base.kind === 'U64') {
          attrs.push(
            'type="number"',
            'step="1"',
            `min="${Math.max(0, field.constraints.range_min ?? 0)}"`,
          );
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
          const ph = rtl ? `أدخل ${label}...` : `Enter ${label}...`;
          attrs.push(`placeholder="${escapeHtml(ph)}"`);
        }
        if (field.required && parsed.kind !== 'Option' && parsed.kind !== 'Vec') {
          attrs.push('required');
        }
        lines.push(
          '                <div class="field-group">',
          `                  <label for="${inputId}">${label}</label>`,
          `                  <input id="${inputId}" name="${escName}" ${attrs.join(' ')} />`,
          '                </div>',
        );
      }
    }

    lines.push(
      '              </div>',
      '              <div class="form-actions">',
      `                <button type="submit" class="submit-btn" data-submit-for="${escEnt}">${rtl ? 'إضافة' : 'Save'}</button>`,
      `                <button type="button" class="ghost-btn cancel-edit-btn is-hidden" data-cancel-edit="${escEnt}">${rtl ? 'إلغاء التعديل' : 'Cancel'}</button>`,
      `                <button type="reset" class="ghost-btn">${rtl ? 'مسح' : 'Clear'}</button>`,
      '              </div>',
      `              <div class="form-feedback" data-error-for="${escEnt}" role="alert"></div>`,
      '            </form>',
      '            <div class="entity-list-panel">',
      '              <div class="list-toolbar">',
      '                <div class="search-filter-group">',
      '                  <div class="search-wrap">',
      `                    <input type="search" class="search-input" data-search-for="${escEnt}" placeholder="${rtl ? 'بحث...' : 'Search...'}" />`,
      '                  </div>',
    );
    if (hasBool) {
      lines.push(
        '                  <div class="filter-wrap">',
        `                    <select class="filter-select" data-filter-for="${escEnt}">`,
        `                      <option value="all">${rtl ? 'الكل' : 'All'}</option>`,
        `                      <option value="true">${rtl ? 'نشط / نعم' : 'Active / Yes'}</option>`,
        `                      <option value="false">${rtl ? 'غير نشط / لا' : 'Inactive / No'}</option>`,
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
        ...entity.fields.map((f) => `                    <th>${escapeHtml(humanizeFieldLabel(f.name, rtl))}</th>`),
        `                    <th>${rtl ? 'إجراءات' : 'Actions'}</th>`,
        '                  </tr></thead>',
        '                  <tbody></tbody>',
        '                </table>',
        '              </div>',
      );
    }

    lines.push(
      `              <div class="empty-state" data-empty-for="${escEnt}">${rtl ? 'لا توجد عناصر مطابقة. أضف عنصراً جديداً أو غيّر نص البحث.' : 'No matching items. Add a new entry or adjust your search.'}</div>`,
      `              <div class="entity-summary-bar is-hidden" data-summary-for="${escEnt}"></div>`,
      '            </div>',
      '          </div>',
      '        </section>',
    );
  });

  const overviewHidden = structEntities.length === 0 ? '' : ' is-hidden';
  lines.push(
    `        <section id="section-overview" class="app-card${overviewHidden}" data-panel="overview">`,
    '          <div class="card-head">',
    `            <h2>${rtl ? 'ملخص الأقسام والإحصائيات' : 'Workspace Overview'}</h2>`,
    '          </div>',
    '          <div id="overview-grid" class="overview-grid"></div>',
    '        </section>',
  );

  if (spec.operations.length > 0) {
    lines.push(
      '        <section id="section-operations" class="app-card is-hidden" data-panel="operations">',
      '          <div class="card-head">',
      `            <h2>${rtl ? 'تنفيذ العمليات' : 'Run Operations'}</h2>`,
      '          </div>',
      '          <div class="ops-runner-grid">',
    );
    for (const op of spec.operations) {
      const escOp = escapeHtml(op.name);
      const opLabel = escapeHtml(humanizeOperationLabel(op.name, rtl));
      const targetEntity = op.input_entity || structEntities[0]?.name || '';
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
    if (entity.kind !== 'struct') continue;
    lines.push(`    "${escJs(entity.name)}": [`);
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
    lines.push('    ],');
  }

  lines.push('  };', '  const ENTITY_LABELS = {');
  for (const entity of spec.entities) {
    if (entity.kind !== 'struct') continue;
    const plural = humanizeEntityLabel(entity.name, rtl);
    const singular = humanizeEntitySingularLabel(entity.name, rtl);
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
  lines.push(
    '  };',
    `  const STORAGE_KEY = 'drs_app_state_' + PROJECT_NAME;`,
    '  const ENTITY_NAMES = Object.keys(ENTITIES);',
    '  const state = {',
    '    records: {},',
    '    queries: {},',
    '    boolFilters: {},',
    '    editingUid: {},',
    '    lastUpdatedUid: {},',
    '    nextUid: 1,',
    "    activeNav: ENTITY_NAMES.length > 0 ? ('entity:' + ENTITY_NAMES[0]) : 'overview'",
    '  };',
    '  function safeReadStorage() {',
    '    try {',
    '      var raw = window.localStorage ? window.localStorage.getItem(STORAGE_KEY) : null;',
    '      if (raw) return JSON.parse(raw);',
    '    } catch (_err) {}',
    "    if (window.__DRS_INITIAL_STATE__ && typeof window.__DRS_INITIAL_STATE__ === 'object') return window.__DRS_INITIAL_STATE__;",
    '    return null;',
    '  }',
    '  function safeWriteStorage() {',
    '    var payload = { records: state.records, nextUid: state.nextUid };',
    '    try { if (window.localStorage) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload)); } catch (_err) {}',
    "    try { if (window.parent && window.parent !== window) window.parent.postMessage({ type: 'drs-preview-save', key: STORAGE_KEY, payload: payload }, '*'); } catch (_err) {}",
    '  }',
    '  function clampNumber(val, f) {',
    '    var v = val;',
    "    if (f.kind === 'u64' && v < 0) v = 0;",
    '    if (f.rangeMin !== null && v < f.rangeMin) v = f.rangeMin;',
    '    if (f.rangeMax !== null && v > f.rangeMax) v = f.rangeMax;',
    "    if (f.kind === 'u64' || f.kind === 'i64') v = Math.round(v);",
    '    return v;',
    '  }',
    '  function fitString(val, f) {',
    "    var s = String(val || '');",
    "    while (f.minLen !== null && s.length < f.minLen) s = s + '0';",
    '    if (f.maxLen !== null && s.length > f.maxLen) s = s.slice(0, f.maxLen);',
    '    return s;',
    '  }',
    '  function pickSeedSamples(entityName) {',
    '    var lower = entityName.toLowerCase();',
    '    if (IS_RTL) {',
    "      if (lower.indexOf('product') !== -1) {",
    '        return [',
    "          { name: 'لوحة مفاتيح ميكانيكية', price: 245, quantity: 18, category: 'إلكترونيات', status: 'متوفر', is_active: true, sku: 'PRD-101' },",
    "          { name: 'شاشة عمل 27 بوصة', price: 1190, quantity: 7, category: 'شاشات', status: 'متوفر', is_active: true, sku: 'PRD-102' },",
    "          { name: 'فأرة لاسلكية مريحة', price: 135, quantity: 32, category: 'ملحقات', status: 'متوفر', is_active: true, sku: 'PRD-103' },",
    "          { name: 'سماعة عزل ضوضاء', price: 420, quantity: 2, category: 'صوتيات', status: 'كمية محدودة', is_active: false, sku: 'PRD-104' }",
    '        ];',
    '      }',
    "      if (lower.indexOf('customer') !== -1 || lower.indexOf('client') !== -1) {",
    '        return [',
    "          { name: 'خالد المنصور', phone: '0504812930', email: 'khaled@example.local', address: 'الرياض', is_active: true },",
    "          { name: 'سارة العتيبي', phone: '0559184721', email: 'sara@example.local', address: 'جدة', is_active: true },",
    "          { name: 'عبدالله القحطاني', phone: '0543309812', email: 'abdullah@example.local', address: 'الدمام', is_active: true },",
    "          { name: 'نورة الدوسري', phone: '0567741205', email: 'noura@example.local', address: 'الخبر', is_active: false }",
    '        ];',
    '      }',
    "      if (lower.indexOf('order') !== -1 || lower.indexOf('invoice') !== -1) {",
    '        return [',
    "          { name: 'لوحة مفاتيح ميكانيكية', title: 'طلب توريد مكتبي', quantity: 2, price: 245, total: 490, amount: 490, status: 'مكتمل', is_active: true },",
    "          { name: 'شاشة عمل 27 بوصة', title: 'تجهيز قسم التصميم', quantity: 1, price: 1190, total: 1190, amount: 1190, status: 'قيد التنفيذ', is_active: true },",
    "          { name: 'فأرة لاسلكية مريحة', title: 'طلب ملحقات سريع', quantity: 4, price: 135, total: 540, amount: 540, status: 'مكتمل', is_active: true }",
    '        ];',
    '      }',
    "      if (lower.indexOf('task') !== -1) {",
    '        return [',
    "          { title: 'مراجعة جرد المستودع', name: 'مراجعة جرد المستودع', completed: true, is_active: true, notes: 'تمت مطابقة جميع الأصناف', tags: 'جرد, شهري' },",
    "          { title: 'تحديث قائمة الأسعار', name: 'تحديث قائمة الأسعار', completed: false, is_active: true, notes: 'بانتظار اعتماد المورد', tags: 'مبيعات' },",
    "          { title: 'إعداد التقرير المالي', name: 'إعداد التقرير المالي', completed: true, is_active: true, notes: 'جاهز للمراجعة', tags: 'مالية' },",
    "          { title: 'متابعة شحنات العملاء', name: 'متابعة شحنات العملاء', completed: false, is_active: false, notes: 'مجدولة للغد', tags: 'شحن' }",
    '        ];',
    '      }',
    "      if (lower.indexOf('ledger') !== -1 || lower.indexOf('entry') !== -1) {",
    '        return [',
    "          { entry_id: 'REF-1001', name: 'توريد أجهزة مكتبية', amount_cents: 45000, tags: 'مشتريات, أصول', is_active: true },",
    "          { entry_id: 'REF-1002', name: 'مبيعات التجزئة اليومية', amount_cents: 82500, tags: 'إيرادات', is_active: true },",
    "          { entry_id: 'REF-1003', name: 'صيانة خوادم محلية', amount_cents: 19000, tags: 'تشغيل', is_active: true }",
    '        ];',
    '      }',
    "      if (lower.indexOf('employee') !== -1) {",
    '        return [',
    "          { name: 'أحمد السالم', phone: '0501122334', email: 'ahmed@example.local', status: 'على رأس العمل', is_active: true },",
    "          { name: 'ريم الحربي', phone: '0552233445', email: 'reem@example.local', status: 'على رأس العمل', is_active: true },",
    "          { name: 'فيصل الشمري', phone: '0543344556', email: 'faisal@example.local', status: 'إجازة', is_active: false }",
    '        ];',
    '      }',
    "      if (lower.indexOf('book') !== -1) {",
    '        return [',
    "          { title: 'هندسة البرمجيات الحديثة', name: 'د. طارق منصور', price: 95, quantity: 12, is_active: true },",
    "          { title: 'تصميم الأنظمة الموثوقة', name: 'م. هدى الشريف', price: 120, quantity: 8, is_active: true },",
    "          { title: 'مدخل إلى الخوارزميات', name: 'د. مازن العلي', price: 140, quantity: 5, is_active: true }",
    '        ];',
    '      }',
    '      return [',
    "        { name: 'سجل تجهيز رئيسي', title: 'بيانات تشغيل أساسية', entry_id: 'REC-101', price: 350, amount: 350, quantity: 12, weight: 2.5, speed: 15, is_active: true, completed: true, status: 'نشط' },",
    "        { name: 'حزمة صيانة دورية', title: 'مراجعة الأداء المحلي', entry_id: 'REC-102', price: 620, amount: 620, quantity: 6, weight: 4.0, speed: 22, is_active: true, completed: false, status: 'نشط' },",
    "        { name: 'أرشيف مراجعة الربع', title: 'تدقيق البيانات المحفوظة', entry_id: 'REC-103', price: 180, amount: 180, quantity: 20, weight: 1.8, speed: 9, is_active: false, completed: true, status: 'مؤرشف' }",
    '      ];',
    '    }',
    "    if (lower.indexOf('product') !== -1) {",
    '      return [',
    "        { name: 'Mechanical Keyboard', price: 129, quantity: 18, category: 'Peripherals', status: 'In Stock', is_active: true, sku: 'PRD-101' },",
    "        { name: '27-inch Studio Monitor', price: 449, quantity: 7, category: 'Displays', status: 'In Stock', is_active: true, sku: 'PRD-102' },",
    "        { name: 'Ergonomic Wireless Mouse', price: 65, quantity: 32, category: 'Accessories', status: 'In Stock', is_active: true, sku: 'PRD-103' },",
    "        { name: 'Noise Cancelling Headset', price: 199, quantity: 2, category: 'Audio', status: 'Low Stock', is_active: false, sku: 'PRD-104' }",
    '      ];',
    '    }',
    "    if (lower.indexOf('task') !== -1) {",
    '      return [',
    "        { title: 'Audit monthly inventory', name: 'Audit monthly inventory', completed: true, is_active: true, notes: 'All counts verified', tags: 'ops, monthly' },",
    "        { title: 'Update vendor price sheet', name: 'Update vendor price sheet', completed: false, is_active: true, notes: 'Pending approval', tags: 'sales' },",
    "        { title: 'Prepare quarterly report', name: 'Prepare quarterly report', completed: true, is_active: true, notes: 'Ready for review', tags: 'finance' }",
    '      ];',
    '    }',
    '    return [',
    "      { name: 'Primary Workspace Entry', title: 'Core Local Record', entry_id: 'REC-101', price: 240, amount: 240, amount_cents: 24000, quantity: 12, phone: '555-0141', email: 'ops@example.local', is_active: true, completed: true, tags: 'core, local' },",
    "      { name: 'Quarterly Inventory Batch', title: 'Verified Audit Item', entry_id: 'REC-102', price: 510, amount: 510, amount_cents: 51000, quantity: 6, phone: '555-0182', email: 'audit@example.local', is_active: true, completed: false, tags: 'audit' },",
    "      { name: 'Archived Service Log', title: 'Historical Snapshot', entry_id: 'REC-103', price: 120, amount: 120, amount_cents: 12000, quantity: 20, phone: '555-0199', email: 'archive@example.local', is_active: false, completed: true, tags: 'archive' }",
    '    ];',
    '  }',
    '  function buildSeedRecords(entityName) {',
    '    var fields = ENTITIES[entityName] || [];',
    '    var samples = pickSeedSamples(entityName);',
    '    return samples.map(function (sample, idx) {',
    '      var rec = { _uid: state.nextUid++ };',
    '      fields.forEach(function (f) {',
    '        var key = f.name;',
    '        if (Object.prototype.hasOwnProperty.call(sample, key)) {',
    "          if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') rec[key] = clampNumber(Number(sample[key]), f);",
    "          else if (f.kind === 'bool') rec[key] = Boolean(sample[key]);",
    '          else rec[key] = fitString(sample[key], f);',
    '          return;',
    '        }',
    "        if (f.kind === 'bool') rec[key] = idx < 2;",
    "        else if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {",
    "          if (key === 'id') rec[key] = clampNumber(idx + 1, f);",
    "          else if (key.indexOf('price') !== -1 || key.indexOf('amount') !== -1 || key.indexOf('total') !== -1) rec[key] = clampNumber((idx + 1) * 150, f);",
    "          else if (key.indexOf('qty') !== -1 || key.indexOf('quantity') !== -1 || key.indexOf('stock') !== -1 || key.indexOf('count') !== -1) rec[key] = clampNumber((idx + 1) * 5, f);",
    '          else rec[key] = clampNumber((idx + 1) * 10, f);',
    "        } else if (key.indexOf('phone') !== -1) rec[key] = fitString('050123456' + String(idx + 1), f);",
    "        else if (key.indexOf('email') !== -1) rec[key] = fitString('user' + String(idx + 1) + '@example.local', f);",
    "        else if (key.indexOf('id') !== -1 || key.indexOf('code') !== -1 || key.indexOf('sku') !== -1) rec[key] = fitString('REF-' + String(101 + idx), f);",
    "        else if (IS_RTL) rec[key] = fitString((f.label || 'بيان') + ' ' + String(idx + 1), f);",
    "        else rec[key] = fitString((f.label || 'Item') + ' ' + String(idx + 1), f);",
    '      });',
    '      return rec;',
    '    });',
    '  }',
    '  function resetAllSeedData(notify) {',
    '    state.nextUid = 1;',
    '    ENTITY_NAMES.forEach(function (name) {',
    '      state.records[name] = buildSeedRecords(name);',
    "      state.queries[name] = '';",
    "      state.boolFilters[name] = 'all';",
    '      state.editingUid[name] = null;',
    '    });',
    '    safeWriteStorage();',
    '    renderAll();',
    "    if (notify) showToast(IS_RTL ? 'تمت استعادة البيانات التجريبية' : 'Demo data restored');",
    '  }',
    '  function initState() {',
    '    var saved = safeReadStorage();',
    '    var loadedValid = false;',
    "    if (saved && saved.records && typeof saved.records === 'object') {",
    '      var hasAll = ENTITY_NAMES.every(function (name) { return Array.isArray(saved.records[name]); });',
    '      if (hasAll) {',
    '        var maxUid = Number(saved.nextUid) || 1;',
    '        ENTITY_NAMES.forEach(function (name) {',
    '          state.records[name] = saved.records[name].map(function (r) {',
    '            var copy = Object.assign({}, r);',
    '            if (!copy._uid) copy._uid = maxUid++;',
    '            else if (Number(copy._uid) >= maxUid) maxUid = Number(copy._uid) + 1;',
    '            return copy;',
    '          });',
    "          state.queries[name] = '';",
    "          state.boolFilters[name] = 'all';",
    '          state.editingUid[name] = null;',
    '        });',
    '        state.nextUid = maxUid;',
    '        loadedValid = true;',
    '      }',
    '    }',
    '    if (!loadedValid) resetAllSeedData(false);',
    '  }',
    '  var toastTimer = null;',
    '  var undoHandler = null;',
    '  function showToast(msg, onUndo) {',
    "    var toastEl = document.getElementById('app-toast');",
    "    var msgEl = document.getElementById('app-toast-msg');",
    "    var undoBtn = document.getElementById('app-toast-undo');",
    '    if (!toastEl || !msgEl) return;',
    '    msgEl.textContent = msg;',
    "    undoHandler = typeof onUndo === 'function' ? onUndo : null;",
    '    if (undoBtn) {',
    "      if (undoHandler) undoBtn.classList.remove('is-hidden');",
    "      else undoBtn.classList.add('is-hidden');",
    '    }',
    "    toastEl.classList.add('is-visible');",
    '    if (toastTimer) clearTimeout(toastTimer);',
    "    toastTimer = setTimeout(function () { toastEl.classList.remove('is-visible'); undoHandler = null; }, onUndo ? 4800 : 2500);",
    '  }',
    "  var undoBtnEl = document.getElementById('app-toast-undo');",
    '  if (undoBtnEl) {',
    "    undoBtnEl.addEventListener('click', function () {",
    '      if (undoHandler) {',
    '        var fn = undoHandler;',
    '        undoHandler = null;',
    '        fn();',
    "        var toastEl = document.getElementById('app-toast');",
    "        if (toastEl) toastEl.classList.remove('is-visible');",
    '      }',
    '    });',
    '  }',
    '  function formatNumber(n) {',
    "    if (!Number.isFinite(n)) return '0';",
    "    if (Number.isInteger(n)) return n.toLocaleString(IS_RTL ? 'ar-EG' : 'en-US');",
    "    return n.toLocaleString(IS_RTL ? 'ar-EG' : 'en-US', { maximumFractionDigits: 2 });",
    '  }',
    '  function formatCount(n) {',
    "    if (IS_RTL) return n === 1 ? 'عنصر واحد' : String(n) + ' عناصر';",
    "    return n === 1 ? '1 item' : String(n) + ' items';",
    '  }',
    '  function formatCellValue(field, value) {',
    "    if (field.kind === 'bool') {",
    "      if (IS_RTL) return value ? 'نعم' : 'لا';",
    "      return value ? 'Yes' : 'No';",
    '    }',
    "    return String(value === undefined || value === null ? '' : value);",
    '  }',
    '  function computeEntityMetrics(entityName, rows) {',
    '    var fields = ENTITIES[entityName] || [];',
    "    var priceField = fields.find(function (f) { return f.name === 'price' || f.name === 'amount' || f.name === 'total' || f.name === 'amount_cents'; });",
    "    var qtyField = fields.find(function (f) { return f.name === 'quantity' || f.name === 'stock' || f.name === 'count'; });",
    "    var boolField = fields.find(function (f) { return f.kind === 'bool'; });",
    '    var totalValue = 0, totalQty = 0, activeCount = 0, lowStock = 0;',
    '    rows.forEach(function (row) {',
    '      var p = priceField ? Number(row[priceField.name] || 0) : 0;',
    '      var q = qtyField ? Number(row[qtyField.name] || 0) : 1;',
    "      if (priceField) totalValue += qtyField && priceField.name === 'price' ? (p * q) : p;",
    '      if (qtyField) { totalQty += q; if (q <= 3) lowStock += 1; }',
    '      if (boolField && row[boolField.name]) activeCount += 1;',
    '    });',
    '    return { count: rows.length, hasValue: Boolean(priceField), totalValue: totalValue, hasQty: Boolean(qtyField), totalQty: totalQty, lowStock: lowStock, hasBool: Boolean(boolField), activeCount: activeCount };',
    '  }',
    '  function renderKpiStrip() {',
    "    var strip = document.getElementById('kpi-strip');",
    '    if (!strip) return;',
    "    strip.textContent = '';",
    '    var totalRecords = 0, grandValue = 0, hasAnyValue = false, totalActive = 0, totalWithBool = 0, totalLowStock = 0, hasAnyQty = false;',
    '    ENTITY_NAMES.forEach(function (name) {',
    '      var rows = state.records[name] || [];',
    '      totalRecords += rows.length;',
    '      var m = computeEntityMetrics(name, rows);',
    '      if (m.hasValue) { hasAnyValue = true; grandValue += m.totalValue; }',
    '      if (m.hasQty) { hasAnyQty = true; totalLowStock += m.lowStock; }',
    '      if (m.hasBool) { totalActive += m.activeCount; totalWithBool += m.count; }',
    '    });',
    "    var cards = [{ label: IS_RTL ? 'إجمالي السجلات' : 'Total Records', value: formatNumber(totalRecords) }];",
    "    if (hasAnyValue) cards.push({ label: IS_RTL ? 'القيمة الإجمالية' : 'Total Value', value: formatNumber(grandValue) });",
    "    if (totalWithBool > 0) cards.push({ label: IS_RTL ? 'الحالات النشطة' : 'Active Items', value: formatNumber(totalActive) + ' / ' + formatNumber(totalWithBool) });",
    "    if (hasAnyQty) cards.push({ label: IS_RTL ? 'تنبيهات نقص المخزون' : 'Low Stock Alerts', value: formatNumber(totalLowStock) });",
    "    else cards.push({ label: IS_RTL ? 'الأقسام النشطة' : 'Sections', value: formatNumber(ENTITY_NAMES.length) });",
    '    cards.forEach(function (c) {',
    "      var card = document.createElement('div'); card.className = 'kpi-card';",
    "      var lbl = document.createElement('span'); lbl.className = 'kpi-label'; lbl.textContent = c.label;",
    "      var val = document.createElement('strong'); val.className = 'kpi-value'; val.textContent = c.value;",
    '      card.appendChild(lbl); card.appendChild(val); strip.appendChild(card);',
    '    });',
    '  }',
    '  function renderOverviewPanel() {',
    "    var grid = document.getElementById('overview-grid');",
    '    if (!grid) return;',
    "    grid.textContent = '';",
    '    ENTITY_NAMES.forEach(function (name) {',
    '      var rows = state.records[name] || [];',
    '      var m = computeEntityMetrics(name, rows);',
    "      var card = document.createElement('div'); card.className = 'overview-entity-card';",
    "      var title = document.createElement('strong'); title.textContent = (ENTITY_LABELS[name] && ENTITY_LABELS[name].plural) || name;",
    '      card.appendChild(title);',
    "      var line1 = document.createElement('div'); line1.className = 'entity-card-row';",
    "      var l1a = document.createElement('span'); l1a.className = 'entity-card-label'; l1a.textContent = IS_RTL ? 'عدد العناصر' : 'Items';",
    "      var l1b = document.createElement('strong'); l1b.textContent = formatNumber(m.count);",
    '      line1.appendChild(l1a); line1.appendChild(l1b); card.appendChild(line1);',
    '      if (m.hasValue) {',
    "        var line2 = document.createElement('div'); line2.className = 'entity-card-row';",
    "        var l2a = document.createElement('span'); l2a.className = 'entity-card-label'; l2a.textContent = IS_RTL ? 'الإجمالي المحسوب' : 'Computed Total';",
    "        var l2b = document.createElement('strong'); l2b.textContent = formatNumber(m.totalValue);",
    '        line2.appendChild(l2a); line2.appendChild(l2b); card.appendChild(line2);',
    '      }',
    "      var openBtn = document.createElement('button'); openBtn.type = 'button'; openBtn.className = 'ghost-btn';",
    "      openBtn.textContent = IS_RTL ? 'فتح القسم' : 'Open Section';",
    "      openBtn.addEventListener('click', function () { setActiveNav('entity:' + name); });",
    '      card.appendChild(openBtn); grid.appendChild(card);',
    '    });',
    '  }',
    '  function populateOperationSelects() {',
    "    document.querySelectorAll('select[data-op-record]').forEach(function (sel) {",
    "      var entityName = sel.getAttribute('data-op-entity') || '';",
    '      var rows = state.records[entityName] || [];',
    '      var fields = ENTITIES[entityName] || [];',
    "      var displayField = fields.find(function (f) { return f.kind === 'string'; }) || fields[0];",
    '      var prevVal = sel.value;',
    "      sel.textContent = '';",
    '      if (rows.length === 0) {',
    "        var emptyOpt = document.createElement('option'); emptyOpt.value = '';",
    "        emptyOpt.textContent = IS_RTL ? 'لا توجد عناصر' : 'No records'; sel.appendChild(emptyOpt); return;",
    '      }',
    '      rows.forEach(function (row, idx) {',
    "        var opt = document.createElement('option'); opt.value = String(row._uid);",
    "        var label = displayField ? String(row[displayField.name] || '') : '';",
    "        opt.textContent = label || ((IS_RTL ? 'سجل #' : 'Item #') + String(idx + 1)); sel.appendChild(opt);",
    '      });',
    '      if (prevVal) sel.value = prevVal;',
    '    });',
    '  }',
    '  function startEditRecord(entityName, uid) {',
    '    var rows = state.records[entityName] || [];',
    '    var row = rows.find(function (r) { return r._uid === uid; });',
    '    var form = document.querySelector(\'.entity-form[data-entity="\' + entityName + \'"]\');',
    '    if (!row || !form) return;',
    '    state.editingUid[entityName] = uid;',
    "    form.classList.remove('is-collapsed'); form.classList.add('is-editing');",
    '    var toggleBtn = document.querySelector(\'.toggle-form-btn[data-toggle-form="\' + entityName + \'"]\');',
    "    if (toggleBtn) toggleBtn.textContent = IS_RTL ? 'إخفاء النموذج' : 'Hide Form';",
    '    (ENTITIES[entityName] || []).forEach(function (f) {',
    '      var input = form.elements.namedItem(f.name);',
    '      if (!input) return;',
    "      if (f.kind === 'bool') input.checked = Boolean(row[f.name]);",
    "      else input.value = row[f.name] === undefined || row[f.name] === null ? '' : String(row[f.name]);",
    '    });',
    '    var singular = (ENTITY_LABELS[entityName] && ENTITY_LABELS[entityName].singular) || entityName;',
    '    var titleEl = document.querySelector(\'[data-form-title-for="\' + entityName + \'"]\');',
    "    if (titleEl) titleEl.textContent = (IS_RTL ? 'تعديل ' : 'Edit ') + singular;",
    '    var submitBtn = document.querySelector(\'[data-submit-for="\' + entityName + \'"]\');',
    "    if (submitBtn) submitBtn.textContent = IS_RTL ? 'حفظ التعديلات' : 'Update';",
    '    var cancelBtn = document.querySelector(\'[data-cancel-edit="\' + entityName + \'"]\');',
    "    if (cancelBtn) cancelBtn.classList.remove('is-hidden');",
    "    var fbEl = form.querySelector('.form-feedback');",
    "    if (fbEl) { fbEl.className = 'form-feedback'; fbEl.textContent = ''; }",
    "    setActiveNav('entity:' + entityName);",
    "    var firstInput = form.querySelector('input'); if (firstInput) firstInput.focus();",
    '  }',
    '  function cancelEditRecord(entityName) {',
    '    var form = document.querySelector(\'.entity-form[data-entity="\' + entityName + \'"]\');',
    '    state.editingUid[entityName] = null;',
    '    if (!form) return;',
    "    form.classList.remove('is-editing'); form.reset();",
    '    var singular = (ENTITY_LABELS[entityName] && ENTITY_LABELS[entityName].singular) || entityName;',
    '    var titleEl = document.querySelector(\'[data-form-title-for="\' + entityName + \'"]\');',
    "    if (titleEl) titleEl.textContent = (IS_RTL ? 'إضافة ' : 'Add ') + singular;",
    '    var submitBtn = document.querySelector(\'[data-submit-for="\' + entityName + \'"]\');',
    "    if (submitBtn) submitBtn.textContent = IS_RTL ? 'إضافة' : 'Save';",
    '    var cancelBtn = document.querySelector(\'[data-cancel-edit="\' + entityName + \'"]\');',
    "    if (cancelBtn) cancelBtn.classList.add('is-hidden');",
    '  }',
    '  function deleteRecordWithUndo(entityName, uid) {',
    '    var rows = state.records[entityName] || [];',
    '    var idx = rows.findIndex(function (r) { return r._uid === uid; });',
    '    if (idx === -1) return;',
    '    var removed = rows.splice(idx, 1)[0];',
    '    if (state.editingUid[entityName] === uid) cancelEditRecord(entityName);',
    '    safeWriteStorage(); renderAll();',
    "    showToast(IS_RTL ? 'تم الحذف' : 'Deleted', function () {",
    '      var list = state.records[entityName] || [];',
    '      list.splice(Math.min(idx, list.length), 0, removed);',
    '      state.lastUpdatedUid[entityName] = removed._uid;',
    "      safeWriteStorage(); renderAll(); showToast(IS_RTL ? 'تم التراجع عن الحذف' : 'Restored item');",
    '    });',
    '  }',
    '  function renderEntityView(entityName) {',
    '    var fields = ENTITIES[entityName] || [];',
    '    var rows = state.records[entityName] || [];',
    "    var q = (state.queries[entityName] || '').trim().toLowerCase();",
    "    var bFilter = state.boolFilters[entityName] || 'all';",
    "    var primaryBool = fields.find(function (f) { return f.kind === 'bool'; });",
    '    var navBadge = document.querySelector(\'[data-nav-count="\' + entityName + \'"]\');',
    '    if (navBadge) navBadge.textContent = String(rows.length);',
    '    var filtered = rows.filter(function (row) {',
    "      if (primaryBool && bFilter !== 'all') { if (Boolean(row[primaryBool.name]) !== (bFilter === 'true')) return false; }",
    '      if (!q) return true;',
    '      return fields.some(function (f) { return formatCellValue(f, row[f.name]).toLowerCase().indexOf(q) !== -1; });',
    '    });',
    '    var countEl = document.querySelector(\'[data-count-for="\' + entityName + \'"]\');',
    '    if (countEl) countEl.textContent = formatCount(filtered.length);',
    '    var emptyEl = document.querySelector(\'[data-empty-for="\' + entityName + \'"]\');',
    "    if (emptyEl) emptyEl.style.display = filtered.length === 0 ? 'block' : 'none';",
    '    var summaryEl = document.querySelector(\'[data-summary-for="\' + entityName + \'"]\');',
    '    if (summaryEl) {',
    '      var metrics = computeEntityMetrics(entityName, filtered);',
    '      var summaryItems = [];',
    "      if (metrics.hasValue) summaryItems.push({ label: IS_RTL ? 'الإجمالي: ' : 'Total: ', val: formatNumber(metrics.totalValue) });",
    "      if (metrics.hasQty) summaryItems.push({ label: IS_RTL ? 'إجمالي الكمية: ' : 'Total Qty: ', val: formatNumber(metrics.totalQty) });",
    "      if (metrics.hasBool) summaryItems.push({ label: IS_RTL ? 'نشط: ' : 'Active: ', val: formatNumber(metrics.activeCount) });",
    "      summaryEl.textContent = '';",
    '      if (summaryItems.length > 0 && filtered.length > 0) {',
    '        summaryItems.forEach(function (item, idx) {',
    "          if (idx > 0) summaryEl.appendChild(document.createTextNode(' · '));",
    "          var wrapSpan = document.createElement('span'); wrapSpan.appendChild(document.createTextNode(item.label));",
    "          var strongEl = document.createElement('strong'); strongEl.textContent = item.val;",
    '          wrapSpan.appendChild(strongEl); summaryEl.appendChild(wrapSpan);',
    '        });',
    "        summaryEl.classList.remove('is-hidden');",
    "      } else { summaryEl.classList.add('is-hidden'); }",
    '    }',
    '    var updatedUid = state.lastUpdatedUid[entityName];',
    '    function buildBoolToggle(f, row) {',
    "      var badge = document.createElement('button'); badge.type = 'button';",
    '      var isYes = Boolean(row[f.name]);',
    "      badge.className = 'status-toggle-btn ' + (isYes ? 'is-yes' : 'is-no');",
    '      badge.textContent = formatCellValue(f, isYes);',
    "      badge.addEventListener('click', function () { row[f.name] = !Boolean(row[f.name]); state.lastUpdatedUid[entityName] = row._uid; safeWriteStorage(); renderAll(); showToast(IS_RTL ? 'تم تحديث الحالة' : 'Status updated'); });",
    '      return badge;',
    '    }',
    '    function buildActions(row) {',
    "      var wrap = document.createElement('div'); wrap.className = 'row-actions';",
    "      var editBtn = document.createElement('button'); editBtn.type = 'button'; editBtn.className = 'row-edit-btn'; editBtn.textContent = IS_RTL ? 'تعديل' : 'Edit';",
    "      editBtn.addEventListener('click', function () { startEditRecord(entityName, row._uid); });",
    "      var delBtn = document.createElement('button'); delBtn.type = 'button'; delBtn.className = 'row-del-btn'; delBtn.textContent = IS_RTL ? 'حذف' : 'Delete';",
    "      delBtn.addEventListener('click', function () { deleteRecordWithUndo(entityName, row._uid); });",
    '      wrap.appendChild(editBtn); wrap.appendChild(delBtn); return wrap;',
    '    }',
    "    if (PRESET === 'card_grid') {",
    '      var grid = document.querySelector(\'[data-entity-cards="\' + entityName + \'"]\');',
    '      if (!grid) return;',
    "      grid.textContent = '';",
    '      filtered.forEach(function (row) {',
    "        var card = document.createElement('article');",
    "        card.className = 'entity-card row-enter' + (row._uid === updatedUid ? ' row-updated' : '');",
    '        fields.forEach(function (f) {',
    "          var rowEl = document.createElement('div'); rowEl.className = 'entity-card-row';",
    "          var lbl = document.createElement('span'); lbl.className = 'entity-card-label'; lbl.textContent = f.label || f.name;",
    '          rowEl.appendChild(lbl);',
    "          if (f.kind === 'bool') rowEl.appendChild(buildBoolToggle(f, row));",
    "          else { var val = document.createElement('strong'); val.textContent = formatCellValue(f, row[f.name]); rowEl.appendChild(val); }",
    '          card.appendChild(rowEl);',
    '        });',
    '        card.appendChild(buildActions(row)); grid.appendChild(card);',
    '      });',
    '      state.lastUpdatedUid[entityName] = null; return;',
    '    }',
    '    var tbody = document.querySelector(\'[data-entity-table="\' + entityName + \'"] tbody\');',
    '    if (!tbody) return;',
    "    tbody.textContent = '';",
    '    filtered.forEach(function (row) {',
    "      var tr = document.createElement('tr');",
    "      tr.className = 'row-enter' + (row._uid === updatedUid ? ' row-updated' : '');",
    '      fields.forEach(function (f) {',
    "        var td = document.createElement('td');",
    "        if (f.kind === 'bool') td.appendChild(buildBoolToggle(f, row));",
    '        else td.textContent = formatCellValue(f, row[f.name]);',
    '        tr.appendChild(td);',
    '      });',
    "      var actionTd = document.createElement('td'); actionTd.appendChild(buildActions(row)); tr.appendChild(actionTd);",
    '      tbody.appendChild(tr);',
    '    });',
    '    state.lastUpdatedUid[entityName] = null;',
    '  }',
    '  function renderAll() { ENTITY_NAMES.forEach(renderEntityView); renderKpiStrip(); renderOverviewPanel(); populateOperationSelects(); }',
    '  function setActiveNav(target) {',
    '    state.activeNav = target;',
    "    document.querySelectorAll('[data-nav-target]').forEach(function (btn) {",
    "      if (btn.getAttribute('data-nav-target') === target) btn.classList.add('is-active'); else btn.classList.remove('is-active');",
    '    });',
    "    document.querySelectorAll('[data-panel]').forEach(function (sec) {",
    "      if (sec.getAttribute('data-panel') === target) sec.classList.remove('is-hidden'); else sec.classList.add('is-hidden');",
    '    });',
    '  }',
    '  function applyOrderInventorySideEffects(entityName, record, isNew) {',
    '    if (!isNew) return null;',
    "    if (entityName.toLowerCase().indexOf('order') === -1) return null;",
    "    var prodEntity = ENTITY_NAMES.find(function (n) { var l = n.toLowerCase(); return l === 'product' || l === 'item' || l === 'warehouseitem' || l === 'inventoryitem'; });",
    '    if (!prodEntity) return null;',
    '    var products = state.records[prodEntity] || [];',
    '    if (products.length === 0) return null;',
    '    var orderQty = Number(record.quantity || record.qty || record.count || 1);',
    '    if (!Number.isFinite(orderQty) || orderQty <= 0) orderQty = 1;',
    "    var searchName = String(record.product || record.name || record.title || '').trim().toLowerCase();",
    "    var targetProd = products.find(function (p) { var pn = String(p.name || p.title || '').trim().toLowerCase(); return searchName && pn && (pn.indexOf(searchName) !== -1 || searchName.indexOf(pn) !== -1); }) || products[0];",
    '    if (!targetProd) return null;',
    "    var qtyKey = Object.prototype.hasOwnProperty.call(targetProd, 'quantity') ? 'quantity' : Object.prototype.hasOwnProperty.call(targetProd, 'stock') ? 'stock' : null;",
    '    if (qtyKey) {',
    '      var available = Number(targetProd[qtyKey] || 0);',
    "      if (available < orderQty) return { error: IS_RTL ? 'الكمية المطلوبة غير متوفرة في المخزون (' + String(available) + ')' : 'Insufficient stock available (' + String(available) + ')' };",
    '      targetProd[qtyKey] = available - orderQty;',
    "      if (targetProd[qtyKey] === 0 && Object.prototype.hasOwnProperty.call(targetProd, 'is_active')) targetProd.is_active = false;",
    '    }',
    '    var unitPrice = Number(targetProd.price || 0);',
    '    if (unitPrice > 0) {',
    "      if (Object.prototype.hasOwnProperty.call(record, 'total') && (!record.total || Number(record.total) === 0)) record.total = unitPrice * orderQty;",
    "      if (Object.prototype.hasOwnProperty.call(record, 'amount') && (!record.amount || Number(record.amount) === 0)) record.amount = unitPrice * orderQty;",
    '    }',
    '    return { updatedProduct: targetProd.name || prodEntity };',
    '  }',
    '  function validateAndBuildRecord(form, entityName) {',
    '    var fields = ENTITIES[entityName] || [];',
    '    var rows = state.records[entityName] || [];',
    '    var record = {};',
    '    for (var i = 0; i < fields.length; i += 1) {',
    '      var f = fields[i];',
    '      var fname = f.label || f.name;',
    '      var input = form.elements.namedItem(f.name);',
    '      if (!input) continue;',
    "      if (f.kind === 'bool') { record[f.name] = Boolean(input.checked); continue; }",
    "      var raw = String(input.value || '').trim();",
    "      if (f.name === 'id' && raw.length === 0 && (f.kind === 'u64' || f.kind === 'i64')) {",
    '        var maxId = rows.reduce(function (acc, r) { return Math.max(acc, Number(r.id || 0)); }, 0);',
    '        record[f.name] = maxId + 1; continue;',
    '      }',
    "      if (f.required && !f.isOption && !f.isVec && raw.length === 0) return { error: (IS_RTL ? 'يرجى إدخال: ' : 'Please enter ') + fname };",
    "      if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {",
    '        if (raw.length === 0) { record[f.name] = 0; continue; }',
    '        var num = Number(raw);',
    "        if (!Number.isFinite(num)) return { error: (IS_RTL ? 'يرجى إدخال رقم صحيح في ' : 'Invalid number in ') + fname };",
    "        if ((f.kind === 'u64' || f.kind === 'i64') && !Number.isInteger(num)) return { error: (IS_RTL ? 'يجب أن يكون عدداً صحيحاً: ' : 'Must be a whole number: ') + fname };",
    "        if (f.kind === 'u64' && num < 0) return { error: (IS_RTL ? 'لا يمكن أن يكون سالباً: ' : 'Cannot be negative: ') + fname };",
    "        if (f.rangeMin !== null && num < f.rangeMin) return { error: fname + (IS_RTL ? ' أقل من الحد المسموح ' : ' must be at least ') + String(f.rangeMin) };",
    "        if (f.rangeMax !== null && num > f.rangeMax) return { error: fname + (IS_RTL ? ' أكبر من الحد المسموح ' : ' must be at most ') + String(f.rangeMax) };",
    '        record[f.name] = num;',
    '      } else {',
    "        if (f.nonEmpty && raw.length === 0) return { error: (IS_RTL ? 'هذا الحقل مطلوب: ' : 'Required: ') + fname };",
    "        if (f.minLen !== null && raw.length > 0 && raw.length < f.minLen) return { error: fname + (IS_RTL ? ' قصير جداً' : ' is too short') };",
    "        if (f.maxLen !== null && raw.length > f.maxLen) return { error: fname + (IS_RTL ? ' طويل جداً' : ' is too long') };",
    '        record[f.name] = raw;',
    '      }',
    '    }',
    '    return { record: record };',
    '  }',
    '  function showOpResult(text) {',
    "    var box = document.getElementById('op-result-box');",
    "    if (box) { box.textContent = text; box.classList.remove('is-hidden'); }",
    '  }',
    '  function executeOperation(opName, targetUid, paramInputs) {',
    "    var meta = OPERATIONS[opName] || { inputEntity: '', label: opName };",
    "    var entityName = meta.inputEntity || ENTITY_NAMES[0] || '';",
    '    var rows = state.records[entityName] || [];',
    '    var fields = ENTITIES[entityName] || [];',
    "    if (opName.indexOf('create_') === 0 || opName.indexOf('add_') === 0) {",
    "      setActiveNav('entity:' + entityName); cancelEditRecord(entityName);",
    '      var form = document.querySelector(\'.entity-form[data-entity="\' + entityName + \'"]\');',
    "      if (form) { form.classList.remove('is-collapsed'); var firstInput = form.querySelector('input'); if (firstInput) firstInput.focus(); }",
    '      return;',
    '    }',
    "    if (opName.indexOf('find_') === 0 || opName.indexOf('search_') === 0 || opName.indexOf('list_') === 0) {",
    "      setActiveNav('entity:' + entityName);",
    '      var searchEl = document.querySelector(\'.search-input[data-search-for="\' + entityName + \'"]\');',
    '      if (paramInputs && Object.keys(paramInputs).length > 0) {',
    "        var firstVal = String(paramInputs[Object.keys(paramInputs)[0]] || '');",
    '        state.queries[entityName] = firstVal; if (searchEl) searchEl.value = firstVal; renderEntityView(entityName);',
    '      }',
    '      if (searchEl) searchEl.focus(); return;',
    '    }',
    "    if (opName.indexOf('update_') === 0 || opName.indexOf('edit_') === 0) {",
    '      var editTarget = rows.find(function (r) { return r._uid === targetUid; }) || rows[0];',
    "      if (!editTarget) { showToast(IS_RTL ? 'لا توجد عناصر للتعديل' : 'No items to update'); return; }",
    '      startEditRecord(entityName, editTarget._uid); return;',
    '    }',
    "    if (opName.indexOf('delete_') === 0 || opName.indexOf('remove_') === 0) {",
    '      var delTarget = rows.find(function (r) { return r._uid === targetUid; }) || rows[rows.length - 1];',
    "      if (!delTarget) { showToast(IS_RTL ? 'لا توجد عناصر للحذف' : 'No items to delete'); return; }",
    '      deleteRecordWithUndo(entityName, delTarget._uid); return;',
    '    }',
    "    if (opName.indexOf('verify_') === 0 || opName.indexOf('validate_') === 0) {",
    '      var invalidCount = 0;',
    '      rows.forEach(function (r) {',
    '        fields.forEach(function (f) {',
    "          if (f.nonEmpty && !String(r[f.name] || '').trim()) invalidCount += 1;",
    "          if (f.kind === 'u64' && Number(r[f.name] || 0) < 0) invalidCount += 1;",
    '        });',
    '      });',
    '      var msg = invalidCount === 0',
    "        ? (IS_RTL ? 'تم فحص جميع السجلات (' + String(rows.length) + ') بنجاح وبدون أخطاء.' : 'Verified ' + String(rows.length) + ' records with zero issues.')",
    "        : (IS_RTL ? 'تم اكتشاف ' + String(invalidCount) + ' ملاحظات أثناء الفحص.' : 'Found ' + String(invalidCount) + ' validation issues.');",
    '      showOpResult(msg); showToast(msg); return;',
    '    }',
    '    var metrics = computeEntityMetrics(entityName, rows);',
    '    var summaryMsg = IS_RTL',
    "      ? meta.label + ' — السجلات: ' + formatNumber(metrics.count) + (metrics.hasValue ? ' · الإجمالي: ' + formatNumber(metrics.totalValue) : '')",
    "      : meta.label + ' — Records: ' + formatNumber(metrics.count) + (metrics.hasValue ? ' · Total: ' + formatNumber(metrics.totalValue) : '');",
    "    showOpResult(summaryMsg); showToast(IS_RTL ? 'تم تنفيذ العملية بنجاح' : 'Operation completed');",
    '  }',
    "  var themeBtn = document.getElementById('theme-toggle-btn');",
    '  function syncThemeButton() {',
    '    if (!themeBtn) return;',
    "    var current = document.documentElement.getAttribute('data-theme') || 'dark';",
    "    var isLight = current === 'light';",
    "    themeBtn.textContent = isLight ? (IS_RTL ? 'الوضع الداكن' : 'Dark Mode') : (IS_RTL ? 'الوضع الفاتح' : 'Light Mode');",
    '  }',
    '  if (themeBtn) {',
    '    syncThemeButton();',
    "    themeBtn.addEventListener('click', function () {",
    "      var current = document.documentElement.getAttribute('data-theme') || 'dark';",
    "      var next = current === 'light' ? 'dark' : 'light';",
    "      document.documentElement.setAttribute('data-theme', next); syncThemeButton();",
    '    });',
    '  }',
    "  var resetBtn = document.getElementById('reset-demo-btn');",
    "  if (resetBtn) resetBtn.addEventListener('click', function () { resetAllSeedData(true); });",
    "  var exportBtn = document.getElementById('export-json-btn');",
    '  if (exportBtn) {',
    "    exportBtn.addEventListener('click', function () {",
    '      var clean = {};',
    '      ENTITY_NAMES.forEach(function (name) {',
    '        clean[name] = (state.records[name] || []).map(function (row) { var copy = Object.assign({}, row); delete copy._uid; return copy; });',
    '      });',
    "      var blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });",
    '      var url = URL.createObjectURL(blob);',
    "      var a = document.createElement('a'); a.href = url; a.download = PROJECT_NAME + '-data.json';",
    '      document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);',
    "      showToast(IS_RTL ? 'تم تصدير البيانات محلياً' : 'Data exported locally');",
    '    });',
    '  }',
    "  var importBtn = document.getElementById('import-json-btn');",
    "  var importInput = document.getElementById('import-json-input');",
    '  if (importBtn && importInput) {',
    "    importBtn.addEventListener('click', function () { importInput.click(); });",
    "    importInput.addEventListener('change', function () {",
    '      var file = importInput.files && importInput.files[0]; if (!file) return;',
    '      var reader = new FileReader();',
    '      reader.onload = function () {',
    '        try {',
    "          var parsed = JSON.parse(String(reader.result || '{}'));",
    "          if (!parsed || typeof parsed !== 'object') throw new Error('invalid');",
    '          var importedAny = false;',
    '          ENTITY_NAMES.forEach(function (name) {',
    '            if (Array.isArray(parsed[name])) {',
    '              importedAny = true;',
    '              state.records[name] = parsed[name].map(function (r) { return Object.assign({}, r, { _uid: state.nextUid++ }); });',
    '            }',
    '          });',
    "          if (!importedAny) throw new Error('no entities');",
    "          safeWriteStorage(); renderAll(); showToast(IS_RTL ? 'تم استيراد البيانات بنجاح' : 'Data imported successfully');",
    "        } catch (_err) { showToast(IS_RTL ? 'ملف JSON غير صالح' : 'Invalid JSON data file'); }",
    "        importInput.value = '';",
    '      };',
    '      reader.readAsText(file);',
    '    });',
    '  }',
    "  document.querySelectorAll('[data-nav-target]').forEach(function (btn) {",
    "    btn.addEventListener('click', function () { var t = btn.getAttribute('data-nav-target') || ''; if (t) setActiveNav(t); });",
    '  });',
    "  document.querySelectorAll('.toggle-form-btn').forEach(function (btn) {",
    "    btn.addEventListener('click', function () {",
    "      var entityName = btn.getAttribute('data-toggle-form') || '';",
    '      var form = document.querySelector(\'.entity-form[data-entity="\' + entityName + \'"]\'); if (!form) return;',
    "      var collapsed = form.classList.toggle('is-collapsed');",
    "      btn.textContent = collapsed ? (IS_RTL ? 'إظهار النموذج' : 'Show Form') : (IS_RTL ? 'إخفاء النموذج' : 'Hide Form');",
    '    });',
    '  });',
    "  document.querySelectorAll('[data-cancel-edit]').forEach(function (btn) {",
    "    btn.addEventListener('click', function () { cancelEditRecord(btn.getAttribute('data-cancel-edit') || ''); });",
    '  });',
    "  document.querySelectorAll('.search-input').forEach(function (input) {",
    "    input.addEventListener('input', function () {",
    "      var entityName = input.getAttribute('data-search-for') || '';",
    "      state.queries[entityName] = input.value || ''; renderEntityView(entityName);",
    '    });',
    '  });',
    "  document.querySelectorAll('.filter-select').forEach(function (sel) {",
    "    sel.addEventListener('change', function () {",
    "      var entityName = sel.getAttribute('data-filter-for') || '';",
    "      state.boolFilters[entityName] = sel.value || 'all'; renderEntityView(entityName);",
    '    });',
    '  });',
    "  document.querySelectorAll('.entity-form').forEach(function (form) {",
    "    form.addEventListener('submit', function (evt) {",
    '      evt.preventDefault();',
    "      var entityName = form.getAttribute('data-entity') || '';",
    "      var fbEl = form.querySelector('.form-feedback');",
    '      var res = validateAndBuildRecord(form, entityName);',
    "      if (res.error) { if (fbEl) { fbEl.className = 'form-feedback is-error'; fbEl.textContent = res.error; } return; }",
    '      var editUid = state.editingUid[entityName];',
    '      if (editUid) {',
    '        var rows = state.records[entityName] || [];',
    '        var idx = rows.findIndex(function (r) { return r._uid === editUid; });',
    '        if (idx !== -1) { rows[idx] = Object.assign({ _uid: editUid }, res.record); state.lastUpdatedUid[entityName] = editUid; }',
    '        cancelEditRecord(entityName);',
    "        if (fbEl) { fbEl.className = 'form-feedback is-ok'; fbEl.textContent = IS_RTL ? 'تم التحديث بنجاح' : 'Updated successfully'; }",
    "        safeWriteStorage(); renderAll(); showToast(IS_RTL ? 'تم التحديث بنجاح' : 'Updated successfully'); return;",
    '      }',
    '      var sideEffect = applyOrderInventorySideEffects(entityName, res.record, true);',
    "      if (sideEffect && sideEffect.error) { if (fbEl) { fbEl.className = 'form-feedback is-error'; fbEl.textContent = sideEffect.error; } return; }",
    '      var newUid = state.nextUid++;',
    '      state.records[entityName].push(Object.assign({ _uid: newUid }, res.record));',
    '      state.lastUpdatedUid[entityName] = newUid;',
    "      if (fbEl) { fbEl.className = 'form-feedback is-ok'; fbEl.textContent = sideEffect ? (IS_RTL ? 'تم تسجيل الطلب وتحديث المخزون' : 'Order saved & stock updated') : (IS_RTL ? 'تمت الإضافة بنجاح' : 'Added successfully'); }",
    "      safeWriteStorage(); renderAll(); showToast(sideEffect ? (IS_RTL ? 'تم تسجيل الطلب وتحديث المخزون' : 'Order saved & stock updated') : (IS_RTL ? 'تمت الإضافة بنجاح' : 'Added successfully'));",
    '      form.reset();',
    '    });',
    '  });',
    "  document.querySelectorAll('.op-btn').forEach(function (btn) {",
    "    btn.addEventListener('click', function () { executeOperation(btn.getAttribute('data-op') || '', null, null); });",
    '  });',
    "  document.querySelectorAll('.op-run-btn').forEach(function (btn) {",
    "    btn.addEventListener('click', function () {",
    "      var opName = btn.getAttribute('data-op-run') || '';",
    '      var sel = document.querySelector(\'select[data-op-record="\' + opName + \'"]\');',
    '      var targetUid = sel && sel.value ? Number(sel.value) : null;',
    '      var paramValues = {};',
    '      document.querySelectorAll(\'[data-op-param^="\' + opName + \':"]\').forEach(function (inp) {',
    "        var key = (inp.getAttribute('data-op-param') || '').split(':')[1]; if (key) paramValues[key] = inp.value;",
    '      });',
    '      executeOperation(opName, targetUid, paramValues);',
    '    });',
    '  });',
    '  initState();',
    '  renderAll();',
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
  const report = validateBlueprint(spec, lang);
  if (!report.valid) {
    return {
      files: [],
      totalPreservedBlocks: 0,
      report,
    };
  }

  const planned: Array<[string, string]> = [
    ['Cargo.toml', renderCargoToml(spec)],
    ['src/error.rs', renderErrorRs(spec)],
    ['src/config.rs', renderConfigRs(spec)],
    ['src/models.rs', renderModelsRs(spec)],
    ['src/operations.rs', renderOperationsRs(spec)],
  ];

  if (spec.project.architecture_style === 'modular') {
    planned.push(['src/lib.rs', renderLibRs(spec)]);
    planned.push(['src/main.rs', renderMainRs(spec, true)]);
  } else {
    planned.push(['src/main.rs', renderMainRs(spec, false)]);
  }

  if (spec.ui_layout_spec && spec.ui_layout_spec.enabled !== false) {
    planned.push(['ui/layout.css', renderProjectUiCss(spec, spec.ui_layout_spec, lang)]);
    planned.push(['ui/index.html', renderProjectUiHtml(spec, spec.ui_layout_spec, lang)]);
    planned.push(['ui/app.js', renderProjectUiJs(spec, spec.ui_layout_spec, lang)]);
  }

  const files: GeneratedFile[] = [];
  let totalPreservedBlocks = 0;

  for (const [path, newContent] of planned) {
    const existing = existingFiles.get(path);
    if (spec.file_protection.preserve_user_blocks && existing !== undefined) {
      const { merged, preservedCount } = mergeUserBlocks(newContent, existing);
      totalPreservedBlocks += preservedCount;
      files.push({ path, content: merged, preservedBlocks: preservedCount });
    } else {
      files.push({ path, content: newContent, preservedBlocks: 0 });
    }
  }

  return { files, totalPreservedBlocks, report };
}
