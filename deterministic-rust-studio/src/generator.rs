use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::error::StudioError;
use crate::i18n::{contains_arabic, Lang};
use crate::schema::{
    Archetype, ArchitectureStyle, BlueprintSpec, EntityKind, EntitySpec, FieldSpec, FieldType,
    OperationSpec, UiLayoutSpec,
};
use crate::validator::validate_blueprint_with_lang;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GenerationSummary {
    pub output_dir: PathBuf,
    pub files_written: Vec<PathBuf>,
    pub preserved_blocks: usize,
}

pub fn generate_project(
    spec: &BlueprintSpec,
    output_dir: &Path,
) -> Result<GenerationSummary, StudioError> {
    generate_project_with_lang(spec, output_dir, spec.project.language)
}

pub fn generate_project_with_lang(
    spec: &BlueprintSpec,
    output_dir: &Path,
    lang: Lang,
) -> Result<GenerationSummary, StudioError> {
    validate_blueprint_with_lang(spec, lang)?;
    validate_output_root(output_dir)?;

    if let Ok(sym_meta) = fs::symlink_metadata(output_dir) {
        if sym_meta.file_type().is_symlink() {
            return Err(StudioError::PathSafety(format!(
                "refusing to write into symbolic link output root '{}'",
                output_dir.display()
            )));
        }
    }

    fs::create_dir_all(output_dir).map_err(|source| StudioError::Io {
        path: output_dir.to_path_buf(),
        source,
    })?;
    let canon_root = fs::canonicalize(output_dir).map_err(|source| StudioError::Io {
        path: output_dir.to_path_buf(),
        source,
    })?;

    let mut planned_files: BTreeMap<String, String> = BTreeMap::new();
    planned_files.insert("Cargo.toml".to_string(), render_cargo_toml(spec));
    planned_files.insert("src/error.rs".to_string(), render_error_rs(spec));
    planned_files.insert("src/config.rs".to_string(), render_config_rs(spec));
    planned_files.insert("src/models.rs".to_string(), render_models_rs(spec));
    planned_files.insert("src/operations.rs".to_string(), render_operations_rs(spec));

    match spec.project.architecture_style {
        ArchitectureStyle::Modular => {
            planned_files.insert("src/lib.rs".to_string(), render_lib_rs(spec));
            planned_files.insert("src/main.rs".to_string(), render_main_rs(spec, true));
        }
        ArchitectureStyle::MonolithicClean => {
            planned_files.insert("src/main.rs".to_string(), render_main_rs(spec, false));
        }
    }

    if let Some(ref ui) = spec.ui_layout_spec {
        if ui.enabled {
            planned_files.insert(
                "ui/layout.css".to_string(),
                render_project_ui_css(spec, ui, lang),
            );
            planned_files.insert(
                "ui/index.html".to_string(),
                render_project_ui_html(spec, ui, lang),
            );
            planned_files.insert(
                "ui/app.js".to_string(),
                render_project_ui_js(spec, ui, lang),
            );
        }
    }

    let mut files_written = Vec::with_capacity(planned_files.len());
    let mut total_preserved = 0usize;

    for (rel_path, new_content) in planned_files {
        let target_path = safe_join_relative(output_dir, &rel_path)?;
        if let Some(parent) = target_path.parent() {
            fs::create_dir_all(parent).map_err(|source| StudioError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
            let canon_parent = fs::canonicalize(parent).map_err(|source| StudioError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
            if !canon_parent.starts_with(&canon_root) {
                return Err(StudioError::PathSafety(format!(
                    "target directory '{}' escapes output root '{}'",
                    canon_parent.display(),
                    canon_root.display()
                )));
            }
        }

        if target_path.exists() {
            let sym_meta = fs::symlink_metadata(&target_path).map_err(|source| StudioError::Io {
                path: target_path.clone(),
                source,
            })?;
            if sym_meta.file_type().is_symlink() {
                return Err(StudioError::PathSafety(format!(
                    "refusing to overwrite symbolic link '{}'",
                    target_path.display()
                )));
            }
            let canon_target = fs::canonicalize(&target_path).map_err(|source| StudioError::Io {
                path: target_path.clone(),
                source,
            })?;
            if !canon_target.starts_with(&canon_root) {
                return Err(StudioError::PathSafety(format!(
                    "target file '{}' escapes output root '{}'",
                    canon_target.display(),
                    canon_root.display()
                )));
            }
        }

        let final_content = if spec.file_protection.preserve_user_blocks && target_path.exists() {
            let existing = fs::read_to_string(&target_path).map_err(|source| StudioError::Io {
                path: target_path.clone(),
                source,
            })?;
            let (merged, count) = merge_user_blocks(&new_content, &existing);
            total_preserved += count;
            merged
        } else {
            new_content
        };

        fs::write(&target_path, final_content).map_err(|source| StudioError::Io {
            path: target_path.clone(),
            source,
        })?;
        files_written.push(target_path);
    }

    Ok(GenerationSummary {
        output_dir: output_dir.to_path_buf(),
        files_written,
        preserved_blocks: total_preserved,
    })
}

fn validate_output_root(output_dir: &Path) -> Result<(), StudioError> {
    if output_dir.as_os_str().is_empty() {
        return Err(StudioError::PathSafety(
            "output directory path must not be empty".to_string(),
        ));
    }
    Ok(())
}

fn safe_join_relative(root: &Path, rel: &str) -> Result<PathBuf, StudioError> {
    let rel_path = Path::new(rel);
    for comp in rel_path.components() {
        match comp {
            Component::Normal(_) => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) | Component::CurDir => {
                return Err(StudioError::PathSafety(format!(
                    "generated relative path '{rel}' contains disallowed path component"
                )));
            }
        }
    }
    Ok(root.join(rel_path))
}

pub fn merge_user_blocks(new_content: &str, existing_content: &str) -> (String, usize) {
    let existing_blocks = extract_user_blocks(existing_content);
    if existing_blocks.is_empty() {
        return (new_content.to_string(), 0);
    }

    let mut out = String::with_capacity(new_content.len() + 256);
    let mut lines = new_content.lines().peekable();
    let mut preserved_count = 0usize;

    while let Some(line) = lines.next() {
        out.push_str(line);
        out.push('\n');

        if let Some(block_key) = parse_user_start_key(line) {
            if let Some(saved_lines) = existing_blocks.get(&block_key) {
                for inner in lines.by_ref() {
                    if parse_user_end_key(inner).as_deref() == Some(block_key.as_str()) {
                        for saved in saved_lines {
                            out.push_str(saved);
                            out.push('\n');
                        }
                        out.push_str(inner);
                        out.push('\n');
                        preserved_count += 1;
                        break;
                    }
                }
            }
        }
    }

    (out, preserved_count)
}

fn extract_user_blocks(content: &str) -> BTreeMap<String, Vec<String>> {
    let mut map = BTreeMap::new();
    let mut active_key: Option<String> = None;
    let mut buffer: Vec<String> = Vec::new();

    for line in content.lines() {
        if let Some(ref current_key) = active_key {
            if parse_user_end_key(line).as_deref() == Some(current_key.as_str()) {
                map.insert(current_key.clone(), std::mem::take(&mut buffer));
                active_key = None;
            } else {
                buffer.push(line.to_string());
            }
        } else if let Some(start_key) = parse_user_start_key(line) {
            active_key = Some(start_key);
            buffer.clear();
        }
    }

    map
}

fn parse_user_start_key(line: &str) -> Option<String> {
    if let Some(id) = parse_marker_id(line, "[USER-CODE-START:") {
        return Some(format!("CODE:{id}"));
    }
    if let Some(id) = parse_marker_id(line, "[USER-UI-START:") {
        return Some(format!("UI:{id}"));
    }
    None
}

fn parse_user_end_key(line: &str) -> Option<String> {
    if let Some(id) = parse_marker_id(line, "[USER-CODE-END:") {
        return Some(format!("CODE:{id}"));
    }
    if let Some(id) = parse_marker_id(line, "[USER-UI-END:") {
        return Some(format!("UI:{id}"));
    }
    None
}

fn parse_marker_id(line: &str, prefix: &str) -> Option<String> {
    let start = line.find(prefix)?;
    let rest = &line[start + prefix.len()..];
    let end = rest.find(']')?;
    let id = rest[..end].trim();
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

fn render_cargo_toml(spec: &BlueprintSpec) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "# [GENERATED-START: cargo_manifest]");
    let _ = writeln!(out, "[package]");
    let _ = writeln!(out, "name = \"{}\"", spec.project.name);
    let _ = writeln!(out, "version = \"{}\"", spec.project.version);
    let _ = writeln!(out, "edition = \"2021\"");
    let _ = writeln!(out, "\n[dependencies]");
    if spec.red_line_rules.allowed_dependencies.is_empty() {
        let _ = writeln!(
            out,
            "# Zero external dependencies: builds 100% offline using Rust std only."
        );
    } else {
        for dep in &spec.red_line_rules.allowed_dependencies {
            let _ = writeln!(out, "{dep} = \"*\"");
        }
    }
    let _ = writeln!(out, "# [GENERATED-END: cargo_manifest]");
    out
}

fn render_lint_header(spec: &BlueprintSpec) -> String {
    let mut out = String::new();
    if spec.red_line_rules.forbid_unsafe {
        let _ = writeln!(out, "#![forbid(unsafe_code)]");
    }
    if spec.red_line_rules.forbid_unwrap_in_app_logic {
        let _ = writeln!(out, "#![deny(clippy::unwrap_used, clippy::expect_used)]");
    }
    out
}

fn render_error_rs(spec: &BlueprintSpec) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "use std::fmt;");
    let _ = writeln!(out, "use std::io;\n");
    let _ = writeln!(out, "// [GENERATED-START: app_error]");
    let _ = writeln!(out, "#[derive(Debug, Clone, PartialEq, Eq)]");
    let _ = writeln!(out, "pub enum AppError {{");
    let _ = writeln!(out, "    Validation(String),");
    let _ = writeln!(out, "    LimitExceeded(String),");
    let _ = writeln!(out, "    Config(String),");
    let _ = writeln!(out, "    Io(String),");

    let mut seen_variants = BTreeSet::new();
    for op in &spec.operations {
        if matches!(
            op.error_variant.as_str(),
            "Validation" | "LimitExceeded" | "Config" | "Io"
        ) {
            continue;
        }
        if seen_variants.insert(op.error_variant.clone()) {
            let _ = writeln!(out, "    {}(String),", op.error_variant);
        }
    }
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl fmt::Display for AppError {{");
    let _ = writeln!(out, "    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {{");
    let _ = writeln!(out, "        match self {{");
    let _ = writeln!(out, "            Self::Validation(msg) => write!(f, \"validation error: {{msg}}\"),");
    let _ = writeln!(out, "            Self::LimitExceeded(msg) => write!(f, \"limit exceeded: {{msg}}\"),");
    let _ = writeln!(out, "            Self::Config(msg) => write!(f, \"config error: {{msg}}\"),");
    let _ = writeln!(out, "            Self::Io(msg) => write!(f, \"io error: {{msg}}\"),");
    for variant in &seen_variants {
        let _ = writeln!(
            out,
            "            Self::{variant}(msg) => write!(f, \"{variant} error: {{msg}}\"),"
        );
    }
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl std::error::Error for AppError {{}}\n");
    let _ = writeln!(out, "impl From<io::Error> for AppError {{");
    let _ = writeln!(out, "    fn from(err: io::Error) -> Self {{");
    let _ = writeln!(out, "        Self::Io(err.to_string())");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "// [GENERATED-END: app_error]\n");
    let _ = writeln!(out, "// [USER-CODE-START: custom_error_helpers]");
    let _ = writeln!(out, "// Add custom error conversion helpers here.");
    let _ = writeln!(out, "// [USER-CODE-END: custom_error_helpers]");
    out
}

fn render_config_rs(spec: &BlueprintSpec) -> String {
    let rules = &spec.red_line_rules;
    let mut out = String::new();
    let _ = writeln!(out, "use crate::error::AppError;\n");
    let _ = writeln!(out, "// [GENERATED-START: runtime_config]");
    let _ = writeln!(out, "#[derive(Debug, Clone, PartialEq, Eq)]");
    let _ = writeln!(out, "pub struct RuntimeConfig {{");
    let _ = writeln!(out, "    pub max_input_bytes: u64,");
    let _ = writeln!(out, "    pub max_depth_or_items: usize,");
    let _ = writeln!(out, "    pub offline_only: bool,");
    let _ = writeln!(out, "    pub sanitize_inputs: bool,");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl Default for RuntimeConfig {{");
    let _ = writeln!(out, "    fn default() -> Self {{");
    let _ = writeln!(out, "        Self {{");
    let _ = writeln!(out, "            max_input_bytes: {},", rules.max_input_bytes);
    let _ = writeln!(out, "            max_depth_or_items: {},", rules.max_depth_or_items);
    let _ = writeln!(out, "            offline_only: {},", spec.project.offline_only);
    let _ = writeln!(out, "            sanitize_inputs: {},", rules.sanitize_inputs);
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl RuntimeConfig {{");
    let _ = writeln!(out, "    pub fn validate(&self) -> Result<(), AppError> {{");
    let _ = writeln!(out, "        if self.max_input_bytes == 0 {{");
    let _ = writeln!(
        out,
        "            return Err(AppError::Config(\"max_input_bytes must be > 0\".to_string()));"
    );
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "        if self.max_depth_or_items == 0 {{");
    let _ = writeln!(
        out,
        "            return Err(AppError::Config(\"max_depth_or_items must be > 0\".to_string()));"
    );
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "        Ok(())");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(
        out,
        "pub fn sanitize_text(input: &str, max_bytes: usize) -> Result<String, AppError> {{"
    );
    let _ = writeln!(out, "    if input.len() > max_bytes {{");
    let _ = writeln!(
        out,
        "        return Err(AppError::LimitExceeded(format!(\"input length {{}} exceeds {{max_bytes}} bytes\", input.len())));"
    );
    let _ = writeln!(out, "    }}");
    let _ = writeln!(
        out,
        "    let cleaned: String = input.chars().filter(|c| !c.is_control() || *c == '\\n' || *c == '\\t').collect();"
    );
    let _ = writeln!(out, "    Ok(cleaned)");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(
        out,
        "pub fn check_collection_limit(len: usize, max_items: usize, label: &str) -> Result<(), AppError> {{"
    );
    let _ = writeln!(out, "    if len > max_items {{");
    let _ = writeln!(
        out,
        "        return Err(AppError::LimitExceeded(format!(\"{{label}} count {{len}} exceeds max {{max_items}}\")));"
    );
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "    Ok(())");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "// [GENERATED-END: runtime_config]\n");
    let _ = writeln!(out, "// [USER-CODE-START: custom_config]");
    let _ = writeln!(out, "// Add project-specific configuration loaders here.");
    let _ = writeln!(out, "// [USER-CODE-END: custom_config]");
    out
}

fn render_models_rs(spec: &BlueprintSpec) -> String {
    let has_structs = spec.entities.iter().any(|e| e.kind == EntityKind::Struct);
    let has_vec_field = spec.entities.iter().any(|e| {
        e.kind == EntityKind::Struct && e.fields.iter().any(|f| matches!(f.field_type, FieldType::Vec(_)))
    });

    let mut out = String::new();
    if has_vec_field {
        let _ = writeln!(out, "use crate::config::{{check_collection_limit, RuntimeConfig}};");
    } else if has_structs {
        let _ = writeln!(out, "use crate::config::RuntimeConfig;");
    }
    if has_structs {
        let _ = writeln!(out, "use crate::error::AppError;\n");
    }

    let _ = writeln!(out, "// [GENERATED-START: domain_models]");

    if spec.entities.is_empty() {
        let _ = writeln!(out, "// No entities defined in blueprint.");
    }

    for entity in &spec.entities {
        match entity.kind {
            EntityKind::Struct => render_struct_entity(&mut out, entity),
            EntityKind::Enum => render_enum_entity(&mut out, entity),
        }
    }

    let _ = writeln!(out, "// [GENERATED-END: domain_models]\n");
    let _ = writeln!(out, "// [USER-CODE-START: custom_model_methods]");
    let _ = writeln!(out, "// Add custom domain methods or trait impls here.");
    let _ = writeln!(out, "// [USER-CODE-END: custom_model_methods]");
    out
}

fn render_struct_entity(out: &mut String, entity: &EntitySpec) {
    if !entity.description.is_empty() {
        let _ = writeln!(out, "/// {}", entity.description);
    }
    let _ = writeln!(out, "#[derive(Debug, Clone, PartialEq, Default)]");
    let _ = writeln!(out, "pub struct {} {{", entity.name);
    for field in &entity.fields {
        let _ = writeln!(
            out,
            "    pub {}: {},",
            field.name,
            field.field_type.to_rust_type()
        );
    }
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl {} {{", entity.name);
    let _ = writeln!(
        out,
        "    pub fn validate(&self, config: &RuntimeConfig) -> Result<(), AppError> {{"
    );
    let _ = writeln!(out, "        config.validate()?;");

    for field in &entity.fields {
        let fname = &field.name;
        let c = &field.constraints;

        match &field.field_type {
            FieldType::String => {
                if c.non_empty {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.trim().is_empty() {{ return Err(AppError::Validation(\"{}.{fname} must not be empty\".to_string())); }}",
                        entity.name
                    );
                }
                if let Some(min) = c.min_len {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.len() < {min} {{ return Err(AppError::Validation(\"{}.{fname} length must be >= {min}\".to_string())); }}",
                        entity.name
                    );
                }
                if let Some(max) = c.max_len {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.len() > {max} {{ return Err(AppError::Validation(\"{}.{fname} length must be <= {max}\".to_string())); }}",
                        entity.name
                    );
                }
                let _ = writeln!(
                    out,
                    "        if u64::try_from(self.{fname}.len()).unwrap_or(u64::MAX) > config.max_input_bytes {{ return Err(AppError::LimitExceeded(\"{}.{fname} exceeds max_input_bytes\".to_string())); }}",
                    entity.name
                );
            }
            FieldType::U64 | FieldType::I64 | FieldType::F64 => {
                let is_float = matches!(field.field_type, FieldType::F64);
                if is_float {
                    let _ = writeln!(
                        out,
                        "        if !self.{fname}.is_finite() {{ return Err(AppError::Validation(\"{}.{fname} must be finite\".to_string())); }}",
                        entity.name
                    );
                }
                if let Some(rmin) = c.range_min {
                    let skip_u64_zero =
                        matches!(field.field_type, FieldType::U64) && rmin.trunc() <= 0.0;
                    if !skip_u64_zero {
                        let lit = format_numeric_literal(&field.field_type, rmin);
                        let _ = writeln!(
                            out,
                            "        if self.{fname} < {lit} {{ return Err(AppError::Validation(\"{}.{fname} must be >= {lit}\".to_string())); }}",
                            entity.name
                        );
                    }
                }
                if let Some(rmax) = c.range_max {
                    let lit = format_numeric_literal(&field.field_type, rmax);
                    let _ = writeln!(
                        out,
                        "        if self.{fname} > {lit} {{ return Err(AppError::Validation(\"{}.{fname} must be <= {lit}\".to_string())); }}",
                        entity.name
                    );
                }
            }
            FieldType::Vec(_) => {
                let _ = writeln!(
                    out,
                    "        check_collection_limit(self.{fname}.len(), config.max_depth_or_items, \"{}.{fname}\")?;",
                    entity.name
                );
                if c.non_empty {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.is_empty() {{ return Err(AppError::Validation(\"{}.{fname} must not be empty\".to_string())); }}",
                        entity.name
                    );
                }
                if let Some(min) = c.min_len {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.len() < {min} {{ return Err(AppError::Validation(\"{}.{fname} item count must be >= {min}\".to_string())); }}",
                        entity.name
                    );
                }
                if let Some(max) = c.max_len {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.len() > {max} {{ return Err(AppError::Validation(\"{}.{fname} item count must be <= {max}\".to_string())); }}",
                        entity.name
                    );
                }
            }
            FieldType::Option(inner) => {
                if field.required {
                    let _ = writeln!(
                        out,
                        "        if self.{fname}.is_none() {{ return Err(AppError::Validation(\"{}.{fname} is required\".to_string())); }}",
                        entity.name
                    );
                }
                if matches!(inner.as_ref(), FieldType::String) {
                    if let Some(max) = c.max_len {
                        let _ = writeln!(
                            out,
                            "        if let Some(ref val) = self.{fname} {{ if val.len() > {max} {{ return Err(AppError::Validation(\"{}.{fname} length must be <= {max}\".to_string())); }} }}",
                            entity.name
                        );
                    }
                }
            }
            FieldType::Bool => {}
        }
    }

    let _ = writeln!(out, "        Ok(())");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");
}

fn render_enum_entity(out: &mut String, entity: &EntitySpec) {
    if !entity.description.is_empty() {
        let _ = writeln!(out, "/// {}", entity.description);
    }
    let _ = writeln!(out, "#[derive(Debug, Clone, Copy, PartialEq, Eq)]");
    let _ = writeln!(out, "pub enum {} {{", entity.name);
    for variant in &entity.variants {
        let _ = writeln!(out, "    {variant},");
    }
    let _ = writeln!(out, "}}\n");

    if let Some(first) = entity.variants.first() {
        let _ = writeln!(out, "impl Default for {} {{", entity.name);
        let _ = writeln!(out, "    fn default() -> Self {{");
        let _ = writeln!(out, "        Self::{first}");
        let _ = writeln!(out, "    }}");
        let _ = writeln!(out, "}}\n");
    }
}

fn format_numeric_literal(ft: &FieldType, value: f64) -> String {
    match ft {
        FieldType::U64 => {
            if value <= 0.0 {
                "0u64".to_string()
            } else {
                format!("{}u64", value.trunc() as u64)
            }
        }
        FieldType::I64 => format!("{}i64", value.trunc() as i64),
        FieldType::F64 => {
            if value.fract() == 0.0 {
                format!("{value:.1}")
            } else {
                format!("{value}")
            }
        }
        _ => format!("{value}"),
    }
}

fn render_operations_rs(spec: &BlueprintSpec) -> String {
    let has_ops = !spec.operations.is_empty();
    let needs_sanitize = spec.red_line_rules.sanitize_inputs
        && spec
            .operations
            .iter()
            .any(|op| op.params.iter().any(|p| matches!(p.param_type, FieldType::String)));

    let mut out = String::new();
    if has_ops {
        if needs_sanitize {
            let _ = writeln!(out, "use crate::config::{{RuntimeConfig, sanitize_text}};");
        } else {
            let _ = writeln!(out, "use crate::config::RuntimeConfig;");
        }
        let _ = writeln!(out, "use crate::error::AppError;");
    }

    let mut imported_entities = BTreeSet::new();
    for op in &spec.operations {
        if let Some(ref ent) = op.input_entity {
            imported_entities.insert(ent.clone());
        }
        for e in &spec.entities {
            if op.output_type == e.name || output_type_mentions_entity(&op.output_type, &e.name) {
                imported_entities.insert(e.name.clone());
            }
        }
    }
    if !imported_entities.is_empty() {
        let list: Vec<String> = imported_entities.into_iter().collect();
        let _ = writeln!(out, "use crate::models::{{{}}};", list.join(", "));
    }
    if !out.is_empty() {
        let _ = writeln!(out);
    }

    let _ = writeln!(out, "// [GENERATED-START: operations_signatures]");
    if !has_ops {
        let _ = writeln!(out, "// No operations defined in blueprint.");
    }
    for op in &spec.operations {
        render_single_operation(&mut out, spec, op);
    }
    let _ = writeln!(out, "// [GENERATED-END: operations_signatures]");
    out
}

fn render_single_operation(out: &mut String, spec: &BlueprintSpec, op: &OperationSpec) {
    if !op.description.is_empty() {
        let _ = writeln!(out, "/// {}", op.description);
    }
    for pre in &op.preconditions {
        let _ = writeln!(out, "/// Precondition: {pre}");
    }
    for post in &op.postconditions {
        let _ = writeln!(out, "/// Postcondition: {post}");
    }

    let mut sig_args = vec!["config: &RuntimeConfig".to_string()];
    if let Some(ref ent) = op.input_entity {
        sig_args.push(format!("input: &{ent}"));
    }
    for param in &op.params {
        let ty = match param.param_type {
            FieldType::String => "&str".to_string(),
            _ => param.param_type.to_rust_type(),
        };
        sig_args.push(format!("{}: {ty}", param.name));
    }

    let _ = writeln!(
        out,
        "pub fn {}({}) -> Result<{}, AppError> {{",
        op.name,
        sig_args.join(", "),
        op.output_type
    );
    let _ = writeln!(out, "    config.validate()?;");
    if op.input_entity.is_some() {
        let _ = writeln!(out, "    input.validate(config)?;");
    }
    for param in &op.params {
        if spec.red_line_rules.sanitize_inputs && matches!(param.param_type, FieldType::String) {
            let _ = writeln!(
                out,
                "    let _{} = sanitize_text({}, usize::try_from(config.max_input_bytes).unwrap_or(usize::MAX))?;",
                param.name, param.name
            );
        } else {
            let _ = writeln!(out, "    let _ = &{};", param.name);
        }
    }
    let _ = writeln!(out, "    // [USER-CODE-START: op_{}]", op.name);
    let _ = writeln!(
        out,
        "    // Implement deterministic business logic for '{}' here.",
        op.name
    );
    let default_ret = default_return_expr(&op.output_type);
    let _ = writeln!(out, "    Ok({default_ret})");
    let _ = writeln!(out, "    // [USER-CODE-END: op_{}]", op.name);
    let _ = writeln!(out, "}}\n");
}

fn output_type_mentions_entity(output_type: &str, entity_name: &str) -> bool {
    output_type
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .any(|tok| tok == entity_name)
}

fn default_return_expr(output_type: &str) -> String {
    match output_type.trim() {
        "()" => "()".to_string(),
        "String" => "String::new()".to_string(),
        "bool" => "false".to_string(),
        "u64" | "i64" | "usize" | "isize" | "u32" | "i32" => "0".to_string(),
        "f64" | "f32" => "0.0".to_string(),
        other if other.contains('<') => "Default::default()".to_string(),
        other => format!("{other}::default()"),
    }
}

fn render_lib_rs(spec: &BlueprintSpec) -> String {
    let mut out = render_lint_header(spec);
    let _ = writeln!(out, "// [GENERATED-START: lib_modules]");
    let _ = writeln!(out, "pub mod config;");
    let _ = writeln!(out, "pub mod error;");
    let _ = writeln!(out, "pub mod models;");
    let _ = writeln!(out, "pub mod operations;");
    let _ = writeln!(out, "// [GENERATED-END: lib_modules]\n");
    let _ = writeln!(out, "// [USER-CODE-START: custom_lib_tests]");
    let _ = writeln!(out, "#[cfg(test)]");
    let _ = writeln!(out, "mod tests {{");
    let _ = writeln!(out, "    use super::config::RuntimeConfig;");
    let _ = writeln!(out, "    #[test]");
    let _ = writeln!(out, "    fn default_config_is_valid() {{");
    let _ = writeln!(out, "        assert!(RuntimeConfig::default().validate().is_ok());");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "// [USER-CODE-END: custom_lib_tests]");
    out
}

fn render_main_rs(spec: &BlueprintSpec, is_modular: bool) -> String {
    let mut out = render_lint_header(spec);
    if is_modular {
        let crate_name = &spec.project.name;
        let _ = writeln!(out, "use {crate_name}::config::RuntimeConfig;");
        let _ = writeln!(out, "use {crate_name}::error::AppError;\n");
    } else {
        let _ = writeln!(out, "mod config;");
        let _ = writeln!(out, "mod error;");
        let _ = writeln!(out, "#[allow(dead_code)]");
        let _ = writeln!(out, "mod models;");
        let _ = writeln!(out, "#[allow(dead_code)]");
        let _ = writeln!(out, "mod operations;\n");
        let _ = writeln!(out, "use config::RuntimeConfig;");
        let _ = writeln!(out, "use error::AppError;\n");
    }

    let _ = writeln!(out, "// [GENERATED-START: main_entrypoint]");
    let _ = writeln!(out, "fn run() -> Result<(), AppError> {{");
    let _ = writeln!(out, "    let config = RuntimeConfig::default();");
    let _ = writeln!(out, "    config.validate()?;");

    match spec.project.archetype {
        Archetype::CliTool => {
            let _ = writeln!(out, "    let args: Vec<String> = std::env::args().collect();");
            let _ = writeln!(
                out,
                "    if args.iter().any(|a| a == \"--version\" || a == \"-V\") {{"
            );
            let _ = writeln!(
                out,
                "        println!(\"{} {}\");",
                spec.project.name, spec.project.version
            );
            let _ = writeln!(out, "        return Ok(());");
            let _ = writeln!(out, "    }}");
        }
        Archetype::WebService => {
            let _ = writeln!(
                out,
                "    // Offline-first local service dispatcher (zero external network calls)."
            );
            let _ = writeln!(
                out,
                "    let _bind_addr = if config.offline_only {{ \"127.0.0.1:0\" }} else {{ \"0.0.0.0:8080\" }};"
            );
        }
        Archetype::SimulationCore => {
            let _ = writeln!(out, "    let steps = config.max_depth_or_items.min(10);");
            let _ = writeln!(out, "    for _step in 0..steps {{");
            let _ = writeln!(out, "        // Bounded deterministic simulation step");
            let _ = writeln!(out, "    }}");
        }
    }

    let _ = writeln!(out, "    // [USER-CODE-START: main_run_logic]");
    let _ = writeln!(
        out,
        "    println!(\"{} initialized offline (max_input_bytes={{}}, max_items={{}})\", config.max_input_bytes, config.max_depth_or_items);",
        spec.project.name
    );
    let _ = writeln!(out, "    // [USER-CODE-END: main_run_logic]");
    let _ = writeln!(out, "    Ok(())");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "fn main() -> std::process::ExitCode {{");
    let _ = writeln!(out, "    match run() {{");
    let _ = writeln!(out, "        Ok(()) => std::process::ExitCode::SUCCESS,");
    let _ = writeln!(out, "        Err(err) => {{");
    let _ = writeln!(out, "            eprintln!(\"fatal: {{err}}\");");
    let _ = writeln!(out, "            std::process::ExitCode::FAILURE");
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "// [GENERATED-END: main_entrypoint]");
    out
}

pub fn resolve_ui_rtl(spec: &BlueprintSpec, ui: &UiLayoutSpec, lang: Lang) -> bool {
    match ui.direction.as_str() {
        "rtl" => true,
        "ltr" => false,
        _ => {
            lang == Lang::Ar
                || contains_arabic(&ui.title)
                || spec
                    .entities
                    .iter()
                    .any(|e| contains_arabic(&e.description))
                || spec
                    .operations
                    .iter()
                    .any(|o| contains_arabic(&o.description))
                || ui
                    .regions
                    .iter()
                    .any(|r| contains_arabic(&r.id) || contains_arabic(&r.role))
        }
    }
}

pub fn render_project_ui_css(spec: &BlueprintSpec, ui: &UiLayoutSpec, lang: Lang) -> String {
    let rtl = resolve_ui_rtl(spec, ui, lang);
    let dir = if rtl { "rtl" } else { "ltr" };
    let align = if rtl { "right" } else { "left" };

    let mut out = String::new();
    let _ = writeln!(out, "/* [GENERATED-START: ui_palette_and_layout] */");
    let _ = writeln!(out, ":root {{");
    let _ = writeln!(out, "  --color-primary: {};", ui.palette.primary);
    let _ = writeln!(out, "  --color-secondary: {};", ui.palette.secondary);
    let _ = writeln!(out, "  --color-background: {};", ui.palette.background);
    let _ = writeln!(out, "  --color-surface: {};", ui.palette.surface);
    let _ = writeln!(out, "  --color-text: {};", ui.palette.text);
    let _ = writeln!(out, "  --color-border: {};", ui.palette.border);
    let _ = writeln!(out, "  --color-muted: #94A3B8;");
    let _ = writeln!(out, "  --color-danger: #DC2626;");
    let _ = writeln!(out, "  --color-ok: #16A34A;");
    let _ = writeln!(out, "  --color-warn: #D97706;");
    let _ = writeln!(out, "  --canvas-width: {}px;", ui.canvas_width);
    let _ = writeln!(out, "  --canvas-height: {}px;", ui.canvas_height);
    let _ = writeln!(out, "  --radius: 10px;");
    let _ = writeln!(out, "  --ease-ui: cubic-bezier(0.16, 1, 0.3, 1);");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(
        out,
        "[data-theme=\"light\"] {{\n  --color-background: #F8FAFC;\n  --color-surface: #FFFFFF;\n  --color-text: #0F172A;\n  --color-border: #E2E8F0;\n  --color-muted: #64748B;\n}}\n"
    );
    let _ = writeln!(
        out,
        "[data-theme=\"dark\"] {{\n  --color-background: #0F172A;\n  --color-surface: #1E293B;\n  --color-text: #F8FAFC;\n  --color-border: #334155;\n  --color-muted: #94A3B8;\n}}\n"
    );
    let _ = writeln!(
        out,
        "[data-theme=\"high_contrast\"] {{\n  --radius: 4px;\n  --color-danger: #FF5555;\n  --color-ok: #4ADE80;\n  --color-warn: #FACC15;\n}}\n"
    );
    let _ = writeln!(
        out,
        "* {{ box-sizing: border-box; margin: 0; padding: 0; }}\n"
    );
    let _ = writeln!(
        out,
        "body {{\n  background-color: var(--color-background);\n  color: var(--color-text);\n  font-family: \"Segoe UI\", \"Tahoma\", \"Noto Sans Arabic\", system-ui, sans-serif;\n  direction: {dir};\n  text-align: {align};\n  min-height: 100vh;\n  line-height: 1.6;\n  transition: background-color 220ms ease, color 220ms ease;\n}}\n"
    );
    let _ = writeln!(
        out,
        "@keyframes uiFadeIn {{\n  from {{ opacity: 0; transform: translateY(6px); }}\n  to {{ opacity: 1; transform: translateY(0); }}\n}}\n"
    );
    let _ = writeln!(
        out,
        "@keyframes uiRowEnter {{\n  from {{ opacity: 0; transform: translateY(4px); }}\n  to {{ opacity: 1; transform: translateY(0); }}\n}}\n"
    );
    let _ = writeln!(
        out,
        "@keyframes uiRowFlash {{\n  0% {{ background-color: rgba(29, 78, 216, 0.22); }}\n  100% {{ background-color: transparent; }}\n}}\n"
    );
    let _ = writeln!(out, ".is-hidden {{ display: none !important; }}\n");
    let _ = writeln!(
        out,
        ".app-shell {{\n  max-width: min(var(--canvas-width), 1240px);\n  margin: 0 auto;\n  padding: 20px;\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".app-header {{\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-border);\n  border-radius: var(--radius);\n  padding: 14px 20px;\n  transition: background-color 220ms ease, border-color 220ms ease;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".app-title {{\n  font-size: 1.2rem;\n  font-weight: 700;\n  letter-spacing: -0.01em;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".header-actions {{\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".theme-toggle-btn, .header-btn {{\n  background-color: var(--color-background);\n  color: var(--color-text);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  padding: 7px 12px;\n  font-size: 0.82rem;\n  font-weight: 600;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: transform 160ms var(--ease-ui), background-color 180ms ease, border-color 180ms ease;\n}}\n.theme-toggle-btn:hover, .header-btn:hover {{ border-color: var(--color-primary); transform: translateY(-1px); }}\n.theme-toggle-btn:active, .header-btn:active {{ transform: scale(0.98); }}\n"
    );
    let _ = writeln!(
        out,
        ".kpi-strip {{\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));\n  gap: 12px;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".kpi-card {{\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-border);\n  border-radius: var(--radius);\n  padding: 14px 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  transition: border-color 180ms ease, background-color 220ms ease;\n}}\n.kpi-card:hover {{ border-color: var(--color-primary); }}\n.kpi-label {{ font-size: 0.8rem; color: var(--color-muted); font-weight: 600; }}\n.kpi-value {{ font-size: 1.35rem; font-weight: 700; font-variant-numeric: tabular-nums; }}\n"
    );
    let _ = writeln!(
        out,
        ".studio-shell {{ display: grid; gap: 16px; align-items: start; }}\n"
    );
    let _ = writeln!(
        out,
        ".preset-sidebar_dashboard {{ grid-template-columns: 220px 1fr; }}\n.preset-split_workspace {{ grid-template-columns: 1fr; }}\n.preset-form_table {{ grid-template-columns: 1fr; }}\n.preset-card_grid {{ grid-template-columns: 1fr; }}\n"
    );
    let _ = writeln!(
        out,
        "@media (max-width: 860px) {{ .preset-sidebar_dashboard {{ grid-template-columns: 1fr; }} }}\n"
    );
    let _ = writeln!(
        out,
        ".app-nav {{\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-border);\n  border-radius: var(--radius);\n  padding: 10px;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  transition: background-color 220ms ease, border-color 220ms ease;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".app-tabs {{\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-border);\n  border-radius: var(--radius);\n  padding: 8px 10px;\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".nav-link {{\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  width: 100%;\n  background: transparent;\n  border: 1px solid transparent;\n  padding: 9px 12px;\n  border-radius: 8px;\n  color: var(--color-text);\n  text-decoration: none;\n  font-size: 0.88rem;\n  font-weight: 600;\n  cursor: pointer;\n  text-align: {align};\n  transition: background-color 160ms ease, color 160ms ease, border-color 160ms ease;\n}}\n.app-tabs .nav-link {{ width: auto; }}\n.nav-link:hover {{ background-color: var(--color-background); color: var(--color-primary); }}\n.nav-link.is-active {{\n  background-color: var(--color-primary);\n  color: #FFFFFF;\n}}\n.nav-badge {{\n  font-size: 0.75rem;\n  opacity: 0.8;\n  font-variant-numeric: tabular-nums;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".app-main {{ display: flex; flex-direction: column; gap: 16px; min-width: 0; }}\n"
    );
    let _ = writeln!(
        out,
        ".app-card {{\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-border);\n  border-radius: var(--radius);\n  padding: 20px;\n  animation: uiFadeIn 220ms var(--ease-ui) both;\n  transition: background-color 220ms ease, border-color 220ms ease;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".card-head {{\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  margin-bottom: 16px;\n  padding-bottom: 12px;\n  border-bottom: 1px solid var(--color-border);\n}}\n.card-head-title {{ display: flex; align-items: baseline; gap: 10px; }}\n.card-head h2 {{ font-size: 1.05rem; font-weight: 700; }}\n.item-count {{ font-size: 0.82rem; color: var(--color-muted); font-variant-numeric: tabular-nums; }}\n"
    );
    let _ = writeln!(
        out,
        ".preset-split_workspace .entity-workspace {{ display: grid; grid-template-columns: minmax(280px, 370px) 1fr; gap: 20px; align-items: start; }}\n@media (max-width: 900px) {{ .preset-split_workspace .entity-workspace {{ grid-template-columns: 1fr; }} }}\n"
    );
    let _ = writeln!(
        out,
        ".entity-form {{\n  background-color: var(--color-background);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  padding: 16px;\n  margin-bottom: 16px;\n  transition: opacity 200ms ease, transform 200ms var(--ease-ui), background-color 220ms ease, border-color 180ms ease;\n}}\n.entity-form.is-editing {{ border-color: var(--color-primary); }}\n.entity-form.is-collapsed {{ display: none; }}\n.form-title {{ font-size: 0.92rem; font-weight: 700; margin-bottom: 12px; }}\n"
    );
    let _ = writeln!(
        out,
        ".form-grid {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(185px, 1fr)); gap: 12px; margin-bottom: 14px; }}\n.field-group {{ display: flex; flex-direction: column; gap: 6px; }}\n.field-group label {{ font-size: 0.84rem; font-weight: 600; }}\n"
    );
    let _ = writeln!(
        out,
        ".field-group input[type=\"text\"], .field-group input[type=\"number\"], .search-input, .filter-select, .op-select {{\n  background-color: var(--color-surface);\n  color: var(--color-text);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  padding: 8px 12px;\n  font-size: 0.88rem;\n  width: 100%;\n  transition: border-color 160ms ease, background-color 220ms ease;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".field-group input:focus-visible, .search-input:focus-visible, .filter-select:focus-visible, .op-select:focus-visible, button:focus-visible {{\n  outline: 2px solid var(--color-primary);\n  outline-offset: 2px;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".field-check {{ flex-direction: row; align-items: center; gap: 8px; padding-top: 22px; }}\n.field-check input[type=\"checkbox\"] {{ width: 17px; height: 17px; accent-color: var(--color-primary); cursor: pointer; }}\n"
    );
    let _ = writeln!(
        out,
        ".form-actions {{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }}\n"
    );
    let _ = writeln!(
        out,
        ".submit-btn, .op-btn, .ghost-btn, .row-edit-btn, .row-del-btn, .toast-undo-btn {{\n  border-radius: 8px;\n  padding: 8px 14px;\n  font-size: 0.85rem;\n  font-weight: 600;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: transform 160ms var(--ease-ui), opacity 160ms ease, background-color 160ms ease, border-color 160ms ease;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".submit-btn {{\n  background-color: var(--color-primary);\n  color: #FFFFFF;\n  border: 1px solid transparent;\n}}\n.submit-btn:hover {{ opacity: 0.92; transform: translateY(-1px); }}\n.submit-btn:active {{ transform: scale(0.98); }}\n"
    );
    let _ = writeln!(
        out,
        ".op-btn, .ghost-btn {{\n  background-color: var(--color-background);\n  color: var(--color-text);\n  border: 1px solid var(--color-border);\n}}\n.op-btn:hover, .ghost-btn:hover {{ border-color: var(--color-primary); transform: translateY(-1px); }}\n.op-btn:active, .ghost-btn:active {{ transform: scale(0.98); }}\n"
    );
    let _ = writeln!(
        out,
        ".row-actions {{ display: inline-flex; align-items: center; gap: 6px; }}\n.row-edit-btn {{\n  background-color: transparent;\n  color: var(--color-primary);\n  border: 1px solid var(--color-border);\n  padding: 4px 10px;\n  font-size: 0.78rem;\n}}\n.row-edit-btn:hover {{ border-color: var(--color-primary); background-color: rgba(29, 78, 216, 0.08); }}\n.row-del-btn {{\n  background-color: transparent;\n  color: var(--color-danger);\n  border: 1px solid var(--color-border);\n  padding: 4px 10px;\n  font-size: 0.78rem;\n}}\n.row-del-btn:hover {{ border-color: var(--color-danger); background-color: rgba(220, 38, 38, 0.08); }}\n"
    );
    let _ = writeln!(
        out,
        ".status-toggle-btn {{\n  border-radius: 6px;\n  padding: 3px 10px;\n  font-size: 0.78rem;\n  font-weight: 600;\n  cursor: pointer;\n  border: 1px solid var(--color-border);\n  transition: background-color 150ms ease, border-color 150ms ease;\n}}\n.status-toggle-btn.is-yes {{ background-color: rgba(22, 163, 74, 0.14); color: var(--color-ok); border-color: rgba(22, 163, 74, 0.35); }}\n.status-toggle-btn.is-no {{ background-color: rgba(148, 163, 184, 0.14); color: var(--color-muted); }}\n"
    );
    let _ = writeln!(
        out,
        ".list-toolbar {{\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  margin-bottom: 12px;\n}}\n.search-filter-group {{ display: flex; flex-wrap: wrap; align-items: center; gap: 8px; flex: 1 1 260px; }}\n.search-wrap {{ flex: 1 1 180px; max-width: 300px; }}\n.filter-wrap {{ flex: 0 1 155px; }}\n.ops-bar {{ display: flex; flex-wrap: wrap; gap: 8px; }}\n"
    );
    let _ = writeln!(
        out,
        ".form-feedback {{ margin-top: 10px; font-size: 0.85rem; min-height: 1.25em; transition: opacity 180ms ease; }}\n.form-feedback.is-error {{ color: var(--color-danger); }}\n.form-feedback.is-ok {{ color: var(--color-ok); }}\n"
    );
    let _ = writeln!(
        out,
        ".table-wrap {{ overflow-x: auto; }}\n.entity-table {{ width: 100%; border-collapse: collapse; font-size: 0.88rem; }}\n.entity-table th, .entity-table td {{ border-bottom: 1px solid var(--color-border); padding: 10px 12px; text-align: {align}; font-variant-numeric: tabular-nums; }}\n.entity-table th {{ color: var(--color-muted); font-size: 0.8rem; font-weight: 600; }}\n.entity-table tbody tr {{ transition: background-color 150ms ease; }}\n.entity-table tbody tr:hover {{ background-color: var(--color-background); }}\n.row-enter {{ animation: uiRowEnter 200ms var(--ease-ui) both; }}\n.row-updated {{ animation: uiRowFlash 600ms ease both; }}\n"
    );
    let _ = writeln!(
        out,
        ".sort-col-btn {{\n  background: transparent;\n  border: none;\n  color: inherit;\n  font: inherit;\n  font-weight: 700;\n  cursor: pointer;\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  padding: 2px 0;\n}}\n.sort-col-btn:hover {{ color: var(--color-primary); }}\n.sort-ind {{ font-size: 0.72rem; color: var(--color-primary); }}\n.sort-select, .category-filter-select {{\n  background-color: var(--color-surface);\n  color: var(--color-text);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  padding: 8px 10px;\n  font-size: 0.85rem;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".export-box {{\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-primary);\n  border-radius: var(--radius);\n  padding: 14px;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  animation: uiFadeIn 180ms var(--ease-ui) both;\n}}\n.export-box-head {{ display: flex; align-items: center; justify-content: space-between; gap: 10px; }}\n.export-pre {{\n  background-color: var(--color-background);\n  color: var(--color-text);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  padding: 12px;\n  font-family: ui-monospace, monospace;\n  font-size: 0.78rem;\n  max-height: 220px;\n  overflow: auto;\n  direction: ltr;\n  text-align: left;\n  white-space: pre;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".entity-cards {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; }}\n.entity-card {{\n  border: 1px solid var(--color-border);\n  background-color: var(--color-background);\n  border-radius: 8px;\n  padding: 14px;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  transition: transform 160ms var(--ease-ui), border-color 160ms ease;\n}}\n.entity-card:hover {{ transform: translateY(-2px); border-color: var(--color-primary); }}\n.entity-card-row {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 0.88rem; }}\n.entity-card-label {{ color: var(--color-muted); }}\n"
    );
    let _ = writeln!(
        out,
        ".entity-summary-bar {{\n  margin-top: 12px;\n  padding: 10px 14px;\n  background-color: var(--color-background);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  font-size: 0.84rem;\n  color: var(--color-muted);\n  display: flex;\n  flex-wrap: wrap;\n  gap: 16px;\n  font-variant-numeric: tabular-nums;\n}}\n.entity-summary-bar strong {{ color: var(--color-text); }}\n"
    );
    let _ = writeln!(
        out,
        ".overview-grid, .ops-runner-grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 14px; }}\n.overview-entity-card, .op-runner-card {{\n  background-color: var(--color-background);\n  border: 1px solid var(--color-border);\n  border-radius: 8px;\n  padding: 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  transition: border-color 160ms ease, transform 160ms var(--ease-ui);\n}}\n.overview-entity-card:hover {{ border-color: var(--color-primary); transform: translateY(-2px); }}\n.op-result-box {{\n  margin-top: 14px;\n  padding: 12px 14px;\n  border-radius: 8px;\n  border: 1px solid var(--color-border);\n  background-color: var(--color-background);\n  font-size: 0.88rem;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".empty-state {{ padding: 20px 12px; text-align: center; color: var(--color-muted); font-size: 0.88rem; }}\n"
    );
    let _ = writeln!(
        out,
        ".app-toast {{\n  position: fixed;\n  bottom: 20px;\n  inset-inline-end: 20px;\n  background-color: var(--color-surface);\n  color: var(--color-text);\n  border: 1px solid var(--color-primary);\n  border-radius: 8px;\n  padding: 10px 14px;\n  font-size: 0.86rem;\n  font-weight: 600;\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  opacity: 0;\n  transform: translateY(8px);\n  pointer-events: none;\n  transition: opacity 200ms ease, transform 200ms var(--ease-ui);\n  z-index: 50;\n}}\n.app-toast.is-visible {{ opacity: 1; transform: translateY(0); pointer-events: auto; }}\n.toast-undo-btn {{\n  background-color: var(--color-primary);\n  color: #FFFFFF;\n  border: none;\n  padding: 4px 10px;\n  font-size: 0.78rem;\n}}\n"
    );
    let _ = writeln!(
        out,
        "[dir=\"rtl\"] .studio-shell {{ direction: rtl; }}\n[dir=\"rtl\"] .entity-table th, [dir=\"rtl\"] .entity-table td {{ text-align: right; }}\n"
    );
    let _ = writeln!(
        out,
        "@media (prefers-reduced-motion: reduce) {{\n  *, *::before, *::after {{\n    animation: none !important;\n    transition: none !important;\n  }}\n}}\n"
    );

    let _ = writeln!(out, "/* [GENERATED-END: ui_palette_and_layout] */\n");
    let _ = writeln!(out, "/* [USER-UI-START: custom_ui_styles] */");
    let _ = writeln!(out, "/* Add deterministic custom CSS overrides here. */");
    let _ = writeln!(out, "/* [USER-UI-END: custom_ui_styles] */");
    out
}

pub fn render_project_ui_html(spec: &BlueprintSpec, ui: &UiLayoutSpec, lang: Lang) -> String {
    let rtl = resolve_ui_rtl(spec, ui, lang);
    let html_lang = if rtl { "ar" } else { "en" };
    let dir = if rtl { "rtl" } else { "ltr" };
    let escaped_title = escape_html(&ui.title);
    let esc_theme = escape_html(&ui.theme_mode);
    let esc_preset = escape_html(&ui.layout_preset);
    let esc_proj = escape_html(&spec.project.name);

    let all_entities: Vec<&EntitySpec> = spec.entities.iter().collect();

    let mut out = String::new();
    let _ = writeln!(out, "<!DOCTYPE html>");
    let _ = writeln!(
        out,
        "<html lang=\"{html_lang}\" dir=\"{dir}\" data-theme=\"{esc_theme}\" data-preset=\"{esc_preset}\">"
    );
    let _ = writeln!(out, "<head>");
    let _ = writeln!(out, "  <meta charset=\"utf-8\" />");
    let _ = writeln!(
        out,
        "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />"
    );
    let _ = writeln!(out, "  <title>{escaped_title}</title>");
    let _ = writeln!(out, "  <link rel=\"stylesheet\" href=\"layout.css\" />");
    let _ = writeln!(out, "  <script src=\"app.js\" defer></script>");
    let _ = writeln!(out, "</head>");
    let _ = writeln!(out, "<body>");
    let _ = writeln!(out, "  <!-- [GENERATED-START: ui_layout_markup] -->");
    let _ = writeln!(
        out,
        "  <div class=\"app-shell\" data-title=\"{escaped_title}\" data-project=\"{esc_proj}\">"
    );
    let _ = writeln!(out, "    <header class=\"app-header\">");
    let _ = writeln!(out, "      <h1 class=\"app-title\">{escaped_title}</h1>");
    let _ = writeln!(out, "      <div class=\"header-actions\">");
    let _ = writeln!(
        out,
        "        <button type=\"button\" id=\"export-json-btn\" class=\"header-btn\">{}</button>",
        if rtl { "تصدير" } else { "Export" }
    );
    let _ = writeln!(
        out,
        "        <button type=\"button\" id=\"import-json-btn\" class=\"header-btn\">{}</button>",
        if rtl { "استيراد" } else { "Import" }
    );
    let _ = writeln!(
        out,
        "        <input type=\"file\" id=\"import-json-input\" accept=\".json,application/json\" class=\"is-hidden\" />"
    );
    let _ = writeln!(
        out,
        "        <button type=\"button\" id=\"reset-demo-btn\" class=\"header-btn\">{}</button>",
        if rtl { "إعادة ضبط" } else { "Reset" }
    );
    let theme_btn_label = if ui.theme_mode == "light" {
        if rtl { "داكن" } else { "Dark" }
    } else if rtl {
        "فاتح"
    } else {
        "Light"
    };
    let _ = writeln!(
        out,
        "        <button type=\"button\" id=\"theme-toggle-btn\" class=\"theme-toggle-btn\">{theme_btn_label}</button>"
    );
    let _ = writeln!(out, "      </div>");
    let _ = writeln!(out, "    </header>");

    let _ = writeln!(out, "    <section id=\"export-json-box\" class=\"export-box is-hidden\">");
    let _ = writeln!(out, "      <div class=\"export-box-head\">");
    let _ = writeln!(
        out,
        "        <strong>{}</strong>",
        if rtl { "بيانات التصدير" } else { "Export Data" }
    );
    let _ = writeln!(out, "        <div class=\"header-actions\">");
    let _ = writeln!(
        out,
        "          <button type=\"button\" id=\"copy-export-btn\" class=\"ghost-btn\">{}</button>",
        if rtl { "نسخ" } else { "Copy" }
    );
    let _ = writeln!(
        out,
        "          <button type=\"button\" id=\"close-export-btn\" class=\"ghost-btn\">{}</button>",
        if rtl { "إغلاق" } else { "Close" }
    );
    let _ = writeln!(out, "        </div>");
    let _ = writeln!(out, "      </div>");
    let _ = writeln!(out, "      <pre id=\"export-json-pre\" class=\"export-pre\"></pre>");
    let _ = writeln!(out, "    </section>");

    let _ = writeln!(out, "    <section id=\"kpi-strip\" class=\"kpi-strip\"></section>");

    let _ = writeln!(
        out,
        "    <div class=\"studio-shell preset-{esc_preset}\">"
    );

    let nav_class = if ui.layout_preset == "sidebar_dashboard" {
        "app-nav"
    } else {
        "app-tabs"
    };
    let _ = writeln!(out, "      <nav class=\"{nav_class}\">");
    for (idx, entity) in all_entities.iter().enumerate() {
        let esc_entity = escape_html(&entity.name);
        let label = escape_html(&humanize_entity_label(&entity.name, rtl));
        let active_cls = if idx == 0 { " is-active" } else { "" };
        let _ = writeln!(
            out,
            "        <button type=\"button\" class=\"nav-link{active_cls}\" data-nav-target=\"entity:{esc_entity}\"><span>{label}</span><span class=\"nav-badge\" data-nav-count=\"{esc_entity}\">0</span></button>"
        );
    }
    let overview_active = if all_entities.is_empty() {
        " is-active"
    } else {
        ""
    };
    let _ = writeln!(
        out,
        "        <button type=\"button\" class=\"nav-link{overview_active}\" data-nav-target=\"overview\"><span>{}</span></button>",
        if rtl { "نظرة عامة" } else { "Overview" }
    );
    if !spec.operations.is_empty() {
        let _ = writeln!(
            out,
            "        <button type=\"button\" class=\"nav-link\" data-nav-target=\"operations\"><span>{}</span><span class=\"nav-badge\">{}</span></button>",
            if rtl { "العمليات" } else { "Operations" },
            spec.operations.len()
        );
    }
    let _ = writeln!(out, "      </nav>");

    let _ = writeln!(out, "      <main class=\"app-main\">");

    let unlinked_ops: Vec<&OperationSpec> = spec
        .operations
        .iter()
        .filter(|op| match op.input_entity.as_deref() {
            Some(name) => !all_entities.iter().any(|e| e.name == name),
            None => true,
        })
        .collect();

    if !unlinked_ops.is_empty() && all_entities.is_empty() {
        let _ = writeln!(out, "        <section class=\"app-card\">");
        let _ = writeln!(out, "          <div class=\"ops-bar\">");
        for op in &unlinked_ops {
            let esc_op = escape_html(&op.name);
            let op_label = escape_html(&humanize_operation_label(&op.name, rtl));
            let _ = writeln!(
                out,
                "            <button type=\"button\" class=\"op-btn\" data-op=\"{esc_op}\">{op_label}</button>"
            );
        }
        let _ = writeln!(out, "          </div>");
        let _ = writeln!(out, "        </section>");
    }

    for (idx, entity) in all_entities.iter().enumerate() {
        let extra_ops: Vec<&OperationSpec> = if idx == 0 {
            unlinked_ops.clone()
        } else {
            Vec::new()
        };
        match entity.kind {
            EntityKind::Struct => render_struct_ui_section(
                &mut out,
                entity,
                &spec.operations,
                &extra_ops,
                ui,
                rtl,
                idx == 0,
            ),
            EntityKind::Enum => render_enum_ui_section(
                &mut out,
                entity,
                &spec.operations,
                &extra_ops,
                ui,
                rtl,
                idx == 0,
            ),
        }
    }

    let overview_hidden = if all_entities.is_empty() {
        ""
    } else {
        " is-hidden"
    };
    let _ = writeln!(
        out,
        "        <section id=\"section-overview\" class=\"app-card{overview_hidden}\" data-panel=\"overview\">"
    );
    let _ = writeln!(out, "          <div class=\"card-head\">");
    let _ = writeln!(
        out,
        "            <h2>{}</h2>",
        if rtl { "نظرة عامة" } else { "Overview" }
    );
    let _ = writeln!(out, "          </div>");
    let _ = writeln!(out, "          <div id=\"overview-grid\" class=\"overview-grid\"></div>");
    let _ = writeln!(out, "        </section>");

    if !spec.operations.is_empty() {
        let _ = writeln!(
            out,
            "        <section id=\"section-operations\" class=\"app-card is-hidden\" data-panel=\"operations\">"
        );
        let _ = writeln!(out, "          <div class=\"card-head\">");
        let _ = writeln!(
            out,
            "            <h2>{}</h2>",
            if rtl { "العمليات" } else { "Operations" }
        );
        let _ = writeln!(out, "          </div>");
        let _ = writeln!(out, "          <div class=\"ops-runner-grid\">");
        for op in &spec.operations {
            let esc_op = escape_html(&op.name);
            let op_label = escape_html(&humanize_operation_label(&op.name, rtl));
            let target_entity = op
                .input_entity
                .as_deref()
                .or_else(|| all_entities.first().map(|e| e.name.as_str()))
                .unwrap_or("");
            let esc_target = escape_html(target_entity);
            let _ = writeln!(
                out,
                "            <div class=\"op-runner-card\" data-op-card=\"{esc_op}\">"
            );
            let _ = writeln!(out, "              <strong>{op_label}</strong>");
            if !target_entity.is_empty() {
                let target_label = escape_html(&humanize_entity_label(target_entity, rtl));
                let _ = writeln!(
                    out,
                    "              <div class=\"field-group\"><label>{}</label><select class=\"op-select\" data-op-record=\"{esc_op}\" data-op-entity=\"{esc_target}\"></select></div>",
                    target_label
                );
            }
            for param in &op.params {
                let esc_p = escape_html(&param.name);
                let p_label = escape_html(&humanize_field_label(&param.name, rtl));
                let input_type = if param.param_type.is_numeric() {
                    "number"
                } else {
                    "text"
                };
                let _ = writeln!(
                    out,
                    "              <div class=\"field-group\"><label>{p_label}</label><input type=\"{input_type}\" data-op-param=\"{esc_op}:{esc_p}\" placeholder=\"{p_label}\" /></div>"
                );
            }
            let _ = writeln!(
                out,
                "              <button type=\"button\" class=\"submit-btn op-run-btn\" data-op-run=\"{esc_op}\">{}</button>",
                if rtl { "تنفيذ" } else { "Run" }
            );
            let _ = writeln!(out, "            </div>");
        }
        let _ = writeln!(out, "          </div>");
        let _ = writeln!(
            out,
            "          <div id=\"op-result-box\" class=\"op-result-box is-hidden\" aria-live=\"polite\"></div>"
        );
        let _ = writeln!(out, "        </section>");
    }

    let _ = writeln!(out, "      </main>");
    let _ = writeln!(out, "    </div>");
    let _ = writeln!(
        out,
        "    <div id=\"app-toast\" class=\"app-toast\" aria-live=\"polite\"><span id=\"app-toast-msg\"></span><button type=\"button\" id=\"app-toast-undo\" class=\"toast-undo-btn is-hidden\">{}</button></div>",
        if rtl { "تراجع" } else { "Undo" }
    );
    let _ = writeln!(out, "  </div>");
    let _ = writeln!(out, "  <!-- [GENERATED-END: ui_layout_markup] -->");
    let _ = writeln!(out, "  <!-- [USER-UI-START: custom_ui_markup] -->");
    let _ = writeln!(out, "  <!-- Add offline custom HTML markup here. -->");
    let _ = writeln!(out, "  <!-- [USER-UI-END: custom_ui_markup] -->");
    let _ = writeln!(out, "</body>");
    let _ = writeln!(out, "</html>");
    out
}

fn render_struct_ui_section(
    out: &mut String,
    entity: &EntitySpec,
    all_ops: &[OperationSpec],
    extra_ops: &[&OperationSpec],
    ui: &UiLayoutSpec,
    rtl: bool,
    is_initially_active: bool,
) {
    let esc_entity = escape_html(&entity.name);
    let entity_label = escape_html(&humanize_entity_label(&entity.name, rtl));
    let singular_label = escape_html(&humanize_entity_singular_label(&entity.name, rtl));
    let hidden_cls = if is_initially_active { "" } else { " is-hidden" };

    let mut entity_ops: Vec<&OperationSpec> = all_ops
        .iter()
        .filter(|op| op.input_entity.as_deref() == Some(entity.name.as_str()))
        .collect();
    entity_ops.extend_from_slice(extra_ops);

    let has_bool = entity
        .fields
        .iter()
        .any(|f| matches!(unwrap_base_field_type(&f.field_type), FieldType::Bool));
    let cat_field = entity.fields.iter().find(|f| {
        matches!(unwrap_base_field_type(&f.field_type), FieldType::String)
            && matches!(f.name.as_str(), "status" | "category")
    });

    let _ = writeln!(
        out,
        "        <section id=\"section-{esc_entity}\" class=\"app-card{hidden_cls}\" data-entity-section=\"{esc_entity}\" data-panel=\"entity:{esc_entity}\">"
    );
    let _ = writeln!(out, "          <div class=\"card-head\">");
    let _ = writeln!(out, "            <div class=\"card-head-title\">");
    let _ = writeln!(out, "              <h2>{entity_label}</h2>");
    let _ = writeln!(
        out,
        "              <span class=\"item-count\" data-count-for=\"{esc_entity}\">0</span>"
    );
    let _ = writeln!(out, "            </div>");
    let _ = writeln!(
        out,
        "            <button type=\"button\" class=\"ghost-btn toggle-form-btn\" data-toggle-form=\"{esc_entity}\">{}</button>",
        if rtl { "إخفاء" } else { "Hide" }
    );
    let _ = writeln!(out, "          </div>");

    let _ = writeln!(out, "          <div class=\"entity-workspace\">");
    let _ = writeln!(
        out,
        "            <form class=\"entity-form\" data-entity=\"{esc_entity}\" novalidate>"
    );
    let _ = writeln!(
        out,
        "              <div class=\"form-title\" data-form-title-for=\"{esc_entity}\">{}</div>",
        if rtl {
            format!("إضافة {singular_label}")
        } else {
            format!("Add {singular_label}")
        }
    );
    let _ = writeln!(out, "              <div class=\"form-grid\">");
    for field in &entity.fields {
        render_field_input_html(out, &entity.name, field, rtl);
    }
    let _ = writeln!(out, "              </div>");
    let _ = writeln!(out, "              <div class=\"form-actions\">");
    let _ = writeln!(
        out,
        "                <button type=\"submit\" class=\"submit-btn\" data-submit-for=\"{esc_entity}\">{}</button>",
        if rtl { "إضافة" } else { "Add" }
    );
    let _ = writeln!(
        out,
        "                <button type=\"button\" class=\"ghost-btn cancel-edit-btn is-hidden\" data-cancel-edit=\"{esc_entity}\">{}</button>",
        if rtl { "إلغاء" } else { "Cancel" }
    );
    let _ = writeln!(
        out,
        "                <button type=\"reset\" class=\"ghost-btn\">{}</button>",
        if rtl { "مسح" } else { "Clear" }
    );
    let _ = writeln!(out, "              </div>");
    let _ = writeln!(
        out,
        "              <div class=\"form-feedback\" data-error-for=\"{esc_entity}\" role=\"alert\"></div>"
    );
    let _ = writeln!(out, "            </form>");

    let _ = writeln!(out, "            <div class=\"entity-list-panel\">");
    let _ = writeln!(out, "              <div class=\"list-toolbar\">");
    let _ = writeln!(out, "                <div class=\"search-filter-group\">");
    let _ = writeln!(out, "                  <div class=\"search-wrap\">");
    let _ = writeln!(
        out,
        "                    <input type=\"search\" class=\"search-input\" data-search-for=\"{esc_entity}\" placeholder=\"{}\" />",
        if rtl { "بحث" } else { "Search" }
    );
    let _ = writeln!(out, "                  </div>");
    if has_bool {
        let _ = writeln!(out, "                  <div class=\"filter-wrap\">");
        let _ = writeln!(
            out,
            "                    <select class=\"filter-select\" data-filter-for=\"{esc_entity}\">"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"all\">{}</option>",
            if rtl { "الكل" } else { "All" }
        );
        let _ = writeln!(
            out,
            "                      <option value=\"true\">{}</option>",
            if rtl { "نشط" } else { "Active" }
        );
        let _ = writeln!(
            out,
            "                      <option value=\"false\">{}</option>",
            if rtl { "غير نشط" } else { "Inactive" }
        );
        let _ = writeln!(out, "                    </select>");
        let _ = writeln!(out, "                  </div>");
    }
    if let Some(cf) = cat_field {
        let esc_cf = escape_html(&cf.name);
        let _ = writeln!(out, "                  <div class=\"filter-wrap\">");
        let _ = writeln!(
            out,
            "                    <select class=\"category-filter-select\" data-cat-filter=\"{esc_entity}\" data-cat-field=\"{esc_cf}\">"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"all\">{}</option>",
            if rtl { "الكل" } else { "All" }
        );
        let _ = writeln!(out, "                    </select>");
        let _ = writeln!(out, "                  </div>");
    }
    if ui.layout_preset == "card_grid" {
        let _ = writeln!(out, "                  <div class=\"filter-wrap\">");
        let _ = writeln!(
            out,
            "                    <select class=\"sort-select\" data-sort-select=\"{esc_entity}\">"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"\">{}</option>",
            if rtl { "ترتيب" } else { "Sort" }
        );
        for field in &entity.fields {
            let esc_f = escape_html(&field.name);
            let f_label = escape_html(&humanize_field_label(&field.name, rtl));
            let _ = writeln!(
                out,
                "                      <option value=\"{esc_f}:asc\">{f_label} ↑</option>"
            );
            let _ = writeln!(
                out,
                "                      <option value=\"{esc_f}:desc\">{f_label} ↓</option>"
            );
        }
        let _ = writeln!(out, "                    </select>");
        let _ = writeln!(out, "                  </div>");
    }
    let _ = writeln!(out, "                </div>");
    if !entity_ops.is_empty() {
        let _ = writeln!(out, "                <div class=\"ops-bar\">");
        for op in &entity_ops {
            let esc_op = escape_html(&op.name);
            let op_label = escape_html(&humanize_operation_label(&op.name, rtl));
            let _ = writeln!(
                out,
                "                  <button type=\"button\" class=\"op-btn\" data-op=\"{esc_op}\">{op_label}</button>"
            );
        }
        let _ = writeln!(out, "                </div>");
    }
    let _ = writeln!(out, "              </div>");

    if ui.layout_preset == "card_grid" {
        let _ = writeln!(
            out,
            "              <div class=\"entity-cards\" data-entity-cards=\"{esc_entity}\"></div>"
        );
    } else {
        let _ = writeln!(out, "              <div class=\"table-wrap\">");
        let _ = writeln!(
            out,
            "                <table class=\"entity-table\" data-entity-table=\"{esc_entity}\">"
        );
        let _ = writeln!(out, "                  <thead><tr>");
        for field in &entity.fields {
            let esc_f = escape_html(&field.name);
            let field_label = escape_html(&humanize_field_label(&field.name, rtl));
            let _ = writeln!(
                out,
                "                    <th><button type=\"button\" class=\"sort-col-btn\" data-sort-entity=\"{esc_entity}\" data-sort-field=\"{esc_f}\"><span>{field_label}</span><span class=\"sort-ind\" data-sort-ind=\"{esc_entity}:{esc_f}\"></span></button></th>"
            );
        }
        let _ = writeln!(
            out,
            "                    <th>{}</th>",
            if rtl { "إجراءات" } else { "Actions" }
        );
        let _ = writeln!(out, "                  </tr></thead>");
        let _ = writeln!(out, "                  <tbody></tbody>");
        let _ = writeln!(out, "                </table>");
        let _ = writeln!(out, "              </div>");
    }

    let _ = writeln!(
        out,
        "              <div class=\"empty-state\" data-empty-for=\"{esc_entity}\">{}</div>",
        if rtl { "لا توجد سجلات" } else { "No records" }
    );
    let _ = writeln!(
        out,
        "              <div class=\"entity-summary-bar is-hidden\" data-summary-for=\"{esc_entity}\"></div>"
    );
    let _ = writeln!(out, "            </div>");
    let _ = writeln!(out, "          </div>");
    let _ = writeln!(out, "        </section>");
}

fn render_enum_ui_section(
    out: &mut String,
    entity: &EntitySpec,
    all_ops: &[OperationSpec],
    extra_ops: &[&OperationSpec],
    ui: &UiLayoutSpec,
    rtl: bool,
    is_initially_active: bool,
) {
    let esc_entity = escape_html(&entity.name);
    let entity_label = escape_html(&humanize_entity_label(&entity.name, rtl));
    let hidden_cls = if is_initially_active { "" } else { " is-hidden" };

    let mut entity_ops: Vec<&OperationSpec> = all_ops
        .iter()
        .filter(|op| op.input_entity.as_deref() == Some(entity.name.as_str()))
        .collect();
    entity_ops.extend_from_slice(extra_ops);

    let name_label = if rtl { "القيمة" } else { "Value" };
    let active_label = if rtl { "نشط" } else { "Active" };

    let _ = writeln!(
        out,
        "        <section id=\"section-{esc_entity}\" class=\"app-card{hidden_cls}\" data-entity-section=\"{esc_entity}\" data-panel=\"entity:{esc_entity}\">"
    );
    let _ = writeln!(out, "          <div class=\"card-head\">");
    let _ = writeln!(out, "            <div class=\"card-head-title\">");
    let _ = writeln!(out, "              <h2>{entity_label}</h2>");
    let _ = writeln!(
        out,
        "              <span class=\"item-count\" data-count-for=\"{esc_entity}\">0</span>"
    );
    let _ = writeln!(out, "            </div>");
    let _ = writeln!(
        out,
        "            <button type=\"button\" class=\"ghost-btn toggle-form-btn\" data-toggle-form=\"{esc_entity}\">{}</button>",
        if rtl { "إخفاء" } else { "Hide" }
    );
    let _ = writeln!(out, "          </div>");

    let _ = writeln!(out, "          <div class=\"entity-workspace\">");
    let _ = writeln!(
        out,
        "            <form class=\"entity-form\" data-entity=\"{esc_entity}\" novalidate>"
    );
    let _ = writeln!(
        out,
        "              <div class=\"form-title\" data-form-title-for=\"{esc_entity}\">{}</div>",
        if rtl { "إضافة خيار" } else { "Add Option" }
    );
    let _ = writeln!(out, "              <div class=\"form-grid\">");
    let _ = writeln!(out, "                <div class=\"field-group\">");
    let _ = writeln!(
        out,
        "                  <label for=\"field-{esc_entity}-label\">{name_label}</label>"
    );
    let _ = writeln!(
        out,
        "                  <input id=\"field-{esc_entity}-label\" name=\"label\" type=\"text\" placeholder=\"{name_label}\" required />"
    );
    let _ = writeln!(out, "                </div>");
    let _ = writeln!(out, "                <div class=\"field-group field-check\">");
    let _ = writeln!(
        out,
        "                  <input id=\"field-{esc_entity}-is_active\" name=\"is_active\" type=\"checkbox\" checked />"
    );
    let _ = writeln!(
        out,
        "                  <label for=\"field-{esc_entity}-is_active\">{active_label}</label>"
    );
    let _ = writeln!(out, "                </div>");
    let _ = writeln!(out, "              </div>");
    let _ = writeln!(out, "              <div class=\"form-actions\">");
    let _ = writeln!(
        out,
        "                <button type=\"submit\" class=\"submit-btn\" data-submit-for=\"{esc_entity}\">{}</button>",
        if rtl { "إضافة" } else { "Add" }
    );
    let _ = writeln!(
        out,
        "                <button type=\"button\" class=\"ghost-btn cancel-edit-btn is-hidden\" data-cancel-edit=\"{esc_entity}\">{}</button>",
        if rtl { "إلغاء" } else { "Cancel" }
    );
    let _ = writeln!(
        out,
        "                <button type=\"reset\" class=\"ghost-btn\">{}</button>",
        if rtl { "مسح" } else { "Clear" }
    );
    let _ = writeln!(out, "              </div>");
    let _ = writeln!(
        out,
        "              <div class=\"form-feedback\" data-error-for=\"{esc_entity}\" role=\"alert\"></div>"
    );
    let _ = writeln!(out, "            </form>");

    let _ = writeln!(out, "            <div class=\"entity-list-panel\">");
    let _ = writeln!(out, "              <div class=\"list-toolbar\">");
    let _ = writeln!(out, "                <div class=\"search-filter-group\">");
    let _ = writeln!(out, "                  <div class=\"search-wrap\">");
    let _ = writeln!(
        out,
        "                    <input type=\"search\" class=\"search-input\" data-search-for=\"{esc_entity}\" placeholder=\"{}\" />",
        if rtl { "بحث" } else { "Search" }
    );
    let _ = writeln!(out, "                  </div>");
    let _ = writeln!(out, "                  <div class=\"filter-wrap\">");
    let _ = writeln!(
        out,
        "                    <select class=\"filter-select\" data-filter-for=\"{esc_entity}\">"
    );
    let _ = writeln!(
        out,
        "                      <option value=\"all\">{}</option>",
        if rtl { "الكل" } else { "All" }
    );
    let _ = writeln!(
        out,
        "                      <option value=\"true\">{}</option>",
        if rtl { "نشط" } else { "Active" }
    );
    let _ = writeln!(
        out,
        "                      <option value=\"false\">{}</option>",
        if rtl { "غير نشط" } else { "Inactive" }
    );
    let _ = writeln!(out, "                    </select>");
    let _ = writeln!(out, "                  </div>");
    if ui.layout_preset == "card_grid" {
        let _ = writeln!(out, "                  <div class=\"filter-wrap\">");
        let _ = writeln!(
            out,
            "                    <select class=\"sort-select\" data-sort-select=\"{esc_entity}\">"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"\">{}</option>",
            if rtl { "ترتيب" } else { "Sort" }
        );
        let _ = writeln!(
            out,
            "                      <option value=\"label:asc\">{name_label} ↑</option>"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"label:desc\">{name_label} ↓</option>"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"is_active:asc\">{active_label} ↑</option>"
        );
        let _ = writeln!(
            out,
            "                      <option value=\"is_active:desc\">{active_label} ↓</option>"
        );
        let _ = writeln!(out, "                    </select>");
        let _ = writeln!(out, "                  </div>");
    }
    let _ = writeln!(out, "                </div>");
    if !entity_ops.is_empty() {
        let _ = writeln!(out, "                <div class=\"ops-bar\">");
        for op in &entity_ops {
            let esc_op = escape_html(&op.name);
            let op_label = escape_html(&humanize_operation_label(&op.name, rtl));
            let _ = writeln!(
                out,
                "                  <button type=\"button\" class=\"op-btn\" data-op=\"{esc_op}\">{op_label}</button>"
            );
        }
        let _ = writeln!(out, "                </div>");
    }
    let _ = writeln!(out, "              </div>");

    if ui.layout_preset == "card_grid" {
        let _ = writeln!(
            out,
            "              <div class=\"entity-cards\" data-entity-cards=\"{esc_entity}\"></div>"
        );
    } else {
        let _ = writeln!(out, "              <div class=\"table-wrap\">");
        let _ = writeln!(
            out,
            "                <table class=\"entity-table\" data-entity-table=\"{esc_entity}\">"
        );
        let _ = writeln!(out, "                  <thead><tr>");
        let _ = writeln!(
            out,
            "                    <th><button type=\"button\" class=\"sort-col-btn\" data-sort-entity=\"{esc_entity}\" data-sort-field=\"label\"><span>{name_label}</span><span class=\"sort-ind\" data-sort-ind=\"{esc_entity}:label\"></span></button></th>"
        );
        let _ = writeln!(
            out,
            "                    <th><button type=\"button\" class=\"sort-col-btn\" data-sort-entity=\"{esc_entity}\" data-sort-field=\"is_active\"><span>{active_label}</span><span class=\"sort-ind\" data-sort-ind=\"{esc_entity}:is_active\"></span></button></th>"
        );
        let _ = writeln!(
            out,
            "                    <th>{}</th>",
            if rtl { "إجراءات" } else { "Actions" }
        );
        let _ = writeln!(out, "                  </tr></thead>");
        let _ = writeln!(out, "                  <tbody></tbody>");
        let _ = writeln!(out, "                </table>");
        let _ = writeln!(out, "              </div>");
    }

    let _ = writeln!(
        out,
        "              <div class=\"empty-state\" data-empty-for=\"{esc_entity}\">{}</div>",
        if rtl { "لا توجد سجلات" } else { "No records" }
    );
    let _ = writeln!(
        out,
        "              <div class=\"entity-summary-bar is-hidden\" data-summary-for=\"{esc_entity}\"></div>"
    );
    let _ = writeln!(out, "            </div>");
    let _ = writeln!(out, "          </div>");
    let _ = writeln!(out, "        </section>");
}

fn render_field_input_html(out: &mut String, entity_name: &str, field: &FieldSpec, rtl: bool) {
    let input_id = format!("field-{}-{}", entity_name, field.name);
    let esc_id = escape_html(&input_id);
    let esc_name = escape_html(&field.name);
    let label = escape_html(&humanize_field_label(&field.name, rtl));
    let base_kind = unwrap_base_field_type(&field.field_type);

    if matches!(base_kind, FieldType::Bool) {
        let _ = writeln!(out, "                <div class=\"field-group field-check\">");
        let _ = writeln!(
            out,
            "                  <input id=\"{esc_id}\" name=\"{esc_name}\" type=\"checkbox\" checked />"
        );
        let _ = writeln!(
            out,
            "                  <label for=\"{esc_id}\">{label}</label>"
        );
        let _ = writeln!(out, "                </div>");
        return;
    }

    let _ = writeln!(out, "                <div class=\"field-group\">");
    let _ = writeln!(
        out,
        "                  <label for=\"{esc_id}\">{label}</label>"
    );

    let mut attrs = Vec::new();
    match base_kind {
        FieldType::U64 => {
            attrs.push("type=\"number\"".to_string());
            attrs.push("step=\"1\"".to_string());
            let min_val = field.constraints.range_min.unwrap_or(0.0).max(0.0);
            attrs.push(format!("min=\"{min_val}\""));
            if let Some(rmax) = field.constraints.range_max {
                attrs.push(format!("max=\"{rmax}\""));
            }
            attrs.push("placeholder=\"0\"".to_string());
        }
        FieldType::I64 => {
            attrs.push("type=\"number\"".to_string());
            attrs.push("step=\"1\"".to_string());
            if let Some(rmin) = field.constraints.range_min {
                attrs.push(format!("min=\"{rmin}\""));
            }
            if let Some(rmax) = field.constraints.range_max {
                attrs.push(format!("max=\"{rmax}\""));
            }
            attrs.push("placeholder=\"0\"".to_string());
        }
        FieldType::F64 => {
            attrs.push("type=\"number\"".to_string());
            attrs.push("step=\"any\"".to_string());
            if let Some(rmin) = field.constraints.range_min {
                attrs.push(format!("min=\"{rmin}\""));
            }
            if let Some(rmax) = field.constraints.range_max {
                attrs.push(format!("max=\"{rmax}\""));
            }
            attrs.push("placeholder=\"0.00\"".to_string());
        }
        _ => {
            attrs.push("type=\"text\"".to_string());
            if let Some(min_len) = field.constraints.min_len {
                attrs.push(format!("minlength=\"{min_len}\""));
            }
            if let Some(max_len) = field.constraints.max_len {
                attrs.push(format!("maxlength=\"{max_len}\""));
            }
            attrs.push(format!("placeholder=\"{label}\""));
        }
    }

    if field.required && !field.field_type.is_option() && !field.field_type.is_vec() {
        attrs.push("required".to_string());
    }

    let _ = writeln!(
        out,
        "                  <input id=\"{esc_id}\" name=\"{esc_name}\" {} />",
        attrs.join(" ")
    );
    let _ = writeln!(out, "                </div>");
}

fn unwrap_base_field_type(ft: &FieldType) -> &FieldType {
    match ft {
        FieldType::Option(inner) | FieldType::Vec(inner) => unwrap_base_field_type(inner),
        other => other,
    }
}

fn humanize_entity_singular_label(raw: &str, rtl: bool) -> String {
    if rtl {
        let snake = raw
            .chars()
            .enumerate()
            .fold(String::new(), |mut acc, (i, c)| {
                if i > 0 && c.is_uppercase() {
                    acc.push('_');
                }
                acc.push(c.to_ascii_lowercase());
                acc
            });
        return humanize_entity_singular_ar(&snake).to_string();
    }
    split_pascal_to_words(raw)
}

pub fn render_project_ui_js(spec: &BlueprintSpec, ui: &UiLayoutSpec, lang: Lang) -> String {
    let rtl = resolve_ui_rtl(spec, ui, lang);
    let mut out = String::new();
    let _ = writeln!(out, "// [GENERATED-START: ui_offline_runtime]");
    let _ = writeln!(out, "(function () {{");
    let _ = writeln!(out, "  'use strict';");
    let _ = writeln!(out, "  const IS_RTL = {};", rtl);
    let _ = writeln!(
        out,
        "  const PROJECT_NAME = \"{}\";",
        escape_js_str(&spec.project.name)
    );
    let _ = writeln!(
        out,
        "  const PRESET = \"{}\";",
        escape_js_str(&ui.layout_preset)
    );
    let _ = writeln!(out, "  const ENTITIES = {{");

    for entity in &spec.entities {
        let _ = writeln!(out, "    \"{}\": [", escape_js_str(&entity.name));
        match entity.kind {
            EntityKind::Struct => {
                for field in &entity.fields {
                    let base_kind = match unwrap_base_field_type(&field.field_type) {
                        FieldType::Bool => "bool",
                        FieldType::U64 => "u64",
                        FieldType::I64 => "i64",
                        FieldType::F64 => "f64",
                        _ => "string",
                    };
                    let min_len = field
                        .constraints
                        .min_len
                        .map_or_else(|| "null".to_string(), |v| v.to_string());
                    let max_len = field
                        .constraints
                        .max_len
                        .map_or_else(|| "null".to_string(), |v| v.to_string());
                    let range_min = field
                        .constraints
                        .range_min
                        .map_or_else(|| "null".to_string(), |v| v.to_string());
                    let range_max = field
                        .constraints
                        .range_max
                        .map_or_else(|| "null".to_string(), |v| v.to_string());
                    let label = humanize_field_label(&field.name, rtl);
                    let _ = writeln!(
                        out,
                        "      {{ name: \"{}\", label: \"{}\", kind: \"{}\", required: {}, nonEmpty: {}, isVec: {}, isOption: {}, minLen: {}, maxLen: {}, rangeMin: {}, rangeMax: {} }},",
                        escape_js_str(&field.name),
                        escape_js_str(&label),
                        base_kind,
                        field.required,
                        field.constraints.non_empty,
                        field.field_type.is_vec(),
                        field.field_type.is_option(),
                        min_len,
                        max_len,
                        range_min,
                        range_max
                    );
                }
            }
            EntityKind::Enum => {
                let val_label = if rtl { "القيمة" } else { "Value" };
                let act_label = if rtl { "نشط" } else { "Active" };
                let _ = writeln!(
                    out,
                    "      {{ name: \"label\", label: \"{val_label}\", kind: \"string\", required: true, nonEmpty: true, isVec: false, isOption: false, minLen: 1, maxLen: 64, rangeMin: null, rangeMax: null }},"
                );
                let _ = writeln!(
                    out,
                    "      {{ name: \"is_active\", label: \"{act_label}\", kind: \"bool\", required: false, nonEmpty: false, isVec: false, isOption: false, minLen: null, maxLen: null, rangeMin: null, rangeMax: null }},"
                );
            }
        }
        let _ = writeln!(out, "    ],");
    }
    let _ = writeln!(out, "  }};");

    let _ = writeln!(out, "  const ENUM_SEEDS = {{");
    for entity in &spec.entities {
        if entity.kind != EntityKind::Enum {
            continue;
        }
        let items: Vec<String> = entity
            .variants
            .iter()
            .map(|v| format!("\"{}\"", escape_js_str(v)))
            .collect();
        let _ = writeln!(
            out,
            "    \"{}\": [{}],",
            escape_js_str(&entity.name),
            items.join(", ")
        );
    }
    let _ = writeln!(out, "  }};");

    let _ = writeln!(out, "  const ENTITY_LABELS = {{");
    for entity in &spec.entities {
        let label = humanize_entity_label(&entity.name, rtl);
        let singular = if entity.kind == EntityKind::Enum {
            if rtl { "خيار".to_string() } else { "Option".to_string() }
        } else {
            humanize_entity_singular_label(&entity.name, rtl)
        };
        let _ = writeln!(
            out,
            "    \"{}\": {{ plural: \"{}\", singular: \"{}\" }},",
            escape_js_str(&entity.name),
            escape_js_str(&label),
            escape_js_str(&singular)
        );
    }
    let _ = writeln!(out, "  }};");

    let _ = writeln!(out, "  const OPERATIONS = {{");
    for op in &spec.operations {
        let target = op
            .input_entity
            .as_deref()
            .map(escape_js_str)
            .unwrap_or_default();
        let label = humanize_operation_label(&op.name, rtl);
        let _ = writeln!(
            out,
            "    \"{}\": {{ inputEntity: \"{}\", label: \"{}\" }},",
            escape_js_str(&op.name),
            target,
            escape_js_str(&label)
        );
    }
    let _ = writeln!(out, "  }};");

    let js_runtime = r#"
  const STORAGE_KEY = 'drs_app_state_' + PROJECT_NAME;
  const ENTITY_NAMES = Object.keys(ENTITIES);
  const state = {
    records: {},
    queries: {},
    boolFilters: {},
    catFilters: {},
    sortBy: {},
    editingUid: {},
    lastUpdatedUid: {},
    nextUid: 1,
    activeNav: ENTITY_NAMES.length > 0 ? ('entity:' + ENTITY_NAMES[0]) : 'overview'
  };

  function safeReadStorage() {
    try {
      var raw = window.localStorage ? window.localStorage.getItem(STORAGE_KEY) : null;
      if (raw) return JSON.parse(raw);
    } catch (_err) {}
    if (window.__DRS_INITIAL_STATE__ && typeof window.__DRS_INITIAL_STATE__ === 'object') {
      return window.__DRS_INITIAL_STATE__;
    }
    return null;
  }

  function safeWriteStorage() {
    var payload = { records: state.records, nextUid: state.nextUid };
    try {
      if (window.localStorage) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
      }
    } catch (_err) {}
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'drs-preview-save', key: STORAGE_KEY, payload: payload }, '*');
      }
    } catch (_err) {}
  }

  function clampNumber(val, f) {
    var v = val;
    if (f.kind === 'u64' && v < 0) v = 0;
    if (f.rangeMin !== null && v < f.rangeMin) v = f.rangeMin;
    if (f.rangeMax !== null && v > f.rangeMax) v = f.rangeMax;
    if (f.kind === 'u64' || f.kind === 'i64') v = Math.round(v);
    return v;
  }

  function fitString(val, f) {
    var s = String(val || '');
    while (f.minLen !== null && s.length < f.minLen) {
      s = s + '0';
    }
    if (f.maxLen !== null && s.length > f.maxLen) {
      s = s.slice(0, f.maxLen);
    }
    return s;
  }

  function pickSeedSamples(entityName) {
    if (Object.prototype.hasOwnProperty.call(ENUM_SEEDS, entityName)) {
      return ENUM_SEEDS[entityName].map(function (v) {
        return { label: v, is_active: true };
      });
    }
    var lower = entityName.toLowerCase();
    if (IS_RTL) {
      if (lower.indexOf('product') !== -1) {
        return [
          { name: 'لوحة مفاتيح ميكانيكية', price: 245, quantity: 18, category: 'إلكترونيات', status: 'متوفر', is_active: true, sku: 'PRD-101' },
          { name: 'شاشة عمل 27 بوصة', price: 1190, quantity: 7, category: 'شاشات', status: 'متوفر', is_active: true, sku: 'PRD-102' },
          { name: 'فأرة لاسلكية مريحة', price: 135, quantity: 32, category: 'ملحقات', status: 'متوفر', is_active: true, sku: 'PRD-103' },
          { name: 'سماعة عزل ضوضاء', price: 420, quantity: 2, category: 'صوتيات', status: 'محدود', is_active: false, sku: 'PRD-104' }
        ];
      }
      if (lower.indexOf('customer') !== -1 || lower.indexOf('client') !== -1) {
        return [
          { name: 'خالد المنصور', phone: '0504812930', email: 'khaled@example.local', address: 'الرياض', is_active: true },
          { name: 'سارة العتيبي', phone: '0559184721', email: 'sara@example.local', address: 'جدة', is_active: true },
          { name: 'عبدالله القحطاني', phone: '0543309812', email: 'abdullah@example.local', address: 'الدمام', is_active: true },
          { name: 'نورة الدوسري', phone: '0567741205', email: 'noura@example.local', address: 'الخبر', is_active: false }
        ];
      }
      if (lower.indexOf('order') !== -1 || lower.indexOf('invoice') !== -1) {
        return [
          { name: 'لوحة مفاتيح ميكانيكية', title: 'طلب مكتبي', quantity: 2, price: 245, total: 490, amount: 490, status: 'مكتمل', is_active: true },
          { name: 'شاشة عمل 27 بوصة', title: 'طلب قسم التصميم', quantity: 1, price: 1190, total: 1190, amount: 1190, status: 'قيد التنفيذ', is_active: true },
          { name: 'فأرة لاسلكية مريحة', title: 'طلب ملحقات', quantity: 4, price: 135, total: 540, amount: 540, status: 'مكتمل', is_active: true }
        ];
      }
      if (lower.indexOf('task') !== -1) {
        return [
          { title: 'جرد المستودع', name: 'جرد المستودع', completed: true, is_active: true, notes: 'تمت المطابقة', tags: 'جرد' },
          { title: 'تحديث الأسعار', name: 'تحديث الأسعار', completed: false, is_active: true, notes: 'قيد المراجعة', tags: 'مبيعات' },
          { title: 'التقرير المالي', name: 'التقرير المالي', completed: true, is_active: true, notes: 'معتمد', tags: 'مالية' },
          { title: 'شحنات العملاء', name: 'شحنات العملاء', completed: false, is_active: false, notes: 'مجدول', tags: 'شحن' }
        ];
      }
      if (lower.indexOf('ledger') !== -1 || lower.indexOf('entry') !== -1) {
        return [
          { entry_id: 'REF-1001', name: 'أجهزة مكتبية', amount_cents: 45000, tags: 'مشتريات', is_active: true },
          { entry_id: 'REF-1002', name: 'مبيعات التجزئة', amount_cents: 82500, tags: 'إيرادات', is_active: true },
          { entry_id: 'REF-1003', name: 'صيانة أجهزة', amount_cents: 19000, tags: 'تشغيل', is_active: true }
        ];
      }
      if (lower.indexOf('employee') !== -1) {
        return [
          { name: 'أحمد السالم', phone: '0501122334', email: 'ahmed@example.local', status: 'نشط', is_active: true },
          { name: 'ريم الحربي', phone: '0552233445', email: 'reem@example.local', status: 'نشط', is_active: true },
          { name: 'فيصل الشمري', phone: '0543344556', email: 'faisal@example.local', status: 'إجازة', is_active: false }
        ];
      }
      if (lower.indexOf('book') !== -1) {
        return [
          { title: 'هندسة البرمجيات', name: 'د. طارق منصور', price: 95, quantity: 12, is_active: true },
          { title: 'تصميم الأنظمة', name: 'م. هدى الشريف', price: 120, quantity: 8, is_active: true },
          { title: 'مدخل الخوارزميات', name: 'د. مازن العلي', price: 140, quantity: 5, is_active: true }
        ];
      }
      return [
        { name: 'سجل رئيسي', title: 'بيان أول', entry_id: 'REC-101', price: 350, amount: 350, quantity: 12, weight: 2.5, speed: 15, is_active: true, completed: true, status: 'نشط' },
        { name: 'سجل ثاني', title: 'بيان ثاني', entry_id: 'REC-102', price: 620, amount: 620, quantity: 6, weight: 4.0, speed: 22, is_active: true, completed: false, status: 'نشط' },
        { name: 'سجل ثالث', title: 'بيان ثالث', entry_id: 'REC-103', price: 180, amount: 180, quantity: 20, weight: 1.8, speed: 9, is_active: false, completed: true, status: 'مؤرشف' }
      ];
    }

    if (lower.indexOf('product') !== -1) {
      return [
        { name: 'Mechanical Keyboard', price: 129, quantity: 18, category: 'Peripherals', status: 'In Stock', is_active: true, sku: 'PRD-101' },
        { name: '27-inch Monitor', price: 449, quantity: 7, category: 'Displays', status: 'In Stock', is_active: true, sku: 'PRD-102' },
        { name: 'Wireless Mouse', price: 65, quantity: 32, category: 'Accessories', status: 'In Stock', is_active: true, sku: 'PRD-103' },
        { name: 'Studio Headset', price: 199, quantity: 2, category: 'Audio', status: 'Low Stock', is_active: false, sku: 'PRD-104' }
      ];
    }
    if (lower.indexOf('task') !== -1) {
      return [
        { title: 'Audit inventory', name: 'Audit inventory', completed: true, is_active: true, notes: 'Verified', tags: 'ops' },
        { title: 'Update price sheet', name: 'Update price sheet', completed: false, is_active: true, notes: 'Pending', tags: 'sales' },
        { title: 'Quarterly report', name: 'Quarterly report', completed: true, is_active: true, notes: 'Ready', tags: 'finance' }
      ];
    }
    return [
      { name: 'Record Alpha', title: 'Entry Alpha', entry_id: 'REC-101', price: 240, amount: 240, amount_cents: 24000, quantity: 12, phone: '555-0141', email: 'ops@example.local', is_active: true, completed: true, tags: 'core' },
      { name: 'Record Beta', title: 'Entry Beta', entry_id: 'REC-102', price: 510, amount: 510, amount_cents: 51000, quantity: 6, phone: '555-0182', email: 'audit@example.local', is_active: true, completed: false, tags: 'audit' },
      { name: 'Record Gamma', title: 'Entry Gamma', entry_id: 'REC-103', price: 120, amount: 120, amount_cents: 12000, quantity: 20, phone: '555-0199', email: 'archive@example.local', is_active: false, completed: true, tags: 'archive' }
    ];
  }

  function defaultFieldValue(f, idx) {
    var key = f.name;
    if (f.kind === 'bool') return idx < 2;
    if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
      if (key === 'id') return clampNumber(idx + 1, f);
      if (key.indexOf('price') !== -1 || key.indexOf('amount') !== -1 || key.indexOf('total') !== -1) {
        return clampNumber((idx + 1) * 150, f);
      }
      if (key.indexOf('qty') !== -1 || key.indexOf('quantity') !== -1 || key.indexOf('stock') !== -1 || key.indexOf('count') !== -1) {
        return clampNumber((idx + 1) * 5, f);
      }
      return clampNumber((idx + 1) * 10, f);
    }
    if (key.indexOf('phone') !== -1) return fitString('050123456' + String(idx + 1), f);
    if (key.indexOf('email') !== -1) return fitString('user' + String(idx + 1) + '@example.local', f);
    if (key.indexOf('id') !== -1 || key.indexOf('code') !== -1 || key.indexOf('sku') !== -1) {
      return fitString('REF-' + String(101 + idx), f);
    }
    return fitString((f.label || (IS_RTL ? 'بيان' : 'Item')) + ' ' + String(idx + 1), f);
  }

  function buildSeedRecords(entityName) {
    var fields = ENTITIES[entityName] || [];
    var samples = pickSeedSamples(entityName);
    return samples.map(function (sample, idx) {
      var rec = { _uid: state.nextUid++ };
      fields.forEach(function (f) {
        var key = f.name;
        if (Object.prototype.hasOwnProperty.call(sample, key)) {
          if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
            rec[key] = clampNumber(Number(sample[key]), f);
          } else if (f.kind === 'bool') {
            rec[key] = Boolean(sample[key]);
          } else {
            rec[key] = fitString(sample[key], f);
          }
          return;
        }
        rec[key] = defaultFieldValue(f, idx);
      });
      return rec;
    });
  }

  function resetAllSeedData(notify) {
    state.nextUid = 1;
    ENTITY_NAMES.forEach(function (name) {
      state.records[name] = buildSeedRecords(name);
      state.queries[name] = '';
      state.boolFilters[name] = 'all';
      state.catFilters[name] = 'all';
      state.sortBy[name] = null;
      state.editingUid[name] = null;
    });
    safeWriteStorage();
    renderAll();
    if (notify) {
      showToast(IS_RTL ? 'تمت إعادة الضبط' : 'Data reset');
    }
  }

  function initState() {
    var saved = safeReadStorage();
    var loadedAny = false;
    if (saved && saved.records && typeof saved.records === 'object') {
      var maxUid = Number(saved.nextUid) || 1;
      ENTITY_NAMES.forEach(function (name) {
        var fields = ENTITIES[name] || [];
        if (Array.isArray(saved.records[name])) {
          loadedAny = true;
          state.records[name] = saved.records[name].map(function (r, idx) {
            var copy = Object.assign({}, r);
            if (!copy._uid) copy._uid = maxUid++;
            else if (Number(copy._uid) >= maxUid) maxUid = Number(copy._uid) + 1;
            fields.forEach(function (f) {
              if (!Object.prototype.hasOwnProperty.call(copy, f.name)) {
                copy[f.name] = defaultFieldValue(f, idx);
              }
            });
            return copy;
          });
        } else {
          state.records[name] = buildSeedRecords(name);
        }
        state.queries[name] = '';
        state.boolFilters[name] = 'all';
        state.catFilters[name] = 'all';
        state.sortBy[name] = null;
        state.editingUid[name] = null;
      });
      state.nextUid = Math.max(state.nextUid, maxUid);
    }
    if (!loadedAny) {
      resetAllSeedData(false);
    }
  }

  var toastTimer = null;
  var undoHandler = null;
  function showToast(msg, onUndo) {
    var toastEl = document.getElementById('app-toast');
    var msgEl = document.getElementById('app-toast-msg');
    var undoBtn = document.getElementById('app-toast-undo');
    if (!toastEl || !msgEl) return;
    msgEl.textContent = msg;
    undoHandler = typeof onUndo === 'function' ? onUndo : null;
    if (undoBtn) {
      if (undoHandler) undoBtn.classList.remove('is-hidden');
      else undoBtn.classList.add('is-hidden');
    }
    toastEl.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('is-visible');
      undoHandler = null;
    }, onUndo ? 4800 : 2400);
  }

  var undoBtnEl = document.getElementById('app-toast-undo');
  if (undoBtnEl) {
    undoBtnEl.addEventListener('click', function () {
      if (undoHandler) {
        var fn = undoHandler;
        undoHandler = null;
        fn();
        var toastEl = document.getElementById('app-toast');
        if (toastEl) toastEl.classList.remove('is-visible');
      }
    });
  }

  function formatNumber(n) {
    if (!Number.isFinite(n)) return '0';
    if (Number.isInteger(n)) return n.toLocaleString(IS_RTL ? 'ar-EG' : 'en-US');
    return n.toLocaleString(IS_RTL ? 'ar-EG' : 'en-US', { maximumFractionDigits: 2 });
  }

  function formatCellValue(field, value) {
    if (field.kind === 'bool') {
      if (IS_RTL) return value ? 'نعم' : 'لا';
      return value ? 'Yes' : 'No';
    }
    return String(value === undefined || value === null ? '' : value);
  }

  function computeEntityMetrics(entityName, rows) {
    var fields = ENTITIES[entityName] || [];
    var priceField = fields.find(function (f) { return f.name === 'price' || f.name === 'amount' || f.name === 'total' || f.name === 'amount_cents'; });
    var qtyField = fields.find(function (f) { return f.name === 'quantity' || f.name === 'stock' || f.name === 'count'; });
    var boolField = fields.find(function (f) { return f.kind === 'bool'; });

    var totalValue = 0;
    var totalQty = 0;
    var activeCount = 0;
    var lowStock = 0;

    rows.forEach(function (row) {
      var p = priceField ? Number(row[priceField.name] || 0) : 0;
      var q = qtyField ? Number(row[qtyField.name] || 0) : 1;
      if (priceField) {
        totalValue += qtyField && priceField.name === 'price' ? (p * q) : p;
      }
      if (qtyField) {
        totalQty += q;
        if (q <= 3) lowStock += 1;
      }
      if (boolField && row[boolField.name]) activeCount += 1;
    });

    return {
      count: rows.length,
      hasValue: Boolean(priceField),
      totalValue: totalValue,
      hasQty: Boolean(qtyField),
      totalQty: totalQty,
      lowStock: lowStock,
      hasBool: Boolean(boolField),
      activeCount: activeCount
    };
  }

  function renderKpiStrip() {
    var strip = document.getElementById('kpi-strip');
    if (!strip) return;
    strip.textContent = '';

    var totalRecords = 0;
    var grandValue = 0;
    var hasAnyValue = false;
    var totalActive = 0;
    var totalWithBool = 0;
    var totalLowStock = 0;
    var hasAnyQty = false;

    ENTITY_NAMES.forEach(function (name) {
      var rows = state.records[name] || [];
      totalRecords += rows.length;
      var m = computeEntityMetrics(name, rows);
      if (m.hasValue) {
        hasAnyValue = true;
        grandValue += m.totalValue;
      }
      if (m.hasQty) {
        hasAnyQty = true;
        totalLowStock += m.lowStock;
      }
      if (m.hasBool) {
        totalActive += m.activeCount;
        totalWithBool += m.count;
      }
    });

    var cards = [
      { label: IS_RTL ? 'إجمالي السجلات' : 'Total Records', value: formatNumber(totalRecords) }
    ];
    if (hasAnyValue) {
      cards.push({ label: IS_RTL ? 'القيمة الإجمالية' : 'Total Value', value: formatNumber(grandValue) });
    }
    if (totalWithBool > 0) {
      cards.push({
        label: IS_RTL ? 'العناصر النشطة' : 'Active Items',
        value: formatNumber(totalActive) + ' / ' + formatNumber(totalWithBool)
      });
    }
    if (hasAnyQty) {
      cards.push({ label: IS_RTL ? 'نقص المخزون' : 'Low Stock', value: formatNumber(totalLowStock) });
    } else {
      cards.push({ label: IS_RTL ? 'الأقسام' : 'Sections', value: formatNumber(ENTITY_NAMES.length) });
    }

    cards.forEach(function (c) {
      var card = document.createElement('div');
      card.className = 'kpi-card';
      var lbl = document.createElement('span');
      lbl.className = 'kpi-label';
      lbl.textContent = c.label;
      var val = document.createElement('strong');
      val.className = 'kpi-value';
      val.textContent = c.value;
      card.appendChild(lbl);
      card.appendChild(val);
      strip.appendChild(card);
    });
  }

  function renderOverviewPanel() {
    var grid = document.getElementById('overview-grid');
    if (!grid) return;
    grid.textContent = '';

    ENTITY_NAMES.forEach(function (name) {
      var rows = state.records[name] || [];
      var m = computeEntityMetrics(name, rows);
      var card = document.createElement('div');
      card.className = 'overview-entity-card';

      var title = document.createElement('strong');
      title.textContent = (ENTITY_LABELS[name] && ENTITY_LABELS[name].plural) || name;
      card.appendChild(title);

      var line1 = document.createElement('div');
      line1.className = 'entity-card-row';
      var l1a = document.createElement('span');
      l1a.className = 'entity-card-label';
      l1a.textContent = IS_RTL ? 'العدد' : 'Count';
      var l1b = document.createElement('strong');
      l1b.textContent = formatNumber(m.count);
      line1.appendChild(l1a);
      line1.appendChild(l1b);
      card.appendChild(line1);

      if (m.hasValue) {
        var line2 = document.createElement('div');
        line2.className = 'entity-card-row';
        var l2a = document.createElement('span');
        l2a.className = 'entity-card-label';
        l2a.textContent = IS_RTL ? 'المجموع' : 'Total';
        var l2b = document.createElement('strong');
        l2b.textContent = formatNumber(m.totalValue);
        line2.appendChild(l2a);
        line2.appendChild(l2b);
        card.appendChild(line2);
      }

      if (m.hasBool) {
        var line3 = document.createElement('div');
        line3.className = 'entity-card-row';
        var l3a = document.createElement('span');
        l3a.className = 'entity-card-label';
        l3a.textContent = IS_RTL ? 'نشط' : 'Active';
        var l3b = document.createElement('strong');
        l3b.textContent = formatNumber(m.activeCount);
        line3.appendChild(l3a);
        line3.appendChild(l3b);
        card.appendChild(line3);
      }

      var openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'ghost-btn';
      openBtn.textContent = IS_RTL ? 'فتح' : 'Open';
      openBtn.addEventListener('click', function () {
        setActiveNav('entity:' + name);
      });
      card.appendChild(openBtn);
      grid.appendChild(card);
    });
  }

  function populateOperationSelects() {
    document.querySelectorAll('select[data-op-record]').forEach(function (sel) {
      var entityName = sel.getAttribute('data-op-entity') || '';
      var rows = state.records[entityName] || [];
      var fields = ENTITIES[entityName] || [];
      var displayField = fields.find(function (f) { return f.kind === 'string'; }) || fields[0];
      var prevVal = sel.value;
      sel.textContent = '';

      if (rows.length === 0) {
        var emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = IS_RTL ? 'لا توجد سجلات' : 'No records';
        sel.appendChild(emptyOpt);
        return;
      }

      rows.forEach(function (row, idx) {
        var opt = document.createElement('option');
        opt.value = String(row._uid);
        var label = displayField ? String(row[displayField.name] || '') : '';
        opt.textContent = label || ('#' + String(idx + 1));
        sel.appendChild(opt);
      });
      if (prevVal) sel.value = prevVal;
    });
  }

  function startEditRecord(entityName, uid) {
    var rows = state.records[entityName] || [];
    var row = rows.find(function (r) { return r._uid === uid; });
    var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
    if (!row || !form) return;

    state.editingUid[entityName] = uid;
    form.classList.remove('is-collapsed');
    form.classList.add('is-editing');

    var toggleBtn = document.querySelector('.toggle-form-btn[data-toggle-form="' + entityName + '"]');
    if (toggleBtn) toggleBtn.textContent = IS_RTL ? 'إخفاء' : 'Hide';

    var fields = ENTITIES[entityName] || [];
    fields.forEach(function (f) {
      var input = form.elements.namedItem(f.name);
      if (!input) return;
      if (f.kind === 'bool') input.checked = Boolean(row[f.name]);
      else input.value = row[f.name] === undefined || row[f.name] === null ? '' : String(row[f.name]);
    });

    var singular = (ENTITY_LABELS[entityName] && ENTITY_LABELS[entityName].singular) || entityName;
    var titleEl = document.querySelector('[data-form-title-for="' + entityName + '"]');
    if (titleEl) titleEl.textContent = (IS_RTL ? 'تعديل ' : 'Edit ') + singular;

    var submitBtn = document.querySelector('[data-submit-for="' + entityName + '"]');
    if (submitBtn) submitBtn.textContent = IS_RTL ? 'حفظ التعديل' : 'Update';

    var cancelBtn = document.querySelector('[data-cancel-edit="' + entityName + '"]');
    if (cancelBtn) cancelBtn.classList.remove('is-hidden');

    var fbEl = form.querySelector('.form-feedback');
    if (fbEl) {
      fbEl.className = 'form-feedback';
      fbEl.textContent = '';
    }
    setActiveNav('entity:' + entityName);
    var firstInput = form.querySelector('input');
    if (firstInput) firstInput.focus();
  }

  function cancelEditRecord(entityName) {
    var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
    state.editingUid[entityName] = null;
    if (!form) return;
    form.classList.remove('is-editing');
    form.reset();

    var singular = (ENTITY_LABELS[entityName] && ENTITY_LABELS[entityName].singular) || entityName;
    var titleEl = document.querySelector('[data-form-title-for="' + entityName + '"]');
    if (titleEl) titleEl.textContent = (IS_RTL ? 'إضافة ' : 'Add ') + singular;

    var submitBtn = document.querySelector('[data-submit-for="' + entityName + '"]');
    if (submitBtn) submitBtn.textContent = IS_RTL ? 'إضافة' : 'Add';

    var cancelBtn = document.querySelector('[data-cancel-edit="' + entityName + '"]');
    if (cancelBtn) cancelBtn.classList.add('is-hidden');
  }

  function deleteRecordWithUndo(entityName, uid) {
    var rows = state.records[entityName] || [];
    var idx = rows.findIndex(function (r) { return r._uid === uid; });
    if (idx === -1) return;
    var removed = rows.splice(idx, 1)[0];
    if (state.editingUid[entityName] === uid) cancelEditRecord(entityName);
    safeWriteStorage();
    renderAll();

    showToast(IS_RTL ? 'تم الحذف' : 'Deleted', function () {
      var list = state.records[entityName] || [];
      var insertAt = Math.min(idx, list.length);
      list.splice(insertAt, 0, removed);
      state.lastUpdatedUid[entityName] = removed._uid;
      safeWriteStorage();
      renderAll();
      showToast(IS_RTL ? 'تم التراجع' : 'Restored');
    });
  }

  function syncCategoryFilterOptions(entityName, rows) {
    var catSel = document.querySelector('[data-cat-filter="' + entityName + '"]');
    if (!catSel) return;
    var fieldName = catSel.getAttribute('data-cat-field') || '';
    if (!fieldName) return;
    var prev = state.catFilters[entityName] || 'all';
    var seen = {};
    var values = [];
    rows.forEach(function (r) {
      var val = String(r[fieldName] || '').trim();
      if (val && !seen[val]) {
        seen[val] = true;
        values.push(val);
      }
    });
    catSel.textContent = '';
    var allOpt = document.createElement('option');
    allOpt.value = 'all';
    allOpt.textContent = IS_RTL ? 'الكل' : 'All';
    catSel.appendChild(allOpt);
    values.forEach(function (v) {
      var opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      catSel.appendChild(opt);
    });
    catSel.value = seen[prev] ? prev : 'all';
    if (!seen[prev]) state.catFilters[entityName] = 'all';
  }

  function sortRows(rows, fields, sortSpec) {
    if (!sortSpec || !sortSpec.field) return rows;
    var fieldDef = fields.find(function (f) { return f.name === sortSpec.field; });
    var mult = sortSpec.dir === 'desc' ? -1 : 1;
    var sorted = rows.slice();
    sorted.sort(function (a, b) {
      var va = a[sortSpec.field];
      var vb = b[sortSpec.field];
      if (fieldDef && (fieldDef.kind === 'u64' || fieldDef.kind === 'i64' || fieldDef.kind === 'f64')) {
        var na = Number(va || 0);
        var nb = Number(vb || 0);
        return (na - nb) * mult;
      }
      if (fieldDef && fieldDef.kind === 'bool') {
        return ((va ? 1 : 0) - (vb ? 1 : 0)) * mult;
      }
      return String(va === undefined || va === null ? '' : va)
        .localeCompare(String(vb === undefined || vb === null ? '' : vb), IS_RTL ? 'ar' : 'en') * mult;
    });
    return sorted;
  }

  function renderEntityView(entityName) {
    var fields = ENTITIES[entityName] || [];
    var rows = state.records[entityName] || [];
    syncCategoryFilterOptions(entityName, rows);

    var q = (state.queries[entityName] || '').trim().toLowerCase();
    var bFilter = state.boolFilters[entityName] || 'all';
    var cFilter = state.catFilters[entityName] || 'all';
    var primaryBool = fields.find(function (f) { return f.kind === 'bool'; });
    var catEl = document.querySelector('[data-cat-filter="' + entityName + '"]');
    var catFieldName = catEl ? (catEl.getAttribute('data-cat-field') || '') : '';

    var navBadge = document.querySelector('[data-nav-count="' + entityName + '"]');
    if (navBadge) navBadge.textContent = String(rows.length);

    var filtered = rows.filter(function (row) {
      if (primaryBool && bFilter !== 'all') {
        if (Boolean(row[primaryBool.name]) !== (bFilter === 'true')) return false;
      }
      if (catFieldName && cFilter !== 'all') {
        if (String(row[catFieldName] || '').trim() !== cFilter) return false;
      }
      if (!q) return true;
      return fields.some(function (f) {
        return formatCellValue(f, row[f.name]).toLowerCase().indexOf(q) !== -1;
      });
    });

    var sortSpec = state.sortBy[entityName];
    filtered = sortRows(filtered, fields, sortSpec);

    document.querySelectorAll('[data-sort-ind^="' + entityName + ':"]').forEach(function (ind) {
      var parts = (ind.getAttribute('data-sort-ind') || '').split(':');
      var fName = parts[1] || '';
      if (sortSpec && sortSpec.field === fName) {
        ind.textContent = sortSpec.dir === 'asc' ? '▲' : '▼';
      } else {
        ind.textContent = '';
      }
    });

    var countEl = document.querySelector('[data-count-for="' + entityName + '"]');
    if (countEl) countEl.textContent = formatNumber(filtered.length);

    var emptyEl = document.querySelector('[data-empty-for="' + entityName + '"]');
    if (emptyEl) emptyEl.style.display = filtered.length === 0 ? 'block' : 'none';

    var summaryEl = document.querySelector('[data-summary-for="' + entityName + '"]');
    if (summaryEl) {
      var metrics = computeEntityMetrics(entityName, filtered);
      var summaryItems = [];
      if (metrics.hasValue) {
        summaryItems.push({ label: IS_RTL ? 'الإجمالي: ' : 'Total: ', val: formatNumber(metrics.totalValue) });
      }
      if (metrics.hasQty) {
        summaryItems.push({ label: IS_RTL ? 'الكمية: ' : 'Qty: ', val: formatNumber(metrics.totalQty) });
      }
      if (metrics.hasBool) {
        summaryItems.push({ label: IS_RTL ? 'نشط: ' : 'Active: ', val: formatNumber(metrics.activeCount) });
      }
      summaryEl.textContent = '';
      if (summaryItems.length > 0 && filtered.length > 0) {
        summaryItems.forEach(function (item, idx) {
          if (idx > 0) summaryEl.appendChild(document.createTextNode(' · '));
          var wrapSpan = document.createElement('span');
          wrapSpan.appendChild(document.createTextNode(item.label));
          var strongEl = document.createElement('strong');
          strongEl.textContent = item.val;
          wrapSpan.appendChild(strongEl);
          summaryEl.appendChild(wrapSpan);
        });
        summaryEl.classList.remove('is-hidden');
      } else {
        summaryEl.classList.add('is-hidden');
      }
    }

    var updatedUid = state.lastUpdatedUid[entityName];

    function buildBoolToggle(f, row) {
      var badge = document.createElement('button');
      badge.type = 'button';
      var isYes = Boolean(row[f.name]);
      badge.className = 'status-toggle-btn ' + (isYes ? 'is-yes' : 'is-no');
      badge.textContent = formatCellValue(f, isYes);
      badge.addEventListener('click', function () {
        row[f.name] = !Boolean(row[f.name]);
        state.lastUpdatedUid[entityName] = row._uid;
        safeWriteStorage();
        renderAll();
        showToast(IS_RTL ? 'تم التحديث' : 'Updated');
      });
      return badge;
    }

    function buildActions(row) {
      var wrap = document.createElement('div');
      wrap.className = 'row-actions';
      var editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'row-edit-btn';
      editBtn.textContent = IS_RTL ? 'تعديل' : 'Edit';
      editBtn.addEventListener('click', function () {
        startEditRecord(entityName, row._uid);
      });
      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'row-del-btn';
      delBtn.textContent = IS_RTL ? 'حذف' : 'Delete';
      delBtn.addEventListener('click', function () {
        deleteRecordWithUndo(entityName, row._uid);
      });
      wrap.appendChild(editBtn);
      wrap.appendChild(delBtn);
      return wrap;
    }

    if (PRESET === 'card_grid') {
      var grid = document.querySelector('[data-entity-cards="' + entityName + '"]');
      if (!grid) return;
      grid.textContent = '';
      filtered.forEach(function (row) {
        var card = document.createElement('article');
        card.className = 'entity-card row-enter' + (row._uid === updatedUid ? ' row-updated' : '');
        fields.forEach(function (f) {
          var rowEl = document.createElement('div');
          rowEl.className = 'entity-card-row';
          var lbl = document.createElement('span');
          lbl.className = 'entity-card-label';
          lbl.textContent = f.label || f.name;
          rowEl.appendChild(lbl);
          if (f.kind === 'bool') {
            rowEl.appendChild(buildBoolToggle(f, row));
          } else {
            var val = document.createElement('strong');
            val.textContent = formatCellValue(f, row[f.name]);
            rowEl.appendChild(val);
          }
          card.appendChild(rowEl);
        });
        card.appendChild(buildActions(row));
        grid.appendChild(card);
      });
      state.lastUpdatedUid[entityName] = null;
      return;
    }

    var tbody = document.querySelector('[data-entity-table="' + entityName + '"] tbody');
    if (!tbody) return;
    tbody.textContent = '';
    filtered.forEach(function (row) {
      var tr = document.createElement('tr');
      tr.className = 'row-enter' + (row._uid === updatedUid ? ' row-updated' : '');
      fields.forEach(function (f) {
        var td = document.createElement('td');
        if (f.kind === 'bool') {
          td.appendChild(buildBoolToggle(f, row));
        } else {
          td.textContent = formatCellValue(f, row[f.name]);
        }
        tr.appendChild(td);
      });
      var actionTd = document.createElement('td');
      actionTd.appendChild(buildActions(row));
      tr.appendChild(actionTd);
      tbody.appendChild(tr);
    });
    state.lastUpdatedUid[entityName] = null;
  }

  function renderAll() {
    ENTITY_NAMES.forEach(renderEntityView);
    renderKpiStrip();
    renderOverviewPanel();
    populateOperationSelects();
  }

  function setActiveNav(target) {
    state.activeNav = target;
    document.querySelectorAll('[data-nav-target]').forEach(function (btn) {
      if (btn.getAttribute('data-nav-target') === target) btn.classList.add('is-active');
      else btn.classList.remove('is-active');
    });
    document.querySelectorAll('[data-panel]').forEach(function (sec) {
      if (sec.getAttribute('data-panel') === target) sec.classList.remove('is-hidden');
      else sec.classList.add('is-hidden');
    });
  }

  function applyOrderInventorySideEffects(entityName, record, isNew) {
    if (!isNew) return null;
    if (entityName.toLowerCase().indexOf('order') === -1) return null;
    var prodEntity = ENTITY_NAMES.find(function (n) {
      var l = n.toLowerCase();
      return l === 'product' || l === 'item' || l === 'warehouseitem' || l === 'inventoryitem';
    });
    if (!prodEntity) return null;
    var products = state.records[prodEntity] || [];
    if (products.length === 0) return null;

    var orderQty = Number(record.quantity || record.qty || record.count || 1);
    if (!Number.isFinite(orderQty) || orderQty <= 0) orderQty = 1;

    var searchName = String(record.product || record.name || record.title || '').trim().toLowerCase();
    var targetProd = products.find(function (p) {
      var pn = String(p.name || p.title || '').trim().toLowerCase();
      return searchName && pn && (pn.indexOf(searchName) !== -1 || searchName.indexOf(pn) !== -1);
    }) || products[0];

    if (!targetProd) return null;
    var qtyKey = Object.prototype.hasOwnProperty.call(targetProd, 'quantity') ? 'quantity'
      : Object.prototype.hasOwnProperty.call(targetProd, 'stock') ? 'stock' : null;
    if (qtyKey) {
      var available = Number(targetProd[qtyKey] || 0);
      if (available < orderQty) {
        return {
          error: IS_RTL
            ? 'المخزون غير كافٍ (' + String(available) + ')'
            : 'Insufficient stock (' + String(available) + ')'
        };
      }
      targetProd[qtyKey] = available - orderQty;
      if (targetProd[qtyKey] === 0 && Object.prototype.hasOwnProperty.call(targetProd, 'is_active')) {
        targetProd.is_active = false;
      }
    }
    var unitPrice = Number(targetProd.price || 0);
    if (unitPrice > 0) {
      if (Object.prototype.hasOwnProperty.call(record, 'total') && (!record.total || Number(record.total) === 0)) {
        record.total = unitPrice * orderQty;
      }
      if (Object.prototype.hasOwnProperty.call(record, 'amount') && (!record.amount || Number(record.amount) === 0)) {
        record.amount = unitPrice * orderQty;
      }
    }
    return { updatedProduct: targetProd.name || prodEntity };
  }

  function validateRecordObject(entityName, rawObj, existingRows) {
    var fields = ENTITIES[entityName] || [];
    var record = {};
    for (var i = 0; i < fields.length; i += 1) {
      var f = fields[i];
      var fname = f.label || f.name;
      if (f.kind === 'bool') {
        record[f.name] = Boolean(rawObj[f.name]);
        continue;
      }
      var raw = String(rawObj[f.name] === undefined || rawObj[f.name] === null ? '' : rawObj[f.name]).trim();
      if (f.name === 'id' && raw.length === 0 && (f.kind === 'u64' || f.kind === 'i64')) {
        var maxId = existingRows.reduce(function (acc, r) { return Math.max(acc, Number(r.id || 0)); }, 0);
        record[f.name] = maxId + 1;
        continue;
      }
      if (f.required && !f.isOption && !f.isVec && raw.length === 0) {
        return { error: (IS_RTL ? 'يرجى إدخال ' : 'Enter ') + fname };
      }
      if (f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64') {
        if (raw.length === 0) {
          record[f.name] = 0;
          continue;
        }
        var num = Number(raw);
        if (!Number.isFinite(num)) {
          return { error: (IS_RTL ? 'رقم غير صحيح: ' : 'Invalid number: ') + fname };
        }
        if ((f.kind === 'u64' || f.kind === 'i64') && !Number.isInteger(num)) {
          return { error: (IS_RTL ? 'عدد صحيح فقط: ' : 'Integer only: ') + fname };
        }
        if (f.kind === 'u64' && num < 0) {
          return { error: (IS_RTL ? 'قيمة غير سالبة: ' : 'Non-negative: ') + fname };
        }
        if (f.rangeMin !== null && num < f.rangeMin) {
          return { error: fname + ' ≥ ' + String(f.rangeMin) };
        }
        if (f.rangeMax !== null && num > f.rangeMax) {
          return { error: fname + ' ≤ ' + String(f.rangeMax) };
        }
        record[f.name] = num;
      } else {
        if (f.nonEmpty && raw.length === 0) {
          return { error: (IS_RTL ? 'مطلوب: ' : 'Required: ') + fname };
        }
        if (f.minLen !== null && raw.length > 0 && raw.length < f.minLen) {
          return { error: fname + (IS_RTL ? ' قصير جداً' : ' too short') };
        }
        if (f.maxLen !== null && raw.length > f.maxLen) {
          return { error: fname + (IS_RTL ? ' طويل جداً' : ' too long') };
        }
        record[f.name] = raw;
      }
    }
    return { record: record };
  }

  function validateAndBuildRecord(form, entityName) {
    var fields = ENTITIES[entityName] || [];
    var rows = state.records[entityName] || [];
    var rawObj = {};
    fields.forEach(function (f) {
      var input = form.elements.namedItem(f.name);
      if (!input) return;
      rawObj[f.name] = f.kind === 'bool' ? Boolean(input.checked) : input.value;
    });
    return validateRecordObject(entityName, rawObj, rows);
  }

  function showOpResult(text) {
    var box = document.getElementById('op-result-box');
    if (box) {
      box.textContent = text;
      box.classList.remove('is-hidden');
    }
  }

  function executeOperation(opName, targetUid, paramInputs) {
    var meta = OPERATIONS[opName] || { inputEntity: '', label: opName };
    var entityName = meta.inputEntity || ENTITY_NAMES[0] || '';
    var rows = state.records[entityName] || [];
    var fields = ENTITIES[entityName] || [];
    var hasParamValues = paramInputs && Object.keys(paramInputs).some(function (k) {
      return String(paramInputs[k] || '').trim().length > 0;
    });

    if (opName.indexOf('create_') === 0 || opName.indexOf('add_') === 0) {
      if (hasParamValues && entityName) {
        var newObj = Object.assign({}, paramInputs);
        var built = validateRecordObject(entityName, newObj, rows);
        if (built.error) {
          showOpResult(built.error);
          showToast(built.error);
          return;
        }
        var se = applyOrderInventorySideEffects(entityName, built.record, true);
        if (se && se.error) {
          showOpResult(se.error);
          showToast(se.error);
          return;
        }
        var createdUid = state.nextUid++;
        state.records[entityName].push(Object.assign({ _uid: createdUid }, built.record));
        state.lastUpdatedUid[entityName] = createdUid;
        safeWriteStorage();
        renderAll();
        var addMsg = se ? (IS_RTL ? 'تم خصم المخزون' : 'Stock updated') : (IS_RTL ? 'تمت الإضافة' : 'Added');
        showOpResult(addMsg);
        showToast(addMsg);
        return;
      }
      setActiveNav('entity:' + entityName);
      cancelEditRecord(entityName);
      var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
      if (form) {
        form.classList.remove('is-collapsed');
        var firstInput = form.querySelector('input');
        if (firstInput) firstInput.focus();
      }
      return;
    }

    if (opName.indexOf('find_') === 0 || opName.indexOf('search_') === 0 || opName.indexOf('list_') === 0 || opName.indexOf('get_') === 0) {
      setActiveNav('entity:' + entityName);
      var searchEl = document.querySelector('.search-input[data-search-for="' + entityName + '"]');
      var queryText = '';
      if (hasParamValues) {
        queryText = String(paramInputs[Object.keys(paramInputs)[0]] || '').trim();
        state.queries[entityName] = queryText;
        if (searchEl) searchEl.value = queryText;
        renderEntityView(entityName);
      }
      var matchCount = rows.filter(function (row) {
        if (!queryText) return true;
        var ql = queryText.toLowerCase();
        return fields.some(function (f) { return formatCellValue(f, row[f.name]).toLowerCase().indexOf(ql) !== -1; });
      }).length;
      showOpResult((IS_RTL ? 'النتائج: ' : 'Matches: ') + formatNumber(matchCount));
      if (searchEl) searchEl.focus();
      return;
    }

    if (opName.indexOf('update_') === 0 || opName.indexOf('edit_') === 0) {
      var editTarget = rows.find(function (r) { return r._uid === targetUid; }) || rows[0];
      if (!editTarget) {
        showToast(IS_RTL ? 'لا توجد سجلات' : 'No records');
        return;
      }
      if (hasParamValues) {
        var mergedObj = Object.assign({}, editTarget, paramInputs);
        var updated = validateRecordObject(entityName, mergedObj, rows);
        if (updated.error) {
          showOpResult(updated.error);
          showToast(updated.error);
          return;
        }
        var targetIdx = rows.findIndex(function (r) { return r._uid === editTarget._uid; });
        if (targetIdx !== -1) {
          rows[targetIdx] = Object.assign({ _uid: editTarget._uid }, updated.record);
          state.lastUpdatedUid[entityName] = editTarget._uid;
        }
        safeWriteStorage();
        renderAll();
        var updMsg = IS_RTL ? 'تم التحديث' : 'Updated';
        showOpResult(updMsg);
        showToast(updMsg);
        return;
      }
      startEditRecord(entityName, editTarget._uid);
      return;
    }

    if (opName.indexOf('delete_') === 0 || opName.indexOf('remove_') === 0) {
      var delTarget = rows.find(function (r) { return r._uid === targetUid; }) || rows[rows.length - 1];
      if (!delTarget) {
        showToast(IS_RTL ? 'لا توجد سجلات' : 'No records');
        return;
      }
      deleteRecordWithUndo(entityName, delTarget._uid);
      return;
    }

    if (opName.indexOf('verify_') === 0 || opName.indexOf('validate_') === 0 || opName.indexOf('check_') === 0) {
      var invalidCount = 0;
      rows.forEach(function (r) {
        fields.forEach(function (f) {
          if (f.nonEmpty && !String(r[f.name] || '').trim()) invalidCount += 1;
          if (f.kind === 'u64' && Number(r[f.name] || 0) < 0) invalidCount += 1;
        });
      });
      var msg = invalidCount === 0
        ? (IS_RTL ? 'السجلات سليمة' : 'All valid')
        : ((IS_RTL ? 'ملاحظات: ' : 'Issues: ') + String(invalidCount));
      showOpResult(msg);
      showToast(msg);
      return;
    }

    var activeRow = rows.find(function (r) { return r._uid === targetUid; }) || rows[0];
    if (activeRow && hasParamValues) {
      fields.forEach(function (f) {
        if ((f.kind === 'u64' || f.kind === 'i64' || f.kind === 'f64')) {
          var firstParam = paramInputs[Object.keys(paramInputs)[0]];
          var delta = Number(firstParam);
          if (Number.isFinite(delta) && f.name.indexOf('id') === -1) {
            activeRow[f.name] = clampNumber(Number(activeRow[f.name] || 0) + delta, f);
          }
        }
      });
      state.lastUpdatedUid[entityName] = activeRow._uid;
      safeWriteStorage();
      renderAll();
    }

    var metrics = computeEntityMetrics(entityName, rows);
    var summaryMsg = IS_RTL
      ? meta.label + ' — ' + formatNumber(metrics.count) + (metrics.hasValue ? ' · ' + formatNumber(metrics.totalValue) : '')
      : meta.label + ' — ' + formatNumber(metrics.count) + (metrics.hasValue ? ' · ' + formatNumber(metrics.totalValue) : '');
    showOpResult(summaryMsg);
    showToast(IS_RTL ? 'تم التنفيذ' : 'Done');
  }

  var themeBtn = document.getElementById('theme-toggle-btn');
  function syncThemeButton() {
    if (!themeBtn) return;
    var current = document.documentElement.getAttribute('data-theme') || 'dark';
    var isLight = current === 'light';
    themeBtn.textContent = isLight
      ? (IS_RTL ? 'داكن' : 'Dark')
      : (IS_RTL ? 'فاتح' : 'Light');
  }
  if (themeBtn) {
    syncThemeButton();
    themeBtn.addEventListener('click', function () {
      var current = document.documentElement.getAttribute('data-theme') || 'dark';
      var next = current === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      syncThemeButton();
    });
  }

  var resetBtn = document.getElementById('reset-demo-btn');
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      resetAllSeedData(true);
    });
  }

  var exportBox = document.getElementById('export-json-box');
  var exportPre = document.getElementById('export-json-pre');
  var copyExportBtn = document.getElementById('copy-export-btn');
  var closeExportBtn = document.getElementById('close-export-btn');
  if (closeExportBtn && exportBox) {
    closeExportBtn.addEventListener('click', function () {
      exportBox.classList.add('is-hidden');
    });
  }
  if (copyExportBtn && exportPre) {
    copyExportBtn.addEventListener('click', function () {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(exportPre.textContent || '').then(function () {
          showToast(IS_RTL ? 'تم النسخ' : 'Copied');
        }).catch(function () {});
      }
    });
  }

  var exportBtn = document.getElementById('export-json-btn');
  if (exportBtn) {
    exportBtn.addEventListener('click', function () {
      var clean = {};
      ENTITY_NAMES.forEach(function (name) {
        clean[name] = (state.records[name] || []).map(function (row) {
          var copy = Object.assign({}, row);
          delete copy._uid;
          return copy;
        });
      });
      var jsonStr = JSON.stringify(clean, null, 2);
      if (exportPre && exportBox) {
        exportPre.textContent = jsonStr;
        exportBox.classList.remove('is-hidden');
      }
      try {
        var blob = new Blob([jsonStr], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = PROJECT_NAME + '-data.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (_err) {}
      showToast(IS_RTL ? 'تم التصدير' : 'Exported');
    });
  }

  var importBtn = document.getElementById('import-json-btn');
  var importInput = document.getElementById('import-json-input');
  if (importBtn && importInput) {
    importBtn.addEventListener('click', function () { importInput.click(); });
    importInput.addEventListener('change', function () {
      var file = importInput.files && importInput.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var parsed = JSON.parse(String(reader.result || '{}'));
          if (!parsed || typeof parsed !== 'object') throw new Error('invalid');
          var importedAny = false;
          ENTITY_NAMES.forEach(function (name) {
            if (Array.isArray(parsed[name])) {
              importedAny = true;
              state.records[name] = parsed[name].map(function (r) {
                return Object.assign({}, r, { _uid: state.nextUid++ });
              });
            }
          });
          if (!importedAny) throw new Error('no matching entities');
          safeWriteStorage();
          renderAll();
          showToast(IS_RTL ? 'تم الاستيراد' : 'Imported');
        } catch (_err) {
          showToast(IS_RTL ? 'ملف غير صالح' : 'Invalid file');
        }
        importInput.value = '';
      };
      reader.readAsText(file);
    });
  }

  document.querySelectorAll('[data-nav-target]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = btn.getAttribute('data-nav-target') || '';
      if (target) setActiveNav(target);
    });
  });

  document.querySelectorAll('.toggle-form-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var entityName = btn.getAttribute('data-toggle-form') || '';
      var form = document.querySelector('.entity-form[data-entity="' + entityName + '"]');
      if (!form) return;
      var collapsed = form.classList.toggle('is-collapsed');
      btn.textContent = collapsed
        ? (IS_RTL ? 'نموذج' : 'Form')
        : (IS_RTL ? 'إخفاء' : 'Hide');
    });
  });

  document.querySelectorAll('[data-cancel-edit]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var entityName = btn.getAttribute('data-cancel-edit') || '';
      cancelEditRecord(entityName);
    });
  });

  document.querySelectorAll('.search-input').forEach(function (input) {
    input.addEventListener('input', function () {
      var entityName = input.getAttribute('data-search-for') || '';
      state.queries[entityName] = input.value || '';
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.filter-select').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var entityName = sel.getAttribute('data-filter-for') || '';
      state.boolFilters[entityName] = sel.value || 'all';
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.category-filter-select').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var entityName = sel.getAttribute('data-cat-filter') || '';
      state.catFilters[entityName] = sel.value || 'all';
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.sort-col-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var entityName = btn.getAttribute('data-sort-entity') || '';
      var fieldName = btn.getAttribute('data-sort-field') || '';
      if (!entityName || !fieldName) return;
      var cur = state.sortBy[entityName];
      if (cur && cur.field === fieldName) {
        if (cur.dir === 'asc') state.sortBy[entityName] = { field: fieldName, dir: 'desc' };
        else state.sortBy[entityName] = null;
      } else {
        state.sortBy[entityName] = { field: fieldName, dir: 'asc' };
      }
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.sort-select').forEach(function (sel) {
    sel.addEventListener('change', function () {
      var entityName = sel.getAttribute('data-sort-select') || '';
      var val = sel.value || '';
      if (!val) {
        state.sortBy[entityName] = null;
      } else {
        var parts = val.split(':');
        state.sortBy[entityName] = { field: parts[0], dir: parts[1] === 'desc' ? 'desc' : 'asc' };
      }
      renderEntityView(entityName);
    });
  });

  document.querySelectorAll('.entity-form').forEach(function (form) {
    form.addEventListener('submit', function (evt) {
      evt.preventDefault();
      var entityName = form.getAttribute('data-entity') || '';
      var fbEl = form.querySelector('.form-feedback');
      var res = validateAndBuildRecord(form, entityName);
      if (res.error) {
        if (fbEl) {
          fbEl.className = 'form-feedback is-error';
          fbEl.textContent = res.error;
        }
        return;
      }

      var editUid = state.editingUid[entityName];
      if (editUid) {
        var rows = state.records[entityName] || [];
        var idx = rows.findIndex(function (r) { return r._uid === editUid; });
        if (idx !== -1) {
          rows[idx] = Object.assign({ _uid: editUid }, res.record);
          state.lastUpdatedUid[entityName] = editUid;
        }
        cancelEditRecord(entityName);
        if (fbEl) {
          fbEl.className = 'form-feedback is-ok';
          fbEl.textContent = IS_RTL ? 'تم التحديث' : 'Updated';
        }
        safeWriteStorage();
        renderAll();
        showToast(IS_RTL ? 'تم التحديث' : 'Updated');
        return;
      }

      var sideEffect = applyOrderInventorySideEffects(entityName, res.record, true);
      if (sideEffect && sideEffect.error) {
        if (fbEl) {
          fbEl.className = 'form-feedback is-error';
          fbEl.textContent = sideEffect.error;
        }
        return;
      }

      var newUid = state.nextUid++;
      state.records[entityName].push(Object.assign({ _uid: newUid }, res.record));
      state.lastUpdatedUid[entityName] = newUid;
      if (fbEl) {
        fbEl.className = 'form-feedback is-ok';
        fbEl.textContent = sideEffect
          ? (IS_RTL ? 'تم خصم المخزون' : 'Stock updated')
          : (IS_RTL ? 'تمت الإضافة' : 'Added');
      }
      safeWriteStorage();
      renderAll();
      showToast(sideEffect
        ? (IS_RTL ? 'تم خصم المخزون' : 'Stock updated')
        : (IS_RTL ? 'تمت الإضافة' : 'Added'));
      form.reset();
    });
  });

  document.querySelectorAll('.op-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var opName = btn.getAttribute('data-op') || '';
      executeOperation(opName, null, null);
    });
  });

  document.querySelectorAll('.op-run-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var opName = btn.getAttribute('data-op-run') || '';
      var sel = document.querySelector('select[data-op-record="' + opName + '"]');
      var targetUid = sel && sel.value ? Number(sel.value) : null;
      var paramValues = {};
      document.querySelectorAll('[data-op-param^="' + opName + ':"]').forEach(function (inp) {
        var key = (inp.getAttribute('data-op-param') || '').split(':')[1];
        if (key) paramValues[key] = inp.value;
      });
      executeOperation(opName, targetUid, paramValues);
    });
  });

  initState();
  renderAll();
"#;
    out.push_str(js_runtime);
    let _ = writeln!(out, "  // [USER-UI-START: custom_ui_logic]");
    let _ = writeln!(out, "  // Add custom offline UI handlers here.");
    let _ = writeln!(out, "  // [USER-UI-END: custom_ui_logic]");
    let _ = writeln!(out, "}})();");
    let _ = writeln!(out, "// [GENERATED-END: ui_offline_runtime]");
    out
}

fn humanize_entity_label(raw: &str, rtl: bool) -> String {
    if rtl {
        match raw {
            "Product" => return "المنتجات".to_string(),
            "Order" => return "الطلبات".to_string(),
            "Invoice" => return "الفواتير".to_string(),
            "Customer" => return "العملاء".to_string(),
            "Task" => return "المهام".to_string(),
            "User" => return "المستخدمون".to_string(),
            "WarehouseItem" | "InventoryItem" | "Item" => return "المخزون".to_string(),
            "ItemCondition" => return "حالة الصنف".to_string(),
            "LedgerEntry" => return "السجلات".to_string(),
            "EntryStatus" => return "حالات السجل".to_string(),
            "OrderStatus" => return "حالات الطلب".to_string(),
            "TaskStatus" => return "حالات المهمة".to_string(),
            "PaymentStatus" => return "حالات الدفع".to_string(),
            "Status" => return "الحالات".to_string(),
            "Employee" => return "الموظفون".to_string(),
            "Book" => return "الكتب".to_string(),
            "Student" => return "الطلاب".to_string(),
            "Patient" => return "المرضى".to_string(),
            "Ticket" => return "التذاكر".to_string(),
            "Particle" | "BodyState" => return "العناصر".to_string(),
            "RecordItem" => return "السجلات".to_string(),
            _ => {}
        }
    } else {
        match raw {
            "WarehouseItem" => return "Warehouse Items".to_string(),
            "LedgerEntry" => return "Ledger Entries".to_string(),
            "RecordItem" => return "Records".to_string(),
            "BodyState" => return "Body States".to_string(),
            _ => {}
        }
    }
    split_pascal_to_words(raw)
}

fn humanize_entity_singular_ar(raw: &str) -> &str {
    match raw {
        "product" => "منتج",
        "order" => "طلب",
        "invoice" => "فاتورة",
        "customer" => "عميل",
        "task" => "مهمة",
        "user" => "مستخدم",
        "item" | "warehouse_item" | "inventory_item" => "عنصر",
        "entry" | "ledger_entry" => "سجل",
        "employee" => "موظف",
        "book" => "كتاب",
        "student" => "طالب",
        "patient" => "مريض",
        "ticket" => "تذكرة",
        _ => "عنصر",
    }
}

fn humanize_field_label(raw: &str, rtl: bool) -> String {
    if rtl {
        match raw {
            "name" | "full_name" => return "الاسم".to_string(),
            "title" => return "العنوان".to_string(),
            "price" => return "السعر".to_string(),
            "amount" | "amount_cents" => return "المبلغ".to_string(),
            "total" => return "الإجمالي".to_string(),
            "quantity" | "stock" | "count" => return "الكمية".to_string(),
            "status" => return "الحالة".to_string(),
            "is_active" | "active" | "enabled" => return "نشط".to_string(),
            "completed" | "is_completed" | "done" => return "مكتمل".to_string(),
            "description" => return "الوصف".to_string(),
            "notes" => return "ملاحظات".to_string(),
            "sku" | "code" | "operator_code" => return "الرمز".to_string(),
            "id" | "entry_id" | "body_id" => return "المعرّف".to_string(),
            "email" => return "البريد الإلكتروني".to_string(),
            "phone" => return "رقم الهاتف".to_string(),
            "address" => return "العنوان".to_string(),
            "category" => return "الفئة".to_string(),
            "tags" => return "الوسوم".to_string(),
            "date" | "created_at" => return "التاريخ".to_string(),
            "weight" | "mass_kg" => return "الوزن".to_string(),
            "speed" | "velocity" => return "السرعة".to_string(),
            _ => {}
        }
    }
    split_snake_to_words(raw)
}

fn humanize_operation_label(raw: &str, rtl: bool) -> String {
    if rtl {
        if let Some(rest) = raw.strip_prefix("create_").or_else(|| raw.strip_prefix("add_")) {
            return format!("إضافة {}", humanize_entity_singular_ar(rest));
        }
        if let Some(rest) = raw.strip_prefix("delete_").or_else(|| raw.strip_prefix("remove_")) {
            return format!("حذف {}", humanize_entity_singular_ar(rest));
        }
        if let Some(rest) = raw.strip_prefix("update_").or_else(|| raw.strip_prefix("edit_")) {
            return format!("تحديث {}", humanize_entity_singular_ar(rest));
        }
        if let Some(rest) = raw
            .strip_prefix("find_")
            .or_else(|| raw.strip_prefix("search_"))
            .or_else(|| raw.strip_prefix("list_"))
            .or_else(|| raw.strip_prefix("get_"))
        {
            return format!("بحث {}", humanize_entity_singular_ar(rest));
        }
        if let Some(rest) = raw.strip_prefix("record_").or_else(|| raw.strip_prefix("save_")) {
            return format!("حفظ {}", humanize_entity_singular_ar(rest));
        }
        if let Some(rest) = raw.strip_prefix("verify_").or_else(|| raw.strip_prefix("validate_")) {
            return format!("فحص {}", humanize_entity_singular_ar(rest));
        }
    }
    split_snake_to_words(raw)
}

fn split_pascal_to_words(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 4);
    for (idx, ch) in raw.chars().enumerate() {
        if idx > 0 && ch.is_uppercase() {
            out.push(' ');
        }
        out.push(ch);
    }
    out
}

fn split_snake_to_words(raw: &str) -> String {
    raw.split('_')
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => {
                    let mut s = first.to_uppercase().to_string();
                    s.push_str(chars.as_str());
                    s
                }
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn escape_js_str(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '<' => out.push_str("\\u003C"),
            '>' => out.push_str("\\u003E"),
            _ => out.push(ch),
        }
    }
    out
}
