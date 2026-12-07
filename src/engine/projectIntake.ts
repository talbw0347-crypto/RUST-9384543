import { normalizeAndRepairBlueprint } from './normalizer';
import { parsePromptToBlueprint } from './promptParser';
import {
  COLOR_THEME_PRESETS,
  getColorThemePreset,
  normalizeAsciiDigits,
  normalizeHexColor,
  sanitizeSnakeIdent,
} from './rules';
import {
  BehaviorProfile,
  BlueprintSpec,
  DeletePolicy,
  RecordNumberingMode,
  RepairReport,
  StudioLang,
  SystemTemplate,
  UiColorTheme,
  UiDensity,
  UiFontScale,
  UiLayoutPreset,
  UiMotionStyle,
  ValidationReport,
  createSystemTemplateBlueprint,
} from './types';
import { validateBlueprint } from './validator';

export type IntakeRecordNature =
  | 'inventory_catalog'
  | 'sales_orders'
  | 'finance_records'
  | 'team_hr'
  | 'tasks_workflow'
  | 'simulation_metrics';

export type IntakeBackgroundChoice =
  | 'ocean_slate'
  | 'emerald_forest'
  | 'amber_graphite'
  | 'royal_indigo'
  | 'sand_light'
  | 'crimson_noir'
  | 'custom_bg';

export interface IntakeAdvancedOverrides {
  behaviorProfile?: BehaviorProfile;
  numberingMode?: RecordNumberingMode;
  defaultUnit?: string;
  defaultDeletePolicy?: DeletePolicy;
  fontScale?: UiFontScale;
  density?: UiDensity;
  confirmDestructive?: boolean;
}

export interface ProjectIntakeReport {
  projectTitle: string;
  projectIdea: string;
  recordNature: IntakeRecordNature;
  extraRecordsNote: string;
  uiStyle: UiLayoutPreset;
  backgroundPreference: IntakeBackgroundChoice;
  customBackgroundHex: string;
  motionStyle: UiMotionStyle;
  language: StudioLang;
  seedCount: number;
  enableUi: boolean;
  advancedOverrides?: IntakeAdvancedOverrides;
}

export interface IntakeChoiceInfo<T extends string> {
  id: T;
  label_ar: string;
  label_en: string;
  description_ar: string;
  description_en: string;
}

export const RECORD_NATURE_OPTIONS: ReadonlyArray<
  IntakeChoiceInfo<IntakeRecordNature> & { template: SystemTemplate }
> = [
  {
    id: 'inventory_catalog',
    template: 'inventory',
    label_ar: 'مخزون ومستودع',
    label_en: 'Inventory & Stock',
    description_ar: 'تتبّع الأصناف والكميات وحالات الفحص بحدود آمنة بدون تكرار.',
    description_en: 'Track items, quantities, and inspection states with safe stock bounds.',
  },
  {
    id: 'sales_orders',
    template: 'store_pos',
    label_ar: 'متجر وطلبات بيع',
    label_en: 'Store & Sales Orders',
    description_ar: 'منتجات مرتبطة بالطلبات مع خصم تلقائي من المخزون وحماية من الحذف الخاطئ.',
    description_en: 'Products linked to orders with automatic stock deduction and delete protection.',
  },
  {
    id: 'finance_records',
    template: 'finance_ledger',
    label_ar: 'حسابات وقيود مالية',
    label_en: 'Finance & Ledger Records',
    description_ar: 'سجلات مالية وتدقيقية دقيقة بأرقام متسلسلة ومراجعة صارمة.',
    description_en: 'Auditable financial records with structured numbering and strict validation.',
  },
  {
    id: 'team_hr',
    template: 'hr_directory',
    label_ar: 'موظفون وأقسام',
    label_en: 'Staff & Departments',
    description_ar: 'دليل موظفين مرتبط بالأقسام والميزانيات مع منع حذف قسم مستخدم.',
    description_en: 'Employees linked to departments with reference-integrity protection.',
  },
  {
    id: 'tasks_workflow',
    template: 'tasks_ops',
    label_ar: 'مهام ومتابعة يومية',
    label_en: 'Tasks & Daily Workflow',
    description_ar: 'بطاقات مهام بأولويات وساعات تقديرية وحالة تنفيذ واضحة.',
    description_en: 'Task cards with priority levels, estimated hours, and execution status.',
  },
  {
    id: 'simulation_metrics',
    template: 'simulation',
    label_ar: 'محاكاة وحسابات رقمية',
    label_en: 'Simulation & Math Core',
    description_ar: 'نماذج حسابية وفيزيائية حتمية قابلة للتكرار بدقة ثابتة.',
    description_en: 'Deterministic numerical simulation entities and bounded step calculations.',
  },
];

export const UI_STYLE_OPTIONS: ReadonlyArray<IntakeChoiceInfo<UiLayoutPreset>> = [
  {
    id: 'sidebar_dashboard',
    label_ar: 'لوحة بشريط جانبي',
    label_en: 'Sidebar Dashboard',
    description_ar: 'مناسب للتنقل السريع بين عدة أقسام وجداول بوضوح تام.',
    description_en: 'Classic navigation rail on the side for multi-section apps.',
  },
  {
    id: 'compact_topbar',
    label_ar: 'شريط علوي مدمج',
    label_en: 'Compact Topbar',
    description_ar: 'يوفر أقصى مساحة للعرض والجداول، مثالي للشاشات المتوسطة والصغيرة.',
    description_en: 'Maximizes workspace width with a slim top navigation bar.',
  },
  {
    id: 'split_workspace',
    label_ar: 'مساحة عمل منقسمة',
    label_en: 'Split Workspace',
    description_ar: 'يضع نموذج الإدخال بجانب الجدول مباشرة لتسريع الإدخال المتكرر.',
    description_en: 'Places the entry form beside the table for fast data entry.',
  },
  {
    id: 'card_grid',
    label_ar: 'شبكة بطاقات مرئية',
    label_en: 'Card Grid',
    description_ar: 'يعرض السجلات كبطاقات مريحة للعين في القوائم الخفيفة والمهام.',
    description_en: 'Displays records as scannable visual cards.',
  },
  {
    id: 'form_table',
    label_ar: 'نموذج أعلى الجدول',
    label_en: 'Form + Table Stack',
    description_ar: 'ترتيب رأسي مباشر يركّز على إدخال سجل ثم استعراض القائمة أسفله.',
    description_en: 'Vertical flow placing the input form directly above records.',
  },
];

export interface BackgroundChoiceInfo extends IntakeChoiceInfo<IntakeBackgroundChoice> {
  swatchBg: string;
  swatchPrimary: string;
}

export const BACKGROUND_PREFERENCE_OPTIONS: ReadonlyArray<BackgroundChoiceInfo> = [
  ...COLOR_THEME_PRESETS.map((preset) => ({
    id: preset.id as IntakeBackgroundChoice,
    label_ar: preset.label_ar,
    label_en: preset.label_en,
    description_ar:
      preset.theme_mode === 'light'
        ? 'خلفية فاتحة واضحة للعمل النهاري والطباعة.'
        : 'خلفية داكنة متوازنة تريح العين مع تباين عالٍ للنصوص.',
    description_en:
      preset.theme_mode === 'light'
        ? 'Crisp light canvas ideal for daytime clarity.'
        : 'Balanced dark surface reducing glare while keeping crisp contrast.',
    swatchBg: preset.background,
    swatchPrimary: preset.primary,
  })),
  {
    id: 'custom_bg',
    label_ar: 'لون خلفية مخصّص',
    label_en: 'Custom Background',
    description_ar: 'اختر لون الخلفية بنفسك وسيتم ضبط ألوان النص والبطاقات تلقائياً.',
    description_en: 'Pick any background hex; text and surface contrast adjust automatically.',
    swatchBg: '#1E293B',
    swatchPrimary: '#38BDF8',
  },
];

export const MOTION_STYLE_OPTIONS: ReadonlyArray<IntakeChoiceInfo<UiMotionStyle>> = [
  {
    id: 'calm',
    label_ar: 'هادئة ومريحة',
    label_en: 'Calm & Smooth',
    description_ar: 'انتقالات ناعمة (280ms) تعطي إحساساً مريحاً دون تشتيت بصري.',
    description_en: 'Gentle 280ms transitions for a relaxed, steady interface.',
  },
  {
    id: 'snappy',
    label_ar: 'خفيفة وسريعة',
    label_en: 'Light & Snappy',
    description_ar: 'استجابة لحظية (110ms) مناسبة للإدخال السريع والأعمال المكثفة.',
    description_en: 'Crisp 110ms response tailored for fast repetitive input.',
  },
  {
    id: 'none',
    label_ar: 'معطّلة (الأخف أداءً)',
    label_en: 'Disabled (Max Speed)',
    description_ar: 'تُلغي الحركة تماماً لتوفير الموارد على الأجهزة الضعيفة أو عند تفضيل السكون.',
    description_en: 'Disables animations completely for low-resource devices and zero distraction.',
  },
];

export function buildDefaultIntakeReport(lang: StudioLang = 'ar'): ProjectIntakeReport {
  const isAr = lang === 'ar';
  return {
    projectTitle: isAr ? 'نظام متابعة المبيعات والمخزون' : 'Offline Store & Inventory Tracker',
    projectIdea: isAr
      ? 'إدارة المنتجات والطلبات محلياً بدون إنترنت مع خصم الكميات تلقائياً وتنبيه النقص.'
      : 'Manage products and sales orders offline with automatic stock deduction.',
    recordNature: 'sales_orders',
    extraRecordsNote: '',
    uiStyle: 'sidebar_dashboard',
    backgroundPreference: 'ocean_slate',
    customBackgroundHex: '#0F172A',
    motionStyle: 'calm',
    language: lang,
    seedCount: 3,
    enableUi: true,
    advancedOverrides: undefined,
  };
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function derivePaletteForBackground(
  choice: IntakeBackgroundChoice,
  customHex: string,
): {
  color_theme: UiColorTheme;
  theme_mode: 'dark' | 'light';
  palette: NonNullable<BlueprintSpec['ui_layout_spec']>['palette'];
} {
  if (choice !== 'custom_bg') {
    const preset = getColorThemePreset(choice) ?? COLOR_THEME_PRESETS[0];
    return {
      color_theme: preset.id,
      theme_mode: preset.theme_mode,
      palette: {
        primary: preset.primary,
        secondary: preset.secondary,
        background: preset.background,
        surface: preset.surface,
        text: preset.text,
        border: preset.border,
      },
    };
  }

  const normalizedBg = normalizeHexColor(customHex) ?? '#0F172A';
  const isLightBg = relativeLuminance(normalizedBg) > 0.52;
  return {
    color_theme: 'custom',
    theme_mode: isLightBg ? 'light' : 'dark',
    palette: isLightBg
      ? {
          primary: '#1D4ED8',
          secondary: '#0F766E',
          background: normalizedBg,
          surface: '#FFFFFF',
          text: '#0F172A',
          border: '#CBD5E1',
        }
      : {
          primary: '#3B82F6',
          secondary: '#14B8A6',
          background: normalizedBg,
          surface: '#1E293B',
          text: '#F8FAFC',
          border: '#334155',
        },
  };
}

export interface IntakeBuildResult {
  spec: BlueprintSpec;
  repairReport: RepairReport;
  validationReport: ValidationReport;
  summary: string;
}

export function buildBlueprintFromIntakeReport(report: ProjectIntakeReport): IntakeBuildResult {
  const lang: StudioLang = report.language === 'en' ? 'en' : 'ar';
  const isAr = lang === 'ar';

  const natureEntry =
    RECORD_NATURE_OPTIONS.find((opt) => opt.id === report.recordNature) ?? RECORD_NATURE_OPTIONS[0];
  const baseSpec = createSystemTemplateBlueprint(natureEntry.template, lang);

  // Cleanly normalize any digits in text fields to ASCII 0-9
  const cleanTitle = normalizeAsciiDigits(report.projectTitle).trim();
  const cleanIdea = normalizeAsciiDigits(report.projectIdea).trim();
  const cleanExtraNote = normalizeAsciiDigits(report.extraRecordsNote).trim();

  if (cleanTitle) {
    baseSpec.project.name = sanitizeSnakeIdent(cleanTitle, 'offline_app');
  }
  baseSpec.project.offline_only = true;
  baseSpec.project.language = lang;

  const rawSeeds = Number.isFinite(report.seedCount) ? Math.floor(report.seedCount) : 3;
  baseSpec.project.initial_seed_count = Math.max(0, Math.min(50, rawSeeds));

  // Optional extra plain-language records/actions merge (100% offline deterministic parser)
  if (cleanExtraNote) {
    try {
      const parsedExtra = parsePromptToBlueprint(cleanExtraNote);
      const existingEntityNames = new Set(baseSpec.entities.map((e) => e.name));
      for (const ent of parsedExtra.spec.entities) {
        if (!existingEntityNames.has(ent.name)) {
          baseSpec.entities.push(ent);
          existingEntityNames.add(ent.name);
        }
      }
      const existingOpNames = new Set(baseSpec.operations.map((o) => o.name));
      for (const op of parsedExtra.spec.operations) {
        if (!existingOpNames.has(op.name)) {
          baseSpec.operations.push(op);
          existingOpNames.add(op.name);
        }
      }
    } catch {
      // Keep base structured entities intact if free-text note contains no structured entities
    }
  }

  // Optional advanced technical overrides (safe defaults if omitted)
  const adv = report.advancedOverrides;
  if (adv?.behaviorProfile) {
    baseSpec.project.behavior_profile = adv.behaviorProfile;
  }
  if (adv?.numberingMode) {
    baseSpec.project.numbering_mode = adv.numberingMode;
  }
  if (adv?.defaultUnit !== undefined && adv.defaultUnit.trim()) {
    baseSpec.project.default_unit = normalizeAsciiDigits(adv.defaultUnit).trim().slice(0, 16);
  }

  if (adv?.defaultDeletePolicy && Array.isArray(baseSpec.relations)) {
    for (const rel of baseSpec.relations) {
      if (
        adv.defaultDeletePolicy === 'cascade' &&
        rel.source_entity === rel.target_entity
      ) {
        rel.on_delete = 'restrict';
      } else {
        rel.on_delete = adv.defaultDeletePolicy;
      }
    }
  }

  // Apply non-technical visual & motion choices
  const paletteBundle = derivePaletteForBackground(
    report.backgroundPreference,
    report.customBackgroundHex,
  );
  if (baseSpec.ui_layout_spec) {
    baseSpec.ui_layout_spec.enabled = report.enableUi;
    baseSpec.ui_layout_spec.title = (
      cleanTitle ||
      cleanIdea ||
      baseSpec.ui_layout_spec.title
    ).slice(0, 120);
    baseSpec.ui_layout_spec.direction = isAr ? 'rtl' : 'auto';
    baseSpec.ui_layout_spec.layout_preset = report.uiStyle;
    baseSpec.ui_layout_spec.color_theme = paletteBundle.color_theme;
    baseSpec.ui_layout_spec.theme_mode = paletteBundle.theme_mode;
    baseSpec.ui_layout_spec.palette = paletteBundle.palette;
    baseSpec.ui_layout_spec.motion_style = report.motionStyle;
    baseSpec.ui_layout_spec.font_scale = adv?.fontScale ?? 'medium';
    baseSpec.ui_layout_spec.density = adv?.density ?? 'comfortable';
    baseSpec.ui_layout_spec.confirm_destructive = adv?.confirmDestructive ?? true;
  }

  // Enforce normalizer + mandatory validator check before output enters generator
  const { spec: normalizedSpec, report: repairReport } = normalizeAndRepairBlueprint(baseSpec, lang);
  const validationReport = validateBlueprint(normalizedSpec, lang);

  const summary = isAr
    ? `تم تحويل التقرير إلى مخطط '${normalizedSpec.project.name}' (${normalizedSpec.entities.length} كيانات، ${normalizedSpec.operations.length} عمليات) واجتاز المدقق بنجاح.`
    : `Converted report into '${normalizedSpec.project.name}' (${normalizedSpec.entities.length} entities, ${normalizedSpec.operations.length} operations) and passed validation.`;

  return {
    spec: normalizedSpec,
    repairReport,
    validationReport,
    summary,
  };
}
