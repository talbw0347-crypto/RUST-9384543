use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::i18n::Lang;
use crate::rules::{
    is_rust_keyword, is_valid_color_theme, normalize_hex_color, pascal_to_snake,
    sanitize_pascal_ident, sanitize_snake_ident,
};
use crate::schema::{
    BehaviorProfile, BlueprintSpec, DeletePolicy, EntityKind, EntitySpec, FieldConstraints,
    FieldSpec, FieldType, RelationEffectKind, RelationSpec,
};

const MAX_DESCRIPTION_CHARS: usize = 512;
const MAX_TITLE_CHARS: usize = 120;
const MAX_PROJECT_NAME_CHARS: usize = 64;
const SAFE_MAX_TYPE_NESTING: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepairNotice {
    pub code: String,
    pub field: String,
    pub original: String,
    pub repaired: String,
    pub message: String,
    pub semantic_impact: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RepairReport {
    pub repaired_count: usize,
    pub notices: Vec<RepairNotice>,
}

impl RepairReport {
    fn push(
        &mut self,
        code: &str,
        field: impl Into<String>,
        original: impl Into<String>,
        repaired: impl Into<String>,
        message: impl Into<String>,
        semantic_impact: bool,
    ) {
        self.repaired_count += 1;
        self.notices.push(RepairNotice {
            code: code.to_string(),
            field: field.into(),
            original: original.into(),
            repaired: repaired.into(),
            message: message.into(),
            semantic_impact,
        });
    }
}

pub fn normalize_and_repair_blueprint(spec: &mut BlueprintSpec, lang: Lang) -> RepairReport {
    let mut report = RepairReport::default();

    normalize_project(spec, lang, &mut report);
    normalize_entities(spec, lang, &mut report);
    normalize_operations(spec, lang, &mut report);
    normalize_ui(spec, lang, &mut report);
    normalize_and_infer_relations(spec, lang, &mut report);

    report
}

fn normalize_project(spec: &mut BlueprintSpec, lang: Lang, report: &mut RepairReport) {
    let raw_name = spec.project.name.trim().to_string();
    // Preserve pure lowercase ASCII Rust keywords (e.g. "unsafe") so validator E001 catches them strictly.
    if !raw_name.is_empty() && !is_rust_keyword(&raw_name) {
        let mut fixed = sanitize_snake_ident(&raw_name, "item");
        if fixed.len() > MAX_PROJECT_NAME_CHARS {
            fixed = fixed.chars().take(MAX_PROJECT_NAME_CHARS).collect();
            fixed = fixed.trim_end_matches('_').to_string();
            if fixed.is_empty() {
                fixed = "offline_app".to_string();
            }
        }
        if fixed != spec.project.name {
            let orig = spec.project.name.clone();
            let msg = if lang == Lang::Ar {
                format!("تم تطبيع اسم المشروع من '{orig}' إلى '{fixed}'")
            } else {
                format!("Normalized project name from '{orig}' to '{fixed}'")
            };
            spec.project.name = fixed.clone();
            report.push("R001", "project.name", orig, fixed, msg, false);
        }
    }

    let trimmed_ver = spec.project.version.trim().to_string();
    if trimmed_ver.is_empty() {
        let orig = spec.project.version.clone();
        let msg = if lang == Lang::Ar {
            "تم تعيين الإصدار الافتراضي '0.1.0'".to_string()
        } else {
            "Set empty project version to default '0.1.0'".to_string()
        };
        spec.project.version = "0.1.0".to_string();
        report.push("R004", "project.version", orig, "0.1.0", msg, false);
    } else if trimmed_ver != spec.project.version {
        spec.project.version = trimmed_ver;
    }

    let trimmed_unit = clamp_trimmed_text(&spec.project.default_unit, 16);
    if trimmed_unit != spec.project.default_unit {
        spec.project.default_unit = trimmed_unit;
    }
}

fn normalize_entities(spec: &mut BlueprintSpec, lang: Lang, report: &mut RepairReport) {
    let max_input_bytes = usize::try_from(spec.red_line_rules.max_input_bytes).unwrap_or(usize::MAX);
    let mut used_entity_names = BTreeSet::new();
    let mut renamed_entities: Vec<(String, String)> = Vec::new();

    for (eidx, entity) in spec.entities.iter_mut().enumerate() {
        let orig_name = entity.name.clone();
        let trimmed_raw = orig_name.trim();
        let base_pascal = if is_rust_keyword(trimmed_raw) {
            // Keep pure Rust keyword entity names? No, entities should sanitize unless blank
            sanitize_pascal_ident(trimmed_raw)
        } else {
            sanitize_pascal_ident(trimmed_raw)
        };

        if base_pascal != orig_name {
            let msg = if lang == Lang::Ar {
                format!("تم تطبيع اسم الكيان من '{orig_name}' إلى '{base_pascal}'")
            } else {
                format!("Normalized entity name from '{orig_name}' to '{base_pascal}'")
            };
            report.push(
                "R001",
                format!("entities[{eidx}].name"),
                orig_name.clone(),
                base_pascal.clone(),
                msg,
                false,
            );
        }

        let unique_pascal = make_unique_pascal(&base_pascal, &mut used_entity_names);
        if unique_pascal != base_pascal {
            let msg = if lang == Lang::Ar {
                format!(
                    "تنبيه دلالي: تكرار اسم الكيان '{base_pascal}'؛ تمت إعادة تسميته إلى '{unique_pascal}' — يرجى مراجعة المراجع والعمليات المرتبطة"
                )
            } else {
                format!(
                    "Semantic warning: duplicate entity '{base_pascal}' renamed to '{unique_pascal}' — review linked operations and relations"
                )
            };
            report.push(
                "R002",
                format!("entities[{eidx}].name"),
                base_pascal.clone(),
                unique_pascal.clone(),
                msg,
                true,
            );
        }
        if unique_pascal != orig_name {
            renamed_entities.push((orig_name, unique_pascal.clone()));
        }
        entity.name = unique_pascal;

        let cleaned_desc = clamp_trimmed_text(&entity.description, MAX_DESCRIPTION_CHARS);
        if cleaned_desc != entity.description {
            let orig_desc = entity.description.clone();
            entity.description = cleaned_desc.clone();
            let msg = if lang == Lang::Ar {
                "تم تقليص وتشذيب وصف الكيان".to_string()
            } else {
                "Trimmed/clamped entity description".to_string()
            };
            report.push(
                "R004",
                format!("entities[{eidx}].description"),
                orig_desc,
                cleaned_desc,
                msg,
                false,
            );
        }

        match entity.kind {
            EntityKind::Struct => {
                if entity.fields.is_empty() {
                    entity.fields.push(FieldSpec {
                        name: "id".to_string(),
                        field_type: FieldType::U64,
                        required: true,
                        constraints: FieldConstraints::default(),
                    });
                    entity.fields.push(FieldSpec {
                        name: "name".to_string(),
                        field_type: FieldType::String,
                        required: true,
                        constraints: FieldConstraints {
                            non_empty: true,
                            ..FieldConstraints::default()
                        },
                    });
                    let msg = if lang == Lang::Ar {
                        format!(
                            "الكيان '{}' لا يحتوي على حقول؛ تمت إضافة الحقلين الافتراضيين id و name",
                            entity.name
                        )
                    } else {
                        format!(
                            "Struct '{}' had no fields; added default 'id' and 'name' fields",
                            entity.name
                        )
                    };
                    report.push(
                        "R003",
                        format!("entities[{eidx}].fields"),
                        "[]",
                        "[id, name]",
                        msg,
                        true,
                    );
                }

                let mut used_fields = BTreeSet::new();
                for (fidx, field) in entity.fields.iter_mut().enumerate() {
                    let orig_fname = field.name.clone();
                    let base_fname = sanitize_snake_ident(&orig_fname, "field");
                    if base_fname != orig_fname {
                        let msg = if lang == Lang::Ar {
                            format!("تم تطبيع اسم الحقل من '{orig_fname}' إلى '{base_fname}'")
                        } else {
                            format!("Normalized field name from '{orig_fname}' to '{base_fname}'")
                        };
                        report.push(
                            "R001",
                            format!("entities[{eidx}].fields[{fidx}].name"),
                            orig_fname.clone(),
                            base_fname.clone(),
                            msg,
                            false,
                        );
                    }

                    let unique_fname = make_unique_snake(&base_fname, &mut used_fields);
                    if unique_fname != base_fname {
                        let msg = if lang == Lang::Ar {
                            format!(
                                "تنبيه دلالي: حقل مكرر '{base_fname}' داخل '{}'؛ أُلحقت اللاحقة ليصبح '{unique_fname}'",
                                entity.name
                            )
                        } else {
                            format!(
                                "Semantic warning: duplicate field '{base_fname}' in '{}' renamed to '{unique_fname}'",
                                entity.name
                            )
                        };
                        report.push(
                            "R002",
                            format!("entities[{eidx}].fields[{fidx}].name"),
                            base_fname,
                            unique_fname.clone(),
                            msg,
                            true,
                        );
                    }
                    field.name = unique_fname;

                    let (flat_ft, ft_changed) = field.field_type.flatten_safe(SAFE_MAX_TYPE_NESTING);
                    if ft_changed {
                        let orig_ft = field.field_type.to_rust_type();
                        let new_ft = flat_ft.to_rust_type();
                        field.field_type = flat_ft;
                        let msg = if lang == Lang::Ar {
                            format!("تم تبسيط التداخل العميق في نوع الحقل من '{orig_ft}' إلى '{new_ft}'")
                        } else {
                            format!("Flattened deep wrapper nesting from '{orig_ft}' to '{new_ft}'")
                        };
                        report.push(
                            "R006",
                            format!("entities[{eidx}].fields[{fidx}].field_type"),
                            orig_ft,
                            new_ft,
                            msg,
                            true,
                        );
                    }

                    if field.field_type.is_option() && field.required {
                        field.required = false;
                    }

                    normalize_field_constraints(field, eidx, fidx, max_input_bytes, lang, report);
                }
            }
            EntityKind::Enum => {
                if entity.variants.is_empty() {
                    entity.variants = vec!["Pending".to_string(), "Active".to_string()];
                    let msg = if lang == Lang::Ar {
                        format!(
                            "التعداد '{}' كان فارغاً؛ تمت إضافة الخيارين الافتراضيين Pending و Active",
                            entity.name
                        )
                    } else {
                        format!(
                            "Enum '{}' had no variants; added default 'Pending' and 'Active'",
                            entity.name
                        )
                    };
                    report.push(
                        "R003",
                        format!("entities[{eidx}].variants"),
                        "[]",
                        "[Pending, Active]",
                        msg,
                        true,
                    );
                }

                let mut used_variants = BTreeSet::new();
                for (vidx, variant) in entity.variants.iter_mut().enumerate() {
                    let orig_v = variant.clone();
                    let base_v = sanitize_pascal_ident(&orig_v);
                    if base_v != orig_v {
                        let msg = if lang == Lang::Ar {
                            format!("تم تطبيع خيار التعداد من '{orig_v}' إلى '{base_v}'")
                        } else {
                            format!("Normalized enum variant from '{orig_v}' to '{base_v}'")
                        };
                        report.push(
                            "R001",
                            format!("entities[{eidx}].variants[{vidx}]"),
                            orig_v,
                            base_v.clone(),
                            msg,
                            false,
                        );
                    }
                    let unique_v = make_unique_pascal(&base_v, &mut used_variants);
                    if unique_v != base_v {
                        let msg = if lang == Lang::Ar {
                            format!(
                                "تنبيه دلالي: تكرار خيار التعداد '{base_v}' في '{}'؛ تمت إعادة تسميته إلى '{unique_v}'",
                                entity.name
                            )
                        } else {
                            format!(
                                "Semantic warning: duplicate enum variant '{base_v}' in '{}' renamed to '{unique_v}'",
                                entity.name
                            )
                        };
                        report.push(
                            "R002",
                            format!("entities[{eidx}].variants[{vidx}]"),
                            base_v,
                            unique_v.clone(),
                            msg,
                            true,
                        );
                    }
                    *variant = unique_v;
                }
            }
        }
    }

    // Propagate clean entity name normalizations when unambiguous
    if !renamed_entities.is_empty() {
        for op in &mut spec.operations {
            if let Some(ref mut target) = op.input_entity {
                for (old_n, new_n) in &renamed_entities {
                    if target == old_n {
                        *target = new_n.clone();
                        break;
                    }
                }
            }
        }
    }
}

fn normalize_field_constraints(
    field: &mut FieldSpec,
    eidx: usize,
    fidx: usize,
    max_input_bytes: usize,
    lang: Lang,
    report: &mut RepairReport,
) {
    let path = format!("entities[{eidx}].fields[{fidx}].constraints");

    // Do NOT silently fix contradictory min_len > max_len (E014 must reject it),
    // only clamp max_len above max_input_bytes when min_len <= max_len.
    if let Some(max_l) = field.constraints.max_len {
        let contradictory = field
            .constraints
            .min_len
            .is_some_and(|min_l| min_l > max_l);
        if !contradictory && max_l > max_input_bytes {
            let msg = if lang == Lang::Ar {
                format!("تم تقييد max_len ({max_l}) بالحد الأقصى للمدخلات ({max_input_bytes})")
            } else {
                format!("Clamped max_len ({max_l}) to red_line_rules.max_input_bytes ({max_input_bytes})")
            };
            field.constraints.max_len = Some(max_input_bytes);
            report.push(
                "R004",
                format!("{path}.max_len"),
                max_l.to_string(),
                max_input_bytes.to_string(),
                msg,
                false,
            );
        }
    }

    if let Some(rmin) = field.constraints.range_min {
        if !rmin.is_finite() {
            field.constraints.range_min = None;
            let msg = if lang == Lang::Ar {
                "تمت إزالة قيمة range_min غير المنتهية".to_string()
            } else {
                "Cleared non-finite range_min".to_string()
            };
            report.push(
                "R005",
                format!("{path}.range_min"),
                rmin.to_string(),
                "null",
                msg,
                true,
            );
        }
    }

    if let Some(rmax) = field.constraints.range_max {
        if !rmax.is_finite() {
            field.constraints.range_max = None;
            let msg = if lang == Lang::Ar {
                "تمت إزالة قيمة range_max غير المنتهية".to_string()
            } else {
                "Cleared non-finite range_max".to_string()
            };
            report.push(
                "R005",
                format!("{path}.range_max"),
                rmax.to_string(),
                "null",
                msg,
                true,
            );
        }
    }

    // Clamp negative range_min on u64 only when not contradictory with range_max (keep E016 intact!)
    if matches!(field.field_type.innermost_base(), FieldType::U64) {
        if let Some(rmin) = field.constraints.range_min {
            let contradictory = field
                .constraints
                .range_max
                .is_some_and(|rmax| rmin > rmax);
            if !contradictory && rmin < 0.0 {
                field.constraints.range_min = Some(0.0);
                let msg = if lang == Lang::Ar {
                    format!("تم تقييد range_min ({rmin}) إلى 0.0 لأن نوع الحقل u64 غير سالب")
                } else {
                    format!("Clamped negative range_min ({rmin}) to 0.0 for unsigned u64 field")
                };
                report.push(
                    "R005",
                    format!("{path}.range_min"),
                    rmin.to_string(),
                    "0",
                    msg,
                    true,
                );
            }
        }
    }
}

fn normalize_operations(spec: &mut BlueprintSpec, lang: Lang, report: &mut RepairReport) {
    let mut used_op_names = BTreeSet::new();

    for (oidx, op) in spec.operations.iter_mut().enumerate() {
        let orig_name = op.name.clone();
        let base_op = sanitize_snake_ident(&orig_name, "item");
        if base_op != orig_name {
            let msg = if lang == Lang::Ar {
                format!("تم تطبيع اسم العملية من '{orig_name}' إلى '{base_op}'")
            } else {
                format!("Normalized operation name from '{orig_name}' to '{base_op}'")
            };
            report.push(
                "R001",
                format!("operations[{oidx}].name"),
                orig_name,
                base_op.clone(),
                msg,
                false,
            );
        }
        let unique_op = make_unique_snake(&base_op, &mut used_op_names);
        if unique_op != base_op {
            let msg = if lang == Lang::Ar {
                format!("تنبيه دلالي: اسم العملية مكرر '{base_op}'؛ أُلحقت اللاحقة ليصبح '{unique_op}'")
            } else {
                format!("Semantic warning: duplicate operation '{base_op}' renamed to '{unique_op}'")
            };
            report.push(
                "R002",
                format!("operations[{oidx}].name"),
                base_op,
                unique_op.clone(),
                msg,
                true,
            );
        }
        op.name = unique_op;

        let orig_err = op.error_variant.clone();
        let clean_err = sanitize_pascal_ident(&orig_err);
        if clean_err != orig_err {
            op.error_variant = clean_err.clone();
            let msg = if lang == Lang::Ar {
                format!("تم تطبيع نوع خطأ العملية من '{orig_err}' إلى '{clean_err}'")
            } else {
                format!("Normalized error_variant from '{orig_err}' to '{clean_err}'")
            };
            report.push(
                "R001",
                format!("operations[{oidx}].error_variant"),
                orig_err,
                clean_err,
                msg,
                false,
            );
        }

        if op.output_type.trim().is_empty() {
            op.output_type = "String".to_string();
            let msg = if lang == Lang::Ar {
                "تم تعيين output_type الافتراضي إلى 'String'".to_string()
            } else {
                "Set empty output_type to default 'String'".to_string()
            };
            report.push(
                "R004",
                format!("operations[{oidx}].output_type"),
                "",
                "String",
                msg,
                false,
            );
        }

        let cleaned_desc = clamp_trimmed_text(&op.description, MAX_DESCRIPTION_CHARS);
        if cleaned_desc != op.description {
            op.description = cleaned_desc;
        }

        let mut used_params = BTreeSet::new();
        for (pidx, param) in op.params.iter_mut().enumerate() {
            let orig_p = param.name.clone();
            let base_p = sanitize_snake_ident(&orig_p, "field");
            if base_p != orig_p {
                let msg = if lang == Lang::Ar {
                    format!("تم تطبيع اسم المعامل من '{orig_p}' إلى '{base_p}'")
                } else {
                    format!("Normalized param name from '{orig_p}' to '{base_p}'")
                };
                report.push(
                    "R001",
                    format!("operations[{oidx}].params[{pidx}].name"),
                    orig_p,
                    base_p.clone(),
                    msg,
                    false,
                );
            }
            let unique_p = make_unique_snake(&base_p, &mut used_params);
            if unique_p != base_p {
                let msg = if lang == Lang::Ar {
                    format!("تنبيه دلالي: معامل مكرر '{base_p}'؛ أُلحقت اللاحقة ليصبح '{unique_p}'")
                } else {
                    format!("Semantic warning: duplicate param '{base_p}' renamed to '{unique_p}'")
                };
                report.push(
                    "R002",
                    format!("operations[{oidx}].params[{pidx}].name"),
                    base_p,
                    unique_p.clone(),
                    msg,
                    true,
                );
            }
            param.name = unique_p;

            let (flat_pt, pt_changed) = param.param_type.flatten_safe(SAFE_MAX_TYPE_NESTING);
            if pt_changed {
                let orig_pt = param.param_type.to_rust_type();
                let new_pt = flat_pt.to_rust_type();
                param.param_type = flat_pt;
                let msg = if lang == Lang::Ar {
                    format!("تم تبسيط تداخل نوع المعامل من '{orig_pt}' إلى '{new_pt}'")
                } else {
                    format!("Flattened param type nesting from '{orig_pt}' to '{new_pt}'")
                };
                report.push(
                    "R006",
                    format!("operations[{oidx}].params[{pidx}].param_type"),
                    orig_pt,
                    new_pt,
                    msg,
                    true,
                );
            }
        }
    }
}

fn normalize_ui(spec: &mut BlueprintSpec, lang: Lang, report: &mut RepairReport) {
    let project_title_fallback = spec.project.name.replace('_', " ");
    let Some(ref mut ui) = spec.ui_layout_spec else {
        return;
    };

    let mut clean_title = clamp_trimmed_text(&ui.title, MAX_TITLE_CHARS);
    if clean_title.is_empty() {
        clean_title = if project_title_fallback.trim().is_empty() {
            "Offline Studio".to_string()
        } else {
            project_title_fallback
        };
        let msg = if lang == Lang::Ar {
            format!("تم تعبئة عنوان الواجهة الفارغ بالقيمة '{clean_title}'")
        } else {
            format!("Populated empty UI title with '{clean_title}'")
        };
        report.push("R007", "ui_layout_spec.title", "", clean_title.clone(), msg, false);
    }
    ui.title = clean_title;

    let norm_theme = ui.theme_mode.trim().to_ascii_lowercase().replace(['-', ' '], "_");
    if norm_theme.is_empty() {
        ui.theme_mode = "dark".to_string();
        report.push(
            "R007",
            "ui_layout_spec.theme_mode",
            "",
            "dark",
            if lang == Lang::Ar {
                "تم تعيين نمط الواجهة الافتراضي 'dark'"
            } else {
                "Defaulted empty theme_mode to 'dark'"
            },
            false,
        );
    } else if matches!(norm_theme.as_str(), "light" | "dark" | "high_contrast")
        && norm_theme != ui.theme_mode
    {
        let orig = ui.theme_mode.clone();
        ui.theme_mode = norm_theme.clone();
        report.push(
            "R007",
            "ui_layout_spec.theme_mode",
            orig,
            norm_theme,
            "Normalized theme_mode casing",
            false,
        );
    }

    let norm_dir = ui.direction.trim().to_ascii_lowercase();
    if norm_dir.is_empty() {
        ui.direction = if lang == Lang::Ar { "rtl" } else { "auto" }.to_string();
    } else if matches!(norm_dir.as_str(), "auto" | "rtl" | "ltr") && norm_dir != ui.direction {
        ui.direction = norm_dir;
    }

    let norm_preset = ui
        .layout_preset
        .trim()
        .to_ascii_lowercase()
        .replace(['-', ' '], "_");
    if norm_preset.is_empty() {
        ui.layout_preset = "sidebar_dashboard".to_string();
    } else if matches!(
        norm_preset.as_str(),
        "form_table" | "sidebar_dashboard" | "split_workspace" | "card_grid" | "compact_topbar"
    ) && norm_preset != ui.layout_preset
    {
        ui.layout_preset = norm_preset;
    }

    let norm_color_theme = ui
        .color_theme
        .trim()
        .to_ascii_lowercase()
        .replace(['-', ' '], "_");
    if norm_color_theme.is_empty() {
        ui.color_theme = "ocean_slate".to_string();
    } else if is_valid_color_theme(&norm_color_theme) && norm_color_theme != ui.color_theme {
        ui.color_theme = norm_color_theme;
    }

    let norm_scale = ui.font_scale.trim().to_ascii_lowercase();
    if norm_scale.is_empty() {
        ui.font_scale = "medium".to_string();
    } else if matches!(norm_scale.as_str(), "small" | "medium" | "large")
        && norm_scale != ui.font_scale
    {
        ui.font_scale = norm_scale;
    }

    let norm_density = ui.density.trim().to_ascii_lowercase();
    if norm_density.is_empty() {
        ui.density = "comfortable".to_string();
    } else if matches!(norm_density.as_str(), "compact" | "comfortable" | "spacious")
        && norm_density != ui.density
    {
        ui.density = norm_density;
    }

    let norm_motion = ui.motion_style.trim().to_ascii_lowercase();
    if norm_motion.is_empty() {
        ui.motion_style = "calm".to_string();
    } else if matches!(norm_motion.as_str(), "calm" | "snappy" | "none")
        && norm_motion != ui.motion_style
    {
        ui.motion_style = norm_motion;
    }

    normalize_palette_color(&mut ui.palette.primary, "#2563EB", "primary", lang, report);
    normalize_palette_color(&mut ui.palette.secondary, "#0D9488", "secondary", lang, report);
    normalize_palette_color(&mut ui.palette.background, "#0F172A", "background", lang, report);
    normalize_palette_color(&mut ui.palette.surface, "#1E293B", "surface", lang, report);
    normalize_palette_color(&mut ui.palette.text, "#F8FAFC", "text", lang, report);
    normalize_palette_color(&mut ui.palette.border, "#334155", "border", lang, report);
}

fn normalize_palette_color(
    slot: &mut String,
    fallback: &str,
    token: &str,
    lang: Lang,
    report: &mut RepairReport,
) {
    let trimmed = slot.trim();
    if trimmed.is_empty() {
        *slot = fallback.to_string();
        let msg = if lang == Lang::Ar {
            format!("تم تعيين اللون الافتراضي '{fallback}' للحقل {token}")
        } else {
            format!("Set default color '{fallback}' for empty palette.{token}")
        };
        report.push(
            "R007",
            format!("ui_layout_spec.palette.{token}"),
            "",
            fallback,
            msg,
            false,
        );
        return;
    }
    if let Some(normalized) = normalize_hex_color(trimmed) {
        if normalized != *slot {
            let orig = slot.clone();
            *slot = normalized.clone();
            let msg = if lang == Lang::Ar {
                format!("تم توحيد صيغة اللون {token} إلى '{normalized}'")
            } else {
                format!("Normalized palette.{token} hex color to '{normalized}'")
            };
            report.push(
                "R007",
                format!("ui_layout_spec.palette.{token}"),
                orig,
                normalized,
                msg,
                false,
            );
        }
    }
}

fn normalize_and_infer_relations(
    spec: &mut BlueprintSpec,
    lang: Lang,
    report: &mut RepairReport,
) {
    let mut used_rel_names = BTreeSet::new();
    let entity_names: Vec<String> = spec.entities.iter().map(|e| e.name.clone()).collect();

    for (idx, rel) in spec.relations.iter_mut().enumerate() {
        let orig_name = rel.name.clone();
        let base_rname = sanitize_snake_ident(&orig_name, "rel");
        let unique_rname = make_unique_snake(&base_rname, &mut used_rel_names);
        if unique_rname != orig_name {
            let semantic = unique_rname != base_rname;
            let msg = if semantic {
                if lang == Lang::Ar {
                    format!("تنبيه دلالي: اسم العلاقة مكرر '{base_rname}'؛ أُلحقت اللاحقة '{unique_rname}'")
                } else {
                    format!("Semantic warning: duplicate relation '{base_rname}' renamed to '{unique_rname}'")
                }
            } else if lang == Lang::Ar {
                format!("تم تطبيع اسم العلاقة إلى '{unique_rname}'")
            } else {
                format!("Normalized relation name to '{unique_rname}'")
            };
            rel.name = unique_rname.clone();
            report.push(
                if semantic { "R002" } else { "R008" },
                format!("relations[{idx}].name"),
                orig_name,
                unique_rname,
                msg,
                semantic,
            );
        }

        if let Some(matched_src) = entity_names
            .iter()
            .find(|n| n.eq_ignore_ascii_case(rel.source_entity.trim()))
        {
            rel.source_entity = matched_src.clone();
        }
        if let Some(matched_tgt) = entity_names
            .iter()
            .find(|n| n.eq_ignore_ascii_case(rel.target_entity.trim()))
        {
            rel.target_entity = matched_tgt.clone();
        }

        if rel.target_field.trim().is_empty() {
            if let Some(tgt_ent) = spec.entities.iter().find(|e| e.name == rel.target_entity) {
                rel.target_field = pick_target_display_field(tgt_ent);
            } else {
                rel.target_field = "name".to_string();
            }
        }
    }

    // Deterministic inference of relations from fields when not already explicitly declared
    let entities_snapshot = spec.entities.clone();
    for src in &entities_snapshot {
        if src.kind != EntityKind::Struct {
            continue;
        }
        for field in &src.fields {
            if !field.field_type.is_string_like() && !field.field_type.is_numeric() {
                continue;
            }
            for tgt in &entities_snapshot {
                if tgt.name == src.name {
                    continue;
                }
                let tgt_snake = pascal_to_snake(&tgt.name);
                let id_pattern = format!("{tgt_snake}_id");
                let matches_fk = field.name == id_pattern
                    || field.name == tgt_snake
                    || (src.name == "Order" && tgt.name == "Product" && field.name == "product_name");
                if !matches_fk {
                    continue;
                }

                let already_exists = spec.relations.iter().any(|r| {
                    r.source_entity == src.name
                        && r.source_field == field.name
                        && r.target_entity == tgt.name
                });
                if already_exists {
                    continue;
                }

                let target_field = if field.name == id_pattern
                    && tgt.kind == EntityKind::Struct
                    && tgt.fields.iter().any(|f| f.name == "id")
                    && field.field_type.is_numeric()
                {
                    "id".to_string()
                } else {
                    pick_target_display_field(tgt)
                };

                let (effect, src_delta, tgt_val) = infer_numeric_effect(src, tgt);
                let inferred_delete = if spec.project.behavior_profile == BehaviorProfile::FastOps {
                    let creates_reverse_cycle = spec.relations.iter().any(|r| {
                        r.on_delete == DeletePolicy::Cascade
                            && r.source_entity == tgt.name
                            && r.target_entity == src.name
                    });
                    if creates_reverse_cycle {
                        DeletePolicy::Restrict
                    } else {
                        DeletePolicy::Cascade
                    }
                } else {
                    DeletePolicy::Restrict
                };
                let raw_rname = format!("{}_{}_ref", pascal_to_snake(&src.name), tgt_snake);
                let base_rname = sanitize_snake_ident(&raw_rname, "rel");
                let rel_name = make_unique_snake(&base_rname, &mut used_rel_names);

                let rel = RelationSpec {
                    name: rel_name.clone(),
                    source_entity: src.name.clone(),
                    source_field: field.name.clone(),
                    target_entity: tgt.name.clone(),
                    target_field,
                    on_delete: inferred_delete,
                    effect,
                    source_delta_field: src_delta,
                    target_value_field: tgt_val,
                };
                let msg = if lang == Lang::Ar {
                    format!(
                        "تم استنتاج علاقة تلقائية '{rel_name}': {}.{} -> {}",
                        src.name, field.name, tgt.name
                    )
                } else {
                    format!(
                        "Inferred relation '{rel_name}': {}.{} -> {}",
                        src.name, field.name, tgt.name
                    )
                };
                report.push(
                    "R009",
                    "relations",
                    "",
                    format!("{}.{} -> {}", src.name, field.name, tgt.name),
                    msg,
                    false,
                );
                spec.relations.push(rel);
            }
        }
    }
}

fn pick_target_display_field(tgt: &EntitySpec) -> String {
    if tgt.kind == EntityKind::Enum {
        return "label".to_string();
    }
    for candidate in ["name", "title", "code", "sku", "email", "id"] {
        if tgt.fields.iter().any(|f| f.name == candidate) {
            return candidate.to_string();
        }
    }
    tgt.fields
        .iter()
        .find(|f| f.field_type.is_string_like())
        .or_else(|| tgt.fields.first())
        .map_or_else(|| "name".to_string(), |f| f.name.clone())
}

fn infer_numeric_effect(
    src: &EntitySpec,
    tgt: &EntitySpec,
) -> (RelationEffectKind, Option<String>, Option<String>) {
    if tgt.kind != EntityKind::Struct {
        return (RelationEffectKind::ReferenceOnly, None, None);
    }
    let src_delta = ["quantity", "qty", "seats", "tickets", "count", "amount"]
        .into_iter()
        .find(|name| {
            src.fields
                .iter()
                .any(|f| f.name == *name && f.field_type.is_numeric())
        })
        .map(str::to_string);
    let tgt_stock = [
        "quantity",
        "stock",
        "available_seats",
        "seats",
        "capacity",
        "rooms",
        "balance",
    ]
    .into_iter()
    .find(|name| {
        tgt.fields
            .iter()
            .any(|f| f.name == *name && f.field_type.is_numeric())
    })
    .map(str::to_string);

    match (src_delta, tgt_stock) {
        (Some(sf), Some(tf)) => (RelationEffectKind::DecrementTarget, Some(sf), Some(tf)),
        _ => (RelationEffectKind::ReferenceOnly, None, None),
    }
}

fn make_unique_pascal(base: &str, used: &mut BTreeSet<String>) -> String {
    if used.insert(base.to_string()) {
        return base.to_string();
    }
    let mut counter = 2usize;
    loop {
        let candidate = format!("{base}{counter}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        counter += 1;
    }
}

fn make_unique_snake(base: &str, used: &mut BTreeSet<String>) -> String {
    if used.insert(base.to_string()) {
        return base.to_string();
    }
    let mut counter = 2usize;
    loop {
        let candidate = format!("{base}_{counter}");
        if used.insert(candidate.clone()) {
            return candidate;
        }
        counter += 1;
    }
}

fn clamp_trimmed_text(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    trimmed.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::schema::{BlueprintSpec, FieldConstraints, FieldSpec};
    use crate::validator::validate_blueprint;

    #[test]
    fn normalizer_sanitizes_digits_deduplicates_and_flattens_deep_types() {
        let mut spec = BlueprintSpec::template();
        spec.project.name = "123 My App!".to_string();
        spec.entities.push(EntitySpec {
            name: "99_booking".to_string(),
            kind: EntityKind::Struct,
            description: "   Booking record   ".to_string(),
            fields: vec![
                FieldSpec {
                    name: "123_price".to_string(),
                    field_type: FieldType::Option(Box::new(FieldType::Option(Box::new(
                        FieldType::Vec(Box::new(FieldType::Vec(Box::new(FieldType::Vec(
                            Box::new(FieldType::String),
                        ))))),
                    )))),
                    required: true,
                    constraints: FieldConstraints::default(),
                },
                FieldSpec {
                    name: "123_price".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints {
                        range_min: Some(-5.0),
                        range_max: Some(100.0),
                        ..FieldConstraints::default()
                    },
                },
            ],
            variants: Vec::new(),
        });

        let report = normalize_and_repair_blueprint(&mut spec, Lang::En);
        assert!(report.repaired_count >= 5);
        assert!(report.notices.iter().any(|n| n.code == "R002" && n.semantic_impact));
        assert!(report.notices.iter().any(|n| n.code == "R006"));
        assert!(report.notices.iter().any(|n| n.code == "R005"));
        assert_eq!(spec.project.name, "item_123_my_app");
        let last = spec.entities.last();
        assert!(last.is_some());
        if let Some(ent) = last {
            assert_eq!(ent.name, "Item99Booking");
            assert_eq!(ent.fields[0].name, "field_123_price");
            assert_eq!(ent.fields[1].name, "field_123_price_2");
            assert_eq!(ent.fields[1].constraints.range_min, Some(0.0));
        }
        assert!(validate_blueprint(&spec).is_ok());
    }

    #[test]
    fn normalizer_preserves_explicit_conflicts_for_validator_to_reject() {
        let mut spec = BlueprintSpec::template();
        spec.project.name = "unsafe".to_string();
        spec.entities[0].fields[0].constraints.min_len = Some(20);
        spec.entities[0].fields[0].constraints.max_len = Some(5);
        let _ = normalize_and_repair_blueprint(&mut spec, Lang::En);
        let err = validate_blueprint(&spec);
        assert!(err.is_err());
    }
}
