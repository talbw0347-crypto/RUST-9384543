export type Archetype = 'cli_tool' | 'web_service' | 'simulation_core';
export type ArchitectureStyle = 'modular' | 'monolithic_clean';
export type EntityKind = 'struct' | 'enum';
export type Severity = 'error' | 'warning';
export type StudioLang = 'en' | 'ar';

export interface ProjectSpec {
  name: string;
  version: string;
  archetype: Archetype;
  architecture_style: ArchitectureStyle;
  offline_only: boolean;
  language: StudioLang;
}

export interface RedLineRules {
  forbid_unsafe: boolean;
  forbid_unwrap_in_app_logic: boolean;
  max_input_bytes: number;
  max_depth_or_items: number;
  allowed_dependencies: string[];
  forbidden_dependencies: string[];
  sanitize_inputs: boolean;
  forbid_hardcoded_secrets: boolean;
}

export interface FieldConstraints {
  min_len: number | null;
  max_len: number | null;
  non_empty: boolean;
  range_min: number | null;
  range_max: number | null;
}

export interface FieldSpec {
  name: string;
  field_type: string;
  required: boolean;
  constraints: FieldConstraints;
}

export interface EntitySpec {
  name: string;
  kind: EntityKind;
  description: string;
  fields: FieldSpec[];
  variants: string[];
}

export interface ParamSpec {
  name: string;
  param_type: string;
}

export interface OperationSpec {
  name: string;
  description: string;
  input_entity: string | null;
  params: ParamSpec[];
  output_type: string;
  error_variant: string;
  preconditions: string[];
  postconditions: string[];
}

export interface SeedSourcesSpec {
  rust_files: string[];
  schema_files: string[];
  raw_image_files: string[];
}

export type UiThemeMode = 'light' | 'dark' | 'high_contrast';
export type UiDirection = 'auto' | 'rtl' | 'ltr';
export type UiLayoutPreset = 'form_table' | 'sidebar_dashboard' | 'split_workspace' | 'card_grid';

export interface ColorPalette {
  primary: string;
  secondary: string;
  background: string;
  surface: string;
  text: string;
  border: string;
}

export interface LayoutRegion {
  id: string;
  role: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UiLayoutSpec {
  enabled: boolean;
  title: string;
  theme_mode: UiThemeMode | string;
  direction: UiDirection | string;
  layout_preset: UiLayoutPreset | string;
  palette: ColorPalette;
  canvas_width: number;
  canvas_height: number;
  regions: LayoutRegion[];
}

export interface FileProtectionSpec {
  preserve_user_blocks: boolean;
  generated_start_prefix: string;
  generated_end_prefix: string;
  user_start_prefix: string;
  user_end_prefix: string;
}

export interface BlueprintSpec {
  project: ProjectSpec;
  red_line_rules: RedLineRules;
  entities: EntitySpec[];
  operations: OperationSpec[];
  seed_sources: SeedSourcesSpec;
  ui_layout_spec: UiLayoutSpec | null;
  file_protection: FileProtectionSpec;
}

export interface ValidationIssue {
  code: string;
  severity: Severity;
  field: string;
  message: string;
}

export interface ValidationReport {
  valid: boolean;
  issues: ValidationIssue[];
}

export interface GeneratedFile {
  path: string;
  content: string;
  preservedBlocks: number;
}

export interface GenerationResult {
  files: GeneratedFile[];
  totalPreservedBlocks: number;
  report: ValidationReport;
}

export type ParsedFieldType =
  | { kind: 'String' }
  | { kind: 'U64' }
  | { kind: 'I64' }
  | { kind: 'F64' }
  | { kind: 'Bool' }
  | { kind: 'Option'; inner: ParsedFieldType }
  | { kind: 'Vec'; inner: ParsedFieldType };

const MAX_TYPE_NESTING_DEPTH = 8;

function stripGeneric(raw: string, wrapper: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith(wrapper)) return null;
  const rest = trimmed.slice(wrapper.length).trimStart();
  if (!rest.startsWith('<') || !rest.endsWith('>')) return null;
  return rest.slice(1, -1).trim();
}

export function parseFieldType(raw: string, depth = 0): ParsedFieldType {
  if (depth > MAX_TYPE_NESTING_DEPTH) {
    throw new Error('field type nesting exceeds maximum depth of 8');
  }
  const s = raw.trim();
  switch (s) {
    case 'String':
    case 'string':
    case 'str':
    case '&str':
      return { kind: 'String' };
    case 'u64':
    case 'U64':
    case 'u32':
    case 'u16':
    case 'u8':
    case 'usize':
      return { kind: 'U64' };
    case 'i64':
    case 'I64':
    case 'i32':
    case 'i16':
    case 'i8':
    case 'isize':
      return { kind: 'I64' };
    case 'f64':
    case 'F64':
    case 'f32':
      return { kind: 'F64' };
    case 'bool':
    case 'Bool':
      return { kind: 'Bool' };
    default: {
      const optInner = stripGeneric(s, 'Option');
      if (optInner !== null) {
        return { kind: 'Option', inner: parseFieldType(optInner, depth + 1) };
      }
      const vecInner = stripGeneric(s, 'Vec');
      if (vecInner !== null) {
        return { kind: 'Vec', inner: parseFieldType(vecInner, depth + 1) };
      }
      throw new Error(
        `unsupported field type '${s}' (supported: String, u64, i64, f64, bool, Option<T>, Vec<T>)`,
      );
    }
  }
}

export function toRustType(ft: ParsedFieldType): string {
  switch (ft.kind) {
    case 'String':
      return 'String';
    case 'U64':
      return 'u64';
    case 'I64':
      return 'i64';
    case 'F64':
      return 'f64';
    case 'Bool':
      return 'bool';
    case 'Option':
      return `Option<${toRustType(ft.inner)}>`;
    case 'Vec':
      return `Vec<${toRustType(ft.inner)}>`;
  }
}

export function isNumericType(ft: ParsedFieldType): boolean {
  if (ft.kind === 'U64' || ft.kind === 'I64' || ft.kind === 'F64') return true;
  if (ft.kind === 'Option' || ft.kind === 'Vec') return isNumericType(ft.inner);
  return false;
}

export function isStringLikeType(ft: ParsedFieldType): boolean {
  if (ft.kind === 'String') return true;
  if (ft.kind === 'Option' || ft.kind === 'Vec') return isStringLikeType(ft.inner);
  return false;
}

export function containsArabicText(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x0600 && code <= 0x06ff) ||
      (code >= 0x0750 && code <= 0x077f) ||
      (code >= 0x08a0 && code <= 0x08ff) ||
      (code >= 0xfb50 && code <= 0xfdff) ||
      (code >= 0xfe70 && code <= 0xfeff)
    ) {
      return true;
    }
  }
  return false;
}

export function createTemplateBlueprint(lang: StudioLang = 'en'): BlueprintSpec {
  const isAr = lang === 'ar';
  return {
    project: {
      name: 'offline_inventory_core',
      version: '0.1.0',
      archetype: 'cli_tool',
      architecture_style: 'modular',
      offline_only: true,
      language: lang,
    },
    red_line_rules: {
      forbid_unsafe: true,
      forbid_unwrap_in_app_logic: true,
      max_input_bytes: 1_048_576,
      max_depth_or_items: 10_000,
      allowed_dependencies: [],
      forbidden_dependencies: ['reqwest', 'hyper', 'ureq', 'curl'],
      sanitize_inputs: true,
      forbid_hardcoded_secrets: true,
    },
    entities: [
      {
        name: 'WarehouseItem',
        kind: 'struct',
        description: isAr
          ? 'سجل مخزون محلي يتم التحقق من صحته بدون إنترنت'
          : 'Validated inventory record tracked offline',
        fields: [
          {
            name: 'sku',
            field_type: 'String',
            required: true,
            constraints: {
              min_len: 3,
              max_len: 32,
              non_empty: true,
              range_min: null,
              range_max: null,
            },
          },
          {
            name: 'quantity',
            field_type: 'u64',
            required: true,
            constraints: {
              min_len: null,
              max_len: null,
              non_empty: false,
              range_min: 0,
              range_max: 1_000_000,
            },
          },
          {
            name: 'notes',
            field_type: 'Option<String>',
            required: false,
            constraints: {
              min_len: null,
              max_len: 256,
              non_empty: false,
              range_min: null,
              range_max: null,
            },
          },
          {
            name: 'tags',
            field_type: 'Vec<String>',
            required: false,
            constraints: {
              min_len: null,
              max_len: 64,
              non_empty: false,
              range_min: null,
              range_max: null,
            },
          },
        ],
        variants: [],
      },
      {
        name: 'ItemCondition',
        kind: 'enum',
        description: isAr ? 'حالة العنصر الحتمية داخل النظام' : 'Deterministic physical item state',
        fields: [],
        variants: ['New', 'Inspected', 'Quarantined'],
      },
    ],
    operations: [
      {
        name: 'register_item',
        description: isAr
          ? 'التحقق من سجل المخزون وتسجيله محلياً بدون اتصال'
          : 'Validate and register a warehouse item offline',
        input_entity: 'WarehouseItem',
        params: [
          {
            name: 'operator_code',
            param_type: 'String',
          },
        ],
        output_type: 'String',
        error_variant: 'InventoryValidation',
        preconditions: [
          'input.sku length is 3..=32 bytes and non-empty',
          'operator_code passes text sanitization',
        ],
        postconditions: ['returns deterministic registration identifier'],
      },
    ],
    seed_sources: {
      rust_files: [],
      schema_files: [],
      raw_image_files: [],
    },
    ui_layout_spec: {
      enabled: true,
      title: isAr ? 'لوحة تحكم المخزون المحلي' : 'Offline Inventory Control Panel',
      theme_mode: 'dark',
      direction: 'auto',
      layout_preset: 'sidebar_dashboard',
      palette: {
        primary: '#1D4ED8',
        secondary: '#0F766E',
        background: '#0F172A',
        surface: '#1E293B',
        text: '#F8FAFC',
        border: '#334155',
      },
      canvas_width: 1280,
      canvas_height: 800,
      regions: [
        {
          id: 'header_bar',
          role: 'header',
          x: 0,
          y: 0,
          width: 1280,
          height: 64,
        },
        {
          id: 'nav_sidebar',
          role: 'sidebar',
          x: 0,
          y: 64,
          width: 260,
          height: 672,
        },
        {
          id: 'main_grid',
          role: 'main',
          x: 260,
          y: 64,
          width: 1020,
          height: 672,
        },
        {
          id: 'status_footer',
          role: 'footer',
          x: 0,
          y: 736,
          width: 1280,
          height: 64,
        },
      ],
    },
    file_protection: {
      preserve_user_blocks: true,
      generated_start_prefix: '// [GENERATED-START:',
      generated_end_prefix: '// [GENERATED-END:',
      user_start_prefix: '// [USER-CODE-START:',
      user_end_prefix: '// [USER-CODE-END:',
    },
  };
}
