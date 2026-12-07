#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used)]

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use deterministic_rust_studio::error::StudioError;
use deterministic_rust_studio::generator::generate_project_with_lang;
use deterministic_rust_studio::i18n::Lang;
use deterministic_rust_studio::normalizer::normalize_and_repair_blueprint;
use deterministic_rust_studio::prompt_parser::parse_prompt_to_blueprint;
use deterministic_rust_studio::schema::{
    load_blueprint_from_file, save_blueprint_to_file, Archetype, ArchitectureStyle, BlueprintSpec,
    ColorPalette, EntityKind, EntitySpec, FieldConstraints, FieldSpec, FieldType, LayoutRegion,
    OperationSpec, UiLayoutSpec,
};
use deterministic_rust_studio::seed_parser::{
    extract_entities_from_rust_str, extract_entities_from_schema_str,
    extract_layout_from_image_bytes, hydrate_blueprint_with_seeds,
};
use deterministic_rust_studio::validator::validate_blueprint_with_lang;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    let raw_args: Vec<String> = std::env::args().skip(1).collect();
    let (lang_opt, args) = match extract_global_lang(&raw_args) {
        Ok(parsed) => parsed,
        Err(err) => {
            eprintln!("error / خطأ: {}", err.localized(Lang::Ar));
            return ExitCode::FAILURE;
        }
    };
    let lang = lang_opt.unwrap_or(Lang::En);

    match dispatch(&args, lang, lang_opt.is_some()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            let prefix = if lang == Lang::Ar { "خطأ" } else { "error" };
            eprintln!("{prefix}: {}", err.localized(lang));
            ExitCode::FAILURE
        }
    }
}

fn extract_global_lang(raw_args: &[String]) -> Result<(Option<Lang>, Vec<String>), StudioError> {
    let mut lang: Option<Lang> = None;
    let mut cleaned = Vec::with_capacity(raw_args.len());
    let mut i = 0usize;

    while i < raw_args.len() {
        if raw_args[i] == "--lang" {
            let val = raw_args.get(i + 1).ok_or_else(|| {
                StudioError::CliUsage(
                    "flag '--lang' requires a value ('ar' or 'en')".to_string(),
                )
            })?;
            let parsed = Lang::parse(val).map_err(StudioError::CliUsage)?;
            lang = Some(parsed);
            i += 2;
        } else if let Some(val) = raw_args[i].strip_prefix("--lang=") {
            let parsed = Lang::parse(val).map_err(StudioError::CliUsage)?;
            lang = Some(parsed);
            i += 1;
        } else {
            cleaned.push(raw_args[i].clone());
            i += 1;
        }
    }

    Ok((lang, cleaned))
}

fn dispatch(args: &[String], lang: Lang, lang_explicit: bool) -> Result<(), StudioError> {
    let Some(cmd) = args.first() else {
        print_help(lang);
        return Ok(());
    };

    match cmd.as_str() {
        "-h" | "--help" | "help" => {
            print_help(lang);
            Ok(())
        }
        "-V" | "--version" | "version" => {
            if lang == Lang::Ar {
                println!("استوديو Rust الحتمي {VERSION} (يعمل أوفلاين 100%)");
            } else {
                println!("deterministic-rust-studio {VERSION} (100% offline)");
            }
            Ok(())
        }
        "init" => cmd_init(&args[1..], lang),
        "validate" => cmd_validate(&args[1..], lang, lang_explicit),
        "generate" => cmd_generate(&args[1..], lang, lang_explicit),
        "extract-seed" => cmd_extract_seed(&args[1..], lang),
        "from-prompt" => cmd_from_prompt(&args[1..], lang, lang_explicit),
        "wizard" => cmd_wizard(&args[1..], lang, lang_explicit),
        other => {
            let msg = if lang == Lang::Ar {
                format!("أمر فرعي غير معروف '{other}'. استخدم --help لعرض التعليمات.")
            } else {
                format!("unknown subcommand '{other}'. Run with --help for usage.")
            };
            Err(StudioError::CliUsage(msg))
        }
    }
}

fn print_help(lang: Lang) {
    if lang == Lang::Ar {
        println!(
            "استوديو Rust الحتمي {VERSION} — مولّد مشاريع Rust حتمي وآمن 100% أوفلاين

الاستخدام:
  deterministic-rust-studio [--lang ar|en] <الأمر> [الخيارات]

الأوامر المتاحة:
  init --out <file.json|file.toml>
      إنشاء قالب مخطط مبدئي (Blueprint) يحتوي على جميع الخانات المهيكلة.

  validate --spec <file.json|file.toml> [--base-dir <dir>]
      قراءة المخطط وتشغيل فحص التعارضات وقواعد الأمان الصارمة (المرحلة الثانية).

  generate --spec <file.json|file.toml> --out <target_dir> [--base-dir <dir>]
      التحقق من المخطط وتوليد/تحديث مشروع Rust مع الحفاظ التام على كتل [USER-CODE].

  extract-seed [--rust <file>]... [--schema <file>]... [--image <file>]... --out <blueprint.json>
      استخراج الكيانات وتخطيط الواجهة حتمياً من الملفات المحلية (بدون أي ذكاء اصطناعي).

  from-prompt "<prompt>" --out <blueprint.json|blueprint.toml> [--generate <target_dir>]
      تحليل الوصف النصي حتمياً أوفلاين (عربي/إنجليزي) وبناء المخطط وتوليد المشروع اختيارياً.

  wizard --out <blueprint.json|blueprint.toml> [--generate-to <target_dir>]
      معالج تفاعلي محلي لتعبئة الخانات أو استخدام المحلل الحتمي للنصوص بدون إنترنت.

الخيارات العامة:
  --lang <ar|en>   تحديد لغة الواجهة والرسائل (ar للعربية، en للإنجليزية)
  -h, --help       عرض رسالة المساعدة
  -V, --version    عرض رقم الإصدار"
        );
    } else {
        println!(
            "Deterministic Rust Studio {VERSION} — 100% Offline Rule-Driven Code Studio

USAGE:
  deterministic-rust-studio [--lang ar|en] <COMMAND> [OPTIONS]

COMMANDS:
  init --out <file.json|file.toml>
      Write a complete starter blueprint with all structured slots.

  validate --spec <file.json|file.toml> [--base-dir <dir>]
      Load blueprint (plus optional seed_sources) and run Stage 2 conflict & safety checks.

  generate --spec <file.json|file.toml> --out <target_dir> [--base-dir <dir>]
      Validate blueprint and generate/update Rust project while preserving [USER-CODE] blocks.

  extract-seed [--rust <file>]... [--schema <file>]... [--image <file>]... --out <blueprint.json>
      Deterministically extract entities/UI layout from existing local files (zero AI).

  from-prompt \"<prompt>\" --out <blueprint.json|blueprint.toml> [--generate <target_dir>]
      Deterministically parse an Arabic/English prompt offline into a BlueprintSpec (and optional project).

  wizard --out <blueprint.json|blueprint.toml> [--generate-to <target_dir>]
      Interactive 100% offline CLI slot editor & prompt parser to build and validate a BlueprintSpec.

GLOBAL OPTIONS:
  --lang <ar|en>   Select CLI language (ar for Arabic, en for English)
  -h, --help       Show this help message
  -V, --version    Show version"
        );
    }
}

fn cmd_init(args: &[String], lang: Lang) -> Result<(), StudioError> {
    let out = required_flag(args, "--out", lang)?;
    let spec = BlueprintSpec::template_for_lang(lang);
    save_blueprint_to_file(&spec, Path::new(&out))?;
    if lang == Lang::Ar {
        println!("تم إنشاء قالب المخطط في '{out}'.");
    } else {
        println!("Wrote template blueprint to '{out}'.");
    }
    Ok(())
}

fn cmd_validate(args: &[String], lang: Lang, lang_explicit: bool) -> Result<(), StudioError> {
    let spec_path = PathBuf::from(required_flag(args, "--spec", lang)?);
    let base_dir = optional_flag(args, "--base-dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_base_dir(&spec_path));

    let mut spec = load_blueprint_from_file(&spec_path)?;
    let active_lang = if lang_explicit {
        lang
    } else {
        spec.project.language
    };
    let seed_report = hydrate_blueprint_with_seeds(&mut spec, &base_dir)?;
    let repair_report = normalize_and_repair_blueprint(&mut spec, active_lang);
    for notice in &repair_report.notices {
        eprintln!("  [{}] {}: {}", notice.code, notice.field, notice.message);
    }
    let report = validate_blueprint_with_lang(&spec, active_lang)?;

    if active_lang == Lang::Ar {
        println!(
            "المخطط '{}' صالح وجاهز (الكيانات={}، العمليات={}، البذور المضافة={}، الإصلاحات التلقائية={}، استخراج الواجهة={}).",
            spec.project.name,
            spec.entities.len(),
            spec.operations.len(),
            seed_report.entities_added,
            repair_report.repaired_count,
            seed_report.ui_extracted
        );
    } else {
        println!(
            "Blueprint '{}' is VALID (entities={}, operations={}, seeds_added={}, auto_repairs={}, ui_extracted={}).",
            spec.project.name,
            spec.entities.len(),
            spec.operations.len(),
            seed_report.entities_added,
            repair_report.repaired_count,
            seed_report.ui_extracted
        );
    }
    for w in report.warnings() {
        println!("  {}", w.localized(active_lang));
    }
    Ok(())
}

fn cmd_generate(args: &[String], lang: Lang, lang_explicit: bool) -> Result<(), StudioError> {
    let spec_path = PathBuf::from(required_flag(args, "--spec", lang)?);
    let out_dir = PathBuf::from(required_flag(args, "--out", lang)?);
    let base_dir = optional_flag(args, "--base-dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_base_dir(&spec_path));

    let mut spec = load_blueprint_from_file(&spec_path)?;
    let active_lang = if lang_explicit {
        lang
    } else {
        spec.project.language
    };
    let seed_report = hydrate_blueprint_with_seeds(&mut spec, &base_dir)?;
    let repair_report = normalize_and_repair_blueprint(&mut spec, active_lang);
    for notice in &repair_report.notices {
        eprintln!("  [{}] {}: {}", notice.code, notice.field, notice.message);
    }
    let validation = validate_blueprint_with_lang(&spec, active_lang)?;
    for w in validation.warnings() {
        eprintln!("  {}", w.localized(active_lang));
    }

    let summary = generate_project_with_lang(&spec, &out_dir, active_lang)?;
    if active_lang == Lang::Ar {
        println!(
            "تم توليد المشروع '{}' في '{}' ({} ملفات مكتوبة، {} كتل [USER-CODE] محفوظة، {} كيانات بذور مضافة).",
            spec.project.name,
            summary.output_dir.display(),
            summary.files_written.len(),
            summary.preserved_blocks,
            seed_report.entities_added
        );
    } else {
        println!(
            "Generated project '{}' in '{}' ({} files written, {} [USER-CODE] blocks preserved, {} seed entities added).",
            spec.project.name,
            summary.output_dir.display(),
            summary.files_written.len(),
            summary.preserved_blocks,
            seed_report.entities_added
        );
    }
    for file in &summary.files_written {
        println!("  - {}", file.display());
    }
    Ok(())
}

fn cmd_extract_seed(args: &[String], lang: Lang) -> Result<(), StudioError> {
    let out_path = PathBuf::from(required_flag(args, "--out", lang)?);
    let rust_paths = multi_flag(args, "--rust", lang)?;
    let schema_paths = multi_flag(args, "--schema", lang)?;
    let image_paths = multi_flag(args, "--image", lang)?;

    let mut spec = BlueprintSpec::template_for_lang(lang);
    spec.entities.clear();
    spec.operations.clear();
    spec.ui_layout_spec = None;

    let max_bytes = spec.red_line_rules.max_input_bytes;
    let max_items = spec.red_line_rules.max_depth_or_items;

    for rpath in rust_paths {
        let p = Path::new(&rpath);
        let content = read_bounded_string(p, max_bytes)?;
        let extracted = extract_entities_from_rust_str(&content, max_items)?;
        spec.entities.extend(extracted);
    }

    for spath in schema_paths {
        let p = Path::new(&spath);
        let content = read_bounded_string(p, max_bytes)?;
        let extracted = extract_entities_from_schema_str(&content, max_items)?;
        spec.entities.extend(extracted);
    }

    if let Some(ipath) = image_paths.first() {
        let p = Path::new(ipath);
        let bytes = read_bounded_bytes(p, max_bytes)?;
        let ui = extract_layout_from_image_bytes(&bytes, &spec.project.name, max_items)?;
        spec.ui_layout_spec = Some(ui);
    }

    let repair_report = normalize_and_repair_blueprint(&mut spec, lang);
    for notice in &repair_report.notices {
        eprintln!("  [{}] {}: {}", notice.code, notice.field, notice.message);
    }
    let validation = validate_blueprint_with_lang(&spec, lang)?;
    for w in validation.warnings() {
        eprintln!("  {}", w.localized(lang));
    }

    save_blueprint_to_file(&spec, &out_path)?;
    if lang == Lang::Ar {
        println!(
            "تم استخراج {} كيان (الواجهة={}) إلى '{}'.",
            spec.entities.len(),
            spec.ui_layout_spec.is_some(),
            out_path.display()
        );
    } else {
        println!(
            "Extracted {} entities (ui={}) into '{}'.",
            spec.entities.len(),
            spec.ui_layout_spec.is_some(),
            out_path.display()
        );
    }
    Ok(())
}

fn cmd_from_prompt(
    args: &[String],
    lang: Lang,
    lang_explicit: bool,
) -> Result<(), StudioError> {
    let prompt_text = extract_prompt_argument(args, lang)?;
    let out_opt = optional_flag(args, "--out").map(PathBuf::from);
    let gen_opt = optional_flag(args, "--generate")
        .or_else(|| optional_flag(args, "--generate-to"))
        .map(PathBuf::from);

    if out_opt.is_none() && gen_opt.is_none() {
        let msg = if lang == Lang::Ar {
            "يجب تحديد --out <blueprint.json> أو --generate <target_dir> على الأقل"
        } else {
            "missing required '--out <blueprint.json>' (or '--generate <target_dir>')"
        };
        return Err(StudioError::CliUsage(msg.to_string()));
    }

    let mut spec = parse_prompt_to_blueprint(&prompt_text)?;
    if args.iter().any(|a| a == "--with-ui") {
        if let Some(ref mut ui) = spec.ui_layout_spec {
            ui.enabled = true;
        }
    } else if args.iter().any(|a| a == "--no-ui") {
        if let Some(ref mut ui) = spec.ui_layout_spec {
            ui.enabled = false;
        }
    }
    let active_lang = if lang_explicit {
        spec.project.language = lang;
        lang
    } else {
        spec.project.language
    };

    let report = validate_blueprint_with_lang(&spec, active_lang)?;

    if let Some(ref out_path) = out_opt {
        save_blueprint_to_file(&spec, out_path)?;
        if active_lang == Lang::Ar {
            println!(
                "تم تحليل النص حتمياً وبناء المخطط '{}' في '{}' (الكيانات={}، العمليات={}).",
                spec.project.name,
                out_path.display(),
                spec.entities.len(),
                spec.operations.len()
            );
        } else {
            println!(
                "Deterministically parsed prompt into blueprint '{}' at '{}' (entities={}, operations={}).",
                spec.project.name,
                out_path.display(),
                spec.entities.len(),
                spec.operations.len()
            );
        }
    }

    for w in report.warnings() {
        eprintln!("  {}", w.localized(active_lang));
    }

    if let Some(ref gen_dir) = gen_opt {
        let summary = generate_project_with_lang(&spec, gen_dir, active_lang)?;
        if active_lang == Lang::Ar {
            println!(
                "تم توليد مشروع '{}' في '{}' ({} ملفات).",
                spec.project.name,
                summary.output_dir.display(),
                summary.files_written.len()
            );
        } else {
            println!(
                "Generated project '{}' into '{}' ({} files).",
                spec.project.name,
                summary.output_dir.display(),
                summary.files_written.len()
            );
        }
    }

    Ok(())
}

fn extract_prompt_argument(args: &[String], lang: Lang) -> Result<String, StudioError> {
    if let Some(flag_val) = optional_flag(args, "--prompt") {
        if flag_val.trim().is_empty() {
            let msg = if lang == Lang::Ar {
                "قيمة --prompt يجب ألا تكون فارغة"
            } else {
                "value for '--prompt' must not be empty"
            };
            return Err(StudioError::CliUsage(msg.to_string()));
        }
        return Ok(flag_val);
    }

    let mut i = 0usize;
    while i < args.len() {
        let arg = &args[i];
        if matches!(
            arg.as_str(),
            "--out" | "--generate" | "--generate-to" | "--prompt"
        ) {
            i += 2;
            continue;
        }
        if !arg.starts_with('-') && !arg.trim().is_empty() {
            return Ok(arg.clone());
        }
        i += 1;
    }

    let msg = if lang == Lang::Ar {
        "يجب تمرير النص الوصفي للأمر from-prompt (مثلاً: from-prompt \"أريد نظام...\" --out blueprint.json)"
    } else {
        "missing prompt text for 'from-prompt' (e.g. from-prompt \"...\" --out blueprint.json)"
    };
    Err(StudioError::CliUsage(msg.to_string()))
}

fn cmd_wizard(args: &[String], initial_lang: Lang, lang_explicit: bool) -> Result<(), StudioError> {
    let active_lang = if lang_explicit {
        initial_lang
    } else {
        let chosen = prompt_with_default("0. Language / اختر اللغة (ar | en)", "ar")?;
        Lang::parse(&chosen).map_err(StudioError::CliUsage)?
    };

    let out_path = PathBuf::from(required_flag(args, "--out", active_lang)?);
    let gen_dir = optional_flag(args, "--generate-to")
        .or_else(|| optional_flag(args, "--generate"))
        .map(PathBuf::from);

    if active_lang == Lang::Ar {
        println!("=== استوديو Rust الحتمي — المعالج التفاعلي الأوفلاين ===");
    } else {
        println!("=== Deterministic Rust Studio — Offline Slot Wizard ===");
    }

    let wizard_mode = prompt_with_default(
        if active_lang == Lang::Ar {
            "0.5 وضع البناء: [1] تعبئة الخانات يدوياً | [2] التحليل الحتمي من وصف نصي"
        } else {
            "0.5 Build mode: [1] Manual slot editor | [2] Deterministic text prompt parser"
        },
        "1",
    )?;
    if matches!(
        wizard_mode.trim().to_ascii_lowercase().as_str(),
        "2" | "prompt" | "نص" | "وصف"
    ) {
        let prompt_line = prompt_with_default(
            if active_lang == Lang::Ar {
                "   أدخل الوصف النصي للمشروع (عربي أو إنجليزي)"
            } else {
                "   Enter project description prompt (Arabic or English)"
            },
            if active_lang == Lang::Ar {
                "أريد نظام إدارة متجر فيه كيان منتج يشمل الاسم والسعر والكمية والحالة"
            } else {
                "Create inventory CLI with entity Product having name, price, quantity, and status"
            },
        )?;
        let mut parsed = parse_prompt_to_blueprint(&prompt_line)?;
        if lang_explicit {
            parsed.project.language = active_lang;
        }
        let ui_lang = parsed.project.language;
        validate_blueprint_with_lang(&parsed, ui_lang)?;
        save_blueprint_to_file(&parsed, &out_path)?;
        if ui_lang == Lang::Ar {
            println!(
                "تم توليد المخطط '{}' من الوصف وحفظه في '{}' (الكيانات={}، العمليات={}).",
                parsed.project.name,
                out_path.display(),
                parsed.entities.len(),
                parsed.operations.len()
            );
        } else {
            println!(
                "Parsed blueprint '{}' and saved to '{}' (entities={}, operations={}).",
                parsed.project.name,
                out_path.display(),
                parsed.entities.len(),
                parsed.operations.len()
            );
        }
        if let Some(target_dir) = gen_dir {
            let summary = generate_project_with_lang(&parsed, &target_dir, ui_lang)?;
            if ui_lang == Lang::Ar {
                println!(
                    "تم توليد المشروع في '{}' ({} ملفات).",
                    summary.output_dir.display(),
                    summary.files_written.len()
                );
            } else {
                println!(
                    "Generated project into '{}' ({} files).",
                    summary.output_dir.display(),
                    summary.files_written.len()
                );
            }
        }
        return Ok(());
    }

    let mut spec = BlueprintSpec::template_for_lang(active_lang);
    spec.entities.clear();
    spec.operations.clear();

    spec.project.name = prompt_with_default(
        if active_lang == Lang::Ar {
            "1. اسم الحزمة/المشروع (snake_case)"
        } else {
            "1. Crate name (snake_case)"
        },
        "offline_studio_app",
    )?;

    let arch_raw = prompt_with_default(
        if active_lang == Lang::Ar {
            "2. نمط المشروع (cli_tool | web_service | simulation_core)"
        } else {
            "2. Archetype (cli_tool | web_service | simulation_core)"
        },
        "cli_tool",
    )?;
    spec.project.archetype = match arch_raw.as_str() {
        "cli_tool" => Archetype::CliTool,
        "web_service" => Archetype::WebService,
        "simulation_core" => Archetype::SimulationCore,
        other => {
            let msg = if active_lang == Lang::Ar {
                format!("نمط المشروع '{other}' غير صالح")
            } else {
                format!("invalid archetype '{other}'")
            };
            return Err(StudioError::CliUsage(msg));
        }
    };

    let style_raw = prompt_with_default(
        if active_lang == Lang::Ar {
            "3. الأسلوب المعماري (modular | monolithic_clean)"
        } else {
            "3. Architecture style (modular | monolithic_clean)"
        },
        "modular",
    )?;
    spec.project.architecture_style = match style_raw.as_str() {
        "modular" => ArchitectureStyle::Modular,
        "monolithic_clean" => ArchitectureStyle::MonolithicClean,
        other => {
            let msg = if active_lang == Lang::Ar {
                format!("الأسلوب المعماري '{other}' غير صالح")
            } else {
                format!("invalid architecture_style '{other}'")
            };
            return Err(StudioError::CliUsage(msg));
        }
    };

    spec.project.offline_only = prompt_bool(
        if active_lang == Lang::Ar {
            "4. تفعيل وضع الأوفلاين الصارم offline_only=true؟"
        } else {
            "4. Enforce offline_only=true?"
        },
        true,
        active_lang,
    )?;
    spec.red_line_rules.forbid_unsafe = prompt_bool(
        if active_lang == Lang::Ar {
            "5. منع unsafe_code نهائياً؟"
        } else {
            "5. Forbid unsafe_code?"
        },
        true,
        active_lang,
    )?;
    spec.red_line_rules.forbid_unwrap_in_app_logic = prompt_bool(
        if active_lang == Lang::Ar {
            "6. منع unwrap() و expect() في منطق التطبيق؟"
        } else {
            "6. Forbid unwrap/expect in app logic?"
        },
        true,
        active_lang,
    )?;

    let entity_count_raw = prompt_with_default(
        if active_lang == Lang::Ar {
            "7. عدد الكيانات (struct) المطلوب تعريفها"
        } else {
            "7. Number of struct entities to define"
        },
        "1",
    )?;
    let entity_count: usize = entity_count_raw.parse().map_err(|_| {
        StudioError::CliUsage(if active_lang == Lang::Ar {
            "عدد الكيانات غير صالح".to_string()
        } else {
            "invalid entity count".to_string()
        })
    })?;

    for idx in 0..entity_count {
        let ename = prompt_with_default(
            &if active_lang == Lang::Ar {
                format!("   اسم الكيان رقم {} (PascalCase)", idx + 1)
            } else {
                format!("   Entity #{} name (PascalCase)", idx + 1)
            },
            "RecordItem",
        )?;
        let fname = prompt_with_default(
            if active_lang == Lang::Ar {
                "     اسم الحقل الأساسي (snake_case)"
            } else {
                "     Primary field name (snake_case)"
            },
            "label",
        )?;
        let ftype_raw = prompt_with_default(
            if active_lang == Lang::Ar {
                "     نوع الحقل (String | u64 | i64 | f64 | bool | Option<String> | Vec<String>)"
            } else {
                "     Field type (String | u64 | i64 | f64 | bool | Option<String> | Vec<String>)"
            },
            "String",
        )?;
        let field_type = FieldType::parse(&ftype_raw).map_err(StudioError::CliUsage)?;
        spec.entities.push(EntitySpec {
            name: ename,
            kind: EntityKind::Struct,
            description: if active_lang == Lang::Ar {
                "تم إنشاؤه عبر المعالج التفاعلي الأوفلاين".to_string()
            } else {
                "Created via offline wizard".to_string()
            },
            fields: vec![FieldSpec {
                name: fname,
                field_type,
                required: true,
                constraints: FieldConstraints {
                    non_empty: true,
                    ..FieldConstraints::default()
                },
            }],
            variants: Vec::new(),
        });
    }

    if prompt_bool(
        if active_lang == Lang::Ar {
            "8. هل تريد إضافة عملية (Operation)؟"
        } else {
            "8. Add an operation?"
        },
        true,
        active_lang,
    )? {
        let op_name = prompt_with_default(
            if active_lang == Lang::Ar {
                "   اسم العملية (snake_case)"
            } else {
                "   Operation name (snake_case)"
            },
            "process_item",
        )?;
        let input_ent = spec.entities.first().map(|e| e.name.clone());
        spec.operations.push(OperationSpec {
            name: op_name,
            description: if active_lang == Lang::Ar {
                "عملية حتمية تعمل أوفلاين".to_string()
            } else {
                "Deterministic offline operation".to_string()
            },
            input_entity: input_ent,
            params: Vec::new(),
            output_type: "String".to_string(),
            error_variant: "Processing".to_string(),
            preconditions: vec!["input entity passes validation".to_string()],
            postconditions: vec!["returns deterministic summary".to_string()],
        });
    }

    if prompt_bool(
        if active_lang == Lang::Ar {
            "9. هل تريد توليد تخطيط واجهة HTML/CSS/JS حتمي؟"
        } else {
            "9. Generate deterministic HTML/CSS/JS UI layout?"
        },
        true,
        active_lang,
    )? {
        let theme_mode = prompt_with_default(
            if active_lang == Lang::Ar {
                "   نمط المظهر (dark | light | high_contrast)"
            } else {
                "   Theme mode (dark | light | high_contrast)"
            },
            "dark",
        )?;
        let layout_preset = prompt_with_default(
            if active_lang == Lang::Ar {
                "   قالب التخطيط (form_table | sidebar_dashboard | split_workspace | card_grid)"
            } else {
                "   Layout preset (form_table | sidebar_dashboard | split_workspace | card_grid)"
            },
            "sidebar_dashboard",
        )?;
        let primary = prompt_with_default(
            if active_lang == Lang::Ar {
                "   اللون الأساسي (#RRGGBB)"
            } else {
                "   Primary color (#RRGGBB)"
            },
            "#1D4ED8",
        )?;
        let bg = prompt_with_default(
            if active_lang == Lang::Ar {
                "   لون الخلفية (#RRGGBB)"
            } else {
                "   Background color (#RRGGBB)"
            },
            "#0F172A",
        )?;
        spec.ui_layout_spec = Some(UiLayoutSpec {
            enabled: true,
            title: spec.project.name.clone(),
            theme_mode,
            direction: if active_lang == Lang::Ar { "rtl" } else { "auto" }.to_string(),
            layout_preset,
            font_scale: "medium".to_string(),
            density: "comfortable".to_string(),
            motion_style: "calm".to_string(),
            confirm_destructive: true,
            color_theme: "ocean_slate".to_string(),
            palette: ColorPalette {
                primary,
                secondary: "#0F766E".to_string(),
                background: bg,
                surface: "#1E293B".to_string(),
                text: "#F8FAFC".to_string(),
                border: "#334155".to_string(),
            },
            canvas_width: 1280,
            canvas_height: 800,
            regions: vec![LayoutRegion {
                id: "main_panel".to_string(),
                role: "main".to_string(),
                x: 0,
                y: 0,
                width: 1280,
                height: 800,
            }],
        });
    } else {
        spec.ui_layout_spec = None;
    }

    let repair_report = normalize_and_repair_blueprint(&mut spec, active_lang);
    for notice in &repair_report.notices {
        eprintln!("  [{}] {}: {}", notice.code, notice.field, notice.message);
    }
    validate_blueprint_with_lang(&spec, active_lang)?;
    save_blueprint_to_file(&spec, &out_path)?;
    if active_lang == Lang::Ar {
        println!("تم حفظ المخطط المعتمد في '{}'.", out_path.display());
    } else {
        println!("Saved validated blueprint to '{}'.", out_path.display());
    }

    if let Some(target_dir) = gen_dir {
        let summary = generate_project_with_lang(&spec, &target_dir, active_lang)?;
        if active_lang == Lang::Ar {
            println!(
                "تم توليد المشروع في '{}' ({} ملفات).",
                summary.output_dir.display(),
                summary.files_written.len()
            );
        } else {
            println!(
                "Generated project into '{}' ({} files).",
                summary.output_dir.display(),
                summary.files_written.len()
            );
        }
    }

    Ok(())
}

fn prompt_with_default(label: &str, default: &str) -> Result<String, StudioError> {
    print!("{label} [{default}]: ");
    io::stdout().flush().map_err(|source| StudioError::Io {
        path: PathBuf::from("<stdout>"),
        source,
    })?;
    let mut line = String::new();
    io::stdin()
        .read_line(&mut line)
        .map_err(|source| StudioError::Io {
            path: PathBuf::from("<stdin>"),
            source,
        })?;
    let trimmed = line.trim();
    if trimmed.is_empty() {
        Ok(default.to_string())
    } else {
        Ok(trimmed.to_string())
    }
}

fn prompt_bool(label: &str, default: bool, lang: Lang) -> Result<bool, StudioError> {
    let def_str = if default { "y" } else { "n" };
    let ans = prompt_with_default(label, def_str)?.to_ascii_lowercase();
    match ans.as_str() {
        "y" | "yes" | "true" | "1" | "نعم" => Ok(true),
        "n" | "no" | "false" | "0" | "لا" => Ok(false),
        _ => {
            let msg = if lang == Lang::Ar {
                format!("القيمة المتوقعة (y/n أو نعم/لا)، وتم استلام '{ans}'")
            } else {
                format!("expected boolean (y/n), got '{ans}'")
            };
            Err(StudioError::CliUsage(msg))
        }
    }
}

fn required_flag(args: &[String], flag: &str, lang: Lang) -> Result<String, StudioError> {
    optional_flag(args, flag).ok_or_else(|| {
        let msg = if lang == Lang::Ar {
            format!("الوسيط المطلوب '{flag}' مفقود")
        } else {
            format!("missing required flag '{flag}'")
        };
        StudioError::CliUsage(msg)
    })
}

fn optional_flag(args: &[String], flag: &str) -> Option<String> {
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if arg == flag {
            return iter.next().cloned();
        }
    }
    None
}

fn multi_flag(args: &[String], flag: &str, lang: Lang) -> Result<Vec<String>, StudioError> {
    let mut values = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == flag {
            let val = args.get(i + 1).ok_or_else(|| {
                let msg = if lang == Lang::Ar {
                    format!("الوسيط '{flag}' يتطلب قيمة")
                } else {
                    format!("flag '{flag}' requires a value")
                };
                StudioError::CliUsage(msg)
            })?;
            values.push(val.clone());
            i += 2;
        } else {
            i += 1;
        }
    }
    Ok(values)
}

fn default_base_dir(spec_path: &Path) -> PathBuf {
    spec_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| PathBuf::from("."))
}

fn read_bounded_string(path: &Path, max_bytes: u64) -> Result<String, StudioError> {
    let meta = std::fs::metadata(path).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    if meta.len() > max_bytes {
        return Err(StudioError::PathSafety(format!(
            "file '{}' ({} bytes) exceeds max_input_bytes ({} bytes)",
            path.display(),
            meta.len(),
            max_bytes
        )));
    }
    std::fs::read_to_string(path).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })
}

fn read_bounded_bytes(path: &Path, max_bytes: u64) -> Result<Vec<u8>, StudioError> {
    let meta = std::fs::metadata(path).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    if meta.len() > max_bytes {
        return Err(StudioError::PathSafety(format!(
            "file '{}' ({} bytes) exceeds max_input_bytes ({} bytes)",
            path.display(),
            meta.len(),
            max_bytes
        )));
    }
    std::fs::read(path).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })
}
