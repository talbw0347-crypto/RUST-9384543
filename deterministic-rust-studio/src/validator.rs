use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path};

use crate::error::{Severity, StudioError, ValidationIssue};
use crate::i18n::{pick, Lang};
use crate::rules::{
    is_valid_color_theme, is_valid_hex_color, normalize_crate_name, MAX_INPUT_BYTES_CAP,
    MAX_ITEMS_CAP, NETWORK_CRATES, SECRET_MARKERS,
};
pub use crate::rules::{is_rust_keyword, is_valid_pascal_ident, is_valid_snake_ident};
use crate::schema::{Archetype, BlueprintSpec, DeletePolicy, EntityKind, FieldType, RelationEffectKind};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationReport {
    pub issues: Vec<ValidationIssue>,
}

impl ValidationReport {
    pub fn warnings(&self) -> Vec<&ValidationIssue> {
        self.issues
            .iter()
            .filter(|i| i.severity == Severity::Warning)
            .collect()
    }
}

pub fn validate_blueprint(spec: &BlueprintSpec) -> Result<ValidationReport, StudioError> {
    validate_blueprint_with_lang(spec, spec.project.language)
}

pub fn validate_blueprint_with_lang(
    spec: &BlueprintSpec,
    lang: Lang,
) -> Result<ValidationReport, StudioError> {
    let mut issues = Vec::new();

    validate_project(spec, lang, &mut issues);
    validate_red_lines(spec, lang, &mut issues);
    validate_seed_sources(spec, lang, &mut issues);
    validate_entities(spec, lang, &mut issues);
    validate_operations(spec, lang, &mut issues);
    validate_relations(spec, lang, &mut issues);
    validate_ui_layout(spec, lang, &mut issues);
    validate_file_protection(spec, lang, &mut issues);

    let has_errors = issues.iter().any(|i| i.severity == Severity::Error);
    if has_errors {
        Err(StudioError::ValidationFailed(issues))
    } else {
        Ok(ValidationReport { issues })
    }
}

fn push_err(issues: &mut Vec<ValidationIssue>, code: &str, field: &str, message: impl Into<String>) {
    issues.push(ValidationIssue {
        code: code.to_string(),
        severity: Severity::Error,
        field: field.to_string(),
        message: message.into(),
    });
}

fn push_warn(
    issues: &mut Vec<ValidationIssue>,
    code: &str,
    field: &str,
    message: impl Into<String>,
) {
    issues.push(ValidationIssue {
        code: code.to_string(),
        severity: Severity::Warning,
        field: field.to_string(),
        message: message.into(),
    });
}

fn validate_project(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    let name = &spec.project.name;
    if !is_valid_snake_ident(name) || name.len() > 64 {
        let msg = match lang {
            Lang::En => format!(
                "'{name}' must be a non-keyword snake_case Rust crate identifier (1..=64 chars, [a-z0-9_])"
            ),
            Lang::Ar => format!(
                "الاسم '{name}' يجب أن يكون معرّف crate صالحاً بصيغة snake_case وليس كلمة محجوزة في Rust (من 1 إلى 64 محرفاً)"
            ),
        };
        push_err(issues, "E001", "project.name", msg);
    }

    if spec.project.version.trim().is_empty()
        || !spec
            .project
            .version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '+')
    {
        push_err(
            issues,
            "E002",
            "project.version",
            pick(
                lang,
                "project version must be a non-empty ASCII semver string",
                "إصدار المشروع يجب أن يكون نص semver بترميز ASCII غير فارغ",
            ),
        );
    }

    if spec.project.initial_seed_count > 50 {
        let msg = match lang {
            Lang::En => format!(
                "initial_seed_count ({}) exceeds maximum supported initial rows (50)",
                spec.project.initial_seed_count
            ),
            Lang::Ar => format!(
                "عدد السجلات الأولية ({}) يتجاوز الحد الأقصى المسموح (50)",
                spec.project.initial_seed_count
            ),
        };
        push_err(issues, "E050", "project.initial_seed_count", msg);
    }

    if spec.project.archetype == Archetype::WebService && spec.project.offline_only {
        push_warn(
            issues,
            "W001",
            "project.archetype",
            pick(
                lang,
                "web_service with offline_only=true will bind/dispatch purely locally without external network crates",
                "النمط web_service مع offline_only=true سيعمل محلياً بالكامل بدون أي حزم شبكة خارجية",
            ),
        );
    }
}

fn validate_red_lines(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    let rules = &spec.red_line_rules;

    if rules.max_input_bytes == 0 || rules.max_input_bytes > MAX_INPUT_BYTES_CAP {
        push_err(
            issues,
            "E003",
            "red_line_rules.max_input_bytes",
            pick(
                lang,
                "max_input_bytes must be between 1 and 104,857,600 (100 MiB)",
                "قيمة max_input_bytes يجب أن تكون بين 1 و 104,857,600 بايت (100 ميجابايت)",
            ),
        );
    }

    if rules.max_depth_or_items == 0 || rules.max_depth_or_items > MAX_ITEMS_CAP {
        push_err(
            issues,
            "E004",
            "red_line_rules.max_depth_or_items",
            pick(
                lang,
                "max_depth_or_items must be between 1 and 1,000,000",
                "قيمة max_depth_or_items يجب أن تكون بين 1 و 1,000,000",
            ),
        );
    }

    let allowed_norm: BTreeSet<String> = rules
        .allowed_dependencies
        .iter()
        .map(|d| normalize_crate_name(d))
        .collect();
    let forbidden_norm: BTreeSet<String> = rules
        .forbidden_dependencies
        .iter()
        .map(|d| normalize_crate_name(d))
        .collect();

    for dep in allowed_norm.intersection(&forbidden_norm) {
        let msg = match lang {
            Lang::En => format!(
                "dependency conflict: '{dep}' appears in both allowed_dependencies and forbidden_dependencies"
            ),
            Lang::Ar => format!(
                "تعارض اعتماديات: الحزمة '{dep}' موجودة في قائمة الاعتماديات المسموحة والممنوعة معاً"
            ),
        };
        push_err(issues, "E005", "red_line_rules.allowed_dependencies", msg);
    }

    if spec.project.offline_only {
        for dep in &allowed_norm {
            if NETWORK_CRATES.contains(&dep.as_str()) {
                let msg = match lang {
                    Lang::En => format!(
                        "offline_only conflict: network crate '{dep}' cannot be allowed when project.offline_only=true"
                    ),
                    Lang::Ar => format!(
                        "تعارض وضع الأوفلاين: لا يمكن السماح بحزمة الشبكة '{dep}' عند تفعيل project.offline_only=true"
                    ),
                };
                push_err(issues, "E006", "red_line_rules.allowed_dependencies", msg);
            }
        }
    }

    if rules.forbid_hardcoded_secrets {
        check_secret_string(&spec.project.name, "project.name", lang, issues);
        check_secret_string(&spec.project.default_unit, "project.default_unit", lang, issues);
        for (idx, ent) in spec.entities.iter().enumerate() {
            check_secret_string(
                &ent.description,
                &format!("entities[{idx}].description"),
                lang,
                issues,
            );
            for (fidx, field) in ent.fields.iter().enumerate() {
                check_secret_string(
                    &field.name,
                    &format!("entities[{idx}].fields[{fidx}].name"),
                    lang,
                    issues,
                );
            }
        }
        for (idx, op) in spec.operations.iter().enumerate() {
            check_secret_string(
                &op.description,
                &format!("operations[{idx}].description"),
                lang,
                issues,
            );
            for (pidx, pre) in op.preconditions.iter().enumerate() {
                check_secret_string(
                    pre,
                    &format!("operations[{idx}].preconditions[{pidx}]"),
                    lang,
                    issues,
                );
            }
            for (pidx, post) in op.postconditions.iter().enumerate() {
                check_secret_string(
                    post,
                    &format!("operations[{idx}].postconditions[{pidx}]"),
                    lang,
                    issues,
                );
            }
        }
        if let Some(ref ui) = spec.ui_layout_spec {
            check_secret_string(&ui.title, "ui_layout_spec.title", lang, issues);
        }
    }
}

fn validate_seed_sources(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    for (idx, rel) in spec.seed_sources.rust_files.iter().enumerate() {
        check_seed_rel_path(rel, &format!("seed_sources.rust_files[{idx}]"), lang, issues);
    }
    for (idx, rel) in spec.seed_sources.schema_files.iter().enumerate() {
        check_seed_rel_path(
            rel,
            &format!("seed_sources.schema_files[{idx}]"),
            lang,
            issues,
        );
    }
    for (idx, rel) in spec.seed_sources.raw_image_files.iter().enumerate() {
        check_seed_rel_path(
            rel,
            &format!("seed_sources.raw_image_files[{idx}]"),
            lang,
            issues,
        );
    }
}

fn check_seed_rel_path(raw: &str, field: &str, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    if raw.trim().is_empty() {
        push_err(
            issues,
            "E038",
            field,
            pick(lang, "seed path must not be empty", "مسار البذرة يجب ألا يكون فارغاً"),
        );
        return;
    }
    for comp in Path::new(raw).components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            let msg = match lang {
                Lang::En => format!(
                    "unsafe seed path '{raw}': path traversal ('..') and absolute prefixes are forbidden"
                ),
                Lang::Ar => format!(
                    "مسار بذرة غير آمن '{raw}': اجتياز المجلدات ('..') والمسارات المطلقة ممنوعة"
                ),
            };
            push_err(issues, "E038", field, msg);
            return;
        }
    }
}

fn check_secret_string(value: &str, field: &str, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    let lower = value.to_ascii_lowercase();
    for marker in SECRET_MARKERS {
        if lower.contains(marker) {
            let msg = match lang {
                Lang::En => format!(
                    "potential hardcoded secret marker '{marker}' rejected by forbid_hardcoded_secrets"
                ),
                Lang::Ar => format!(
                    "تم رفض مؤشر سرّي مضمّن محتمل '{marker}' بموجب قاعدة forbid_hardcoded_secrets"
                ),
            };
            push_err(issues, "E007", field, msg);
        }
    }
}

fn validate_entities(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    if spec.entities.len() > spec.red_line_rules.max_depth_or_items {
        let msg = match lang {
            Lang::En => format!(
                "entity count ({}) exceeds red_line_rules.max_depth_or_items ({})",
                spec.entities.len(),
                spec.red_line_rules.max_depth_or_items
            ),
            Lang::Ar => format!(
                "عدد الكيانات ({}) يتجاوز الحد الأقصى المسموح ({})",
                spec.entities.len(),
                spec.red_line_rules.max_depth_or_items
            ),
        };
        push_err(issues, "E008", "entities", msg);
    }

    let mut seen_entities = BTreeSet::new();
    for (idx, entity) in spec.entities.iter().enumerate() {
        let ent_path = format!("entities[{idx}]");
        if !is_valid_pascal_ident(&entity.name) {
            let msg = match lang {
                Lang::En => format!(
                    "entity name '{}' must be a valid non-keyword PascalCase Rust identifier",
                    entity.name
                ),
                Lang::Ar => format!(
                    "اسم الكيان '{}' يجب أن يكون معرّف Rust صالحاً بصيغة PascalCase وليس كلمة محجوزة",
                    entity.name
                ),
            };
            push_err(issues, "E009", &format!("{ent_path}.name"), msg);
        }
        if !seen_entities.insert(entity.name.clone()) {
            let msg = match lang {
                Lang::En => format!("duplicate entity name '{}'", entity.name),
                Lang::Ar => format!("اسم الكيان مكرر: '{}'", entity.name),
            };
            push_err(issues, "E010", &format!("{ent_path}.name"), msg);
        }

        match entity.kind {
            EntityKind::Struct => {
                if entity.fields.len() > spec.red_line_rules.max_depth_or_items {
                    push_err(
                        issues,
                        "E011",
                        &format!("{ent_path}.fields"),
                        pick(
                            lang,
                            "field count exceeds red_line_rules.max_depth_or_items",
                            "عدد الحقول يتجاوز الحد الأقصى المسموح max_depth_or_items",
                        ),
                    );
                }
                let mut seen_fields = BTreeSet::new();
                for (fidx, field) in entity.fields.iter().enumerate() {
                    let f_path = format!("{ent_path}.fields[{fidx}]");
                    if !is_valid_snake_ident(&field.name) {
                        let msg = match lang {
                            Lang::En => format!(
                                "field name '{}' must be a valid non-keyword snake_case Rust identifier",
                                field.name
                            ),
                            Lang::Ar => format!(
                                "اسم الحقل '{}' يجب أن يكون بصيغة snake_case صالحة وليس كلمة محجوزة",
                                field.name
                            ),
                        };
                        push_err(issues, "E012", &format!("{f_path}.name"), msg);
                    }
                    if !seen_fields.insert(field.name.clone()) {
                        let msg = match lang {
                            Lang::En => format!(
                                "duplicate field name '{}' in entity '{}'",
                                field.name, entity.name
                            ),
                            Lang::Ar => format!(
                                "اسم حقل مكرر '{}' داخل الكيان '{}'",
                                field.name, entity.name
                            ),
                        };
                        push_err(issues, "E013", &format!("{f_path}.name"), msg);
                    }

                    if let (Some(min), Some(max)) =
                        (field.constraints.min_len, field.constraints.max_len)
                    {
                        if min > max {
                            let msg = match lang {
                                Lang::En => format!(
                                    "invalid length bounds: min_len ({min}) > max_len ({max})"
                                ),
                                Lang::Ar => format!(
                                    "حدود الطول غير صالحة: min_len ({min}) أكبر من max_len ({max})"
                                ),
                            };
                            push_err(issues, "E014", &format!("{f_path}.constraints"), msg);
                        }
                    }

                    if let Some(rmin) = field.constraints.range_min {
                        if !rmin.is_finite() {
                            push_err(
                                issues,
                                "E015",
                                &format!("{f_path}.constraints.range_min"),
                                pick(
                                    lang,
                                    "range_min must be a finite number",
                                    "قيمة range_min يجب أن تكون رقماً منتهياً",
                                ),
                            );
                        }
                    }
                    if let Some(rmax) = field.constraints.range_max {
                        if !rmax.is_finite() {
                            push_err(
                                issues,
                                "E015",
                                &format!("{f_path}.constraints.range_max"),
                                pick(
                                    lang,
                                    "range_max must be a finite number",
                                    "قيمة range_max يجب أن تكون رقماً منتهياً",
                                ),
                            );
                        }
                    }
                    if let (Some(rmin), Some(rmax)) =
                        (field.constraints.range_min, field.constraints.range_max)
                    {
                        if rmin > rmax {
                            let msg = match lang {
                                Lang::En => format!(
                                    "invalid numeric bounds: range_min ({rmin}) > range_max ({rmax})"
                                ),
                                Lang::Ar => format!(
                                    "نطاق رقمي غير صالح: range_min ({rmin}) أكبر من range_max ({rmax})"
                                ),
                            };
                            push_err(issues, "E016", &format!("{f_path}.constraints"), msg);
                        }
                    }

                    if (field.constraints.range_min.is_some()
                        || field.constraints.range_max.is_some())
                        && !field.field_type.is_numeric()
                    {
                        let msg = match lang {
                            Lang::En => format!(
                                "numeric range constraint applied to non-numeric field '{}' ({})",
                                field.name, field.field_type
                            ),
                            Lang::Ar => format!(
                                "تم تطبيق قيد نطاق رقمي على حقل غير رقمي '{}' ({})",
                                field.name, field.field_type
                            ),
                        };
                        push_err(issues, "E017", &format!("{f_path}.constraints"), msg);
                    }

                    if (field.constraints.min_len.is_some()
                        || field.constraints.max_len.is_some()
                        || field.constraints.non_empty)
                        && !field.field_type.is_string_like()
                        && !field.field_type.is_vec()
                    {
                        let msg = match lang {
                            Lang::En => format!(
                                "length/non_empty constraint applied to unsupported field '{}' ({})",
                                field.name, field.field_type
                            ),
                            Lang::Ar => format!(
                                "تم تطبيق قيد الطول/عدم الفراغ على نوع حقل غير مدعوم '{}' ({})",
                                field.name, field.field_type
                            ),
                        };
                        push_err(issues, "E018", &format!("{f_path}.constraints"), msg);
                    }
                }
            }
            EntityKind::Enum => {
                if entity.variants.is_empty() {
                    let msg = match lang {
                        Lang::En => format!(
                            "enum entity '{}' must declare at least one variant",
                            entity.name
                        ),
                        Lang::Ar => format!(
                            "الكيان التعدادي '{}' يجب أن يحتوي على خيار (variant) واحد على الأقل",
                            entity.name
                        ),
                    };
                    push_err(issues, "E019", &format!("{ent_path}.variants"), msg);
                }
                let mut seen_variants = BTreeSet::new();
                for (vidx, variant) in entity.variants.iter().enumerate() {
                    if !is_valid_pascal_ident(variant) {
                        let msg = match lang {
                            Lang::En => format!(
                                "enum variant '{variant}' must be a valid non-keyword PascalCase identifier"
                            ),
                            Lang::Ar => format!(
                                "خيار التعداد '{variant}' يجب أن يكون بصيغة PascalCase صالحة"
                            ),
                        };
                        push_err(issues, "E020", &format!("{ent_path}.variants[{vidx}]"), msg);
                    }
                    if !seen_variants.insert(variant.clone()) {
                        let msg = match lang {
                            Lang::En => format!(
                                "duplicate enum variant '{variant}' in '{}'",
                                entity.name
                            ),
                            Lang::Ar => format!(
                                "خيار تعداد مكرر '{variant}' داخل '{}'",
                                entity.name
                            ),
                        };
                        push_err(issues, "E021", &format!("{ent_path}.variants[{vidx}]"), msg);
                    }
                }
            }
        }
    }
}

fn validate_operations(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    if spec.operations.len() > spec.red_line_rules.max_depth_or_items {
        push_err(
            issues,
            "E022",
            "operations",
            pick(
                lang,
                "operation count exceeds red_line_rules.max_depth_or_items",
                "عدد العمليات يتجاوز الحد الأقصى المسموح max_depth_or_items",
            ),
        );
    }

    let entity_names: BTreeSet<&str> = spec.entities.iter().map(|e| e.name.as_str()).collect();
    let mut seen_ops = BTreeSet::new();

    for (idx, op) in spec.operations.iter().enumerate() {
        let op_path = format!("operations[{idx}]");
        if !is_valid_snake_ident(&op.name) {
            let msg = match lang {
                Lang::En => format!(
                    "operation name '{}' must be a valid non-keyword snake_case identifier",
                    op.name
                ),
                Lang::Ar => format!(
                    "اسم العملية '{}' يجب أن يكون بصيغة snake_case صالحة",
                    op.name
                ),
            };
            push_err(issues, "E023", &format!("{op_path}.name"), msg);
        }
        if !seen_ops.insert(op.name.clone()) {
            let msg = match lang {
                Lang::En => format!("duplicate operation name '{}'", op.name),
                Lang::Ar => format!("اسم العملية مكرر: '{}'", op.name),
            };
            push_err(issues, "E024", &format!("{op_path}.name"), msg);
        }

        if !is_valid_pascal_ident(&op.error_variant) {
            let msg = match lang {
                Lang::En => format!(
                    "error_variant '{}' must be a valid non-keyword PascalCase identifier",
                    op.error_variant
                ),
                Lang::Ar => format!(
                    "متغير الخطأ '{}' يجب أن يكون بصيغة PascalCase صالحة",
                    op.error_variant
                ),
            };
            push_err(issues, "E025", &format!("{op_path}.error_variant"), msg);
        }

        if op.output_type.trim().is_empty() {
            push_err(
                issues,
                "E026",
                &format!("{op_path}.output_type"),
                pick(
                    lang,
                    "output_type must not be empty",
                    "نوع المخرج output_type يجب ألا يكون فارغاً",
                ),
            );
        }

        if let Some(ref input_ent) = op.input_entity {
            if !entity_names.contains(input_ent.as_str()) {
                let msg = match lang {
                    Lang::En => format!(
                        "referenced input_entity '{input_ent}' does not exist in entities"
                    ),
                    Lang::Ar => format!(
                        "الكيان المرجعي '{input_ent}' غير موجود في قائمة الكيانات"
                    ),
                };
                push_err(issues, "E027", &format!("{op_path}.input_entity"), msg);
            }
        }

        let mut seen_params = BTreeSet::new();
        for (pidx, param) in op.params.iter().enumerate() {
            if !is_valid_snake_ident(&param.name) {
                let msg = match lang {
                    Lang::En => format!(
                        "param name '{}' must be a valid non-keyword snake_case identifier",
                        param.name
                    ),
                    Lang::Ar => format!(
                        "اسم المعامل '{}' يجب أن يكون بصيغة snake_case صالحة",
                        param.name
                    ),
                };
                push_err(issues, "E028", &format!("{op_path}.params[{pidx}].name"), msg);
            }
            if !seen_params.insert(param.name.clone()) {
                let msg = match lang {
                    Lang::En => format!(
                        "duplicate param '{}' in operation '{}'",
                        param.name, op.name
                    ),
                    Lang::Ar => format!(
                        "معامل مكرر '{}' داخل العملية '{}'",
                        param.name, op.name
                    ),
                };
                push_err(issues, "E029", &format!("{op_path}.params[{pidx}].name"), msg);
            }
        }
    }
}

fn validate_ui_layout(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    let Some(ref ui) = spec.ui_layout_spec else {
        return;
    };

    if ui.title.trim().is_empty() {
        push_err(
            issues,
            "E030",
            "ui_layout_spec.title",
            pick(
                lang,
                "UI title must not be empty",
                "عنوان الواجهة ui_layout_spec.title يجب ألا يكون فارغاً",
            ),
        );
    }

    if ui.canvas_width == 0 || ui.canvas_height == 0 {
        push_err(
            issues,
            "E031",
            "ui_layout_spec.canvas",
            pick(
                lang,
                "canvas_width and canvas_height must be > 0",
                "عرض وارتفاع اللوحة canvas_width و canvas_height يجب أن يكونا أكبر من 0",
            ),
        );
    }

    if !matches!(ui.theme_mode.as_str(), "light" | "dark" | "high_contrast") {
        let msg = match lang {
            Lang::En => format!(
                "invalid theme_mode '{}' (supported: light, dark, high_contrast)",
                ui.theme_mode
            ),
            Lang::Ar => format!(
                "نمط الألوان theme_mode غير صالح '{}' (المدعوم: light, dark, high_contrast)",
                ui.theme_mode
            ),
        };
        push_err(issues, "E041", "ui_layout_spec.theme_mode", msg);
    }

    if !matches!(ui.direction.as_str(), "auto" | "rtl" | "ltr") {
        let msg = match lang {
            Lang::En => format!(
                "invalid direction '{}' (supported: auto, rtl, ltr)",
                ui.direction
            ),
            Lang::Ar => format!(
                "اتجاه الواجهة direction غير صالح '{}' (المدعوم: auto, rtl, ltr)",
                ui.direction
            ),
        };
        push_err(issues, "E042", "ui_layout_spec.direction", msg);
    }

    if !matches!(
        ui.layout_preset.as_str(),
        "form_table" | "sidebar_dashboard" | "split_workspace" | "card_grid" | "compact_topbar"
    ) {
        let msg = match lang {
            Lang::En => format!(
                "invalid layout_preset '{}' (supported: form_table, sidebar_dashboard, split_workspace, card_grid, compact_topbar)",
                ui.layout_preset
            ),
            Lang::Ar => format!(
                "تخطيط الواجهة layout_preset غير صالح '{}' (المدعوم: form_table, sidebar_dashboard, split_workspace, card_grid, compact_topbar)",
                ui.layout_preset
            ),
        };
        push_err(issues, "E043", "ui_layout_spec.layout_preset", msg);
    }

    if !is_valid_color_theme(ui.color_theme.as_str()) {
        let msg = match lang {
            Lang::En => format!(
                "invalid color_theme '{}' (supported: ocean_slate, emerald_forest, amber_graphite, royal_indigo, sand_light, crimson_noir, custom)",
                ui.color_theme
            ),
            Lang::Ar => format!(
                "ثيم الألوان color_theme غير صالح '{}' (المدعوم: ocean_slate, emerald_forest, amber_graphite, royal_indigo, sand_light, crimson_noir, custom)",
                ui.color_theme
            ),
        };
        push_err(issues, "E052", "ui_layout_spec.color_theme", msg);
    }

    if !matches!(ui.font_scale.as_str(), "small" | "medium" | "large") {
        let msg = match lang {
            Lang::En => format!(
                "invalid font_scale '{}' (supported: small, medium, large)",
                ui.font_scale
            ),
            Lang::Ar => format!(
                "حجم الخط font_scale غير صالح '{}' (المدعوم: small, medium, large)",
                ui.font_scale
            ),
        };
        push_err(issues, "E051", "ui_layout_spec.font_scale", msg);
    }

    if !matches!(ui.density.as_str(), "compact" | "comfortable" | "spacious") {
        let msg = match lang {
            Lang::En => format!(
                "invalid density '{}' (supported: compact, comfortable, spacious)",
                ui.density
            ),
            Lang::Ar => format!(
                "كثافة العرض density غير صالحة '{}' (المدعوم: compact, comfortable, spacious)",
                ui.density
            ),
        };
        push_err(issues, "E051", "ui_layout_spec.density", msg);
    }

    if !matches!(ui.motion_style.as_str(), "calm" | "snappy" | "none") {
        let msg = match lang {
            Lang::En => format!(
                "invalid motion_style '{}' (supported: calm, snappy, none)",
                ui.motion_style
            ),
            Lang::Ar => format!(
                "نوع الحركة motion_style غير صالح '{}' (المدعوم: calm, snappy, none)",
                ui.motion_style
            ),
        };
        push_err(issues, "E051", "ui_layout_spec.motion_style", msg);
    }

    let palette_tokens = [
        ("primary", &ui.palette.primary),
        ("secondary", &ui.palette.secondary),
        ("background", &ui.palette.background),
        ("surface", &ui.palette.surface),
        ("text", &ui.palette.text),
        ("border", &ui.palette.border),
    ];
    for (token_name, hex) in palette_tokens {
        if !is_valid_hex_color(hex) {
            let msg = match lang {
                Lang::En => format!("color '{hex}' must be a valid #RRGGBB hex string"),
                Lang::Ar => format!("اللون '{hex}' يجب أن يكون بصيغة ست عشرية صالحة #RRGGBB"),
            };
            push_err(
                issues,
                "E032",
                &format!("ui_layout_spec.palette.{token_name}"),
                msg,
            );
        }
    }

    let mut seen_regions = BTreeSet::new();
    for (idx, region) in ui.regions.iter().enumerate() {
        let r_path = format!("ui_layout_spec.regions[{idx}]");
        if region.id.trim().is_empty()
            || !region
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            let msg = match lang {
                Lang::En => format!(
                    "region id '{}' must be non-empty ASCII [a-zA-Z0-9_-]",
                    region.id
                ),
                Lang::Ar => format!(
                    "معرّف المنطقة '{}' يجب أن يكون نص ASCII غير فارغ [a-zA-Z0-9_-]",
                    region.id
                ),
            };
            push_err(issues, "E033", &format!("{r_path}.id"), msg);
        }
        if !seen_regions.insert(region.id.clone()) {
            let msg = match lang {
                Lang::En => format!("duplicate UI region id '{}'", region.id),
                Lang::Ar => format!("معرّف منطقة مكرر: '{}'", region.id),
            };
            push_err(issues, "E034", &format!("{r_path}.id"), msg);
        }
        if region.width == 0 || region.height == 0 {
            let msg = match lang {
                Lang::En => format!("region '{}' width and height must be > 0", region.id),
                Lang::Ar => format!(
                    "عرض وارتفاع المنطقة '{}' يجب أن يكونا أكبر من 0",
                    region.id
                ),
            };
            push_err(issues, "E035", &r_path, msg);
        }
        let right = region.x.saturating_add(region.width);
        let bottom = region.y.saturating_add(region.height);
        if right > ui.canvas_width || bottom > ui.canvas_height {
            let msg = match lang {
                Lang::En => format!(
                    "region '{}' ({}x{} at {},{}) exceeds canvas bounds {}x{}",
                    region.id,
                    region.width,
                    region.height,
                    region.x,
                    region.y,
                    ui.canvas_width,
                    ui.canvas_height
                ),
                Lang::Ar => format!(
                    "المنطقة '{}' ({}x{} عند {},{}) تتجاوز حدود اللوحة {}x{}",
                    region.id,
                    region.width,
                    region.height,
                    region.x,
                    region.y,
                    ui.canvas_width,
                    ui.canvas_height
                ),
            };
            push_err(issues, "E036", &r_path, msg);
        }
    }
}

fn validate_file_protection(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    let fp = &spec.file_protection;
    if fp.generated_start_prefix.trim().is_empty()
        || fp.generated_end_prefix.trim().is_empty()
        || fp.user_start_prefix.trim().is_empty()
        || fp.user_end_prefix.trim().is_empty()
    {
        push_err(
            issues,
            "E037",
            "file_protection",
            pick(
                lang,
                "file protection marker prefixes must not be empty",
                "بادئات علامات حماية الملفات يجب ألا تكون فارغة",
            ),
        );
    }
}

fn validate_relations(spec: &BlueprintSpec, lang: Lang, issues: &mut Vec<ValidationIssue>) {
    let mut seen_names = BTreeSet::new();
    for (idx, rel) in spec.relations.iter().enumerate() {
        let r_path = format!("relations[{idx}]");
        if spec.red_line_rules.forbid_hardcoded_secrets {
            check_secret_string(&rel.name, &format!("{r_path}.name"), lang, issues);
        }
        if !is_valid_snake_ident(&rel.name) {
            let msg = match lang {
                Lang::En => format!(
                    "relation name '{}' must be a valid non-keyword snake_case identifier",
                    rel.name
                ),
                Lang::Ar => format!(
                    "اسم العلاقة '{}' يجب أن يكون معرّف snake_case صالحاً",
                    rel.name
                ),
            };
            push_err(issues, "E047", &format!("{r_path}.name"), msg);
        }
        if !seen_names.insert(rel.name.clone()) {
            let msg = match lang {
                Lang::En => format!("duplicate relation name '{}'", rel.name),
                Lang::Ar => format!("اسم العلاقة مكرر: '{}'", rel.name),
            };
            push_err(issues, "E047", &format!("{r_path}.name"), msg);
        }

        let src_ent = spec.entities.iter().find(|e| e.name == rel.source_entity);
        let tgt_ent = spec.entities.iter().find(|e| e.name == rel.target_entity);
        if src_ent.is_none() {
            let msg = match lang {
                Lang::En => format!("relation source_entity '{}' does not exist", rel.source_entity),
                Lang::Ar => format!("الكيان المصدر '{}' في العلاقة غير موجود", rel.source_entity),
            };
            push_err(issues, "E044", &format!("{r_path}.source_entity"), msg);
        }
        if tgt_ent.is_none() {
            let msg = match lang {
                Lang::En => format!("relation target_entity '{}' does not exist", rel.target_entity),
                Lang::Ar => format!("الكيان الهدف '{}' في العلاقة غير موجود", rel.target_entity),
            };
            push_err(issues, "E044", &format!("{r_path}.target_entity"), msg);
        }

        if let Some(src) = src_ent {
            if src.kind == EntityKind::Struct
                && !src.fields.iter().any(|f| f.name == rel.source_field)
            {
                let msg = match lang {
                    Lang::En => format!(
                        "relation source_field '{}' not found on entity '{}'",
                        rel.source_field, src.name
                    ),
                    Lang::Ar => format!(
                        "الحقل المرجعي '{}' غير موجود في الكيان '{}'",
                        rel.source_field, src.name
                    ),
                };
                push_err(issues, "E045", &format!("{r_path}.source_field"), msg);
            }
        }

        if let Some(tgt) = tgt_ent {
            let valid_tgt_field = match tgt.kind {
                EntityKind::Enum => rel.target_field == "label" || rel.target_field == "id",
                EntityKind::Struct => {
                    rel.target_field == "_uid"
                        || tgt.fields.iter().any(|f| f.name == rel.target_field)
                }
            };
            if !valid_tgt_field {
                let msg = match lang {
                    Lang::En => format!(
                        "relation target_field '{}' not found on target entity '{}'",
                        rel.target_field, tgt.name
                    ),
                    Lang::Ar => format!(
                        "الحقل الهدف '{}' غير موجود في الكيان '{}'",
                        rel.target_field, tgt.name
                    ),
                };
                push_err(issues, "E045", &format!("{r_path}.target_field"), msg);
            }
        }

        if let (Some(src), Some(tgt)) = (src_ent, tgt_ent) {
            if src.kind == EntityKind::Struct {
                if let Some(src_field) = src.fields.iter().find(|f| f.name == rel.source_field) {
                    let type_compatible = if src_field.field_type.is_vec() {
                        false
                    } else {
                        let src_base = src_field.field_type.innermost_base();
                        match tgt.kind {
                            EntityKind::Enum => match rel.target_field.as_str() {
                                "label" => matches!(src_base, FieldType::String),
                                "id" => matches!(
                                    src_base,
                                    FieldType::U64 | FieldType::I64 | FieldType::String
                                ),
                                _ => true,
                            },
                            EntityKind::Struct => {
                                if rel.target_field == "_uid" {
                                    matches!(
                                        src_base,
                                        FieldType::U64 | FieldType::I64 | FieldType::String
                                    )
                                } else if let Some(tgt_field) =
                                    tgt.fields.iter().find(|f| f.name == rel.target_field)
                                {
                                    if tgt_field.field_type.is_vec() {
                                        false
                                    } else {
                                        let tgt_base = tgt_field.field_type.innermost_base();
                                        let both_numeric = matches!(
                                            src_base,
                                            FieldType::U64 | FieldType::I64 | FieldType::F64
                                        ) && matches!(
                                            tgt_base,
                                            FieldType::U64 | FieldType::I64 | FieldType::F64
                                        );
                                        src_base == tgt_base || both_numeric
                                    }
                                } else {
                                    true
                                }
                            }
                        }
                    };
                    if !type_compatible {
                        let msg = match lang {
                            Lang::En => format!(
                                "incompatible types for relation '{}': {}.{} ({}) -> {}.{}",
                                rel.name,
                                rel.source_entity,
                                rel.source_field,
                                src_field.field_type.to_rust_type(),
                                rel.target_entity,
                                rel.target_field
                            ),
                            Lang::Ar => format!(
                                "أنواع الحقول غير متوافقة في العلاقة '{}': {}.{} ({}) -> {}.{}",
                                rel.name,
                                rel.source_entity,
                                rel.source_field,
                                src_field.field_type.to_rust_type(),
                                rel.target_entity,
                                rel.target_field
                            ),
                        };
                        push_err(issues, "E049", &r_path, msg);
                    }
                }
            }
        }

        if rel.source_entity == rel.target_entity && rel.on_delete == DeletePolicy::Cascade {
            let msg = match lang {
                Lang::En => format!(
                    "self-referential relation '{}' on '{}' cannot use on_delete='cascade'",
                    rel.name, rel.source_entity
                ),
                Lang::Ar => format!(
                    "العلاقة الذاتية '{}' على الكيان '{}' لا يمكن أن تستخدم الحذف المتتالي (cascade)",
                    rel.name, rel.source_entity
                ),
            };
            push_err(issues, "E048", &format!("{r_path}.on_delete"), msg);
        }

        if rel.effect != RelationEffectKind::ReferenceOnly {
            let src_ok = src_ent.is_some_and(|src| {
                rel.source_delta_field.as_ref().is_some_and(|sf| {
                    src.fields
                        .iter()
                        .any(|f| &f.name == sf && f.field_type.is_numeric())
                })
            });
            let tgt_ok = tgt_ent.is_some_and(|tgt| {
                rel.target_value_field.as_ref().is_some_and(|tf| {
                    tgt.fields
                        .iter()
                        .any(|f| &f.name == tf && f.field_type.is_numeric())
                })
            });
            if !src_ok || !tgt_ok {
                push_err(
                    issues,
                    "E046",
                    &r_path,
                    pick(
                        lang,
                        "numeric effect relation requires valid numeric source_delta_field and target_value_field",
                        "العلاقة ذات الأثر الرقمي تتطلب حقلاً رقمياً صالحاً في المصدر والهدف",
                    ),
                );
            }
        }
    }

    // Detect multi-hop directed cycles along cascade delete edges (target -> source)
    let mut cascade_adj: BTreeMap<String, Vec<(usize, String, String)>> = BTreeMap::new();
    for (idx, rel) in spec.relations.iter().enumerate() {
        if rel.on_delete == DeletePolicy::Cascade
            && rel.source_entity != rel.target_entity
            && spec.entities.iter().any(|e| e.name == rel.source_entity)
            && spec.entities.iter().any(|e| e.name == rel.target_entity)
        {
            cascade_adj
                .entry(rel.target_entity.clone())
                .or_default()
                .push((idx, rel.source_entity.clone(), rel.name.clone()));
        }
    }

    if !cascade_adj.is_empty() {
        let mut color: BTreeMap<String, u8> = BTreeMap::new();
        let mut reported_edges = BTreeSet::new();
        let nodes: Vec<String> = cascade_adj.keys().cloned().collect();
        for start in nodes {
            if color.get(&start).copied().unwrap_or(0) == 0 {
                dfs_cascade_cycles(
                    &start,
                    &cascade_adj,
                    &mut color,
                    &mut reported_edges,
                    lang,
                    issues,
                );
            }
        }
    }
}

fn dfs_cascade_cycles(
    node: &str,
    adj: &BTreeMap<String, Vec<(usize, String, String)>>,
    color: &mut BTreeMap<String, u8>,
    reported_edges: &mut BTreeSet<usize>,
    lang: Lang,
    issues: &mut Vec<ValidationIssue>,
) {
    color.insert(node.to_string(), 1);
    if let Some(edges) = adj.get(node) {
        for (rel_idx, next_node, rel_name) in edges {
            let state = color.get(next_node).copied().unwrap_or(0);
            if state == 1 {
                if reported_edges.insert(*rel_idx) {
                    let msg = match lang {
                        Lang::En => format!(
                            "cyclic cascade delete detected involving '{rel_name}' ({next_node} -> {node})"
                        ),
                        Lang::Ar => format!(
                            "تم اكتشاف دورة حذف متتالي (cascade cycle) عبر العلاقة '{rel_name}' ({next_node} -> {node})"
                        ),
                    };
                    push_err(issues, "E048", &format!("relations[{rel_idx}].on_delete"), msg);
                }
            } else if state == 0 {
                dfs_cascade_cycles(next_node, adj, color, reported_edges, lang, issues);
            }
        }
    }
    color.insert(node.to_string(), 2);
}
