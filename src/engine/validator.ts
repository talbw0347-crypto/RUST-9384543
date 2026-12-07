import {
  BlueprintSpec,
  ParsedFieldType,
  StudioLang,
  ValidationIssue,
  ValidationReport,
  isNumericType,
  isStringLikeType,
  parseFieldType,
} from './types';
import {
  MAX_INPUT_BYTES_CAP,
  MAX_ITEMS_CAP,
  NETWORK_CRATES,
  SECRET_MARKERS,
  isRustKeyword,
  isValidColorTheme,
  isValidHexColor,
  isValidPascalIdent,
  isValidSnakeIdent,
  normalizeCrateName,
} from './rules';

export { isRustKeyword, isValidHexColor, isValidPascalIdent, isValidSnakeIdent };

function pushErr(issues: ValidationIssue[], code: string, field: string, message: string): void {
  issues.push({ code, severity: 'error', field, message });
}

function pushWarn(issues: ValidationIssue[], code: string, field: string, message: string): void {
  issues.push({ code, severity: 'warning', field, message });
}

function tMsg(lang: StudioLang, en: string, ar: string): string {
  return lang === 'ar' ? ar : en;
}

function checkSecretString(
  value: string,
  field: string,
  lang: StudioLang,
  issues: ValidationIssue[],
): void {
  const lower = value.toLowerCase();
  for (const marker of SECRET_MARKERS) {
    if (lower.includes(marker)) {
      pushErr(
        issues,
        'E007',
        field,
        tMsg(
          lang,
          `potential hardcoded secret marker '${marker}' rejected by forbid_hardcoded_secrets`,
          `تم رفض مؤشر سرّي مضمّن محتمل '${marker}' بموجب قاعدة forbid_hardcoded_secrets`,
        ),
      );
    }
  }
}

export function validateSeedPathSafety(rawRel: string, lang: StudioLang = 'en'): string | null {
  const trimmed = rawRel.trim();
  if (!trimmed) {
    return tMsg(lang, 'empty seed path', 'مسار البذرة (seed path) فارغ');
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[a-zA-Z]:/.test(trimmed)) {
    return tMsg(
      lang,
      `unsafe seed path '${rawRel}': absolute or drive-prefixed paths are forbidden`,
      `مسار بذرة غير آمن '${rawRel}': المسارات المطلقة أو المحتوية على حرف القرص ممنوعة`,
    );
  }
  const segments = trimmed.split(/[\\/]/);
  for (const seg of segments) {
    if (seg === '..') {
      return tMsg(
        lang,
        `unsafe seed path '${rawRel}': parent directory traversal ('..') is forbidden`,
        `مسار بذرة غير آمن '${rawRel}': اجتياز المجلد الأب ('..') ممنوع أمنياً`,
      );
    }
  }
  return null;
}

export function validateBlueprint(
  spec: BlueprintSpec,
  lang: StudioLang = spec.project.language ?? 'en',
): ValidationReport {
  const issues: ValidationIssue[] = [];

  if (!isValidSnakeIdent(spec.project.name) || spec.project.name.length > 64) {
    pushErr(
      issues,
      'E001',
      'project.name',
      tMsg(
        lang,
        `'${spec.project.name}' must be a non-keyword snake_case Rust crate identifier (1..=64 chars, [a-z0-9_])`,
        `الاسم '${spec.project.name}' يجب أن يكون معرّف crate صالحاً بصيغة snake_case وليس كلمة محجوزة في Rust (1..=64 محرفاً)`,
      ),
    );
  }

  if (!spec.project.version.trim() || !/^[a-zA-Z0-9.\-+]+$/.test(spec.project.version)) {
    pushErr(
      issues,
      'E002',
      'project.version',
      tMsg(
        lang,
        'project version must be a non-empty ASCII semver string',
        'إصدار المشروع يجب أن يكون نص semver ASCII غير فارغ',
      ),
    );
  }

  if (
    spec.project.initial_seed_count !== undefined &&
    (!Number.isFinite(spec.project.initial_seed_count) ||
      spec.project.initial_seed_count < 0 ||
      spec.project.initial_seed_count > 50)
  ) {
    pushErr(
      issues,
      'E050',
      'project.initial_seed_count',
      tMsg(
        lang,
        `initial_seed_count (${spec.project.initial_seed_count}) must be between 0 and 50`,
        `عدد السجلات الأولية (${spec.project.initial_seed_count}) يجب أن يكون بين 0 و 50`,
      ),
    );
  }

  const behaviorProfile = spec.project.behavior_profile ?? 'balanced';
  if (!['balanced', 'strict_audit', 'resource_guard', 'fast_ops'].includes(behaviorProfile)) {
    pushErr(
      issues,
      'E053',
      'project.behavior_profile',
      tMsg(
        lang,
        `invalid behavior_profile '${behaviorProfile}' (supported: balanced, strict_audit, resource_guard, fast_ops)`,
        `ملف السلوك behavior_profile غير صالح '${behaviorProfile}' (المدعوم: balanced, strict_audit, resource_guard, fast_ops)`,
      ),
    );
  }

  if (spec.project.archetype === 'web_service' && spec.project.offline_only) {
    pushWarn(
      issues,
      'W001',
      'project.archetype',
      tMsg(
        lang,
        'web_service with offline_only=true will bind/dispatch purely locally without external network crates',
        'النمط web_service مع offline_only=true سيعمل محلياً بالكامل بدون حزم شبكة خارجية',
      ),
    );
  }

  const rules = spec.red_line_rules;
  if (
    !Number.isFinite(rules.max_input_bytes) ||
    rules.max_input_bytes <= 0 ||
    rules.max_input_bytes > MAX_INPUT_BYTES_CAP
  ) {
    pushErr(
      issues,
      'E003',
      'red_line_rules.max_input_bytes',
      tMsg(
        lang,
        'max_input_bytes must be between 1 and 104,857,600 (100 MiB)',
        'قيمة max_input_bytes يجب أن تكون بين 1 و 104,857,600 بايت (100 ميجابايت)',
      ),
    );
  }

  if (
    !Number.isFinite(rules.max_depth_or_items) ||
    rules.max_depth_or_items <= 0 ||
    rules.max_depth_or_items > MAX_ITEMS_CAP
  ) {
    pushErr(
      issues,
      'E004',
      'red_line_rules.max_depth_or_items',
      tMsg(
        lang,
        'max_depth_or_items must be between 1 and 1,000,000',
        'قيمة max_depth_or_items يجب أن تكون بين 1 و 1,000,000',
      ),
    );
  }

  const allowedNorm = new Set(rules.allowed_dependencies.map(normalizeCrateName).filter(Boolean));
  const forbiddenNorm = new Set(
    rules.forbidden_dependencies.map(normalizeCrateName).filter(Boolean),
  );

  for (const dep of allowedNorm) {
    if (forbiddenNorm.has(dep)) {
      pushErr(
        issues,
        'E005',
        'red_line_rules.allowed_dependencies',
        tMsg(
          lang,
          `dependency conflict: '${dep}' appears in both allowed_dependencies and forbidden_dependencies`,
          `تعارض اعتماديات: الحزمة '${dep}' موجودة في القائمة المسموحة والممنوعة معاً`,
        ),
      );
    }
    if (spec.project.offline_only && NETWORK_CRATES.has(dep)) {
      pushErr(
        issues,
        'E006',
        'red_line_rules.allowed_dependencies',
        tMsg(
          lang,
          `offline_only conflict: network crate '${dep}' cannot be allowed when project.offline_only=true`,
          `تعارض وضع الأوفلاين: لا يمكن السماح بحزمة الشبكة '${dep}' عندما يكون offline_only=true`,
        ),
      );
    }
  }

  if (rules.forbid_hardcoded_secrets) {
    checkSecretString(spec.project.name, 'project.name', lang, issues);
    if (spec.project.default_unit) {
      checkSecretString(spec.project.default_unit, 'project.default_unit', lang, issues);
    }
    spec.entities.forEach((ent, idx) => {
      checkSecretString(ent.description, `entities[${idx}].description`, lang, issues);
      ent.fields.forEach((f, fidx) => {
        checkSecretString(f.name, `entities[${idx}].fields[${fidx}].name`, lang, issues);
      });
    });
    spec.operations.forEach((op, idx) => {
      checkSecretString(op.description, `operations[${idx}].description`, lang, issues);
      op.preconditions.forEach((p, pidx) => {
        checkSecretString(p, `operations[${idx}].preconditions[${pidx}]`, lang, issues);
      });
      op.postconditions.forEach((p, pidx) => {
        checkSecretString(p, `operations[${idx}].postconditions[${pidx}]`, lang, issues);
      });
    });
    if (spec.ui_layout_spec) {
      checkSecretString(spec.ui_layout_spec.title, 'ui_layout_spec.title', lang, issues);
    }
  }

  const allSeeds = [
    ...spec.seed_sources.rust_files.map((p, i) => ({ field: `seed_sources.rust_files[${i}]`, p })),
    ...spec.seed_sources.schema_files.map((p, i) => ({
      field: `seed_sources.schema_files[${i}]`,
      p,
    })),
    ...spec.seed_sources.raw_image_files.map((p, i) => ({
      field: `seed_sources.raw_image_files[${i}]`,
      p,
    })),
  ];
  for (const item of allSeeds) {
    const err = validateSeedPathSafety(item.p, lang);
    if (err) {
      pushErr(issues, 'E038', item.field, err);
    }
  }

  if (spec.entities.length > rules.max_depth_or_items) {
    pushErr(
      issues,
      'E008',
      'entities',
      tMsg(
        lang,
        `entity count (${spec.entities.length}) exceeds red_line_rules.max_depth_or_items (${rules.max_depth_or_items})`,
        `عدد الكيانات (${spec.entities.length}) يتجاوز الحد الأقصى المسموح (${rules.max_depth_or_items})`,
      ),
    );
  }

  const seenEntities = new Set<string>();
  spec.entities.forEach((entity, idx) => {
    const entPath = `entities[${idx}]`;
    if (!isValidPascalIdent(entity.name)) {
      pushErr(
        issues,
        'E009',
        `${entPath}.name`,
        tMsg(
          lang,
          `entity name '${entity.name}' must be a valid non-keyword PascalCase Rust identifier`,
          `اسم الكيان '${entity.name}' يجب أن يكون معرّف Rust صالحاً بصيغة PascalCase`,
        ),
      );
    }
    if (seenEntities.has(entity.name)) {
      pushErr(
        issues,
        'E010',
        `${entPath}.name`,
        tMsg(
          lang,
          `duplicate entity name '${entity.name}'`,
          `اسم الكيان مكرر: '${entity.name}'`,
        ),
      );
    }
    seenEntities.add(entity.name);

    if (entity.kind === 'struct') {
      if (entity.fields.length > rules.max_depth_or_items) {
        pushErr(
          issues,
          'E011',
          `${entPath}.fields`,
          tMsg(
            lang,
            'field count exceeds red_line_rules.max_depth_or_items',
            'عدد الحقول يتجاوز الحد الأقصى المسموح max_depth_or_items',
          ),
        );
      }
      const seenFields = new Set<string>();
      entity.fields.forEach((field, fidx) => {
        const fPath = `${entPath}.fields[${fidx}]`;
        if (!isValidSnakeIdent(field.name)) {
          pushErr(
            issues,
            'E012',
            `${fPath}.name`,
            tMsg(
              lang,
              `field name '${field.name}' must be a valid non-keyword snake_case Rust identifier`,
              `اسم الحقل '${field.name}' يجب أن يكون بصيغة snake_case صالحة وليس كلمة محجوزة`,
            ),
          );
        }
        if (seenFields.has(field.name)) {
          pushErr(
            issues,
            'E013',
            `${fPath}.name`,
            tMsg(
              lang,
              `duplicate field name '${field.name}' in entity '${entity.name}'`,
              `حقل مكرر '${field.name}' داخل الكيان '${entity.name}'`,
            ),
          );
        }
        seenFields.add(field.name);

        let parsedType: ParsedFieldType | null = null;
        try {
          parsedType = parseFieldType(field.field_type);
        } catch (err) {
          pushErr(
            issues,
            'E039',
            `${fPath}.field_type`,
            err instanceof Error ? err.message : 'invalid field type',
          );
        }

        const c = field.constraints;
        if (c.min_len !== null && c.max_len !== null && c.min_len > c.max_len) {
          pushErr(
            issues,
            'E014',
            `${fPath}.constraints`,
            tMsg(
              lang,
              `invalid length bounds: min_len (${c.min_len}) > max_len (${c.max_len})`,
              `حدود الطول غير صالحة: min_len (${c.min_len}) أكبر من max_len (${c.max_len})`,
            ),
          );
        }
        if (c.range_min !== null && !Number.isFinite(c.range_min)) {
          pushErr(
            issues,
            'E015',
            `${fPath}.constraints.range_min`,
            tMsg(lang, 'range_min must be a finite number', 'قيمة range_min يجب أن تكون رقماً منتهياً'),
          );
        }
        if (c.range_max !== null && !Number.isFinite(c.range_max)) {
          pushErr(
            issues,
            'E015',
            `${fPath}.constraints.range_max`,
            tMsg(lang, 'range_max must be a finite number', 'قيمة range_max يجب أن تكون رقماً منتهياً'),
          );
        }
        if (c.range_min !== null && c.range_max !== null && c.range_min > c.range_max) {
          pushErr(
            issues,
            'E016',
            `${fPath}.constraints`,
            tMsg(
              lang,
              `invalid numeric bounds: range_min (${c.range_min}) > range_max (${c.range_max})`,
              `نطاق رقمي غير صالح: range_min (${c.range_min}) أكبر من range_max (${c.range_max})`,
            ),
          );
        }

        if (parsedType) {
          if ((c.range_min !== null || c.range_max !== null) && !isNumericType(parsedType)) {
            pushErr(
              issues,
              'E017',
              `${fPath}.constraints`,
              tMsg(
                lang,
                `numeric range constraint applied to non-numeric field '${field.name}' (${field.field_type})`,
                `تم تطبيق قيد نطاق رقمي على حقل غير رقمي '${field.name}' (${field.field_type})`,
              ),
            );
          }
          if (
            (c.min_len !== null || c.max_len !== null || c.non_empty) &&
            !isStringLikeType(parsedType) &&
            parsedType.kind !== 'Vec'
          ) {
            pushErr(
              issues,
              'E018',
              `${fPath}.constraints`,
              tMsg(
                lang,
                `length/non_empty constraint applied to unsupported field '${field.name}' (${field.field_type})`,
                `تم تطبيق قيد الطول/عدم الفراغ على نوع حقل غير مدعوم '${field.name}' (${field.field_type})`,
              ),
            );
          }
        }
      });
    } else {
      if (entity.variants.length === 0) {
        pushErr(
          issues,
          'E019',
          `${entPath}.variants`,
          tMsg(
            lang,
            `enum entity '${entity.name}' must declare at least one variant`,
            `الكيان التعدادي '${entity.name}' يجب أن يحتوي على خيار (variant) واحد على الأقل`,
          ),
        );
      }
      const seenVariants = new Set<string>();
      entity.variants.forEach((variant, vidx) => {
        if (!isValidPascalIdent(variant)) {
          pushErr(
            issues,
            'E020',
            `${entPath}.variants[${vidx}]`,
            tMsg(
              lang,
              `enum variant '${variant}' must be a valid non-keyword PascalCase identifier`,
              `خيار التعداد '${variant}' يجب أن يكون بصيغة PascalCase صالحة`,
            ),
          );
        }
        if (seenVariants.has(variant)) {
          pushErr(
            issues,
            'E021',
            `${entPath}.variants[${vidx}]`,
            tMsg(
              lang,
              `duplicate enum variant '${variant}' in '${entity.name}'`,
              `خيار تعداد مكرر '${variant}' في '${entity.name}'`,
            ),
          );
        }
        seenVariants.add(variant);
      });
    }
  });

  if (spec.operations.length > rules.max_depth_or_items) {
    pushErr(
      issues,
      'E022',
      'operations',
      tMsg(
        lang,
        'operation count exceeds red_line_rules.max_depth_or_items',
        'عدد العمليات يتجاوز الحد الأقصى المسموح max_depth_or_items',
      ),
    );
  }

  const seenOps = new Set<string>();
  spec.operations.forEach((op, idx) => {
    const opPath = `operations[${idx}]`;
    if (!isValidSnakeIdent(op.name)) {
      pushErr(
        issues,
        'E023',
        `${opPath}.name`,
        tMsg(
          lang,
          `operation name '${op.name}' must be a valid non-keyword snake_case identifier`,
          `اسم العملية '${op.name}' يجب أن يكون بصيغة snake_case صالحة`,
        ),
      );
    }
    if (seenOps.has(op.name)) {
      pushErr(
        issues,
        'E024',
        `${opPath}.name`,
        tMsg(lang, `duplicate operation name '${op.name}'`, `اسم العملية مكرر: '${op.name}'`),
      );
    }
    seenOps.add(op.name);

    if (!isValidPascalIdent(op.error_variant)) {
      pushErr(
        issues,
        'E025',
        `${opPath}.error_variant`,
        tMsg(
          lang,
          `error_variant '${op.error_variant}' must be a valid non-keyword PascalCase identifier`,
          `متغير الخطأ '${op.error_variant}' يجب أن يكون بصيغة PascalCase صالحة`,
        ),
      );
    }

    if (!op.output_type.trim()) {
      pushErr(
        issues,
        'E026',
        `${opPath}.output_type`,
        tMsg(lang, 'output_type must not be empty', 'نوع المخرج output_type يجب ألا يكون فارغاً'),
      );
    }

    if (op.input_entity && !seenEntities.has(op.input_entity)) {
      pushErr(
        issues,
        'E027',
        `${opPath}.input_entity`,
        tMsg(
          lang,
          `referenced input_entity '${op.input_entity}' does not exist in entities`,
          `الكيان المرجعي '${op.input_entity}' غير موجود في قائمة الكيانات`,
        ),
      );
    }

    const seenParams = new Set<string>();
    op.params.forEach((param, pidx) => {
      if (!isValidSnakeIdent(param.name)) {
        pushErr(
          issues,
          'E028',
          `${opPath}.params[${pidx}].name`,
          tMsg(
            lang,
            `param name '${param.name}' must be a valid non-keyword snake_case identifier`,
            `اسم المعامل '${param.name}' يجب أن يكون بصيغة snake_case صالحة`,
          ),
        );
      }
      if (seenParams.has(param.name)) {
        pushErr(
          issues,
          'E029',
          `${opPath}.params[${pidx}].name`,
          tMsg(
            lang,
            `duplicate param '${param.name}' in operation '${op.name}'`,
            `معامل مكرر '${param.name}' في العملية '${op.name}'`,
          ),
        );
      }
      seenParams.add(param.name);

      try {
        parseFieldType(param.param_type);
      } catch (err) {
        pushErr(
          issues,
          'E040',
          `${opPath}.params[${pidx}].param_type`,
          err instanceof Error ? err.message : 'invalid parameter type',
        );
      }
    });
  });

  const seenRelNames = new Set<string>();
  (spec.relations ?? []).forEach((rel, idx) => {
    const rPath = `relations[${idx}]`;
    if (rules.forbid_hardcoded_secrets) {
      checkSecretString(rel.name, `${rPath}.name`, lang, issues);
    }
    if (!isValidSnakeIdent(rel.name)) {
      pushErr(
        issues,
        'E047',
        `${rPath}.name`,
        tMsg(
          lang,
          `relation name '${rel.name}' must be a valid non-keyword snake_case identifier`,
          `اسم العلاقة '${rel.name}' يجب أن يكون معرّف snake_case صالحاً`,
        ),
      );
    }
    if (seenRelNames.has(rel.name)) {
      pushErr(
        issues,
        'E047',
        `${rPath}.name`,
        tMsg(lang, `duplicate relation name '${rel.name}'`, `اسم العلاقة مكرر: '${rel.name}'`),
      );
    }
    seenRelNames.add(rel.name);

    const srcEnt = spec.entities.find((e) => e.name === rel.source_entity);
    const tgtEnt = spec.entities.find((e) => e.name === rel.target_entity);
    if (!srcEnt) {
      pushErr(
        issues,
        'E044',
        `${rPath}.source_entity`,
        tMsg(
          lang,
          `relation source_entity '${rel.source_entity}' does not exist`,
          `الكيان المصدر '${rel.source_entity}' في العلاقة غير موجود`,
        ),
      );
    }
    if (!tgtEnt) {
      pushErr(
        issues,
        'E044',
        `${rPath}.target_entity`,
        tMsg(
          lang,
          `relation target_entity '${rel.target_entity}' does not exist`,
          `الكيان الهدف '${rel.target_entity}' في العلاقة غير موجود`,
        ),
      );
    }

    if (srcEnt && srcEnt.kind === 'struct' && !srcEnt.fields.some((f) => f.name === rel.source_field)) {
      pushErr(
        issues,
        'E045',
        `${rPath}.source_field`,
        tMsg(
          lang,
          `relation source_field '${rel.source_field}' not found on entity '${srcEnt.name}'`,
          `الحقل المرجعي '${rel.source_field}' غير موجود في الكيان '${srcEnt.name}'`,
        ),
      );
    }
    if (tgtEnt) {
      const validTarget =
        tgtEnt.kind === 'enum'
          ? rel.target_field === 'label' || rel.target_field === 'id'
          : rel.target_field === '_uid' || tgtEnt.fields.some((f) => f.name === rel.target_field);
      if (!validTarget) {
        pushErr(
          issues,
          'E045',
          `${rPath}.target_field`,
          tMsg(
            lang,
            `relation target_field '${rel.target_field}' not found on target entity '${tgtEnt.name}'`,
            `الحقل الهدف '${rel.target_field}' غير موجود في الكيان '${tgtEnt.name}'`,
          ),
        );
      }
    }

    if (srcEnt && tgtEnt && srcEnt.kind === 'struct') {
      const srcField = srcEnt.fields.find((f) => f.name === rel.source_field);
      if (srcField) {
        let typeCompatible = true;
        try {
          const srcParsed = parseFieldType(srcField.field_type);
          if (srcParsed.kind === 'Vec') {
            typeCompatible = false;
          } else {
            let srcBase: ParsedFieldType = srcParsed;
            while (srcBase.kind === 'Option' || srcBase.kind === 'Vec') srcBase = srcBase.inner;
            if (tgtEnt.kind === 'enum') {
              if (rel.target_field === 'label') {
                typeCompatible = srcBase.kind === 'String';
              } else if (rel.target_field === 'id') {
                typeCompatible =
                  srcBase.kind === 'U64' || srcBase.kind === 'I64' || srcBase.kind === 'String';
              }
            } else if (tgtEnt.kind === 'struct') {
              if (rel.target_field === '_uid') {
                typeCompatible =
                  srcBase.kind === 'U64' || srcBase.kind === 'I64' || srcBase.kind === 'String';
              } else {
                const tgtField = tgtEnt.fields.find((f) => f.name === rel.target_field);
                if (tgtField) {
                  const tgtParsed = parseFieldType(tgtField.field_type);
                  if (tgtParsed.kind === 'Vec') {
                    typeCompatible = false;
                  } else {
                    let tgtBase: ParsedFieldType = tgtParsed;
                    while (tgtBase.kind === 'Option' || tgtBase.kind === 'Vec') tgtBase = tgtBase.inner;
                    const srcNum = srcBase.kind === 'U64' || srcBase.kind === 'I64' || srcBase.kind === 'F64';
                    const tgtNum = tgtBase.kind === 'U64' || tgtBase.kind === 'I64' || tgtBase.kind === 'F64';
                    typeCompatible = srcBase.kind === tgtBase.kind || (srcNum && tgtNum);
                  }
                }
              }
            }
          }
        } catch {
          typeCompatible = true;
        }
        if (!typeCompatible) {
          pushErr(
            issues,
            'E049',
            rPath,
            tMsg(
              lang,
              `incompatible types for relation '${rel.name}': ${rel.source_entity}.${rel.source_field} (${srcField.field_type}) -> ${rel.target_entity}.${rel.target_field}`,
              `أنواع الحقول غير متوافقة في العلاقة '${rel.name}': ${rel.source_entity}.${rel.source_field} (${srcField.field_type}) -> ${rel.target_entity}.${rel.target_field}`,
            ),
          );
        }
      }
    }

    if (rel.source_entity === rel.target_entity && rel.on_delete === 'cascade') {
      pushErr(
        issues,
        'E048',
        `${rPath}.on_delete`,
        tMsg(
          lang,
          `self-referential relation '${rel.name}' on '${rel.source_entity}' cannot use on_delete='cascade'`,
          `العلاقة الذاتية '${rel.name}' على الكيان '${rel.source_entity}' لا يمكن أن تستخدم الحذف المتتالي (cascade)`,
        ),
      );
    }

    if (rel.effect !== 'reference_only') {
      const srcField = srcEnt?.fields.find((f) => f.name === rel.source_delta_field);
      const tgtField = tgtEnt?.fields.find((f) => f.name === rel.target_value_field);
      let srcNum = false;
      let tgtNum = false;
      try {
        if (srcField) srcNum = isNumericType(parseFieldType(srcField.field_type));
        if (tgtField) tgtNum = isNumericType(parseFieldType(tgtField.field_type));
      } catch {
        srcNum = false;
        tgtNum = false;
      }
      if (!srcNum || !tgtNum) {
        pushErr(
          issues,
          'E046',
          rPath,
          tMsg(
            lang,
            'numeric effect relation requires valid numeric source_delta_field and target_value_field',
            'العلاقة ذات الأثر الرقمي تتطلب حقلاً رقمياً صالحاً في المصدر والهدف',
          ),
        );
      }
    }
  });

  // Detect multi-hop directed cycles along cascade delete edges (target -> source)
  const cascadeAdj = new Map<string, Array<{ idx: number; next: string; name: string }>>();
  (spec.relations ?? []).forEach((rel, idx) => {
    if (
      rel.on_delete === 'cascade' &&
      rel.source_entity !== rel.target_entity &&
      seenEntities.has(rel.source_entity) &&
      seenEntities.has(rel.target_entity)
    ) {
      const list = cascadeAdj.get(rel.target_entity) ?? [];
      list.push({ idx, next: rel.source_entity, name: rel.name });
      cascadeAdj.set(rel.target_entity, list);
    }
  });
  if (cascadeAdj.size > 0) {
    const color = new Map<string, number>();
    const reportedEdges = new Set<number>();
    const dfsCycle = (node: string): void => {
      color.set(node, 1);
      const edges = cascadeAdj.get(node) ?? [];
      for (const edge of edges) {
        const st = color.get(edge.next) ?? 0;
        if (st === 1) {
          if (!reportedEdges.has(edge.idx)) {
            reportedEdges.add(edge.idx);
            pushErr(
              issues,
              'E048',
              `relations[${edge.idx}].on_delete`,
              tMsg(
                lang,
                `cyclic cascade delete detected involving '${edge.name}' (${edge.next} -> ${node})`,
                `تم اكتشاف دورة حذف متتالي (cascade cycle) عبر العلاقة '${edge.name}' (${edge.next} -> ${node})`,
              ),
            );
          }
        } else if (st === 0) {
          dfsCycle(edge.next);
        }
      }
      color.set(node, 2);
    };
    for (const start of Array.from(cascadeAdj.keys()).sort()) {
      if ((color.get(start) ?? 0) === 0) {
        dfsCycle(start);
      }
    }
  }

  if (spec.ui_layout_spec) {
    const ui = spec.ui_layout_spec;
    if (!ui.title.trim()) {
      pushErr(
        issues,
        'E030',
        'ui_layout_spec.title',
        tMsg(lang, 'UI title must not be empty', 'عنوان الواجهة ui_layout_spec.title يجب ألا يكون فارغاً'),
      );
    }
    if (ui.canvas_width <= 0 || ui.canvas_height <= 0) {
      pushErr(
        issues,
        'E031',
        'ui_layout_spec.canvas',
        tMsg(
          lang,
          'canvas_width and canvas_height must be > 0',
          'عرض وارتفاع اللوحة canvas_width و canvas_height يجب أن يكونا أكبر من 0',
        ),
      );
    }
    const themeMode = ui.theme_mode ?? 'dark';
    if (!['light', 'dark', 'high_contrast'].includes(themeMode)) {
      pushErr(
        issues,
        'E041',
        'ui_layout_spec.theme_mode',
        tMsg(
          lang,
          `invalid theme_mode '${themeMode}' (supported: light, dark, high_contrast)`,
          `نمط الألوان theme_mode غير صالح '${themeMode}' (المدعوم: light, dark, high_contrast)`,
        ),
      );
    }
    const direction = ui.direction ?? 'auto';
    if (!['auto', 'rtl', 'ltr'].includes(direction)) {
      pushErr(
        issues,
        'E042',
        'ui_layout_spec.direction',
        tMsg(
          lang,
          `invalid direction '${direction}' (supported: auto, rtl, ltr)`,
          `اتجاه الواجهة direction غير صالح '${direction}' (المدعوم: auto, rtl, ltr)`,
        ),
      );
    }
    const layoutPreset = ui.layout_preset ?? 'sidebar_dashboard';
    if (
      ![
        'form_table',
        'sidebar_dashboard',
        'split_workspace',
        'card_grid',
        'compact_topbar',
      ].includes(layoutPreset)
    ) {
      pushErr(
        issues,
        'E043',
        'ui_layout_spec.layout_preset',
        tMsg(
          lang,
          `invalid layout_preset '${layoutPreset}' (supported: form_table, sidebar_dashboard, split_workspace, card_grid, compact_topbar)`,
          `تخطيط الواجهة layout_preset غير صالح '${layoutPreset}' (المدعوم: form_table, sidebar_dashboard, split_workspace, card_grid, compact_topbar)`,
        ),
      );
    }
    const colorTheme = ui.color_theme ?? 'ocean_slate';
    if (!isValidColorTheme(colorTheme)) {
      pushErr(
        issues,
        'E052',
        'ui_layout_spec.color_theme',
        tMsg(
          lang,
          `invalid color_theme '${colorTheme}' (supported: ocean_slate, emerald_forest, amber_graphite, royal_indigo, sand_light, crimson_noir, custom)`,
          `ثيم الألوان color_theme غير صالح '${colorTheme}' (المدعوم: ocean_slate, emerald_forest, amber_graphite, royal_indigo, sand_light, crimson_noir, custom)`,
        ),
      );
    }
    const fontScale = ui.font_scale ?? 'medium';
    if (!['small', 'medium', 'large'].includes(fontScale)) {
      pushErr(
        issues,
        'E051',
        'ui_layout_spec.font_scale',
        tMsg(
          lang,
          `invalid font_scale '${fontScale}' (supported: small, medium, large)`,
          `حجم الخط font_scale غير صالح '${fontScale}' (المدعوم: small, medium, large)`,
        ),
      );
    }
    const density = ui.density ?? 'comfortable';
    if (!['compact', 'comfortable', 'spacious'].includes(density)) {
      pushErr(
        issues,
        'E051',
        'ui_layout_spec.density',
        tMsg(
          lang,
          `invalid density '${density}' (supported: compact, comfortable, spacious)`,
          `كثافة العرض density غير صالحة '${density}' (المدعوم: compact, comfortable, spacious)`,
        ),
      );
    }
    const motionStyle = ui.motion_style ?? 'calm';
    if (!['calm', 'snappy', 'none'].includes(motionStyle)) {
      pushErr(
        issues,
        'E051',
        'ui_layout_spec.motion_style',
        tMsg(
          lang,
          `invalid motion_style '${motionStyle}' (supported: calm, snappy, none)`,
          `نوع الحركة motion_style غير صالح '${motionStyle}' (المدعوم: calm, snappy, none)`,
        ),
      );
    }
    const paletteTokens: Array<[string, string]> = [
      ['primary', ui.palette.primary],
      ['secondary', ui.palette.secondary],
      ['background', ui.palette.background],
      ['surface', ui.palette.surface],
      ['text', ui.palette.text],
      ['border', ui.palette.border ?? '#334155'],
    ];
    for (const [tokenName, hex] of paletteTokens) {
      if (!isValidHexColor(hex)) {
        pushErr(
          issues,
          'E032',
          `ui_layout_spec.palette.${tokenName}`,
          tMsg(
            lang,
            `color '${hex}' must be a valid #RRGGBB hex string`,
            `اللون '${hex}' يجب أن يكون بصيغة ست عشرية صالحة #RRGGBB`,
          ),
        );
      }
    }

    const seenRegions = new Set<string>();
    ui.regions.forEach((region, idx) => {
      const rPath = `ui_layout_spec.regions[${idx}]`;
      if (!region.id.trim() || !/^[a-zA-Z0-9_-]+$/.test(region.id)) {
        pushErr(
          issues,
          'E033',
          `${rPath}.id`,
          tMsg(
            lang,
            `region id '${region.id}' must be non-empty ASCII [a-zA-Z0-9_-]`,
            `معرّف المنطقة '${region.id}' يجب أن يكون نص ASCII غير فارغ [a-zA-Z0-9_-]`,
          ),
        );
      }
      if (seenRegions.has(region.id)) {
        pushErr(
          issues,
          'E034',
          `${rPath}.id`,
          tMsg(lang, `duplicate UI region id '${region.id}'`, `معرّف منطقة مكرر: '${region.id}'`),
        );
      }
      seenRegions.add(region.id);
      if (region.width <= 0 || region.height <= 0) {
        pushErr(
          issues,
          'E035',
          rPath,
          tMsg(
            lang,
            `region '${region.id}' width and height must be > 0`,
            `عرض وارتفاع المنطقة '${region.id}' يجب أن يكونا أكبر من 0`,
          ),
        );
      }
      if (region.x + region.width > ui.canvas_width || region.y + region.height > ui.canvas_height) {
        pushErr(
          issues,
          'E036',
          rPath,
          tMsg(
            lang,
            `region '${region.id}' (${region.width}x${region.height} at ${region.x},${region.y}) exceeds canvas bounds ${ui.canvas_width}x${ui.canvas_height}`,
            `المنطقة '${region.id}' (${region.width}x${region.height} عند ${region.x},${region.y}) تتجاوز حدود اللوحة ${ui.canvas_width}x${ui.canvas_height}`,
          ),
        );
      }
    });
  }

  const fp = spec.file_protection;
  if (
    !fp.generated_start_prefix.trim() ||
    !fp.generated_end_prefix.trim() ||
    !fp.user_start_prefix.trim() ||
    !fp.user_end_prefix.trim()
  ) {
    pushErr(
      issues,
      'E037',
      'file_protection',
      tMsg(
        lang,
        'file protection marker prefixes must not be empty',
        'بادئات علامات حماية الملفات يجب ألا تكون فارغة',
      ),
    );
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  return { valid: !hasErrors, issues };
}
