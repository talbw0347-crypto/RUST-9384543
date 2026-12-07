import {
  isRustKeyword,
  isValidColorTheme,
  normalizeHexColor,
  pascalToSnake,
  sanitizePascalIdent,
  sanitizeSnakeIdent,
} from './rules';
import {
  BlueprintSpec,
  EntitySpec,
  FieldConstraints,
  FieldSpec,
  RelationEffectKind,
  RelationSpec,
  RepairNotice,
  RepairReport,
  StudioLang,
  flattenFieldTypeString,
  isNumericType,
  isStringLikeType,
  parseFieldType,
} from './types';

export type { RepairNotice, RepairReport };

const MAX_DESCRIPTION_CHARS = 512;
const MAX_TITLE_CHARS = 120;
const MAX_PROJECT_NAME_CHARS = 64;
const SAFE_MAX_TYPE_NESTING = 4;

export interface NormalizationResult {
  spec: BlueprintSpec;
  report: RepairReport;
}

function makeUniquePascal(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let counter = 2;
  while (used.has(`${base}${counter}`)) {
    counter += 1;
  }
  const unique = `${base}${counter}`;
  used.add(unique);
  return unique;
}

function makeUniqueSnake(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let counter = 2;
  while (used.has(`${base}_${counter}`)) {
    counter += 1;
  }
  const unique = `${base}_${counter}`;
  used.add(unique);
  return unique;
}

function clampTrimmed(raw: string, maxChars: number): string {
  const trimmed = raw.trim();
  const chars = Array.from(trimmed);
  if (chars.length <= maxChars) return trimmed;
  return chars.slice(0, maxChars).join('');
}

function pickTargetDisplayField(tgt: EntitySpec): string {
  if (tgt.kind === 'enum') return 'label';
  for (const cand of ['name', 'title', 'code', 'sku', 'email', 'id']) {
    if (tgt.fields.some((f) => f.name === cand)) return cand;
  }
  const strField = tgt.fields.find((f) => {
    try {
      return isStringLikeType(parseFieldType(f.field_type));
    } catch {
      return false;
    }
  });
  return strField?.name ?? tgt.fields[0]?.name ?? 'name';
}

function isFieldNumeric(ft: string): boolean {
  try {
    return isNumericType(parseFieldType(ft));
  } catch {
    return false;
  }
}

function isFieldStringLike(ft: string): boolean {
  try {
    return isStringLikeType(parseFieldType(ft));
  } catch {
    return false;
  }
}

function innermostKind(ft: string): string {
  try {
    let parsed = parseFieldType(ft);
    while (parsed.kind === 'Option' || parsed.kind === 'Vec') parsed = parsed.inner;
    return parsed.kind;
  } catch {
    return '';
  }
}

function inferNumericEffect(
  src: EntitySpec,
  tgt: EntitySpec,
): {
  effect: RelationEffectKind;
  source_delta_field: string | null;
  target_value_field: string | null;
} {
  if (tgt.kind !== 'struct') {
    return { effect: 'reference_only', source_delta_field: null, target_value_field: null };
  }
  const srcDelta =
    ['quantity', 'qty', 'seats', 'tickets', 'count', 'amount'].find((cand) =>
      src.fields.some((f) => f.name === cand && isFieldNumeric(f.field_type)),
    ) ?? null;
  const tgtStock =
    ['quantity', 'stock', 'available_seats', 'seats', 'capacity', 'rooms', 'balance'].find((cand) =>
      tgt.fields.some((f) => f.name === cand && isFieldNumeric(f.field_type)),
    ) ?? null;
  if (srcDelta && tgtStock) {
    return {
      effect: 'decrement_target',
      source_delta_field: srcDelta,
      target_value_field: tgtStock,
    };
  }
  return { effect: 'reference_only', source_delta_field: null, target_value_field: null };
}

export function normalizeAndRepairBlueprint(
  rawSpec: BlueprintSpec,
  lang: StudioLang = rawSpec.project.language,
): NormalizationResult {
  const spec: BlueprintSpec = JSON.parse(JSON.stringify(rawSpec)) as BlueprintSpec;
  if (!Array.isArray(spec.relations)) {
    spec.relations = [];
  }

  const report: RepairReport = { repaired_count: 0, notices: [] };
  const push = (
    code: string,
    field: string,
    original: string,
    repaired: string,
    message: string,
    semantic_impact: boolean,
  ) => {
    report.repaired_count += 1;
    report.notices.push({ code, field, original, repaired, message, semantic_impact });
  };

  // 1. Project normalization (preserve pure Rust keywords like 'unsafe' so validator E001 rejects them)
  const rawName = spec.project.name.trim();
  if (rawName && !isRustKeyword(rawName)) {
    let fixed = sanitizeSnakeIdent(rawName, 'item');
    if (fixed.length > MAX_PROJECT_NAME_CHARS) {
      fixed = fixed.slice(0, MAX_PROJECT_NAME_CHARS).replace(/_+$/g, '') || 'offline_app';
    }
    if (fixed !== spec.project.name) {
      const orig = spec.project.name;
      spec.project.name = fixed;
      push(
        'R001',
        'project.name',
        orig,
        fixed,
        lang === 'ar'
          ? `تم تطبيع اسم المشروع من '${orig}' إلى '${fixed}'`
          : `Normalized project name from '${orig}' to '${fixed}'`,
        false,
      );
    }
  }
  const trimmedVer = spec.project.version.trim();
  if (!trimmedVer) {
    const orig = spec.project.version;
    spec.project.version = '0.1.0';
    push(
      'R004',
      'project.version',
      orig,
      '0.1.0',
      lang === 'ar' ? "تم تعيين الإصدار الافتراضي '0.1.0'" : "Set empty project version to '0.1.0'",
      false,
    );
  } else {
    spec.project.version = trimmedVer;
  }

  spec.project.system_template = spec.project.system_template ?? 'custom';
  if (
    spec.project.initial_seed_count === undefined ||
    !Number.isFinite(spec.project.initial_seed_count) ||
    spec.project.initial_seed_count < 0
  ) {
    spec.project.initial_seed_count = 3;
  } else {
    spec.project.initial_seed_count = Math.floor(spec.project.initial_seed_count);
  }
  spec.project.numbering_mode = spec.project.numbering_mode ?? 'sequential';
  spec.project.default_unit = clampTrimmed(spec.project.default_unit ?? '', 16);
  spec.project.behavior_profile = spec.project.behavior_profile ?? 'balanced';

  // 2. Entities & fields normalization
  const maxInputBytes = Math.max(1, spec.red_line_rules.max_input_bytes || 1_048_576);
  const usedEntities = new Set<string>();
  const renamedEntities: Array<[string, string]> = [];

  spec.entities.forEach((entity, eidx) => {
    const origName = entity.name;
    const basePascal = sanitizePascalIdent(origName.trim());
    if (basePascal !== origName) {
      push(
        'R001',
        `entities[${eidx}].name`,
        origName,
        basePascal,
        lang === 'ar'
          ? `تم تطبيع اسم الكيان من '${origName}' إلى '${basePascal}'`
          : `Normalized entity name from '${origName}' to '${basePascal}'`,
        false,
      );
    }
    const uniquePascal = makeUniquePascal(basePascal, usedEntities);
    if (uniquePascal !== basePascal) {
      push(
        'R002',
        `entities[${eidx}].name`,
        basePascal,
        uniquePascal,
        lang === 'ar'
          ? `تنبيه دلالي: تكرار اسم الكيان '${basePascal}'؛ تمت إعادة تسميته إلى '${uniquePascal}' — يرجى مراجعة المراجع والعمليات المرتبطة`
          : `Semantic warning: duplicate entity '${basePascal}' renamed to '${uniquePascal}' — review linked operations and relations`,
        true,
      );
    }
    if (uniquePascal !== origName) {
      renamedEntities.push([origName, uniquePascal]);
    }
    entity.name = uniquePascal;

    const cleanDesc = clampTrimmed(entity.description ?? '', MAX_DESCRIPTION_CHARS);
    if (cleanDesc !== entity.description) {
      const origD = entity.description ?? '';
      entity.description = cleanDesc;
      push(
        'R004',
        `entities[${eidx}].description`,
        origD,
        cleanDesc,
        lang === 'ar' ? 'تم تقليص وتشذيب وصف الكيان' : 'Trimmed/clamped entity description',
        false,
      );
    }

    if (entity.kind === 'struct') {
      if (entity.fields.length === 0) {
        entity.fields.push(
          {
            name: 'id',
            field_type: 'u64',
            required: true,
            constraints: {
              min_len: null,
              max_len: null,
              non_empty: false,
              range_min: null,
              range_max: null,
            },
          },
          {
            name: 'name',
            field_type: 'String',
            required: true,
            constraints: {
              min_len: null,
              max_len: null,
              non_empty: true,
              range_min: null,
              range_max: null,
            },
          },
        );
        push(
          'R003',
          `entities[${eidx}].fields`,
          '[]',
          '[id, name]',
          lang === 'ar'
            ? `الكيان '${entity.name}' لا يحتوي على حقول؛ تمت إضافة الحقلين الافتراضيين id و name`
            : `Struct '${entity.name}' had no fields; added default 'id' and 'name' fields`,
          true,
        );
      }

      const usedFields = new Set<string>();
      entity.fields.forEach((field: FieldSpec, fidx: number) => {
        const origFname = field.name;
        const baseFname = sanitizeSnakeIdent(origFname, 'field');
        if (baseFname !== origFname) {
          push(
            'R001',
            `entities[${eidx}].fields[${fidx}].name`,
            origFname,
            baseFname,
            lang === 'ar'
              ? `تم تطبيع اسم الحقل من '${origFname}' إلى '${baseFname}'`
              : `Normalized field name from '${origFname}' to '${baseFname}'`,
            false,
          );
        }
        const uniqueFname = makeUniqueSnake(baseFname, usedFields);
        if (uniqueFname !== baseFname) {
          push(
            'R002',
            `entities[${eidx}].fields[${fidx}].name`,
            baseFname,
            uniqueFname,
            lang === 'ar'
              ? `تنبيه دلالي: حقل مكرر '${baseFname}' داخل '${entity.name}'؛ أُلحقت اللاحقة ليصبح '${uniqueFname}'`
              : `Semantic warning: duplicate field '${baseFname}' in '${entity.name}' renamed to '${uniqueFname}'`,
            true,
          );
        }
        field.name = uniqueFname;

        try {
          const flat = flattenFieldTypeString(field.field_type, SAFE_MAX_TYPE_NESTING);
          if (flat.changed) {
            const origFt = field.field_type;
            field.field_type = flat.typeStr;
            push(
              'R006',
              `entities[${eidx}].fields[${fidx}].field_type`,
              origFt,
              flat.typeStr,
              lang === 'ar'
                ? `تم تبسيط التداخل العميق في نوع الحقل من '${origFt}' إلى '${flat.typeStr}'`
                : `Flattened deep wrapper nesting from '${origFt}' to '${flat.typeStr}'`,
              true,
            );
          }
        } catch {
          // Leave malformed field type to validator E011/E013
        }

        if (field.field_type.startsWith('Option<') && field.required) {
          field.required = false;
        }

        const c: FieldConstraints = field.constraints;
        const cPath = `entities[${eidx}].fields[${fidx}].constraints`;
        if (c.max_len !== null && (c.min_len === null || c.min_len <= c.max_len) && c.max_len > maxInputBytes) {
          const origMax = c.max_len;
          c.max_len = maxInputBytes;
          push(
            'R004',
            `${cPath}.max_len`,
            String(origMax),
            String(maxInputBytes),
            lang === 'ar'
              ? `تم تقييد max_len (${origMax}) بالحد الأقصى للمدخلات (${maxInputBytes})`
              : `Clamped max_len (${origMax}) to max_input_bytes (${maxInputBytes})`,
            false,
          );
        }

        if (c.range_min !== null && !Number.isFinite(c.range_min)) {
          const origR = String(c.range_min);
          c.range_min = null;
          push(
            'R005',
            `${cPath}.range_min`,
            origR,
            'null',
            lang === 'ar' ? 'تمت إزالة قيمة range_min غير المنتهية' : 'Cleared non-finite range_min',
            true,
          );
        }
        if (c.range_max !== null && !Number.isFinite(c.range_max)) {
          const origR = String(c.range_max);
          c.range_max = null;
          push(
            'R005',
            `${cPath}.range_max`,
            origR,
            'null',
            lang === 'ar' ? 'تمت إزالة قيمة range_max غير المنتهية' : 'Cleared non-finite range_max',
            true,
          );
        }

        if (
          innermostKind(field.field_type) === 'U64' &&
          c.range_min !== null &&
          c.range_min < 0 &&
          (c.range_max === null || c.range_min <= c.range_max)
        ) {
          const origR = c.range_min;
          c.range_min = 0;
          push(
            'R005',
            `${cPath}.range_min`,
            String(origR),
            '0',
            lang === 'ar'
              ? `تم تقييد range_min (${origR}) إلى 0 لأن نوع الحقل u64 غير سالب`
              : `Clamped negative range_min (${origR}) to 0 for unsigned u64 field`,
            true,
          );
        }
      });
    } else {
      if (entity.variants.length === 0) {
        entity.variants = ['Pending', 'Active'];
        push(
          'R003',
          `entities[${eidx}].variants`,
          '[]',
          '[Pending, Active]',
          lang === 'ar'
            ? `التعداد '${entity.name}' كان فارغاً؛ تمت إضافة الخيارين الافتراضيين Pending و Active`
            : `Enum '${entity.name}' had no variants; added default 'Pending' and 'Active'`,
          true,
        );
      }
      const usedVars = new Set<string>();
      entity.variants = entity.variants.map((rawVar, vidx) => {
        const baseV = sanitizePascalIdent(rawVar);
        if (baseV !== rawVar) {
          push(
            'R001',
            `entities[${eidx}].variants[${vidx}]`,
            rawVar,
            baseV,
            lang === 'ar'
              ? `تم تطبيع خيار التعداد من '${rawVar}' إلى '${baseV}'`
              : `Normalized enum variant from '${rawVar}' to '${baseV}'`,
            false,
          );
        }
        const uniqueV = makeUniquePascal(baseV, usedVars);
        if (uniqueV !== baseV) {
          push(
            'R002',
            `entities[${eidx}].variants[${vidx}]`,
            baseV,
            uniqueV,
            lang === 'ar'
              ? `تنبيه دلالي: تكرار خيار التعداد '${baseV}' في '${entity.name}'؛ تمت إعادة تسميته إلى '${uniqueV}'`
              : `Semantic warning: duplicate enum variant '${baseV}' in '${entity.name}' renamed to '${uniqueV}'`,
            true,
          );
        }
        return uniqueV;
      });
    }
  });

  if (renamedEntities.length > 0) {
    for (const op of spec.operations) {
      if (op.input_entity) {
        const mapped = renamedEntities.find(([oldN]) => oldN === op.input_entity);
        if (mapped) op.input_entity = mapped[1];
      }
    }
  }

  // 3. Operations normalization
  const usedOps = new Set<string>();
  spec.operations.forEach((op, oidx) => {
    const origName = op.name;
    const baseOp = sanitizeSnakeIdent(origName, 'item');
    if (baseOp !== origName) {
      push(
        'R001',
        `operations[${oidx}].name`,
        origName,
        baseOp,
        lang === 'ar'
          ? `تم تطبيع اسم العملية من '${origName}' إلى '${baseOp}'`
          : `Normalized operation name from '${origName}' to '${baseOp}'`,
        false,
      );
    }
    const uniqueOp = makeUniqueSnake(baseOp, usedOps);
    if (uniqueOp !== baseOp) {
      push(
        'R002',
        `operations[${oidx}].name`,
        baseOp,
        uniqueOp,
        lang === 'ar'
          ? `تنبيه دلالي: اسم العملية مكرر '${baseOp}'؛ أُلحقت اللاحقة ليصبح '${uniqueOp}'`
          : `Semantic warning: duplicate operation '${baseOp}' renamed to '${uniqueOp}'`,
        true,
      );
    }
    op.name = uniqueOp;

    const cleanErr = sanitizePascalIdent(op.error_variant);
    if (cleanErr !== op.error_variant) {
      const origErr = op.error_variant;
      op.error_variant = cleanErr;
      push(
        'R001',
        `operations[${oidx}].error_variant`,
        origErr,
        cleanErr,
        lang === 'ar'
          ? `تم تطبيع نوع خطأ العملية من '${origErr}' إلى '${cleanErr}'`
          : `Normalized error_variant from '${origErr}' to '${cleanErr}'`,
        false,
      );
    }

    if (!op.output_type.trim()) {
      op.output_type = 'String';
      push(
        'R004',
        `operations[${oidx}].output_type`,
        '',
        'String',
        lang === 'ar' ? "تم تعيين output_type الافتراضي إلى 'String'" : "Set empty output_type to 'String'",
        false,
      );
    }

    op.description = clampTrimmed(op.description ?? '', MAX_DESCRIPTION_CHARS);

    const usedParams = new Set<string>();
    op.params.forEach((p, pidx) => {
      const origP = p.name;
      const baseP = sanitizeSnakeIdent(origP, 'field');
      if (baseP !== origP) {
        push(
          'R001',
          `operations[${oidx}].params[${pidx}].name`,
          origP,
          baseP,
          lang === 'ar'
            ? `تم تطبيع اسم المعامل من '${origP}' إلى '${baseP}'`
            : `Normalized param name from '${origP}' to '${baseP}'`,
          false,
        );
      }
      const uniqueP = makeUniqueSnake(baseP, usedParams);
      if (uniqueP !== baseP) {
        push(
          'R002',
          `operations[${oidx}].params[${pidx}].name`,
          baseP,
          uniqueP,
          lang === 'ar'
            ? `تنبيه دلالي: معامل مكرر '${baseP}'؛ أُلحقت اللاحقة ليصبح '${uniqueP}'`
            : `Semantic warning: duplicate param '${baseP}' renamed to '${uniqueP}'`,
          true,
        );
      }
      p.name = uniqueP;

      try {
        const flat = flattenFieldTypeString(p.param_type, SAFE_MAX_TYPE_NESTING);
        if (flat.changed) {
          const origPt = p.param_type;
          p.param_type = flat.typeStr;
          push(
            'R006',
            `operations[${oidx}].params[${pidx}].param_type`,
            origPt,
            flat.typeStr,
            lang === 'ar'
              ? `تم تبسيط تداخل نوع المعامل من '${origPt}' إلى '${flat.typeStr}'`
              : `Flattened param type nesting from '${origPt}' to '${flat.typeStr}'`,
            true,
          );
        }
      } catch {
        // Leave invalid type for validator
      }
    });
  });

  // 4. UI defaults
  if (spec.ui_layout_spec) {
    const ui = spec.ui_layout_spec;
    let cleanTitle = clampTrimmed(ui.title ?? '', MAX_TITLE_CHARS);
    if (!cleanTitle) {
      cleanTitle = spec.project.name.replace(/_/g, ' ').trim() || 'Offline Studio';
      push(
        'R007',
        'ui_layout_spec.title',
        '',
        cleanTitle,
        lang === 'ar'
          ? `تم تعبئة عنوان الواجهة الفارغ بالقيمة '${cleanTitle}'`
          : `Populated empty UI title with '${cleanTitle}'`,
        false,
      );
    }
    ui.title = cleanTitle;

    const normTheme = (ui.theme_mode ?? '').trim().toLowerCase().replace(/[-\s]+/g, '_');
    if (!normTheme) {
      ui.theme_mode = 'dark';
    } else if (['light', 'dark', 'high_contrast'].includes(normTheme) && normTheme !== ui.theme_mode) {
      ui.theme_mode = normTheme;
    }

    const normDir = (ui.direction ?? '').trim().toLowerCase();
    if (!normDir) {
      ui.direction = lang === 'ar' ? 'rtl' : 'auto';
    } else if (['auto', 'rtl', 'ltr'].includes(normDir) && normDir !== ui.direction) {
      ui.direction = normDir;
    }

    const normPreset = (ui.layout_preset ?? '').trim().toLowerCase().replace(/[-\s]+/g, '_');
    if (!normPreset) {
      ui.layout_preset = 'sidebar_dashboard';
    } else if (
      [
        'form_table',
        'sidebar_dashboard',
        'split_workspace',
        'card_grid',
        'compact_topbar',
      ].includes(normPreset) &&
      normPreset !== ui.layout_preset
    ) {
      ui.layout_preset = normPreset;
    }

    const normColorTheme = (ui.color_theme ?? '').trim().toLowerCase().replace(/[-\s]+/g, '_');
    if (!normColorTheme) {
      ui.color_theme = 'ocean_slate';
    } else if (isValidColorTheme(normColorTheme) && normColorTheme !== ui.color_theme) {
      ui.color_theme = normColorTheme;
    }

    const normScale = (ui.font_scale ?? '').trim().toLowerCase();
    if (!normScale) {
      ui.font_scale = 'medium';
    } else if (['small', 'medium', 'large'].includes(normScale) && normScale !== ui.font_scale) {
      ui.font_scale = normScale;
    }

    const normDensity = (ui.density ?? '').trim().toLowerCase();
    if (!normDensity) {
      ui.density = 'comfortable';
    } else if (
      ['compact', 'comfortable', 'spacious'].includes(normDensity) &&
      normDensity !== ui.density
    ) {
      ui.density = normDensity;
    }

    if (ui.confirm_destructive === undefined) {
      ui.confirm_destructive = true;
    }

    const normMotion = (ui.motion_style ?? '').trim().toLowerCase();
    if (!normMotion) {
      ui.motion_style = 'calm';
    } else if (['calm', 'snappy', 'none'].includes(normMotion) && normMotion !== ui.motion_style) {
      ui.motion_style = normMotion;
    }

    const paletteTokens: Array<[keyof typeof ui.palette, string]> = [
      ['primary', '#2563EB'],
      ['secondary', '#0D9488'],
      ['background', '#0F172A'],
      ['surface', '#1E293B'],
      ['text', '#F8FAFC'],
      ['border', '#334155'],
    ];
    for (const [token, fallback] of paletteTokens) {
      const cur = (ui.palette[token] ?? '').trim();
      if (!cur) {
        ui.palette[token] = fallback;
        push(
          'R007',
          `ui_layout_spec.palette.${token}`,
          '',
          fallback,
          lang === 'ar'
            ? `تم تعيين اللون الافتراضي '${fallback}' للحقل ${token}`
            : `Set default color '${fallback}' for empty palette.${token}`,
          false,
        );
      } else {
        const normHex = normalizeHexColor(cur);
        if (normHex && normHex !== ui.palette[token]) {
          const origHex = ui.palette[token];
          ui.palette[token] = normHex;
          push(
            'R007',
            `ui_layout_spec.palette.${token}`,
            origHex,
            normHex,
            lang === 'ar'
              ? `تم توحيد صيغة اللون ${token} إلى '${normHex}'`
              : `Normalized palette.${token} hex color to '${normHex}'`,
            false,
          );
        }
      }
    }
  }

  // 5. Relations normalization & deterministic inference
  const usedRels = new Set<string>();
  const relations: RelationSpec[] = spec.relations ?? [];
  relations.forEach((rel, idx) => {
    const origName = rel.name;
    const baseR = sanitizeSnakeIdent(origName, 'rel');
    const uniqueR = makeUniqueSnake(baseR, usedRels);
    if (uniqueR !== origName) {
      const semantic = uniqueR !== baseR;
      rel.name = uniqueR;
      push(
        semantic ? 'R002' : 'R008',
        `relations[${idx}].name`,
        origName,
        uniqueR,
        semantic
          ? lang === 'ar'
            ? `تنبيه دلالي: اسم العلاقة مكرر '${baseR}'؛ أُلحقت اللاحقة '${uniqueR}'`
            : `Semantic warning: duplicate relation '${baseR}' renamed to '${uniqueR}'`
          : lang === 'ar'
            ? `تم تطبيع اسم العلاقة إلى '${uniqueR}'`
            : `Normalized relation name to '${uniqueR}'`,
        semantic,
      );
    }
    const matchedSrc = spec.entities.find(
      (e) => e.name.toLowerCase() === rel.source_entity.trim().toLowerCase(),
    );
    if (matchedSrc) rel.source_entity = matchedSrc.name;
    const matchedTgt = spec.entities.find(
      (e) => e.name.toLowerCase() === rel.target_entity.trim().toLowerCase(),
    );
    if (matchedTgt) rel.target_entity = matchedTgt.name;
    if (!rel.target_field.trim()) {
      rel.target_field = matchedTgt ? pickTargetDisplayField(matchedTgt) : 'name';
    }
  });

  for (const src of spec.entities) {
    if (src.kind !== 'struct') continue;
    for (const field of src.fields) {
      if (!isFieldStringLike(field.field_type) && !isFieldNumeric(field.field_type)) continue;
      for (const tgt of spec.entities) {
        if (tgt.name === src.name) continue;
        const tgtSnake = pascalToSnake(tgt.name);
        const idPattern = `${tgtSnake}_id`;
        const matchesFk =
          field.name === idPattern ||
          field.name === tgtSnake ||
          (src.name === 'Order' && tgt.name === 'Product' && field.name === 'product_name');
        if (!matchesFk) continue;
        const exists = relations.some(
          (r) =>
            r.source_entity === src.name &&
            r.source_field === field.name &&
            r.target_entity === tgt.name,
        );
        if (exists) continue;

        const targetField =
          field.name === idPattern &&
          tgt.kind === 'struct' &&
          tgt.fields.some((f) => f.name === 'id') &&
          isFieldNumeric(field.field_type)
            ? 'id'
            : pickTargetDisplayField(tgt);
        const eff = inferNumericEffect(src, tgt);
        let inferredDelete: 'restrict' | 'cascade' = 'restrict';
        if (spec.project.behavior_profile === 'fast_ops') {
          const reverseCascade = relations.some(
            (r) =>
              r.on_delete === 'cascade' &&
              r.source_entity === tgt.name &&
              r.target_entity === src.name,
          );
          inferredDelete = reverseCascade ? 'restrict' : 'cascade';
        }
        const baseR = sanitizeSnakeIdent(`${pascalToSnake(src.name)}_${tgtSnake}_ref`, 'rel');
        const relName = makeUniqueSnake(baseR, usedRels);
        relations.push({
          name: relName,
          source_entity: src.name,
          source_field: field.name,
          target_entity: tgt.name,
          target_field: targetField,
          on_delete: inferredDelete,
          effect: eff.effect,
          source_delta_field: eff.source_delta_field,
          target_value_field: eff.target_value_field,
        });
        push(
          'R009',
          'relations',
          '',
          `${src.name}.${field.name} -> ${tgt.name}`,
          lang === 'ar'
            ? `تم استنتاج علاقة تلقائية '${relName}': ${src.name}.${field.name} -> ${tgt.name}`
            : `Inferred relation '${relName}': ${src.name}.${field.name} -> ${tgt.name}`,
          false,
        );
      }
    }
  }
  spec.relations = relations;

  return { spec, report };
}
