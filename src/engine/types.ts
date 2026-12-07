export type Archetype = 'cli_tool' | 'web_service' | 'simulation_core';
export type ArchitectureStyle = 'modular' | 'monolithic_clean';
export type EntityKind = 'struct' | 'enum';
export type Severity = 'error' | 'warning';
export type StudioLang = 'en' | 'ar';

export type SystemTemplate =
  | 'custom'
  | 'inventory'
  | 'store_pos'
  | 'finance_ledger'
  | 'hr_directory'
  | 'tasks_ops'
  | 'simulation';
export type RecordNumberingMode = 'sequential' | 'padded_code' | 'prefixed_year';
export type BehaviorProfile = 'balanced' | 'strict_audit' | 'resource_guard' | 'fast_ops';
export type UiFontScale = 'small' | 'medium' | 'large';
export type UiDensity = 'compact' | 'comfortable' | 'spacious';
export type UiMotionStyle = 'calm' | 'snappy' | 'none';
export type UiColorTheme =
  | 'ocean_slate'
  | 'emerald_forest'
  | 'amber_graphite'
  | 'royal_indigo'
  | 'sand_light'
  | 'crimson_noir'
  | 'custom';

export interface ProjectSpec {
  name: string;
  version: string;
  archetype: Archetype;
  architecture_style: ArchitectureStyle;
  offline_only: boolean;
  language: StudioLang;
  system_template?: SystemTemplate;
  initial_seed_count?: number;
  numbering_mode?: RecordNumberingMode;
  default_unit?: string;
  behavior_profile?: BehaviorProfile;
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

export type DeletePolicy = 'restrict' | 'nullify' | 'cascade';
export type RelationEffectKind = 'reference_only' | 'decrement_target' | 'increment_target';

export interface RelationSpec {
  name: string;
  source_entity: string;
  source_field: string;
  target_entity: string;
  target_field: string;
  on_delete: DeletePolicy;
  effect: RelationEffectKind;
  source_delta_field: string | null;
  target_value_field: string | null;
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
export type UiLayoutPreset =
  | 'form_table'
  | 'sidebar_dashboard'
  | 'split_workspace'
  | 'card_grid'
  | 'compact_topbar';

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
  font_scale?: UiFontScale | string;
  density?: UiDensity | string;
  motion_style?: UiMotionStyle | string;
  confirm_destructive?: boolean;
  color_theme?: UiColorTheme | string;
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
  relations?: RelationSpec[];
  seed_sources: SeedSourcesSpec;
  ui_layout_spec: UiLayoutSpec | null;
  file_protection: FileProtectionSpec;
}

export interface RepairNotice {
  code: string;
  field: string;
  original: string;
  repaired: string;
  message: string;
  semantic_impact: boolean;
}

export interface RepairReport {
  repaired_count: number;
  notices: RepairNotice[];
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
  repairReport?: RepairReport;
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

export function fieldTypeNestingDepth(ft: ParsedFieldType): number {
  if (ft.kind === 'Option' || ft.kind === 'Vec') return 1 + fieldTypeNestingDepth(ft.inner);
  return 0;
}

export function flattenParsedFieldType(
  ft: ParsedFieldType,
  maxDepth = 4,
): { ft: ParsedFieldType; changed: boolean } {
  if (ft.kind === 'Option') {
    const innerRes = flattenParsedFieldType(ft.inner, maxDepth);
    if (innerRes.ft.kind === 'Option') {
      return { ft: innerRes.ft, changed: true };
    }
    if (1 + fieldTypeNestingDepth(innerRes.ft) > maxDepth) {
      let base: ParsedFieldType = innerRes.ft;
      while (base.kind === 'Option' || base.kind === 'Vec') base = base.inner;
      return { ft: { kind: 'Option', inner: base }, changed: true };
    }
    return { ft: { kind: 'Option', inner: innerRes.ft }, changed: innerRes.changed };
  }
  if (ft.kind === 'Vec') {
    const innerRes = flattenParsedFieldType(ft.inner, maxDepth);
    if (1 + fieldTypeNestingDepth(innerRes.ft) > maxDepth) {
      let base = innerRes.ft;
      while (base.kind === 'Option' || base.kind === 'Vec') base = base.inner;
      return { ft: { kind: 'Vec', inner: base }, changed: true };
    }
    return { ft: { kind: 'Vec', inner: innerRes.ft }, changed: innerRes.changed };
  }
  return { ft, changed: false };
}

export function flattenFieldTypeString(
  raw: string,
  maxDepth = 4,
): { typeStr: string; changed: boolean } {
  const wrappers: Array<'Option' | 'Vec'> = [];
  let cur = raw.trim();
  let hadExcess = false;
  while (wrappers.length < 32) {
    const opt = stripGeneric(cur, 'Option');
    if (opt !== null) {
      wrappers.push('Option');
      cur = opt;
      continue;
    }
    const vec = stripGeneric(cur, 'Vec');
    if (vec !== null) {
      wrappers.push('Vec');
      cur = vec;
      continue;
    }
    break;
  }
  if (wrappers.length === 0) {
    return { typeStr: toRustType(parseFieldType(cur)), changed: false };
  }
  const base = parseFieldType(cur);
  // Collapse adjacent Option<Option<...>> and cap total wrapper depth to maxDepth
  const collapsed: Array<'Option' | 'Vec'> = [];
  for (const w of wrappers) {
    if (w === 'Option' && collapsed[collapsed.length - 1] === 'Option') {
      hadExcess = true;
      continue;
    }
    collapsed.push(w);
  }
  let finalWrappers = collapsed;
  if (collapsed.length > maxDepth) {
    finalWrappers = [collapsed[0]];
    hadExcess = true;
  }
  let built: ParsedFieldType = base;
  for (let i = finalWrappers.length - 1; i >= 0; i -= 1) {
    built = finalWrappers[i] === 'Option' ? { kind: 'Option', inner: built } : { kind: 'Vec', inner: built };
  }
  const out = toRustType(built);
  return { typeStr: out, changed: hadExcess || out !== raw.trim() };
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
      system_template: 'inventory',
      initial_seed_count: 3,
      numbering_mode: 'sequential',
      default_unit: isAr ? 'قطعة' : 'pcs',
      behavior_profile: 'balanced',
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
    relations: [],
    seed_sources: {
      rust_files: [],
      schema_files: [],
      raw_image_files: [],
    },
    ui_layout_spec: {
      enabled: true,
      title: isAr ? 'لوحة تحكم المخزون المحلي' : 'Offline Inventory Control Panel',
      theme_mode: 'dark',
      direction: isAr ? 'rtl' : 'auto',
      layout_preset: 'sidebar_dashboard',
      font_scale: 'medium',
      density: 'comfortable',
      motion_style: 'calm',
      confirm_destructive: true,
      color_theme: 'ocean_slate',
      palette: {
        primary: '#2563EB',
        secondary: '#0D9488',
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

export function createSystemTemplateBlueprint(
  template: SystemTemplate,
  lang: StudioLang = 'ar',
): BlueprintSpec {
  const isAr = lang === 'ar';
  const spec = createTemplateBlueprint(lang);
  spec.project.system_template = template;

  if (template === 'custom') {
    spec.project.name = 'custom_offline_app';
    spec.project.default_unit = isAr ? 'وحدة' : 'unit';
    if (spec.ui_layout_spec) {
      spec.ui_layout_spec.title = isAr ? 'تطبيق إداري مخصص' : 'Custom Workspace App';
    }
    return spec;
  }

  if (template === 'inventory') {
    spec.project.behavior_profile = 'resource_guard';
    return spec;
  }

  if (template === 'store_pos') {
    spec.project.name = 'offline_store_pos';
    spec.project.numbering_mode = 'padded_code';
    spec.project.default_unit = isAr ? 'ر.س' : 'USD';
    spec.project.behavior_profile = 'resource_guard';
    spec.entities = [
      {
        name: 'Product',
        kind: 'struct',
        description: isAr ? 'بيانات المنتج والكمية المتاحة في المتجر' : 'Store product catalog record',
        fields: [
          {
            name: 'name',
            field_type: 'String',
            required: true,
            constraints: { min_len: 2, max_len: 120, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'price',
            field_type: 'f64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: null },
          },
          {
            name: 'stock',
            field_type: 'u64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: null },
          },
        ],
        variants: [],
      },
      {
        name: 'Order',
        kind: 'struct',
        description: isAr ? 'طلب بيع مرتبط بالمنتج ويخصم من المخزون تلقائياً' : 'Sales order linked to product stock',
        fields: [
          {
            name: 'product_name',
            field_type: 'String',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'quantity',
            field_type: 'u64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 1, range_max: null },
          },
          {
            name: 'customer_name',
            field_type: 'String',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
          },
        ],
        variants: [],
      },
    ];
    spec.operations = [
      {
        name: 'create_order',
        description: isAr ? 'إنشاء طلب بيع والتحقق من توفر الكمية' : 'Validate and create store order',
        input_entity: 'Order',
        params: [],
        output_type: 'Order',
        error_variant: 'OrderValidation',
        preconditions: ['product stock is sufficient'],
        postconditions: ['decrements product stock'],
      },
    ];
    spec.relations = [
      {
        name: 'order_product_ref',
        source_entity: 'Order',
        source_field: 'product_name',
        target_entity: 'Product',
        target_field: 'name',
        on_delete: 'restrict',
        effect: 'decrement_target',
        source_delta_field: 'quantity',
        target_value_field: 'stock',
      },
    ];
    if (spec.ui_layout_spec) {
      spec.ui_layout_spec.title = isAr ? 'نظام المتجر ونقاط البيع' : 'Store & POS Manager';
      spec.ui_layout_spec.color_theme = 'emerald_forest';
      spec.ui_layout_spec.palette = {
        primary: '#10B981',
        secondary: '#06B6D4',
        background: '#062019',
        surface: '#0B2E24',
        text: '#ECFDF5',
        border: '#164E3F',
      };
    }
    return spec;
  }

  if (template === 'finance_ledger') {
    spec.project.name = 'offline_ledger_cli';
    spec.project.numbering_mode = 'prefixed_year';
    spec.project.default_unit = isAr ? 'ر.س' : 'USD';
    spec.project.behavior_profile = 'strict_audit';
    spec.entities = [
      {
        name: 'LedgerEntry',
        kind: 'struct',
        description: isAr ? 'قيد مالي أو تدقيقي محلي' : 'Validated offline financial or audit record',
        fields: [
          {
            name: 'entry_id',
            field_type: 'String',
            required: true,
            constraints: { min_len: 3, max_len: 64, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'amount',
            field_type: 'f64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: 1_000_000_000 },
          },
          {
            name: 'notes',
            field_type: 'Option<String>',
            required: false,
            constraints: { min_len: null, max_len: 256, non_empty: false, range_min: null, range_max: null },
          },
        ],
        variants: [],
      },
      {
        name: 'EntryStatus',
        kind: 'enum',
        description: isAr ? 'حالة اعتماد القيد المالي' : 'Deterministic entry lifecycle state',
        fields: [],
        variants: ['Pending', 'Verified', 'Archived'],
      },
    ];
    spec.operations = [
      {
        name: 'record_entry',
        description: isAr ? 'التحقق من القيد المالي وتسجيله محلياً' : 'Validate and normalize a ledger entry offline',
        input_entity: 'LedgerEntry',
        params: [{ name: 'operator_id', param_type: 'String' }],
        output_type: 'String',
        error_variant: 'LedgerValidation',
        preconditions: ['entry_id is non-empty'],
        postconditions: ['returns normalized entry_id'],
      },
    ];
    spec.relations = [];
    if (spec.ui_layout_spec) {
      spec.ui_layout_spec.title = isAr ? 'سجل الحسابات والقيود المالية' : 'Offline Finance Ledger';
      spec.ui_layout_spec.color_theme = 'royal_indigo';
      spec.ui_layout_spec.palette = {
        primary: '#6366F1',
        secondary: '#EC4899',
        background: '#0F0D24',
        surface: '#1B183B',
        text: '#F5F3FF',
        border: '#312E81',
      };
    }
    return spec;
  }

  if (template === 'hr_directory') {
    spec.project.name = 'offline_hr_directory';
    spec.project.default_unit = isAr ? 'ر.س' : 'USD';
    spec.project.behavior_profile = 'strict_audit';
    spec.entities = [
      {
        name: 'Employee',
        kind: 'struct',
        description: isAr ? 'ملف الموظف والراتب والقسم' : 'Employee directory record',
        fields: [
          {
            name: 'name',
            field_type: 'String',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'department',
            field_type: 'String',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'salary',
            field_type: 'f64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: null },
          },
          {
            name: 'active',
            field_type: 'bool',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: null, range_max: null },
          },
        ],
        variants: [],
      },
      {
        name: 'Department',
        kind: 'struct',
        description: isAr ? 'إدارة الأقسام والميزانيات' : 'Organization department',
        fields: [
          {
            name: 'name',
            field_type: 'String',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'budget',
            field_type: 'f64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: null },
          },
        ],
        variants: [],
      },
    ];
    spec.operations = [
      {
        name: 'register_employee',
        description: isAr ? 'إضافة موظف والتحقق من بياناته' : 'Validate and register employee',
        input_entity: 'Employee',
        params: [],
        output_type: 'Employee',
        error_variant: 'HrValidation',
        preconditions: ['name is non-empty'],
        postconditions: ['employee saved locally'],
      },
    ];
    spec.relations = [
      {
        name: 'employee_department_ref',
        source_entity: 'Employee',
        source_field: 'department',
        target_entity: 'Department',
        target_field: 'name',
        on_delete: 'restrict',
        effect: 'reference_only',
        source_delta_field: null,
        target_value_field: null,
      },
    ];
    if (spec.ui_layout_spec) {
      spec.ui_layout_spec.title = isAr ? 'نظام الموارد البشرية والموظفين' : 'HR & Employee Directory';
      spec.ui_layout_spec.color_theme = 'amber_graphite';
      spec.ui_layout_spec.palette = {
        primary: '#F59E0B',
        secondary: '#38BDF8',
        background: '#18181B',
        surface: '#27272A',
        text: '#FAFAFA',
        border: '#3F3F46',
      };
    }
    return spec;
  }

  if (template === 'tasks_ops') {
    spec.project.name = 'offline_tasks_board';
    spec.project.default_unit = isAr ? 'ساعة' : 'hrs';
    spec.project.behavior_profile = 'fast_ops';
    spec.entities = [
      {
        name: 'Task',
        kind: 'struct',
        description: isAr ? 'مهمة عمل وحالتها ومدتها' : 'Tracked operational task',
        fields: [
          {
            name: 'title',
            field_type: 'String',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
          },
          {
            name: 'priority',
            field_type: 'u64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 1, range_max: 5 },
          },
          {
            name: 'estimated_hours',
            field_type: 'f64',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: null },
          },
          {
            name: 'completed',
            field_type: 'bool',
            required: true,
            constraints: { min_len: null, max_len: null, non_empty: false, range_min: null, range_max: null },
          },
        ],
        variants: [],
      },
      {
        name: 'TaskStatus',
        kind: 'enum',
        description: isAr ? 'حالة تنفيذ المهمة' : 'Task execution status',
        fields: [],
        variants: ['Todo', 'InProgress', 'Done'],
      },
    ];
    spec.operations = [
      {
        name: 'create_task',
        description: isAr ? 'إضافة مهمة جديدة والتحقق من أولويتها' : 'Create and validate task',
        input_entity: 'Task',
        params: [],
        output_type: 'Task',
        error_variant: 'TaskValidation',
        preconditions: ['title is non-empty'],
        postconditions: ['task added offline'],
      },
    ];
    spec.relations = [];
    if (spec.ui_layout_spec) {
      spec.ui_layout_spec.title = isAr ? 'لوحة المهام والمتابعة' : 'Tasks & Operations Board';
      spec.ui_layout_spec.layout_preset = 'card_grid';
      spec.ui_layout_spec.color_theme = 'emerald_forest';
      spec.ui_layout_spec.palette = {
        primary: '#10B981',
        secondary: '#06B6D4',
        background: '#062019',
        surface: '#0B2E24',
        text: '#ECFDF5',
        border: '#164E3F',
      };
    }
    return spec;
  }

  spec.project.name = 'offline_simulation_core';
  spec.project.archetype = 'simulation_core';
  spec.project.default_unit = isAr ? 'وحدة' : 'unit';
  spec.project.behavior_profile = 'balanced';
  spec.entities = [
    {
      name: 'Particle',
      kind: 'struct',
      description: isAr ? 'عنصر محاكاة رقمية بخصائص الكتلة والسرعة' : 'Deterministic simulation particle',
      fields: [
        {
          name: 'name',
          field_type: 'String',
          required: true,
          constraints: { min_len: null, max_len: null, non_empty: true, range_min: null, range_max: null },
        },
        {
          name: 'mass',
          field_type: 'f64',
          required: true,
          constraints: { min_len: null, max_len: null, non_empty: false, range_min: 0, range_max: null },
        },
        {
          name: 'velocity',
          field_type: 'f64',
          required: true,
          constraints: { min_len: null, max_len: null, non_empty: false, range_min: null, range_max: null },
        },
      ],
      variants: [],
    },
  ];
  spec.operations = [
    {
      name: 'step_particle',
      description: isAr ? 'حساب خطوة المحاكاة الحتمية' : 'Step deterministic particle metric',
      input_entity: 'Particle',
      params: [{ name: 'delta_time', param_type: 'f64' }],
      output_type: 'f64',
      error_variant: 'SimulationError',
      preconditions: ['delta_time is finite'],
      postconditions: ['returns finite energy metric'],
    },
  ];
  spec.relations = [];
  if (spec.ui_layout_spec) {
    spec.ui_layout_spec.title = isAr ? 'مختبر المحاكاة الحتمية' : 'Deterministic Simulation Lab';
    spec.ui_layout_spec.color_theme = 'crimson_noir';
    spec.ui_layout_spec.palette = {
      primary: '#E11D48',
      secondary: '#F97316',
      background: '#140D12',
      surface: '#24161F',
      text: '#FFF1F2',
      border: '#4C1D35',
    };
  }
  return spec;
}
