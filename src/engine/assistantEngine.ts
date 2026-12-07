import {
  BehaviorProfile,
  BlueprintSpec,
  EntitySpec,
  RepairReport,
  StudioLang,
  SystemTemplate,
  UiColorTheme,
  UiLayoutPreset,
  ValidationIssue,
  ValidationReport,
  createSystemTemplateBlueprint,
  parseFieldType,
} from './types';
import { validateBlueprint } from './validator';
import { normalizeAndRepairBlueprint } from './normalizer';
import {
  COLOR_THEME_PRESETS,
  NETWORK_CRATES,
  SECRET_MARKERS,
  getColorThemePreset,
  normalizeCrateName,
  pickColorThemeForSeed,
  sanitizePascalIdent,
} from './rules';

export type StudioStage =
  | 'blueprint'
  | 'seeds'
  | 'generated'
  | 'preview'
  | 'windows_exe'
  | 'assistant';

export type AssistantActionType =
  | 'apply_fix'
  | 'fix_issue'
  | 'add_entity'
  | 'set_behavior_profile'
  | 'set_color_theme'
  | 'set_layout_preset'
  | 'apply_template';

export interface AssistantAction {
  type: AssistantActionType;
  label: string;
  payload?: Record<string, unknown>;
}

export interface CompanionSuggestion {
  id: string;
  stage: StudioStage;
  title: string;
  detail: string;
  severity: 'info' | 'warning' | 'error';
  action: AssistantAction;
}

export interface AssistantMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestamp: string;
  suggestedAction?: {
    label: string;
    actionType: AssistantActionType | 'fix_validation' | 'load_template';
    payload?: unknown;
  };
}

export interface AssistantContext {
  spec: BlueprintSpec;
  issues: ValidationIssue[];
  lang: StudioLang;
  webBridgeEnabled: boolean;
}

export type LocalTranslatorFn = (text: string, targetLang: StudioLang) => string;

let registeredTranslator: LocalTranslatorFn | null = null;

export function registerLocalTranslator(fn: LocalTranslatorFn | null): void {
  registeredTranslator = fn;
}

export function getRegisteredLocalTranslator(): LocalTranslatorFn | null {
  return registeredTranslator;
}

export function translateWithOptionalAdapter(text: string, targetLang: StudioLang): string {
  if (!registeredTranslator) return text;
  try {
    return registeredTranslator(text, targetLang) || text;
  } catch {
    return text;
  }
}

function nowAsciiTime(): string {
  return new Date().toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

function scrubSecrets(raw: string): string {
  let out = raw;
  for (const marker of SECRET_MARKERS) {
    const escaped = marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(escaped, 'gi'), 'redacted_ref_');
  }
  return out.trim() || 'clean_value';
}

function parseEntityAndFieldFromPath(
  fieldPath: string,
): { entityIdx: number; fieldIdx: number | null; relationIdx: number | null; opIdx: number | null } {
  const entMatch = fieldPath.match(/entities\[(\d+)\]/);
  const fldMatch = fieldPath.match(/fields\[(\d+)\]/);
  const relMatch = fieldPath.match(/relations\[(\d+)\]/);
  const opMatch = fieldPath.match(/operations\[(\d+)\]/);
  return {
    entityIdx: entMatch ? Number.parseInt(entMatch[1], 10) : -1,
    fieldIdx: fldMatch ? Number.parseInt(fldMatch[1], 10) : null,
    relationIdx: relMatch ? Number.parseInt(relMatch[1], 10) : null,
    opIdx: opMatch ? Number.parseInt(opMatch[1], 10) : null,
  };
}

function repairSingleIssue(
  nextSpec: BlueprintSpec,
  code: string,
  fieldPath: string,
  lang: StudioLang,
): string {
  const isAr = lang === 'ar';
  const loc = parseEntityAndFieldFromPath(fieldPath);

  switch (code) {
    case 'E001': {
      nextSpec.project.name = 'offline_app';
      return isAr ? 'تم إصلاح اسم الحزمة إلى offline_app.' : 'Fixed crate name to offline_app.';
    }
    case 'E002': {
      nextSpec.project.version = '0.1.0';
      return isAr ? 'تم تعيين الإصدار إلى 0.1.0.' : 'Reset project version to 0.1.0.';
    }
    case 'E003': {
      const cur = nextSpec.red_line_rules.max_input_bytes;
      nextSpec.red_line_rules.max_input_bytes =
        Number.isFinite(cur) && cur > 0 ? Math.min(cur, 104_857_600) : 1_048_576;
      return isAr ? 'تم ضبط max_input_bytes ضمن الحد الآمن.' : 'Clamped max_input_bytes into valid range.';
    }
    case 'E004': {
      const cur = nextSpec.red_line_rules.max_depth_or_items;
      nextSpec.red_line_rules.max_depth_or_items =
        Number.isFinite(cur) && cur > 0 ? Math.min(cur, 1_000_000) : 10_000;
      return isAr ? 'تم ضبط max_depth_or_items ضمن الحد الآمن.' : 'Clamped max_depth_or_items into valid range.';
    }
    case 'E005': {
      const forbidden = new Set(nextSpec.red_line_rules.forbidden_dependencies.map(normalizeCrateName));
      nextSpec.red_line_rules.allowed_dependencies =
        nextSpec.red_line_rules.allowed_dependencies.filter((d) => !forbidden.has(normalizeCrateName(d)));
      return isAr
        ? 'تمت إزالة الاعتماديات المتعارضة من قائمة المسموح (E005).'
        : 'Removed conflicting dependencies from allowed_dependencies (E005).';
    }
    case 'E006': {
      nextSpec.red_line_rules.allowed_dependencies =
        nextSpec.red_line_rules.allowed_dependencies.filter(
          (d) => !NETWORK_CRATES.has(normalizeCrateName(d)),
        );
      return isAr
        ? 'تمت إزالة حزم الشبكة للحفاظ على العزل الأوفلاين (E006).'
        : 'Removed network crates to maintain offline_only isolation (E006).';
    }
    case 'E007': {
      nextSpec.project.name = scrubSecrets(nextSpec.project.name);
      if (nextSpec.project.default_unit) {
        nextSpec.project.default_unit = scrubSecrets(nextSpec.project.default_unit);
      }
      if (nextSpec.ui_layout_spec) {
        nextSpec.ui_layout_spec.title = scrubSecrets(nextSpec.ui_layout_spec.title);
      }
      for (const ent of nextSpec.entities) {
        ent.description = scrubSecrets(ent.description);
        for (const f of ent.fields) {
          f.name = scrubSecrets(f.name);
        }
      }
      for (const op of nextSpec.operations) {
        op.description = scrubSecrets(op.description);
        op.preconditions = op.preconditions.map(scrubSecrets);
        op.postconditions = op.postconditions.map(scrubSecrets);
      }
      for (const rel of nextSpec.relations ?? []) {
        rel.name = scrubSecrets(rel.name);
      }
      return isAr
        ? 'تم تطهير النصوص من مؤشرات الأسرار المضمّنة (E007).'
        : 'Scrubbed potential hardcoded secret markers (E007).';
    }
    case 'E014': {
      const ent = loc.entityIdx >= 0 ? nextSpec.entities[loc.entityIdx] : undefined;
      const fld = ent && loc.fieldIdx !== null ? ent.fields[loc.fieldIdx] : undefined;
      if (fld && fld.constraints.min_len !== null && fld.constraints.max_len !== null) {
        if (fld.constraints.min_len > fld.constraints.max_len) {
          const tmp = fld.constraints.min_len;
          fld.constraints.min_len = fld.constraints.max_len;
          fld.constraints.max_len = tmp;
        }
      } else {
        for (const e of nextSpec.entities) {
          for (const f of e.fields) {
            if (
              f.constraints.min_len !== null &&
              f.constraints.max_len !== null &&
              f.constraints.min_len > f.constraints.max_len
            ) {
              const tmp = f.constraints.min_len;
              f.constraints.min_len = f.constraints.max_len;
              f.constraints.max_len = tmp;
            }
          }
        }
      }
      return isAr
        ? 'تم تصحيح تعارض حدود الطول min_len/max_len (E014).'
        : 'Corrected swapped min_len/max_len constraints (E014).';
    }
    case 'E015':
    case 'E016': {
      for (const e of nextSpec.entities) {
        for (const f of e.fields) {
          if (f.constraints.range_min !== null && !Number.isFinite(f.constraints.range_min)) {
            f.constraints.range_min = null;
          }
          if (f.constraints.range_max !== null && !Number.isFinite(f.constraints.range_max)) {
            f.constraints.range_max = null;
          }
          if (
            f.constraints.range_min !== null &&
            f.constraints.range_max !== null &&
            f.constraints.range_min > f.constraints.range_max
          ) {
            const tmp = f.constraints.range_min;
            f.constraints.range_min = f.constraints.range_max;
            f.constraints.range_max = tmp;
          }
        }
      }
      return isAr
        ? 'تم تصحيح تعارض النطاق الرقمي range_min/range_max (E016).'
        : 'Corrected numeric range_min/range_max bounds (E016).';
    }
    case 'E017':
    case 'E018': {
      const ent = loc.entityIdx >= 0 ? nextSpec.entities[loc.entityIdx] : undefined;
      const fld = ent && loc.fieldIdx !== null ? ent.fields[loc.fieldIdx] : undefined;
      if (fld) {
        if (code === 'E017') {
          fld.constraints.range_min = null;
          fld.constraints.range_max = null;
        } else {
          fld.constraints.min_len = null;
          fld.constraints.max_len = null;
          fld.constraints.non_empty = false;
        }
      }
      return isAr
        ? `تمت إزالة القيد غير المتوافق مع نوع الحقل (${code}).`
        : `Cleared incompatible field constraint (${code}).`;
    }
    case 'E031': {
      if (nextSpec.ui_layout_spec) {
        nextSpec.ui_layout_spec.canvas_width = Math.max(640, nextSpec.ui_layout_spec.canvas_width || 1280);
        nextSpec.ui_layout_spec.canvas_height = Math.max(480, nextSpec.ui_layout_spec.canvas_height || 800);
      }
      return isAr ? 'تم ضبط أبعاد لوحة الواجهة.' : 'Reset invalid UI canvas dimensions.';
    }
    case 'E032': {
      if (nextSpec.ui_layout_spec) {
        const preset = getColorThemePreset(nextSpec.ui_layout_spec.color_theme ?? 'ocean_slate') ?? COLOR_THEME_PRESETS[0];
        nextSpec.ui_layout_spec.palette = {
          primary: preset.primary,
          secondary: preset.secondary,
          background: preset.background,
          surface: preset.surface,
          text: preset.text,
          border: preset.border,
        };
      }
      return isAr ? 'تمت استعادة ألوان HEX الصالحة للواجهة.' : 'Restored valid hex palette colors.';
    }
    case 'E036': {
      if (nextSpec.ui_layout_spec) {
        const ui = nextSpec.ui_layout_spec;
        const cw = Math.max(320, ui.canvas_width);
        const ch = Math.max(240, ui.canvas_height);
        ui.regions = ui.regions.map((r) => {
          const x = Math.max(0, Math.min(r.x, cw - 60));
          const y = Math.max(0, Math.min(r.y, ch - 40));
          const width = Math.max(40, Math.min(r.width, cw - x));
          const height = Math.max(30, Math.min(r.height, ch - y));
          return { ...r, x, y, width, height };
        });
      }
      return isAr
        ? 'تم تقليص مناطق الواجهة لتناسب أبعاد اللوحة (E036).'
        : 'Clamped out-of-bounds UI regions inside canvas bounds (E036).';
    }
    case 'E041':
    case 'E042':
    case 'E043':
    case 'E051':
    case 'E052': {
      if (nextSpec.ui_layout_spec) {
        if (code === 'E041') nextSpec.ui_layout_spec.theme_mode = 'dark';
        if (code === 'E042') nextSpec.ui_layout_spec.direction = isAr ? 'rtl' : 'auto';
        if (code === 'E043') nextSpec.ui_layout_spec.layout_preset = 'sidebar_dashboard';
        if (code === 'E051') {
          nextSpec.ui_layout_spec.font_scale = 'medium';
          nextSpec.ui_layout_spec.density = 'comfortable';
          nextSpec.ui_layout_spec.motion_style = 'calm';
        }
        if (code === 'E052') {
          nextSpec.ui_layout_spec.color_theme = 'ocean_slate';
        }
      }
      return isAr ? `تم تصحيح إعداد الواجهة (${code}).` : `Repaired UI setting (${code}).`;
    }
    case 'E053': {
      nextSpec.project.behavior_profile = 'balanced';
      return isAr ? 'تمت استعادة ملف السلوك balanced (E053).' : 'Reset behavior_profile to balanced (E053).';
    }
    case 'E048': {
      const rels = nextSpec.relations ?? [];
      if (loc.relationIdx !== null && rels[loc.relationIdx]) {
        rels[loc.relationIdx].on_delete = 'restrict';
      } else {
        for (const r of rels) {
          if (r.on_delete === 'cascade') r.on_delete = 'restrict';
        }
      }
      return isAr
        ? 'تم تغيير سياسة الحذف في العلاقة المتعارضة إلى restrict لمنع الحلقات (E048).'
        : 'Switched conflicting relation on_delete policy to restrict to break cascade cycle (E048).';
    }
    case 'E046': {
      const rels = nextSpec.relations ?? [];
      const targetRel = loc.relationIdx !== null ? rels[loc.relationIdx] : undefined;
      const fixRel = (r: NonNullable<BlueprintSpec['relations']>[number]) => {
        r.effect = 'reference_only';
        r.source_delta_field = null;
        r.target_value_field = null;
      };
      if (targetRel) fixRel(targetRel);
      else rels.forEach(fixRel);
      return isAr
        ? 'تم ضبط العلاقة إلى reference_only لتوافق حقول الكيانات (E046).'
        : 'Set relation effect to reference_only to match entity field types (E046).';
    }
    case 'E044':
    case 'E045':
    case 'E049': {
      const rels = nextSpec.relations ?? [];
      if (loc.relationIdx !== null && rels[loc.relationIdx]) {
        const rel = rels[loc.relationIdx];
        const tgt = nextSpec.entities.find((e) => e.name === rel.target_entity);
        const src = nextSpec.entities.find((e) => e.name === rel.source_entity);
        const srcFld = src?.fields.find((f) => f.name === rel.source_field);
        if (code === 'E045' && tgt && tgt.kind === 'struct' && srcFld) {
          const compat = tgt.fields.find((tf) => {
            try {
              return parseFieldType(tf.field_type).kind === parseFieldType(srcFld.field_type).kind;
            } catch {
              return false;
            }
          });
          if (compat) {
            rel.target_field = compat.name;
            return isAr
              ? `تم ربط العلاقة بالحقل المتوافق '${compat.name}'.`
              : `Linked relation to compatible field '${compat.name}'.`;
          }
        }
        nextSpec.relations = rels.filter((_, i) => i !== loc.relationIdx);
      } else {
        nextSpec.relations = rels.filter((r) => {
          const hasS = nextSpec.entities.some((e) => e.name === r.source_entity);
          const hasT = nextSpec.entities.some((e) => e.name === r.target_entity);
          return hasS && hasT;
        });
      }
      return isAr
        ? `تم إصلاح أو إزالة العلاقة المكسورة (${code}).`
        : `Repaired or removed broken relation (${code}).`;
    }
    case 'E050': {
      const cur = nextSpec.project.initial_seed_count ?? 3;
      nextSpec.project.initial_seed_count = Math.max(0, Math.min(50, Number.isFinite(cur) ? cur : 3));
      return isAr
        ? 'تم تقييد عدد السجلات الأولية إلى النطاق الآمن 0..50 (E050).'
        : 'Clamped initial_seed_count into safe range 0..50 (E050).';
    }
    default: {
      if (loc.opIdx !== null && code === 'E027' && nextSpec.operations[loc.opIdx]) {
        nextSpec.operations[loc.opIdx].input_entity = nextSpec.entities[0]?.name ?? null;
      }
      return isAr
        ? `تم تشغيل المطبّع التلقائي لمعالجة المخطط (${code}).`
        : `Ran automatic normalizer for (${code}).`;
    }
  }
}

export function applyAssistantAction(
  rawSpec: BlueprintSpec,
  action: AssistantAction,
  lang: StudioLang,
): {
  spec: BlueprintSpec;
  report: ValidationReport;
  repairReport: RepairReport;
  summary: string;
} {
  const isAr = lang === 'ar';
  const draft: BlueprintSpec = JSON.parse(JSON.stringify(rawSpec)) as BlueprintSpec;
  let summary = '';

  switch (action.type) {
    case 'apply_fix': {
      const { spec: fixed, report: rep } = normalizeAndRepairBlueprint(draft, lang);
      const valRep = validateBlueprint(fixed, lang);
      summary = isAr
        ? `تم تطبيع المخطط وتطبيق (${rep.repaired_count}) إصلاحاً.`
        : `Normalized blueprint and applied (${rep.repaired_count}) repairs.`;
      return { spec: fixed, report: valRep, repairReport: rep, summary };
    }
    case 'fix_issue': {
      const code = String(action.payload?.code ?? '');
      const field = String(action.payload?.field ?? '');
      summary = repairSingleIssue(draft, code, field, lang);
      break;
    }
    case 'add_entity': {
      const payloadEntity = action.payload?.entity as EntitySpec | undefined;
      if (payloadEntity && payloadEntity.name) {
        draft.entities.push(payloadEntity);
        summary = isAr
          ? `تمت إضافة الكيان '${payloadEntity.name}'.`
          : `Added entity '${payloadEntity.name}'.`;
      } else {
        const rawName = String(action.payload?.name ?? 'CustomEntity');
        const pascal = sanitizePascalIdent(rawName);
        const existingNames = new Set(draft.entities.map((e) => e.name));
        let finalName = pascal;
        let idx = 2;
        while (existingNames.has(finalName)) {
          finalName = `${pascal}${idx}`;
          idx += 1;
        }
        const newEnt: EntitySpec = {
          name: finalName,
          kind: 'struct',
          description: isAr ? 'كيان مُضاف عبر المساعد الملازم' : 'Entity added via Companion Assistant',
          fields: [
            {
              name: 'id',
              field_type: 'String',
              required: true,
              constraints: { min_len: 2, max_len: 32, non_empty: true, range_min: null, range_max: null },
            },
            {
              name: 'title',
              field_type: 'String',
              required: true,
              constraints: { min_len: 2, max_len: 120, non_empty: true, range_min: null, range_max: null },
            },
          ],
          variants: [],
        };
        draft.entities.push(newEnt);
        summary = isAr ? `تمت إضافة الكيان '${finalName}'.` : `Added entity '${finalName}'.`;
      }
      break;
    }
    case 'set_behavior_profile': {
      const profile = (action.payload?.profile as BehaviorProfile | undefined) ?? 'balanced';
      draft.project.behavior_profile = profile;
      summary = isAr
        ? `تم تفعيل ملف السلوك '${profile}'.`
        : `Activated behavior profile '${profile}'.`;
      break;
    }
    case 'set_color_theme': {
      const themeId = String(action.payload?.color_theme ?? 'ocean_slate') as UiColorTheme;
      const preset = getColorThemePreset(themeId) ?? COLOR_THEME_PRESETS[0];
      if (draft.ui_layout_spec) {
        draft.ui_layout_spec.color_theme = preset.id;
        draft.ui_layout_spec.theme_mode = preset.theme_mode;
        draft.ui_layout_spec.palette = {
          primary: preset.primary,
          secondary: preset.secondary,
          background: preset.background,
          surface: preset.surface,
          text: preset.text,
          border: preset.border,
        };
      }
      summary = isAr
        ? `تم تطبيق ثيم الألوان '${preset.label_ar}'.`
        : `Applied color theme '${preset.label_en}'.`;
      break;
    }
    case 'set_layout_preset': {
      const layout = String(action.payload?.layout_preset ?? 'sidebar_dashboard') as UiLayoutPreset;
      if (draft.ui_layout_spec) {
        draft.ui_layout_spec.layout_preset = layout;
      }
      summary = isAr
        ? `تم تغيير تخطيط الواجهة إلى '${layout}'.`
        : `Switched UI layout preset to '${layout}'.`;
      break;
    }
    case 'apply_template': {
      const tplId = String(action.payload?.template ?? 'store_pos') as SystemTemplate;
      const loaded = createSystemTemplateBlueprint(tplId, lang);
      const { spec: fixed, report: rep } = normalizeAndRepairBlueprint(loaded, lang);
      const valRep = validateBlueprint(fixed, lang);
      summary = isAr
        ? `تم تحميل قالب '${tplId}' والتحقق منه.`
        : `Loaded and verified '${tplId}' system template.`;
      return { spec: fixed, report: valRep, repairReport: rep, summary };
    }
  }

  const { spec: normalized, report: repairReport } = normalizeAndRepairBlueprint(draft, lang);
  const report = validateBlueprint(normalized, lang);
  return {
    spec: normalized,
    report,
    repairReport,
    summary: translateWithOptionalAdapter(summary, lang),
  };
}

export function getCompanionSuggestions(
  stage: StudioStage,
  spec: BlueprintSpec,
  issues: ValidationIssue[],
  repairReport: RepairReport | undefined,
  lang: StudioLang,
): CompanionSuggestion[] {
  const isAr = lang === 'ar';
  const suggestions: CompanionSuggestion[] = [];

  // 1. Live validation errors always get top priority with direct one-click fixes
  const errorIssues = issues.filter((i) => i.severity === 'error');
  for (let i = 0; i < Math.min(2, errorIssues.length); i += 1) {
    const iss = errorIssues[i];
    suggestions.push({
      id: `fix-${iss.code}-${i}`,
      stage,
      title: isAr ? `إصلاح ${iss.code}` : `Fix ${iss.code}`,
      detail: iss.message,
      severity: 'error',
      action: {
        type: 'fix_issue',
        label: isAr ? `إصلاح ${iss.code} الآن` : `Fix ${iss.code}`,
        payload: { code: iss.code, field: iss.field },
      },
    });
  }

  if ((repairReport?.repaired_count ?? 0) > 0 && suggestions.length < 3) {
    suggestions.push({
      id: 'apply-normalizer',
      stage,
      title: isAr ? 'تثبيت التطبيع المسبق' : 'Commit Pre-Check Repairs',
      detail: isAr
        ? `يوجد ${repairReport?.repaired_count} تحسينات تطبيع جاهزة للتثبيت في المخطط.`
        : `${repairReport?.repaired_count} normalized fields are ready to save into blueprint.`,
      severity: 'warning',
      action: {
        type: 'apply_fix',
        label: isAr ? 'تثبيت التطبيع' : 'Commit Repairs',
      },
    });
  }

  // 2. Stage-aware architectural guidance
  if (stage === 'blueprint' && suggestions.length < 3) {
    const profile = spec.project.behavior_profile ?? 'balanced';
    if ((spec.relations ?? []).length > 0 && profile !== 'strict_audit') {
      suggestions.push({
        id: 'bp-strict-audit',
        stage,
        title: isAr ? 'تفعيل التدقيق الصارم للعلاقات' : 'Enable Strict Audit Profile',
        detail: isAr
          ? 'المخطط يحتوي علاقات بين الكيانات؛ ملف strict_audit يفرض قيود المراجع بحزم.'
          : 'Blueprint has entity relations; strict_audit enforces tighter reference validation.',
        severity: 'info',
        action: {
          type: 'set_behavior_profile',
          label: isAr ? 'تفعيل strict_audit' : 'Use strict_audit',
          payload: { profile: 'strict_audit' },
        },
      });
    } else if ((spec.relations ?? []).length === 0) {
      suggestions.push({
        id: 'bp-load-store-rel',
        stage,
        title: isAr ? 'تجربة قالب مترابط (المتجر)' : 'Try Relational Store Template',
        detail: isAr
          ? 'حمّل نظام Product -> Order لاختبار العلاقات والأثر الرقمي وحماية الحذف.'
          : 'Load Product -> Order template to test restrict guards and stock effects.',
        severity: 'info',
        action: {
          type: 'apply_template',
          label: isAr ? 'تحميل قالب المتجر' : 'Load Store POS',
          payload: { template: 'store_pos' },
        },
      });
    }
  } else if (stage === 'seeds' && suggestions.length < 3) {
    suggestions.push({
      id: 'seeds-add-entity',
      stage,
      title: isAr ? 'إضافة كيان مستخرج' : 'Add Structured Entity',
      detail: isAr
        ? 'أضف كيان سجل جاهز بصيغة Rust متوافقة مع البذور المستخرجة.'
        : 'Append a clean Rust-safe entity matching extracted seed patterns.',
      severity: 'info',
      action: {
        type: 'add_entity',
        label: isAr ? 'إضافة كيان AuditLog' : 'Add AuditLog Entity',
        payload: { name: 'AuditLog' },
      },
    });
  } else if (stage === 'generated' && suggestions.length < 3) {
    suggestions.push({
      id: 'gen-resource-guard',
      stage,
      title: isAr ? 'حماية الموارد في الكود المولّد' : 'Harden Runtime Resource Guard',
      detail: isAr
        ? 'يضبط config.rs لحماية الذاكرة ومنع التضخم مع بقاء كتل USER-CODE مصونة.'
        : 'Updates generated config.rs limits while preserving USER-CODE blocks.',
      severity: 'info',
      action: {
        type: 'set_behavior_profile',
        label: isAr ? 'تفعيل resource_guard' : 'Apply resource_guard',
        payload: { profile: 'resource_guard' },
      },
    });
  } else if (stage === 'preview' && suggestions.length < 3) {
    const nextTheme = pickColorThemeForSeed(
      `${spec.project.name}:${spec.ui_layout_spec?.color_theme ?? 'ocean_slate'}`,
      spec.project.system_template ?? 'custom',
    );
    suggestions.push({
      id: 'preview-color-theme',
      stage,
      title: isAr ? `تجربة ثيم: ${nextTheme.label_ar}` : `Try Theme: ${nextTheme.label_en}`,
      detail: isAr
        ? 'تغيير فوري منضبط للوحة الألوان مع الحفاظ على تباين الواجهة.'
        : 'Deterministic curated palette switch preserving contrast tokens.',
      severity: 'info',
      action: {
        type: 'set_color_theme',
        label: isAr ? 'تطبيق الثيم' : 'Apply Theme',
        payload: { color_theme: nextTheme.id },
      },
    });
    if (suggestions.length < 3) {
      const nextLayout: UiLayoutPreset =
        spec.ui_layout_spec?.layout_preset === 'compact_topbar'
          ? 'sidebar_dashboard'
          : 'compact_topbar';
      suggestions.push({
        id: 'preview-layout-switch',
        stage,
        title: isAr ? 'تبديل تخطيط الواجهة' : 'Switch Layout Preset',
        detail: isAr
          ? `جرب التخطيط '${nextLayout}' لمعاينة التنظيم البديل.`
          : `Preview the '${nextLayout}' workspace layout structure.`,
        severity: 'info',
        action: {
          type: 'set_layout_preset',
          label: isAr ? `تطبيق ${nextLayout}` : `Use ${nextLayout}`,
          payload: { layout_preset: nextLayout },
        },
      });
    }
  } else if (stage === 'windows_exe' && suggestions.length < 3) {
    suggestions.push({
      id: 'exe-guard',
      stage,
      title: isAr ? 'تهيئة الحزمة للتشغيل المكتبي' : 'Harden Binary Config Profile',
      detail: isAr
        ? 'تفعيل resource_guard يضمن حدوداً آمنة قبل بناء ملف EXE محلياً.'
        : 'Setting resource_guard guarantees strict runtime bounds before packaging EXE.',
      severity: 'info',
      action: {
        type: 'set_behavior_profile',
        label: isAr ? 'ضبط resource_guard' : 'Set resource_guard',
        payload: { profile: 'resource_guard' },
      },
    });
  } else if (stage === 'assistant' && suggestions.length < 3) {
    suggestions.push({
      id: 'ast-normalize',
      stage,
      title: isAr ? 'فحص وتطبيع المخطط' : 'Normalize & Inspect Blueprint',
      detail: isAr
        ? 'توحيد المعرفات والألوان والأرقام القياسية 0-9 تلقائياً.'
        : 'Standardizes Rust identifiers, hex colors, and ASCII 0-9 defaults.',
      severity: 'info',
      action: {
        type: 'apply_fix',
        label: isAr ? 'تشغيل التطبيع' : 'Run Normalizer',
      },
    });
  }

  return suggestions.slice(0, 3);
}

export function processAssistantQuery(
  query: string,
  ctx: AssistantContext,
): { nextSpec: BlueprintSpec; message: AssistantMessage } {
  const isAr = ctx.lang === 'ar';
  const qLower = query.toLowerCase().trim();
  const timestamp = nowAsciiTime();

  let nextSpec: BlueprintSpec = JSON.parse(JSON.stringify(ctx.spec)) as BlueprintSpec;
  let responseText = '';
  let suggestedAction: AssistantMessage['suggestedAction'] = undefined;

  // 1. Targeted error code repair if explicitly mentioned (e.g. "fix E048" / "أصلح E007")
  const codeMatch = query.toUpperCase().match(/\b(E0\d{2})\b/);
  if (codeMatch && (qLower.includes('fix') || qLower.includes('إصلاح') || qLower.includes('أصلح') || qLower.includes('تصحيح'))) {
    const matchedCode = codeMatch[1];
    const targetIssue = ctx.issues.find((i) => i.code === matchedCode);
    const res = applyAssistantAction(
      nextSpec,
      {
        type: 'fix_issue',
        label: matchedCode,
        payload: { code: matchedCode, field: targetIssue?.field ?? '' },
      },
      ctx.lang,
    );
    nextSpec = res.spec;
    responseText = res.summary;
  }
  // 2. General fix / normalize intent
  else if (qLower.includes('fix') || qLower.includes('repair') || qLower.includes('إصلاح') || qLower.includes('تصحيح') || qLower.includes('أصلح')) {
    let workingSpec = nextSpec;
    const errorCodes = ctx.issues.filter((i) => i.severity === 'error');
    for (const iss of errorCodes) {
      workingSpec = applyAssistantAction(
        workingSpec,
        { type: 'fix_issue', label: iss.code, payload: { code: iss.code, field: iss.field } },
        ctx.lang,
      ).spec;
    }
    const { spec: repaired, report: repairRep } = normalizeAndRepairBlueprint(workingSpec, ctx.lang);
    nextSpec = repaired;
    const postCheck = validateBlueprint(nextSpec, ctx.lang);
    responseText = isAr
      ? `تم فحص المخطط وتطبيق (${repairRep.repaired_count}) تطبيعاً وإصلاح (${errorCodes.length}) خطأً. الأخطاء المتبقية: ${postCheck.issues.filter((i) => i.severity === 'error').length}.`
      : `Inspected blueprint, applied (${repairRep.repaired_count}) repairs and fixed (${errorCodes.length}) errors. Remaining errors: ${postCheck.issues.filter((i) => i.severity === 'error').length}.`;

    suggestedAction = {
      label: isAr ? 'إعادة تشغيل التطبيع' : 'Re-run Automated Fixes',
      actionType: 'apply_fix',
    };
  }
  // 3. Add Entity intent (supports Arabic & English entity names via sanitizePascalIdent)
  else if (qLower.includes('add entity') || qLower.includes('أضف كيان') || qLower.includes('إنشاء كيان') || qLower.includes('اضف كيان')) {
    const tokens = query.trim().split(/\s+/);
    let rawEntityName = tokens[tokens.length - 1] || 'NewEntity';
    if (rawEntityName === 'entity' || rawEntityName === 'كيان') {
      rawEntityName = 'CustomItem';
    }
    const sanitizedName = sanitizePascalIdent(rawEntityName);
    const res = applyAssistantAction(
      ctx.spec,
      { type: 'add_entity', label: sanitizedName, payload: { name: sanitizedName } },
      ctx.lang,
    );
    const addedEnt = res.spec.entities[res.spec.entities.length - 1];
    responseText = isAr
      ? `تم تجهيز الكيان '${addedEnt.name}' بحقول متوافقة مع Rust (id, title). اضغط لاعتماده في المخطط.`
      : `Prepared Rust-compatible entity '${addedEnt.name}' with (id, title). Confirm to add to blueprint.`;
    suggestedAction = {
      label: isAr ? `اعتماد الكيان ${addedEnt.name}` : `Confirm Entity ${addedEnt.name}`,
      actionType: 'add_entity',
      payload: addedEnt,
    };
  }
  // 4. Behavior profile change intent
  else if (
    qLower.includes('strict_audit') ||
    qLower.includes('resource_guard') ||
    qLower.includes('fast_ops') ||
    qLower.includes('تدقيق') ||
    qLower.includes('حماية الموارد') ||
    qLower.includes('أداء سريع')
  ) {
    let targetProfile: BehaviorProfile = 'balanced';
    if (qLower.includes('strict') || qLower.includes('تدقيق')) targetProfile = 'strict_audit';
    else if (qLower.includes('resource') || qLower.includes('حماية')) targetProfile = 'resource_guard';
    else if (qLower.includes('fast') || qLower.includes('سريع')) targetProfile = 'fast_ops';

    const res = applyAssistantAction(
      nextSpec,
      { type: 'set_behavior_profile', label: targetProfile, payload: { profile: targetProfile } },
      ctx.lang,
    );
    nextSpec = res.spec;
    responseText = res.summary;
  }
  // 5. Color theme intent
  else if (
    qLower.includes('color') ||
    qLower.includes('theme') ||
    qLower.includes('emerald') ||
    qLower.includes('indigo') ||
    qLower.includes('amber') ||
    qLower.includes('sand') ||
    qLower.includes('crimson') ||
    qLower.includes('لون') ||
    qLower.includes('ثيم') ||
    qLower.includes('زمردي') ||
    qLower.includes('نيلي') ||
    qLower.includes('كهرماني') ||
    qLower.includes('رملي') ||
    qLower.includes('قرمزي')
  ) {
    let matchedTheme: UiColorTheme = 'ocean_slate';
    if (qLower.includes('emerald') || qLower.includes('زمرد')) matchedTheme = 'emerald_forest';
    else if (qLower.includes('indigo') || qLower.includes('نيل')) matchedTheme = 'royal_indigo';
    else if (qLower.includes('amber') || qLower.includes('كهرمان')) matchedTheme = 'amber_graphite';
    else if (qLower.includes('sand') || qLower.includes('light') || qLower.includes('رمل') || qLower.includes('فاتح')) matchedTheme = 'sand_light';
    else if (qLower.includes('crimson') || qLower.includes('قرمز')) matchedTheme = 'crimson_noir';

    const res = applyAssistantAction(
      nextSpec,
      { type: 'set_color_theme', label: matchedTheme, payload: { color_theme: matchedTheme } },
      ctx.lang,
    );
    nextSpec = res.spec;
    responseText = res.summary;
  }
  // 6. Layout preset intent
  else if (
    qLower.includes('compact_topbar') ||
    qLower.includes('split_workspace') ||
    qLower.includes('card_grid') ||
    qLower.includes('form_table') ||
    qLower.includes('شريط علوي') ||
    qLower.includes('بطاقات') ||
    qLower.includes('تخطيط')
  ) {
    let layout: UiLayoutPreset = 'compact_topbar';
    if (qLower.includes('split') || qLower.includes('منقسم')) layout = 'split_workspace';
    else if (qLower.includes('card') || qLower.includes('بطاقات')) layout = 'card_grid';
    else if (qLower.includes('form') || qLower.includes('جدول')) layout = 'form_table';
    else if (qLower.includes('sidebar') || qLower.includes('جانبي')) layout = 'sidebar_dashboard';

    const res = applyAssistantAction(
      nextSpec,
      { type: 'set_layout_preset', label: layout, payload: { layout_preset: layout } },
      ctx.lang,
    );
    nextSpec = res.spec;
    responseText = res.summary;
  }
  // 7. Inspect status intent
  else if (qLower.includes('inspect') || qLower.includes('status') || qLower.includes('فحص') || qLower.includes('حالة')) {
    const errCount = ctx.issues.filter((i) => i.severity === 'error').length;
    const warnCount = ctx.issues.filter((i) => i.severity === 'warning').length;
    responseText = isAr
      ? `الحالة الحالية (${ctx.spec.project.name}): ${ctx.spec.entities.length} كيانات، ${ctx.spec.relations?.length ?? 0} علاقات، ${errCount} أخطاء، ${warnCount} تحذيرات، ملف السلوك: ${ctx.spec.project.behavior_profile ?? 'balanced'}.`
      : `Current status (${ctx.spec.project.name}): ${ctx.spec.entities.length} entities, ${ctx.spec.relations?.length ?? 0} relations, ${errCount} errors, ${warnCount} warnings, behavior_profile: ${ctx.spec.project.behavior_profile ?? 'balanced'}.`;
    if (errCount > 0) {
      suggestedAction = {
        label: isAr ? 'إصلاح الأخطاء تلقائياً' : 'Auto-Fix Issues',
        actionType: 'apply_fix',
      };
    }
  }
  // 8. Web Bridge hint
  else if (ctx.webBridgeEnabled && (qLower.includes('web') || qLower.includes('بحث') || qLower.includes('template') || qLower.includes('قالب'))) {
    responseText = isAr
      ? 'وحدة الجلب الاختيارية جاهزة: استخدم بطاقة "الجلب الخارجي الاختياري" لتحميل قالب JSON والتحقق منه عبر المدقق المحلي قبل دمجه.'
      : 'Optional Web Fetcher is ready: use the Optional Web Fetcher card to load a template and verify it with the local validator.';
  }
  // 9. Default response
  else {
    responseText = isAr
      ? 'أهلاً! أنا المساعد الملازم (100% offline). جرب: "إصلاح الأخطاء"، "أضف كيان فاتورة"، "تفعيل تدقيق صارم"، أو "ثيم زمردي".'
      : 'Hello! I am your Companion Assistant (100% offline). Try: "fix errors", "add entity Order", "strict_audit", or "emerald theme".';
  }

  const finalText = translateWithOptionalAdapter(responseText, ctx.lang);

  return {
    nextSpec,
    message: {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sender: 'assistant',
      text: finalText,
      timestamp,
      suggestedAction,
    },
  };
}
