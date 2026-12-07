#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used)]

use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

use deterministic_rust_studio::error::StudioError;
use deterministic_rust_studio::generator::{generate_project, generate_project_with_lang};
use deterministic_rust_studio::i18n::Lang;
use deterministic_rust_studio::normalizer::normalize_and_repair_blueprint;
use deterministic_rust_studio::prompt_parser::parse_prompt_to_blueprint;
use deterministic_rust_studio::schema::{
    load_blueprint_from_file, save_blueprint_to_file, Archetype, ArchitectureStyle, BlueprintSpec,
    DeletePolicy, EntityKind, EntitySpec, FieldConstraints, FieldSpec, FieldType, LayoutRegion,
    RelationEffectKind, RelationSpec,
};
use deterministic_rust_studio::seed_parser::{
    extract_entities_from_rust_str, extract_entities_from_schema_str,
    extract_layout_from_image_bytes, hydrate_blueprint_with_seeds,
};
use deterministic_rust_studio::validator::{validate_blueprint, validate_blueprint_with_lang};

static COUNTER: AtomicUsize = AtomicUsize::new(0);

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Result<Self, Box<dyn Error>> {
        let id = COUNTER.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "drs_test_{label}_{}_{}",
            std::process::id(),
            id
        ));
        if dir.exists() {
            fs::remove_dir_all(&dir)?;
        }
        fs::create_dir_all(&dir)?;
        Ok(Self { path: dir })
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[test]
fn valid_template_blueprint_generates_and_compiles_offline() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("valid_gen")?;
    let mut spec = BlueprintSpec::template();
    spec.project.name = "offline_sample_app".to_string();

    let report = validate_blueprint(&spec)?;
    assert!(report.warnings().is_empty());

    let summary = generate_project(&spec, temp.path())?;
    assert!(temp.path().join("Cargo.toml").is_file());
    assert!(temp.path().join("src/lib.rs").is_file());
    assert!(temp.path().join("src/main.rs").is_file());
    assert!(temp.path().join("src/error.rs").is_file());
    assert!(temp.path().join("src/config.rs").is_file());
    assert!(temp.path().join("src/models.rs").is_file());
    assert!(temp.path().join("src/operations.rs").is_file());
    assert!(temp.path().join("ui/layout.css").is_file());
    assert!(temp.path().join("ui/index.html").is_file());
    assert!(temp.path().join("ui/app.js").is_file());
    assert_eq!(summary.files_written.len(), 10);

    let output = Command::new("cargo")
        .arg("check")
        .arg("--offline")
        .arg("--manifest-path")
        .arg(temp.path().join("Cargo.toml"))
        .output()?;
    assert!(
        output.status.success(),
        "generated project failed cargo check:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );

    Ok(())
}

#[test]
fn monolithic_clean_style_omits_lib_and_compiles() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("mono_gen")?;
    let mut spec = BlueprintSpec::template();
    spec.project.name = "mono_offline_app".to_string();
    spec.project.architecture_style = ArchitectureStyle::MonolithicClean;

    let summary = generate_project(&spec, temp.path())?;
    assert!(!temp.path().join("src/lib.rs").exists());
    assert!(temp.path().join("src/main.rs").is_file());
    assert!(temp.path().join("ui/app.js").is_file());
    assert_eq!(summary.files_written.len(), 9);

    let output = Command::new("cargo")
        .arg("check")
        .arg("--offline")
        .arg("--manifest-path")
        .arg(temp.path().join("Cargo.toml"))
        .output()?;
    assert!(
        output.status.success(),
        "monolithic generated project failed cargo check:\n{}",
        String::from_utf8_lossy(&output.stderr)
    );

    Ok(())
}

#[test]
fn validator_rejects_conflicts_and_invalid_bounds() {
    let mut spec = BlueprintSpec::template();
    spec.red_line_rules.allowed_dependencies = vec!["reqwest".to_string()];
    spec.red_line_rules.forbidden_dependencies = vec!["reqwest".to_string()];
    let err = validate_blueprint(&spec);
    assert!(matches!(err, Err(StudioError::ValidationFailed(_))));

    let mut bad_name = BlueprintSpec::template();
    bad_name.project.name = "unsafe".to_string();
    assert!(matches!(
        validate_blueprint(&bad_name),
        Err(StudioError::ValidationFailed(_))
    ));

    let mut bad_bounds = BlueprintSpec::template();
    bad_bounds.entities.push(EntitySpec {
        name: "BoundCheck".to_string(),
        kind: EntityKind::Struct,
        description: String::new(),
        fields: vec![FieldSpec {
            name: "score".to_string(),
            field_type: FieldType::I64,
            required: true,
            constraints: FieldConstraints {
                range_min: Some(100.0),
                range_max: Some(10.0),
                ..FieldConstraints::default()
            },
        }],
        variants: Vec::new(),
    });
    assert!(matches!(
        validate_blueprint(&bad_bounds),
        Err(StudioError::ValidationFailed(_))
    ));

    let mut bad_ui = BlueprintSpec::template();
    if let Some(ref mut ui) = bad_ui.ui_layout_spec {
        ui.regions.push(LayoutRegion {
            id: "overflow".to_string(),
            role: "panel".to_string(),
            x: 1000,
            y: 100,
            width: 500,
            height: 200,
        });
    }
    assert!(matches!(
        validate_blueprint(&bad_ui),
        Err(StudioError::ValidationFailed(_))
    ));

    let mut secret_spec = BlueprintSpec::template();
    secret_spec.entities[0].description = "token sk_live_123456789".to_string();
    assert!(matches!(
        validate_blueprint(&secret_spec),
        Err(StudioError::ValidationFailed(_))
    ));
}

#[test]
fn arabic_localization_and_rtl_ui_generation() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("arabic_rtl")?;
    let mut bad_spec = BlueprintSpec::template_for_lang(Lang::Ar);
    bad_spec.project.name = "unsafe".to_string();

    let Err(err) = validate_blueprint_with_lang(&bad_spec, Lang::Ar) else {
        return Err("expected Arabic validation error".into());
    };
    let ar_msg = err.localized(Lang::Ar);
    assert!(ar_msg.contains("خطأ") && ar_msg.contains("E001"));

    let valid_ar = BlueprintSpec::template_for_lang(Lang::Ar);
    generate_project_with_lang(&valid_ar, temp.path(), Lang::Ar)?;
    let html = fs::read_to_string(temp.path().join("ui/index.html"))?;
    let css = fs::read_to_string(temp.path().join("ui/layout.css"))?;
    assert!(html.contains("<html lang=\"ar\" dir=\"rtl\""));
    assert!(css.contains("direction: rtl;"));
    assert!(css.contains("text-align: right;"));

    Ok(())
}

#[test]
fn regeneration_preserves_user_code_blocks_and_updates_generated() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("regen_preserve")?;
    let mut spec = BlueprintSpec::template();

    generate_project(&spec, temp.path())?;

    let ops_path = temp.path().join("src/operations.rs");
    let original_ops = fs::read_to_string(&ops_path)?;
    let custom_ops = original_ops.replace(
        "    Ok(String::new())",
        "    let custom = format!(\"verified:{}\", input.entry_id);\n    Ok(custom)",
    );
    fs::write(&ops_path, custom_ops)?;

    spec.entities[0].fields.push(FieldSpec {
        name: "notes".to_string(),
        field_type: FieldType::Option(Box::new(FieldType::String)),
        required: false,
        constraints: FieldConstraints::default(),
    });

    let summary = generate_project(&spec, temp.path())?;
    assert!(summary.preserved_blocks >= 1);

    let updated_models = fs::read_to_string(temp.path().join("src/models.rs"))?;
    assert!(updated_models.contains("pub notes: Option<String>,"));

    let updated_ops = fs::read_to_string(&ops_path)?;
    assert!(updated_ops.contains("let custom = format!(\"verified:{}\", input.entry_id);"));

    Ok(())
}

#[test]
fn seed_extraction_rust_schema_and_ppm_image_are_deterministic_with_utf8(
) -> Result<(), Box<dyn Error>> {
    let rust_src = r#"
        // تعليق عربي مع نص محاكاة struct Fake { a: u64 }
        // اختبار كلمة my_struct لا يجب مطابقتها ككيان
        #[derive(Debug)]
        pub struct DeviceSensor {
            pub sensor_id: String,
            pub reading_mv: i64,
            pub labels: Vec<String>,
        }

        pub enum SensorMode {
            Active,
            Standby,
        }
    "#;
    let rust_entities = extract_entities_from_rust_str(rust_src, 100)?;
    assert_eq!(rust_entities.len(), 2);
    assert_eq!(rust_entities[0].name, "DeviceSensor");
    assert_eq!(rust_entities[0].fields.len(), 3);
    assert_eq!(rust_entities[1].name, "SensorMode");
    assert_eq!(rust_entities[1].variants, vec!["Active", "Standby"]);

    let kv_schema = "
        # مخطط عربي تجريبي
        [AuditTicket]
        ticket_id: String
        priority: u64
    ";
    let schema_entities = extract_entities_from_schema_str(kv_schema, 100)?;
    assert_eq!(schema_entities.len(), 1);
    assert_eq!(schema_entities[0].name, "AuditTicket");
    assert_eq!(schema_entities[0].fields.len(), 2);

    let mut ppm = b"P6\n640 480\n255\n".to_vec();
    ppm.extend_from_slice(&[10, 15, 25]);
    ppm.extend_from_slice(&[245, 248, 252]);
    ppm.extend_from_slice(&[20, 100, 240]);
    let ui = extract_layout_from_image_bytes(&ppm, "واجهة مستخرجة من PPM", 100)?;
    assert_eq!(ui.canvas_width, 640);
    assert_eq!(ui.canvas_height, 480);
    assert_eq!(ui.palette.background, "#0A0F19");
    assert_eq!(ui.palette.text, "#F5F8FC");
    assert_eq!(ui.palette.primary, "#1464F0");
    assert_eq!(ui.regions.len(), 4);

    Ok(())
}

#[test]
fn seed_hydration_blocks_path_traversal_and_oversized_files() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("seed_safety")?;
    let seed_file = temp.path().join("seed.rs");
    fs::write(&seed_file, "pub struct SeedEntity { pub id: u64 }")?;

    let mut spec = BlueprintSpec::template();
    spec.seed_sources.rust_files = vec!["seed.rs".to_string()];
    let report = hydrate_blueprint_with_seeds(&mut spec, temp.path())?;
    assert_eq!(report.entities_added, 1);

    let mut bad_path_spec = BlueprintSpec::template();
    bad_path_spec.seed_sources.rust_files = vec!["../outside.rs".to_string()];
    assert!(matches!(
        validate_blueprint_with_lang(&bad_path_spec, Lang::Ar),
        Err(StudioError::ValidationFailed(_))
    ));
    assert!(matches!(
        hydrate_blueprint_with_seeds(&mut bad_path_spec, temp.path()),
        Err(StudioError::PathSafety(_))
    ));

    let mut tiny_limit_spec = BlueprintSpec::template();
    tiny_limit_spec.red_line_rules.max_input_bytes = 8;
    tiny_limit_spec.seed_sources.rust_files = vec!["seed.rs".to_string()];
    assert!(matches!(
        hydrate_blueprint_with_seeds(&mut tiny_limit_spec, temp.path()),
        Err(StudioError::PathSafety(_))
    ));

    Ok(())
}

#[test]
fn blueprint_json_toml_roundtrip_and_deterministic_output() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("determinism")?;
    let spec = BlueprintSpec::template();

    let json_path = temp.path().join("spec.json");
    let toml_path = temp.path().join("spec.toml");
    save_blueprint_to_file(&spec, &json_path)?;
    save_blueprint_to_file(&spec, &toml_path)?;

    let loaded_json = load_blueprint_from_file(&json_path)?;
    let loaded_toml = load_blueprint_from_file(&toml_path)?;
    assert_eq!(loaded_json, loaded_toml);

    let out_a = temp.path().join("out_a");
    let out_b = temp.path().join("out_b");
    generate_project(&loaded_json, &out_a)?;
    generate_project(&loaded_toml, &out_b)?;

    let files = [
        "Cargo.toml",
        "src/lib.rs",
        "src/main.rs",
        "src/error.rs",
        "src/config.rs",
        "src/models.rs",
        "src/operations.rs",
        "ui/layout.css",
        "ui/index.html",
        "ui/app.js",
    ];
    for rel in files {
        let a = fs::read_to_string(out_a.join(rel))?;
        let b = fs::read_to_string(out_b.join(rel))?;
        assert_eq!(a, b, "non-deterministic output detected in {rel}");
    }

    Ok(())
}

#[test]
fn prompt_parser_arabic_store_spec_validates_and_compiles_offline() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("arabic_prompt_store")?;
    let prompt = "أريد نظام إدارة متجر فيه كيان منتج يشمل الاسم والسعر والكمية والحالة، وكيان عميل يشمل الاسم والهاتف، مع عمليات إضافة منتج وحذف منتج والبحث عن عميل";

    let spec = parse_prompt_to_blueprint(prompt)?;
    assert_eq!(spec.project.language, Lang::Ar);
    assert!(spec.project.offline_only);
    assert!(spec.red_line_rules.forbid_unsafe);
    assert!(spec.red_line_rules.forbid_unwrap_in_app_logic);

    let product = spec
        .entities
        .iter()
        .find(|e| e.name == "Product")
        .ok_or("missing extracted entity 'Product'")?;
    let product_fields: Vec<(&str, FieldType)> = product
        .fields
        .iter()
        .map(|f| (f.name.as_str(), f.field_type.clone()))
        .collect();
    assert_eq!(
        product_fields,
        vec![
            ("name", FieldType::String),
            ("price", FieldType::F64),
            ("quantity", FieldType::U64),
            ("is_active", FieldType::Bool),
        ]
    );

    let customer = spec
        .entities
        .iter()
        .find(|e| e.name == "Customer")
        .ok_or("missing extracted entity 'Customer'")?;
    let customer_fields: Vec<(&str, FieldType)> = customer
        .fields
        .iter()
        .map(|f| (f.name.as_str(), f.field_type.clone()))
        .collect();
    assert_eq!(
        customer_fields,
        vec![("name", FieldType::String), ("phone", FieldType::String)]
    );

    let op_names: Vec<&str> = spec.operations.iter().map(|o| o.name.as_str()).collect();
    assert_eq!(
        op_names,
        vec!["create_product", "delete_product", "find_customer"]
    );

    let report = validate_blueprint(&spec)?;
    assert!(report.warnings().is_empty());

    generate_project(&spec, temp.path())?;
    let manifest = temp.path().join("Cargo.toml");
    assert!(manifest.is_file());

    let check_out = Command::new("cargo")
        .arg("check")
        .arg("--offline")
        .arg("--manifest-path")
        .arg(&manifest)
        .output()?;
    assert!(
        check_out.status.success(),
        "prompt-generated project failed cargo check:\n{}",
        String::from_utf8_lossy(&check_out.stderr)
    );

    let test_out = Command::new("cargo")
        .arg("test")
        .arg("--offline")
        .arg("--manifest-path")
        .arg(&manifest)
        .output()?;
    assert!(
        test_out.status.success(),
        "prompt-generated project failed cargo test:\n{}",
        String::from_utf8_lossy(&test_out.stderr)
    );

    Ok(())
}

#[test]
fn prompt_parser_determinism_english_simulation_ui_and_transliteration(
) -> Result<(), Box<dyn Error>> {
    let ar_prompt = "أريد نظام إدارة متجر فيه كيان منتج يشمل الاسم والسعر والكمية والحالة";
    let first = parse_prompt_to_blueprint(ar_prompt)?;
    let second = parse_prompt_to_blueprint(ar_prompt)?;
    assert_eq!(first, second);

    let sim_prompt = "نظام محاكاة فيزياء مع واجهة لوحة تحكم فيه كيان جسيم يشمل الاسم والوزن والسرعة";
    let sim_spec = parse_prompt_to_blueprint(sim_prompt)?;
    assert_eq!(sim_spec.project.archetype, Archetype::SimulationCore);
    assert!(sim_spec.ui_layout_spec.as_ref().is_some_and(|u| u.enabled));

    let en_prompt = "Build offline task manager with entity Task having title, optional notes, tags list, and completed status, plus create Task and validate Task";
    let en_spec = parse_prompt_to_blueprint(en_prompt)?;
    assert_eq!(en_spec.project.language, Lang::En);
    let task = en_spec
        .entities
        .iter()
        .find(|e| e.name == "Task")
        .ok_or("missing Task entity")?;
    assert!(task.fields.iter().any(|f| matches!(f.field_type, FieldType::Option(_))));
    assert!(task.fields.iter().any(|f| matches!(f.field_type, FieldType::Vec(_))));
    assert!(task.fields.iter().any(|f| f.field_type == FieldType::Bool));
    validate_blueprint(&en_spec)?;

    let translit_spec = parse_prompt_to_blueprint("كيان زمرد يشمل بريق وصلابة")?;
    assert!(!translit_spec.entities.is_empty());
    validate_blueprint(&translit_spec)?;

    let fallback_spec = parse_prompt_to_blueprint("برنامج بسيط")?;
    assert!(!fallback_spec.entities.is_empty());
    assert!(!fallback_spec.operations.is_empty());
    assert!(fallback_spec
        .ui_layout_spec
        .as_ref()
        .is_some_and(|u| !u.enabled));
    validate_blueprint(&fallback_spec)?;

    Ok(())
}

#[test]
fn ui_generation_emits_offline_html_css_js_with_rtl_palette_forms_and_ops(
) -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("rich_ui_gen")?;
    let mut spec = BlueprintSpec::template_for_lang(Lang::Ar);
    if let Some(ref mut ui) = spec.ui_layout_spec {
        ui.enabled = true;
        ui.theme_mode = "high_contrast".to_string();
        ui.direction = "rtl".to_string();
        ui.layout_preset = "form_table".to_string();
        ui.palette.border = "#FFFFFF".to_string();
    }

    let summary = generate_project_with_lang(&spec, temp.path(), Lang::Ar)?;
    assert!(summary.files_written.iter().any(|p| p.ends_with("ui/app.js")));

    let html = fs::read_to_string(temp.path().join("ui/index.html"))?;
    let css = fs::read_to_string(temp.path().join("ui/layout.css"))?;
    let js = fs::read_to_string(temp.path().join("ui/app.js"))?;

    assert!(html.contains("<html lang=\"ar\" dir=\"rtl\" data-theme=\"high_contrast\" data-preset=\"form_table\">"));
    assert!(html.contains("id=\"theme-toggle-btn\""));
    assert!(html.contains("id=\"kpi-strip\""));
    assert!(html.contains("id=\"export-json-btn\""));
    assert!(html.contains("id=\"export-json-box\""));
    assert!(html.contains("id=\"copy-export-btn\""));
    assert!(html.contains("id=\"import-json-btn\""));
    assert!(html.contains("id=\"reset-demo-btn\""));
    assert!(html.contains("id=\"app-toast-undo\""));
    assert!(html.contains("data-nav-target=\"entity:EntryStatus\""));
    assert!(html.contains("data-panel=\"entity:EntryStatus\""));
    assert!(html.contains("data-panel=\"overview\""));
    assert!(html.contains("data-panel=\"operations\""));
    assert!(html.contains("data-cancel-edit="));
    assert!(html.contains("class=\"search-input\""));
    assert!(html.contains("class=\"sort-col-btn\""));
    assert!(html.contains("data-sort-field=\"entry_id\""));
    assert!(html.contains("name=\"entry_id\""));
    assert!(html.contains("minlength=\"3\""));
    assert!(html.contains("maxlength=\"64\""));
    assert!(html.contains("data-op=\"record_entry\""));
    assert!(!html.contains("http://") && !html.contains("https://"));
    assert!(
        !html.contains("(String)")
            && !html.contains("(Vec<")
            && !html.contains("تعداد Enum")
            && !html.contains("العمليات الحتمية")
            && !html.contains("لا توجد عناصر مطابقة")
            && !html.contains("ملخص الأقسام والإحصائيات")
            && !html.contains("preset:")
    );

    assert!(css.contains("--color-border: #FFFFFF;"));
    assert!(css.contains("[dir=\"rtl\"]"));
    assert!(css.contains(".preset-form_table"));
    assert!(css.contains(".sort-col-btn"));
    assert!(css.contains("@media (prefers-reduced-motion: reduce)"));

    assert!(js.contains("const ENTITIES = {"));
    assert!(js.contains("const ENUM_SEEDS = {"));
    assert!(js.contains("buildSeedRecords"));
    assert!(js.contains("sortRows"));
    assert!(js.contains("applyOrderInventorySideEffects"));
    assert!(js.contains("deleteRecordWithUndo"));
    assert!(js.contains("record_entry"));
    assert!(!js.contains("innerHTML"));
    assert!(!js.contains("fetch(") && !js.contains("XMLHttpRequest"));

    Ok(())
}

#[test]
fn prompt_parser_extracts_arabic_ui_preset_theme_rtl_and_generates_ui(
) -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("prompt_ui_auto")?;
    let prompt = "أريد واجهة رسومية داكنة بنظام جدول فيها كيان منتج يشمل الاسم والسعر والكمية، وعمليات إضافة منتج وحذف منتج";
    let spec = parse_prompt_to_blueprint(prompt)?;

    let ui = spec
        .ui_layout_spec
        .as_ref()
        .ok_or("expected ui_layout_spec to be initialized")?;
    assert!(ui.enabled);
    assert_eq!(ui.theme_mode, "dark");
    assert_eq!(ui.layout_preset, "form_table");
    assert_eq!(ui.direction, "rtl");

    let product = spec
        .entities
        .iter()
        .find(|e| e.name == "Product")
        .ok_or("expected Product entity from Arabic UI prompt")?;
    assert!(product.fields.iter().any(|f| f.name == "price"));

    generate_project(&spec, temp.path())?;
    let html = fs::read_to_string(temp.path().join("ui/index.html"))?;
    assert!(html.contains("dir=\"rtl\""));
    assert!(html.contains("data-preset=\"form_table\""));
    assert!(html.contains("data-op=\"create_product\""));
    assert!(html.contains("data-op=\"delete_product\""));

    Ok(())
}

#[test]
fn regeneration_preserves_user_ui_blocks_across_html_css_and_js() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("regen_ui_preserve")?;
    let mut spec = BlueprintSpec::template();

    generate_project(&spec, temp.path())?;

    let html_path = temp.path().join("ui/index.html");
    let css_path = temp.path().join("ui/layout.css");
    let js_path = temp.path().join("ui/app.js");

    let orig_html = fs::read_to_string(&html_path)?;
    fs::write(
        &html_path,
        orig_html.replace(
            "<!-- Add offline custom HTML markup here. -->",
            "<div id=\"custom-offline-banner\">Custom UI Banner</div>",
        ),
    )?;

    let orig_css = fs::read_to_string(&css_path)?;
    fs::write(
        &css_path,
        orig_css.replace(
            "/* Add deterministic custom CSS overrides here. */",
            "#custom-offline-banner { border: 2px dashed var(--color-primary); }",
        ),
    )?;

    let orig_js = fs::read_to_string(&js_path)?;
    fs::write(
        &js_path,
        orig_js.replace(
            "// Add custom offline UI handlers here.",
            "var _customOfflineHook = 'preserved_ui_hook';",
        ),
    )?;

    spec.operations.push(deterministic_rust_studio::schema::OperationSpec {
        name: "verify_entry".to_string(),
        description: "Verify entry integrity".to_string(),
        input_entity: Some("LedgerEntry".to_string()),
        params: Vec::new(),
        output_type: "bool".to_string(),
        error_variant: "Validation".to_string(),
        preconditions: Vec::new(),
        postconditions: Vec::new(),
    });

    let summary = generate_project(&spec, temp.path())?;
    assert!(summary.preserved_blocks >= 3);

    let new_html = fs::read_to_string(&html_path)?;
    let new_css = fs::read_to_string(&css_path)?;
    let new_js = fs::read_to_string(&js_path)?;

    assert!(new_html.contains("<div id=\"custom-offline-banner\">Custom UI Banner</div>"));
    assert!(new_html.contains("data-op=\"verify_entry\""));
    assert!(new_css.contains("#custom-offline-banner { border: 2px dashed var(--color-primary); }"));
    assert!(new_js.contains("var _customOfflineHook = 'preserved_ui_hook';"));

    Ok(())
}

#[test]
fn normalizer_repairs_digits_duplicates_flattens_and_keeps_strict_errors(
) -> Result<(), Box<dyn Error>> {
    let mut spec = BlueprintSpec::template();
    spec.project.name = "99_app_متجر".to_string();
    spec.entities = vec![EntitySpec {
        name: "123_ItemBox".to_string(),
        kind: EntityKind::Struct,
        description: "Test entity".to_string(),
        fields: vec![
            FieldSpec {
                name: "1st_code".to_string(),
                field_type: FieldType::Option(Box::new(FieldType::Option(Box::new(
                    FieldType::String,
                )))),
                required: true,
                constraints: FieldConstraints::default(),
            },
            FieldSpec {
                name: "title".to_string(),
                field_type: FieldType::String,
                required: true,
                constraints: FieldConstraints::default(),
            },
            FieldSpec {
                name: "title".to_string(),
                field_type: FieldType::String,
                required: true,
                constraints: FieldConstraints::default(),
            },
        ],
        variants: Vec::new(),
    }];
    spec.operations.clear();

    let report = normalize_and_repair_blueprint(&mut spec, Lang::En);
    assert!(report.repaired_count >= 3);
    assert!(spec.project.name.starts_with("item_99"));
    assert_eq!(spec.entities[0].name, "Item123ItemBox");
    assert_eq!(spec.entities[0].fields[0].name, "field_1st_code");
    assert_eq!(
        spec.entities[0].fields[0].field_type,
        FieldType::Option(Box::new(FieldType::String))
    );
    assert_eq!(spec.entities[0].fields[2].name, "title_2");
    assert!(report
        .notices
        .iter()
        .any(|n| n.code == "R002" && n.semantic_impact));
    assert!(report.notices.iter().any(|n| n.code == "R006"));
    validate_blueprint(&spec)?;

    let mut unsafe_spec = BlueprintSpec::template();
    unsafe_spec.project.name = "unsafe".to_string();
    normalize_and_repair_blueprint(&mut unsafe_spec, Lang::En);
    match validate_blueprint(&unsafe_spec) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E001"));
        }
        other => return Err(format!("expected E001 for 'unsafe', got {other:?}").into()),
    }

    let mut net_spec = BlueprintSpec::template();
    net_spec.red_line_rules.allowed_dependencies = vec!["reqwest".to_string()];
    normalize_and_repair_blueprint(&mut net_spec, Lang::En);
    match validate_blueprint(&net_spec) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E005" || i.code == "E006"));
        }
        other => return Err(format!("expected E005/E006 for reqwest, got {other:?}").into()),
    }

    let mut bad_range = BlueprintSpec::template();
    bad_range.entities[0].fields[1].constraints.range_min = Some(500.0);
    bad_range.entities[0].fields[1].constraints.range_max = Some(10.0);
    normalize_and_repair_blueprint(&mut bad_range, Lang::En);
    match validate_blueprint(&bad_range) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E016"));
        }
        other => return Err(format!("expected E016 for inverted range, got {other:?}").into()),
    }

    Ok(())
}

#[test]
fn relations_emit_rust_helpers_and_interactive_ui_select_delete_guards(
) -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("relations_gen")?;
    let mut spec = BlueprintSpec::template();
    spec.entities = vec![
        EntitySpec {
            name: "Room".to_string(),
            kind: EntityKind::Struct,
            description: "Meeting room".to_string(),
            fields: vec![
                FieldSpec {
                    name: "room_name".to_string(),
                    field_type: FieldType::String,
                    required: true,
                    constraints: FieldConstraints {
                        non_empty: true,
                        ..FieldConstraints::default()
                    },
                },
                FieldSpec {
                    name: "available_seats".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints::default(),
                },
            ],
            variants: Vec::new(),
        },
        EntitySpec {
            name: "Booking".to_string(),
            kind: EntityKind::Struct,
            description: "Room booking".to_string(),
            fields: vec![
                FieldSpec {
                    name: "room_name".to_string(),
                    field_type: FieldType::String,
                    required: true,
                    constraints: FieldConstraints {
                        non_empty: true,
                        ..FieldConstraints::default()
                    },
                },
                FieldSpec {
                    name: "seats".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints {
                        range_min: Some(1.0),
                        range_max: Some(100.0),
                        ..FieldConstraints::default()
                    },
                },
            ],
            variants: Vec::new(),
        },
    ];
    spec.operations = vec![deterministic_rust_studio::schema::OperationSpec {
        name: "create_booking".to_string(),
        description: "Reserve seats".to_string(),
        input_entity: Some("Booking".to_string()),
        params: Vec::new(),
        output_type: "String".to_string(),
        error_variant: "BookingError".to_string(),
        preconditions: Vec::new(),
        postconditions: Vec::new(),
    }];
    spec.relations = vec![RelationSpec {
        name: "booking_room".to_string(),
        source_entity: "Booking".to_string(),
        source_field: "room_name".to_string(),
        target_entity: "Room".to_string(),
        target_field: "room_name".to_string(),
        on_delete: DeletePolicy::Restrict,
        effect: RelationEffectKind::DecrementTarget,
        source_delta_field: Some("seats".to_string()),
        target_value_field: Some("available_seats".to_string()),
    }];

    generate_project(&spec, temp.path())?;

    let models_rs = fs::read_to_string(temp.path().join("src/models.rs"))?;
    let operations_rs = fs::read_to_string(temp.path().join("src/operations.rs"))?;
    let main_rs = fs::read_to_string(temp.path().join("src/main.rs"))?;
    let html = fs::read_to_string(temp.path().join("ui/index.html"))?;
    let js = fs::read_to_string(temp.path().join("ui/app.js"))?;

    assert!(!models_rs.contains("#[allow(dead_code)]"));
    assert!(models_rs.contains("pub fn validate_rel_booking_room"));
    assert!(models_rs.contains("pub fn apply_rel_booking_room"));
    assert!(models_rs.contains("pub fn reverse_rel_booking_room"));
    assert!(models_rs.contains("pub fn check_delete_booking_room"));
    assert!(models_rs.contains("pub struct DomainStore"));
    assert!(models_rs.contains("pub fn apply_delete_room"));

    assert!(operations_rs.contains("pub fn create_booking_record"));
    assert!(operations_rs.contains("pub fn update_booking_record"));
    assert!(operations_rs.contains("pub fn delete_booking_record"));
    assert!(operations_rs.contains("pub fn create_booking_in_store"));

    assert!(main_rs.contains("--verify-relations"));
    assert!(!main_rs.contains("#[allow(dead_code)]"));

    assert!(html.contains("relation-select"));
    assert!(html.contains("data-relation-target=\"Room\""));

    assert!(js.contains("const RELATIONS = ["));
    assert!(js.contains("\"name\":\"booking_room\""));
    assert!(js.contains("applyRelationSideEffects"));
    assert!(js.contains("syncRelationSelects"));
    assert!(js.contains("applyOrderInventorySideEffects"));
    assert!(js.contains("parseVecItems"));

    let check_out = Command::new("cargo")
        .arg("check")
        .arg("--offline")
        .arg("--manifest-path")
        .arg(temp.path().join("Cargo.toml"))
        .output()?;
    assert!(
        check_out.status.success(),
        "relation-wired project failed cargo check:\n{}",
        String::from_utf8_lossy(&check_out.stderr)
    );

    Ok(())
}

#[test]
fn validator_rejects_cascade_cycles_e048_and_type_mismatch_e049() -> Result<(), Box<dyn Error>> {
    let mut self_cycle = BlueprintSpec::template();
    self_cycle.entities = vec![EntitySpec {
        name: "Category".to_string(),
        kind: EntityKind::Struct,
        description: "Node".to_string(),
        fields: vec![
            FieldSpec {
                name: "code".to_string(),
                field_type: FieldType::String,
                required: true,
                constraints: FieldConstraints::default(),
            },
            FieldSpec {
                name: "parent_code".to_string(),
                field_type: FieldType::Option(Box::new(FieldType::String)),
                required: false,
                constraints: FieldConstraints::default(),
            },
        ],
        variants: Vec::new(),
    }];
    self_cycle.operations.clear();
    self_cycle.relations = vec![RelationSpec {
        name: "self_parent".to_string(),
        source_entity: "Category".to_string(),
        source_field: "parent_code".to_string(),
        target_entity: "Category".to_string(),
        target_field: "code".to_string(),
        on_delete: DeletePolicy::Cascade,
        effect: RelationEffectKind::ReferenceOnly,
        source_delta_field: None,
        target_value_field: None,
    }];

    match validate_blueprint(&self_cycle) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E048"));
        }
        other => return Err(format!("expected E048 self cycle, got {other:?}").into()),
    }

    let mut two_hop = BlueprintSpec::template();
    two_hop.entities = vec![
        EntitySpec {
            name: "NodeA".to_string(),
            kind: EntityKind::Struct,
            description: "A".to_string(),
            fields: vec![
                FieldSpec {
                    name: "id".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints::default(),
                },
                FieldSpec {
                    name: "b_id".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints::default(),
                },
            ],
            variants: Vec::new(),
        },
        EntitySpec {
            name: "NodeB".to_string(),
            kind: EntityKind::Struct,
            description: "B".to_string(),
            fields: vec![
                FieldSpec {
                    name: "id".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints::default(),
                },
                FieldSpec {
                    name: "a_id".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints::default(),
                },
            ],
            variants: Vec::new(),
        },
    ];
    two_hop.operations.clear();
    two_hop.relations = vec![
        RelationSpec {
            name: "a_to_b".to_string(),
            source_entity: "NodeA".to_string(),
            source_field: "b_id".to_string(),
            target_entity: "NodeB".to_string(),
            target_field: "id".to_string(),
            on_delete: DeletePolicy::Cascade,
            effect: RelationEffectKind::ReferenceOnly,
            source_delta_field: None,
            target_value_field: None,
        },
        RelationSpec {
            name: "b_to_a".to_string(),
            source_entity: "NodeB".to_string(),
            source_field: "a_id".to_string(),
            target_entity: "NodeA".to_string(),
            target_field: "id".to_string(),
            on_delete: DeletePolicy::Cascade,
            effect: RelationEffectKind::ReferenceOnly,
            source_delta_field: None,
            target_value_field: None,
        },
    ];

    match validate_blueprint(&two_hop) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E048"));
        }
        other => return Err(format!("expected E048 2-hop cycle, got {other:?}").into()),
    }

    let mut mismatch = BlueprintSpec::template();
    mismatch.entities = vec![
        EntitySpec {
            name: "ItemParent".to_string(),
            kind: EntityKind::Struct,
            description: "Parent".to_string(),
            fields: vec![FieldSpec {
                name: "id".to_string(),
                field_type: FieldType::U64,
                required: true,
                constraints: FieldConstraints::default(),
            }],
            variants: Vec::new(),
        },
        EntitySpec {
            name: "ItemChild".to_string(),
            kind: EntityKind::Struct,
            description: "Child".to_string(),
            fields: vec![FieldSpec {
                name: "parent_tags".to_string(),
                field_type: FieldType::Vec(Box::new(FieldType::String)),
                required: true,
                constraints: FieldConstraints::default(),
            }],
            variants: Vec::new(),
        },
    ];
    mismatch.operations.clear();
    mismatch.relations = vec![RelationSpec {
        name: "bad_vec_rel".to_string(),
        source_entity: "ItemChild".to_string(),
        source_field: "parent_tags".to_string(),
        target_entity: "ItemParent".to_string(),
        target_field: "id".to_string(),
        on_delete: DeletePolicy::Restrict,
        effect: RelationEffectKind::ReferenceOnly,
        source_delta_field: None,
        target_value_field: None,
    }];

    match validate_blueprint(&mismatch) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E049"));
        }
        other => return Err(format!("expected E049 for Vec relation key, got {other:?}").into()),
    }

    Ok(())
}

#[test]
fn vec_fields_render_text_inputs_and_array_js_handlers() -> Result<(), Box<dyn Error>> {
    let temp = TempDirGuard::new("vec_fields_ui")?;
    let mut spec = BlueprintSpec::template();
    spec.entities[0].fields.push(FieldSpec {
        name: "scores".to_string(),
        field_type: FieldType::Vec(Box::new(FieldType::U64)),
        required: true,
        constraints: FieldConstraints {
            min_len: Some(2),
            max_len: Some(5),
            non_empty: true,
            ..FieldConstraints::default()
        },
    });

    generate_project(&spec, temp.path())?;
    let html = fs::read_to_string(temp.path().join("ui/index.html"))?;
    let js = fs::read_to_string(temp.path().join("ui/app.js"))?;

    assert!(html.contains("name=\"scores\" type=\"text\""));
    assert!(js.contains("parseVecItems"));
    assert!(js.contains("item count < "));

    Ok(())
}

#[test]
fn diversification_behavior_profile_and_color_theme_generate_cleanly() -> Result<(), Box<dyn Error>> {
    use deterministic_rust_studio::rules::{pick_color_theme_for_seed, pick_layout_preset_for_seed};
    use deterministic_rust_studio::schema::{BehaviorProfile, ColorPalette, SystemTemplate};

    let temp = TempDirGuard::new("diversification_gen")?;
    let mut spec = BlueprintSpec::template_for_lang(Lang::Ar);
    spec.project.system_template = SystemTemplate::StorePos;
    spec.project.behavior_profile = BehaviorProfile::StrictAudit;

    let preset = pick_color_theme_for_seed("store_seed_42", "store_pos");
    let layout = pick_layout_preset_for_seed("store_seed_42", "cli_tool");
    assert!(!layout.is_empty());

    let ui = spec
        .ui_layout_spec
        .as_mut()
        .ok_or("missing ui_layout_spec in template")?;
    ui.layout_preset = "compact_topbar".to_string();
    ui.color_theme = preset.id.to_string();
    ui.theme_mode = preset.theme_mode.to_string();
    ui.font_scale = "large".to_string();
    ui.density = "compact".to_string();
    ui.motion_style = "snappy".to_string();
    ui.palette = ColorPalette {
        primary: preset.primary.to_string(),
        secondary: preset.secondary.to_string(),
        background: preset.background.to_string(),
        surface: preset.surface.to_string(),
        text: preset.text.to_string(),
        border: preset.border.to_string(),
    };

    generate_project_with_lang(&spec, temp.path(), Lang::Ar)?;

    let config_rs = fs::read_to_string(temp.path().join("src/config.rs"))?;
    assert!(config_rs.contains("BEHAVIOR_PROFILE: &str = \"strict_audit\""));
    assert!(config_rs.contains("pub fn behavior_profile(&self)"));

    let html = fs::read_to_string(temp.path().join("ui/index.html"))?;
    let css = fs::read_to_string(temp.path().join("ui/layout.css"))?;
    let js = fs::read_to_string(temp.path().join("ui/app.js"))?;

    assert!(html.contains("data-preset=\"compact_topbar\""));
    assert!(html.contains("data-behavior-profile=\"strict_audit\""));
    assert!(html.contains("data-font-scale=\"large\""));
    assert!(html.contains("data-motion=\"snappy\""));
    assert!(css.contains(".preset-compact_topbar"));
    assert!(css.contains("html[data-motion=\"snappy\"]"));
    assert!(css.contains("html[data-motion=\"none\"]"));
    assert!(css.contains("[data-theme-switched=\"true\"][data-theme=\"light\"]"));
    assert!(js.contains("toLocaleString('en-US'"));
    assert!(!js.contains("ar-EG"));

    let bad_theme_spec = {
        let mut s = spec.clone();
        if let Some(u) = s.ui_layout_spec.as_mut() {
            u.color_theme = "invalid_rainbow_theme".to_string();
        }
        s
    };
    match validate_blueprint_with_lang(&bad_theme_spec, Lang::En) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E052"));
        }
        other => return Err(format!("expected E052 for invalid color_theme, got {other:?}").into()),
    }

    let bad_motion_spec = {
        let mut s = spec.clone();
        if let Some(u) = s.ui_layout_spec.as_mut() {
            u.motion_style = "hyper_bounce".to_string();
        }
        s
    };
    match validate_blueprint_with_lang(&bad_motion_spec, Lang::En) {
        Err(StudioError::ValidationFailed(issues)) => {
            assert!(issues.iter().any(|i| i.code == "E051"));
        }
        other => return Err(format!("expected E051 for invalid motion_style, got {other:?}").into()),
    }

    Ok(())
}

#[test]
fn regeneration_is_deterministic_and_preserves_user_blocks() -> Result<(), Box<dyn Error>> {
    let temp_a = TempDirGuard::new("det_a")?;
    let temp_b = TempDirGuard::new("det_b")?;
    let spec = BlueprintSpec::template_for_lang(Lang::Ar);

    generate_project(&spec, temp_a.path())?;
    generate_project(&spec, temp_b.path())?;

    let main_a = fs::read_to_string(temp_a.path().join("src/main.rs"))?;
    let main_b = fs::read_to_string(temp_b.path().join("src/main.rs"))?;
    assert_eq!(main_a, main_b);

    assert!(main_a.contains("// [USER-CODE-START: main_run_logic]"));
    let custom_main = main_a.replace(
        "// [USER-CODE-END: main_run_logic]",
        "const CUSTOM_KEEP_ME: u64 = 526;\n    // [USER-CODE-END: main_run_logic]",
    );
    fs::write(temp_a.path().join("src/main.rs"), custom_main)?;

    generate_project(&spec, temp_a.path())?;
    let main_after = fs::read_to_string(temp_a.path().join("src/main.rs"))?;
    assert!(main_after.contains("CUSTOM_KEEP_ME: u64 = 526"));

    Ok(())
}

