import {
  BlueprintSpec,
  EntitySpec,
  GeneratedFile,
  GenerationResult,
  OperationSpec,
  ParsedFieldType,
  UiLayoutSpec,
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

export function extractUserBlocks(content: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  let activeId: string | null = null;
  let buffer: string[] = [];

  for (const line of content.split('\n')) {
    if (activeId !== null) {
      if (parseMarkerId(line, '[USER-CODE-END:') === activeId) {
        map.set(activeId, buffer);
        activeId = null;
        buffer = [];
      } else {
        buffer.push(line);
      }
    } else {
      const startId = parseMarkerId(line, '[USER-CODE-START:');
      if (startId !== null) {
        activeId = startId;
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

    const blockId = parseMarkerId(line, '[USER-CODE-START:');
    if (blockId !== null && existingBlocks.has(blockId)) {
      const savedLines = existingBlocks.get(blockId) ?? [];
      i += 1;
      while (i < lines.length) {
        const inner = lines[i];
        if (parseMarkerId(inner, '[USER-CODE-END:') === blockId) {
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
        const lit = formatNumericLiteral(parsed, c.range_min);
        lines.push(
          `        if self.${fname} < ${lit} { return Err(AppError::Validation("${entity.name}.${fname} must be >= ${lit}".to_string())); }`,
        );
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
  const lines = [
    'use crate::config::{check_collection_limit, RuntimeConfig};',
    'use crate::error::AppError;',
    '',
    '// [GENERATED-START: domain_models]',
  ];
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
  switch (outputType.trim()) {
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
      return `${outputType.trim()}::default()`;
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
  if (spec.red_line_rules.sanitize_inputs) {
    for (const param of op.params) {
      const parsed = parseFieldType(param.param_type);
      if (parsed.kind === 'String') {
        lines.push(
          `    let _${param.name} = sanitize_text(${param.name}, config.max_input_bytes.min(usize::MAX as u64) as usize)?;`,
        );
      }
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
  const imported = new Set<string>();
  for (const op of spec.operations) {
    if (op.input_entity) imported.add(op.input_entity);
    if (spec.entities.some((e) => e.name === op.output_type)) imported.add(op.output_type);
  }
  const lines = [
    'use crate::config::{sanitize_text, RuntimeConfig};',
    'use crate::error::AppError;',
  ];
  if (imported.size > 0) {
    lines.push(`use crate::models::{${Array.from(imported).sort().join(', ')}};`);
  }
  lines.push('', '// [GENERATED-START: operations_signatures]');
  if (spec.operations.length === 0) {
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
    lines.push('mod config;', 'mod error;', 'mod models;', 'mod operations;', '');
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

export function renderUiCss(ui: UiLayoutSpec): string {
  const lines = [
    '/* [GENERATED-START: ui_palette_and_grid] */',
    ':root {',
    `  --color-primary: ${ui.palette.primary};`,
    `  --color-secondary: ${ui.palette.secondary};`,
    `  --color-background: ${ui.palette.background};`,
    `  --color-surface: ${ui.palette.surface};`,
    `  --color-text: ${ui.palette.text};`,
    `  --canvas-width: ${ui.canvas_width}px;`,
    `  --canvas-height: ${ui.canvas_height}px;`,
    '}',
    '',
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    '',
    'body {',
    '  background-color: var(--color-background);',
    '  color: var(--color-text);',
    '  font-family: "Segoe UI", system-ui, sans-serif;',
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
    '  border: 1px solid var(--color-secondary);',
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
    '/* [USER-CODE-START: custom_ui_styles] */',
    '/* Add deterministic custom CSS overrides here. */',
    '/* [USER-CODE-END: custom_ui_styles] */',
    '',
  );
  return lines.join('\n');
}

export function renderUiHtml(ui: UiLayoutSpec): string {
  const escapedTitle = escapeHtml(ui.title);
  const lines = [
    '<!DOCTYPE html>',
    '<html lang="en">',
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
      `      <h2>${escId} (${escRole})</h2>`,
      `    </${tag}>`,
    );
  }
  lines.push(
    '  </div>',
    '  <!-- [GENERATED-END: ui_layout_markup] -->',
    '  <!-- [USER-CODE-START: custom_ui_markup] -->',
    '  <!-- Add offline static widgets here. -->',
    '  <!-- [USER-CODE-END: custom_ui_markup] -->',
    '</body>',
    '</html>',
    '',
  );
  return lines.join('\n');
}

export function generateProject(
  spec: BlueprintSpec,
  existingFiles: Map<string, string> = new Map(),
): GenerationResult {
  const report = validateBlueprint(spec);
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

  if (spec.ui_layout_spec) {
    planned.push(['ui/layout.css', renderUiCss(spec.ui_layout_spec)]);
    planned.push(['ui/index.html', renderUiHtml(spec.ui_layout_spec)]);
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
