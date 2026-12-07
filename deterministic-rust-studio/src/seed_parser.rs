use std::collections::BTreeSet;
use std::fmt::Write;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

use crate::error::StudioError;
use crate::i18n::{contains_arabic, Lang};
use crate::schema::{
    BlueprintSpec, ColorPalette, EntityKind, EntitySpec, FieldConstraints, FieldSpec, FieldType,
    LayoutRegion, UiLayoutSpec,
};
use crate::rules::{is_valid_pascal_ident, is_valid_snake_ident};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SeedReport {
    pub entities_added: usize,
    pub ui_extracted: bool,
    pub sources_processed: Vec<String>,
}

pub fn resolve_safe_input_path(
    base_dir: &Path,
    raw_rel: &str,
    max_bytes: u64,
) -> Result<PathBuf, StudioError> {
    if raw_rel.trim().is_empty() {
        return Err(StudioError::PathSafety("empty seed path".to_string()));
    }
    let rel = Path::new(raw_rel);
    for comp in rel.components() {
        match comp {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(StudioError::PathSafety(format!(
                    "unsafe seed path '{raw_rel}': path traversal and absolute/root prefixes are forbidden"
                )));
            }
        }
    }

    let joined = base_dir.join(rel);
    let sym_meta = fs::symlink_metadata(&joined).map_err(|source| StudioError::Io {
        path: joined.clone(),
        source,
    })?;
    if sym_meta.file_type().is_symlink() {
        return Err(StudioError::PathSafety(format!(
            "seed path '{}' is a symbolic link, which is forbidden",
            joined.display()
        )));
    }

    let canon_base = fs::canonicalize(base_dir).map_err(|source| StudioError::Io {
        path: base_dir.to_path_buf(),
        source,
    })?;
    let canon_target = fs::canonicalize(&joined).map_err(|source| StudioError::Io {
        path: joined.clone(),
        source,
    })?;

    if !canon_target.starts_with(&canon_base) {
        return Err(StudioError::PathSafety(format!(
            "resolved path '{}' escapes base directory '{}'",
            canon_target.display(),
            canon_base.display()
        )));
    }

    let meta = fs::metadata(&canon_target).map_err(|source| StudioError::Io {
        path: canon_target.clone(),
        source,
    })?;
    if !meta.is_file() {
        return Err(StudioError::PathSafety(format!(
            "seed path '{}' is not a regular file",
            canon_target.display()
        )));
    }
    if meta.len() > max_bytes {
        return Err(StudioError::PathSafety(format!(
            "seed file '{}' ({} bytes) exceeds red_line_rules.max_input_bytes ({} bytes)",
            canon_target.display(),
            meta.len(),
            max_bytes
        )));
    }

    Ok(canon_target)
}

pub fn hydrate_blueprint_with_seeds(
    spec: &mut BlueprintSpec,
    base_dir: &Path,
) -> Result<SeedReport, StudioError> {
    let mut report = SeedReport::default();
    let max_bytes = spec.red_line_rules.max_input_bytes;
    let max_items = spec.red_line_rules.max_depth_or_items;

    let mut existing_names: BTreeSet<String> =
        spec.entities.iter().map(|e| e.name.clone()).collect();

    let rust_files = spec.seed_sources.rust_files.clone();
    for rel in rust_files {
        let path = resolve_safe_input_path(base_dir, &rel, max_bytes)?;
        let content = fs::read_to_string(&path).map_err(|source| StudioError::Io {
            path: path.clone(),
            source,
        })?;
        let extracted = extract_entities_from_rust_str(&content, max_items)?;
        for entity in extracted {
            if spec.entities.len() >= max_items {
                return Err(StudioError::SeedParse(
                    "entity count limit reached while extracting Rust seeds".to_string(),
                ));
            }
            if existing_names.insert(entity.name.clone()) {
                spec.entities.push(entity);
                report.entities_added += 1;
            }
        }
        report.sources_processed.push(rel);
    }

    let schema_files = spec.seed_sources.schema_files.clone();
    for rel in schema_files {
        let path = resolve_safe_input_path(base_dir, &rel, max_bytes)?;
        let content = fs::read_to_string(&path).map_err(|source| StudioError::Io {
            path: path.clone(),
            source,
        })?;
        let extracted = extract_entities_from_schema_str(&content, max_items)?;
        for entity in extracted {
            if spec.entities.len() >= max_items {
                return Err(StudioError::SeedParse(
                    "entity count limit reached while extracting schema seeds".to_string(),
                ));
            }
            if existing_names.insert(entity.name.clone()) {
                spec.entities.push(entity);
                report.entities_added += 1;
            }
        }
        report.sources_processed.push(rel);
    }

    let image_files = spec.seed_sources.raw_image_files.clone();
    if let Some(first_rel) = image_files.first() {
        let path = resolve_safe_input_path(base_dir, first_rel, max_bytes)?;
        let bytes = fs::read(&path).map_err(|source| StudioError::Io {
            path: path.clone(),
            source,
        })?;
        if spec.ui_layout_spec.is_none() {
            let ui = extract_layout_from_image_bytes(&bytes, &spec.project.name, max_items)?;
            spec.ui_layout_spec = Some(ui);
            report.ui_extracted = true;
        }
        report.sources_processed.push(first_rel.clone());
    }

    Ok(report)
}

pub fn extract_entities_from_rust_str(
    source: &str,
    max_items: usize,
) -> Result<Vec<EntitySpec>, StudioError> {
    let cleaned = strip_rust_comments(source);
    let mut entities = Vec::new();
    let mut i = 0usize;

    while i < cleaned.len() {
        let prev_is_ident = cleaned[..i]
            .chars()
            .next_back()
            .is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
        if !prev_is_ident {
            if let Some((is_struct, name_start)) = match_struct_or_enum_keyword(&cleaned[i..]) {
                let abs_name_start = i + name_start;
                let rest = &cleaned[abs_name_start..];
                if let Some(brace_rel) = rest.find('{') {
                    let header = rest[..brace_rel].trim();
                    let entity_name = header
                        .split(|c: char| c.is_whitespace() || c == '<')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let body_start = abs_name_start + brace_rel + '{'.len_utf8();
                    if let Some(body_end) = find_matching_brace(&cleaned, body_start) {
                        let body = &cleaned[body_start..body_end];
                        if is_valid_pascal_ident(&entity_name) {
                            let entity = if is_struct {
                                parse_rust_struct_entity(&entity_name, body, max_items)?
                            } else {
                                parse_rust_enum_entity(&entity_name, body, max_items)?
                            };
                            entities.push(entity);
                            if entities.len() > max_items {
                                return Err(StudioError::SeedParse(
                                    "extracted Rust entities exceed max_depth_or_items".to_string(),
                                ));
                            }
                        }
                        i = body_end + '}'.len_utf8();
                        continue;
                    }
                }
            }
        }
        i += advance_char_len(&cleaned[i..]);
    }

    Ok(entities)
}

fn match_struct_or_enum_keyword(slice: &str) -> Option<(bool, usize)> {
    if let Some(rest) = slice.strip_prefix("struct") {
        if rest.starts_with(char::is_whitespace) {
            let ws_len = rest.len() - rest.trim_start().len();
            return Some((true, "struct".len() + ws_len));
        }
    }
    if let Some(rest) = slice.strip_prefix("enum") {
        if rest.starts_with(char::is_whitespace) {
            let ws_len = rest.len() - rest.trim_start().len();
            return Some((false, "enum".len() + ws_len));
        }
    }
    None
}

fn advance_char_len(s: &str) -> usize {
    s.chars().next().map_or(1, char::len_utf8)
}

fn find_matching_brace(s: &str, open_body_start: usize) -> Option<usize> {
    let mut depth = 1usize;
    let mut in_str = false;
    let mut escaped = false;

    for (rel_idx, ch) in s[open_body_start..].char_indices() {
        if in_str {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(open_body_start + rel_idx);
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_rust_struct_entity(
    name: &str,
    body: &str,
    max_items: usize,
) -> Result<EntitySpec, StudioError> {
    let mut fields = Vec::new();
    for raw_item in split_top_level_commas(body) {
        if fields.len() >= max_items {
            return Err(StudioError::SeedParse(format!(
                "struct '{name}' exceeds max_depth_or_items fields"
            )));
        }
        let cleaned = strip_attributes(raw_item);
        let trimmed = cleaned.trim();
        if trimmed.is_empty() {
            continue;
        }
        let no_vis = strip_visibility_prefix(trimmed);
        let Some((raw_fname, raw_ftype)) = no_vis.split_once(':') else {
            continue;
        };
        let fname = raw_fname.trim().to_string();
        if !is_valid_snake_ident(&fname) {
            continue;
        }
        let compact_type: String = raw_ftype.chars().filter(|c| !c.is_whitespace()).collect();
        let field_type = FieldType::parse(&compact_type).unwrap_or(FieldType::String);
        let required = !field_type.is_option();
        fields.push(FieldSpec {
            name: fname,
            field_type,
            required,
            constraints: FieldConstraints::default(),
        });
    }

    Ok(EntitySpec {
        name: name.to_string(),
        kind: EntityKind::Struct,
        description: format!("Extracted deterministically from Rust struct {name}"),
        fields,
        variants: Vec::new(),
    })
}

fn parse_rust_enum_entity(
    name: &str,
    body: &str,
    max_items: usize,
) -> Result<EntitySpec, StudioError> {
    let mut variants = Vec::new();
    for raw_item in split_top_level_commas(body) {
        if variants.len() >= max_items {
            return Err(StudioError::SeedParse(format!(
                "enum '{name}' exceeds max_depth_or_items variants"
            )));
        }
        let cleaned = strip_attributes(raw_item);
        let candidate = cleaned
            .trim()
            .split(|c: char| c.is_whitespace() || c == '(' || c == '{' || c == '=')
            .next()
            .unwrap_or("")
            .trim();
        if is_valid_pascal_ident(candidate) && !variants.iter().any(|v| v == candidate) {
            variants.push(candidate.to_string());
        }
    }

    Ok(EntitySpec {
        name: name.to_string(),
        kind: EntityKind::Enum,
        description: format!("Extracted deterministically from Rust enum {name}"),
        fields: Vec::new(),
        variants,
    })
}

fn split_top_level_commas(body: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut angle_depth = 0usize;
    let mut paren_depth = 0usize;
    let mut in_str = false;
    let mut escaped = false;
    let mut start = 0usize;

    for (idx, ch) in body.char_indices() {
        if in_str {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_str = false;
            }
            continue;
        }
        match ch {
            '"' => in_str = true,
            '<' => angle_depth += 1,
            '>' => angle_depth = angle_depth.saturating_sub(1),
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            ',' if angle_depth == 0 && paren_depth == 0 => {
                parts.push(&body[start..idx]);
                start = idx + ch.len_utf8();
            }
            _ => {}
        }
    }
    if start < body.len() {
        parts.push(&body[start..]);
    }
    parts
}

fn strip_attributes(raw: &str) -> String {
    let mut out = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("#[") {
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    out
}

fn strip_visibility_prefix(s: &str) -> &str {
    let trimmed = s.trim_start();
    if let Some(after_pub) = trimmed.strip_prefix("pub") {
        let rest = after_pub.trim_start();
        if rest.starts_with('(') {
            if let Some(close) = rest.find(')') {
                return rest[close + ')'.len_utf8()..].trim_start();
            }
        }
        if after_pub.starts_with(char::is_whitespace) {
            return rest;
        }
    }
    trimmed
}

fn strip_rust_comments(source: &str) -> String {
    let mut out = String::with_capacity(source.len());
    let chars: Vec<char> = source.chars().collect();
    let mut i = 0;
    let mut in_str = false;
    let mut escaped = false;

    while i < chars.len() {
        let c = chars[i];
        if in_str {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_str = false;
            }
            i += 1;
            continue;
        }

        if c == '"' {
            in_str = true;
            out.push(c);
            i += 1;
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            i += 2;
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '*' {
            i += 2;
            while i + 1 < chars.len() && !(chars[i] == '*' && chars[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            out.push(' ');
            continue;
        }

        out.push(c);
        i += 1;
    }

    out
}

#[derive(Debug, Deserialize)]
struct JsonSeedEntity {
    entity: String,
    #[serde(default)]
    fields: std::collections::BTreeMap<String, String>,
}

pub fn extract_entities_from_schema_str(
    source: &str,
    max_items: usize,
) -> Result<Vec<EntitySpec>, StudioError> {
    let trimmed = source.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }

    if trimmed.starts_with('[') || trimmed.starts_with('{') {
        let items: Vec<JsonSeedEntity> = if trimmed.starts_with('[') {
            serde_json::from_str(trimmed)
                .map_err(|e| StudioError::SeedParse(format!("invalid JSON schema seed: {e}")))?
        } else {
            let single: JsonSeedEntity = serde_json::from_str(trimmed)
                .map_err(|e| StudioError::SeedParse(format!("invalid JSON schema seed: {e}")))?;
            vec![single]
        };

        if items.len() > max_items {
            return Err(StudioError::SeedParse(
                "JSON schema seed exceeds max_depth_or_items".to_string(),
            ));
        }

        let mut entities = Vec::new();
        for item in items {
            if !is_valid_pascal_ident(&item.entity) {
                return Err(StudioError::SeedParse(format!(
                    "invalid entity name '{}' in JSON schema",
                    item.entity
                )));
            }
            let mut fields = Vec::new();
            for (fname, ftype_raw) in item.fields {
                if !is_valid_snake_ident(&fname) {
                    return Err(StudioError::SeedParse(format!(
                        "invalid field name '{fname}' in JSON schema"
                    )));
                }
                let field_type = FieldType::parse(&ftype_raw).map_err(StudioError::SeedParse)?;
                let required = !field_type.is_option();
                fields.push(FieldSpec {
                    name: fname,
                    field_type,
                    required,
                    constraints: FieldConstraints::default(),
                });
            }
            entities.push(EntitySpec {
                name: item.entity,
                kind: EntityKind::Struct,
                description: "Extracted deterministically from JSON schema".to_string(),
                fields,
                variants: Vec::new(),
            });
        }
        return Ok(entities);
    }

    let mut entities: Vec<EntitySpec> = Vec::new();
    let mut current: Option<EntitySpec> = None;

    for (line_no, raw_line) in trimmed.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') || line.starts_with("//") {
            continue;
        }
        if let Some(inner) = line.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
            if let Some(ent) = current.take() {
                entities.push(ent);
                if entities.len() >= max_items {
                    return Err(StudioError::SeedParse(
                        "schema entities exceed max_depth_or_items".to_string(),
                    ));
                }
            }
            let name = inner.trim();
            if !is_valid_pascal_ident(name) {
                return Err(StudioError::SeedParse(format!(
                    "line {}: invalid PascalCase entity header '[{name}]'",
                    line_no + 1
                )));
            }
            current = Some(EntitySpec {
                name: name.to_string(),
                kind: EntityKind::Struct,
                description: "Extracted deterministically from key-value schema".to_string(),
                fields: Vec::new(),
                variants: Vec::new(),
            });
            continue;
        }

        let Some((raw_fname, raw_ftype)) = line.split_once(':') else {
            return Err(StudioError::SeedParse(format!(
                "line {}: expected 'field: Type' or '[EntityName]'",
                line_no + 1
            )));
        };
        let Some(ref mut ent) = current else {
            return Err(StudioError::SeedParse(format!(
                "line {}: field declared before any [EntityName] header",
                line_no + 1
            )));
        };
        let fname = raw_fname.trim();
        if !is_valid_snake_ident(fname) {
            return Err(StudioError::SeedParse(format!(
                "line {}: invalid snake_case field '{fname}'",
                line_no + 1
            )));
        }
        let field_type = FieldType::parse(raw_ftype.trim()).map_err(StudioError::SeedParse)?;
        let required = !field_type.is_option();
        ent.fields.push(FieldSpec {
            name: fname.to_string(),
            field_type,
            required,
            constraints: FieldConstraints::default(),
        });
    }

    if let Some(ent) = current {
        entities.push(ent);
    }

    Ok(entities)
}

pub fn extract_layout_from_image_bytes(
    bytes: &[u8],
    title: &str,
    max_items: usize,
) -> Result<UiLayoutSpec, StudioError> {
    let (raw_w, raw_h, samples) = if bytes.starts_with(b"P6") {
        parse_ppm_p6(bytes, max_items)?
    } else if bytes.starts_with(b"BM") {
        parse_bmp_24(bytes, max_items)?
    } else if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        parse_png_header(bytes)?
    } else {
        return Err(StudioError::SeedParse(
            "unsupported image format (supported deterministic formats: PPM P6, BMP, PNG header)"
                .to_string(),
        ));
    };

    let canvas_width = raw_w.clamp(320, 3840);
    let canvas_height = raw_h.clamp(240, 2160);
    let palette = derive_palette_from_samples(&samples);

    let header_h = (canvas_height / 12).max(40);
    let footer_h = (canvas_height / 14).max(36);
    let body_h = canvas_height.saturating_sub(header_h + footer_h);
    let sidebar_w = (canvas_width / 5).max(120).min(canvas_width / 2);
    let main_w = canvas_width.saturating_sub(sidebar_w);

    let regions = vec![
        LayoutRegion {
            id: "header_bar".to_string(),
            role: "header".to_string(),
            x: 0,
            y: 0,
            width: canvas_width,
            height: header_h,
        },
        LayoutRegion {
            id: "side_panel".to_string(),
            role: "sidebar".to_string(),
            x: 0,
            y: header_h,
            width: sidebar_w,
            height: body_h,
        },
        LayoutRegion {
            id: "main_content".to_string(),
            role: "main".to_string(),
            x: sidebar_w,
            y: header_h,
            width: main_w,
            height: body_h,
        },
        LayoutRegion {
            id: "footer_bar".to_string(),
            role: "footer".to_string(),
            x: 0,
            y: header_h + body_h,
            width: canvas_width,
            height: footer_h,
        },
    ];

    let is_ar = contains_arabic(title);
    Ok(UiLayoutSpec {
        enabled: true,
        title: title.to_string(),
        theme_mode: "dark".to_string(),
        direction: if is_ar { "rtl" } else { "auto" }.to_string(),
        layout_preset: "sidebar_dashboard".to_string(),
        font_scale: "medium".to_string(),
        density: "comfortable".to_string(),
        motion_style: "calm".to_string(),
        confirm_destructive: true,
        color_theme: "ocean_slate".to_string(),
        palette,
        canvas_width,
        canvas_height,
        regions,
    })
}

fn parse_ppm_p6(bytes: &[u8], max_items: usize) -> Result<(u32, u32, Vec<[u8; 3]>), StudioError> {
    let mut idx = 0usize;
    let mut tokens: Vec<String> = Vec::new();

    while tokens.len() < 4 && idx < bytes.len() {
        while idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
            idx += 1;
        }
        if idx < bytes.len() && bytes[idx] == b'#' {
            while idx < bytes.len() && bytes[idx] != b'\n' {
                idx += 1;
            }
            continue;
        }
        let start = idx;
        while idx < bytes.len() && !bytes[idx].is_ascii_whitespace() && bytes[idx] != b'#' {
            idx += 1;
        }
        if start < idx {
            let tok = String::from_utf8_lossy(&bytes[start..idx]).into_owned();
            tokens.push(tok);
        }
    }

    if tokens.len() < 4 || tokens[0] != "P6" {
        return Err(StudioError::SeedParse("malformed PPM P6 header".to_string()));
    }
    let width: u32 = tokens[1]
        .parse()
        .map_err(|_| StudioError::SeedParse("invalid PPM width".to_string()))?;
    let height: u32 = tokens[2]
        .parse()
        .map_err(|_| StudioError::SeedParse("invalid PPM height".to_string()))?;
    let maxval: u32 = tokens[3]
        .parse()
        .map_err(|_| StudioError::SeedParse("invalid PPM maxval".to_string()))?;
    if width == 0 || height == 0 || maxval == 0 || maxval > 255 {
        return Err(StudioError::SeedParse("unsupported PPM dimensions/maxval".to_string()));
    }

    if idx < bytes.len() && bytes[idx].is_ascii_whitespace() {
        idx += 1;
    }

    let pixel_bytes = &bytes[idx..];
    let mut samples = Vec::new();
    let sample_cap = max_items.min(4096);
    let total_triplets = pixel_bytes.len() / 3;
    let step = (total_triplets / sample_cap.max(1)).max(1);
    let mut t = 0usize;
    while t < total_triplets && samples.len() < sample_cap {
        let offset = t * 3;
        if let Some(rgb) = pixel_bytes.get(offset..offset + 3) {
            samples.push([rgb[0], rgb[1], rgb[2]]);
        }
        t += step;
    }

    Ok((width, height, samples))
}

fn parse_bmp_24(bytes: &[u8], max_items: usize) -> Result<(u32, u32, Vec<[u8; 3]>), StudioError> {
    if bytes.len() < 54 {
        return Err(StudioError::SeedParse("truncated BMP header".to_string()));
    }
    let data_offset =
        usize::try_from(u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]))
            .unwrap_or(usize::MAX);
    let width_i = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
    let height_i = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).abs();
    let bpp = u16::from_le_bytes([bytes[28], bytes[29]]);

    let width = u32::try_from(width_i)
        .map_err(|_| StudioError::SeedParse("invalid BMP width".to_string()))?;
    let height = u32::try_from(height_i)
        .map_err(|_| StudioError::SeedParse("invalid BMP height".to_string()))?;
    if width == 0 || height == 0 {
        return Err(StudioError::SeedParse("invalid BMP dimensions".to_string()));
    }

    let mut samples = Vec::new();
    if bpp == 24 && data_offset < bytes.len() {
        let pixel_bytes = &bytes[data_offset..];
        let total_triplets = pixel_bytes.len() / 3;
        let sample_cap = max_items.min(4096);
        let step = (total_triplets / sample_cap.max(1)).max(1);
        let mut t = 0usize;
        while t < total_triplets && samples.len() < sample_cap {
            let offset = t * 3;
            if let Some(bgr) = pixel_bytes.get(offset..offset + 3) {
                samples.push([bgr[2], bgr[1], bgr[0]]);
            }
            t += step;
        }
    }

    Ok((width, height, samples))
}

fn parse_png_header(bytes: &[u8]) -> Result<(u32, u32, Vec<[u8; 3]>), StudioError> {
    if bytes.len() < 24 || &bytes[12..16] != b"IHDR" {
        return Err(StudioError::SeedParse("invalid PNG IHDR chunk".to_string()));
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    if width == 0 || height == 0 {
        return Err(StudioError::SeedParse("invalid PNG dimensions".to_string()));
    }
    Ok((width, height, Vec::new()))
}

fn derive_palette_from_samples(samples: &[[u8; 3]]) -> ColorPalette {
    if samples.is_empty() {
        return ColorPalette {
            primary: "#2563EB".to_string(),
            secondary: "#0D9488".to_string(),
            background: "#0F172A".to_string(),
            surface: "#1E293B".to_string(),
            text: "#F8FAFC".to_string(),
            border: "#334155".to_string(),
        };
    }

    let mut darkest = samples[0];
    let mut brightest = samples[0];
    let mut most_vivid = samples[0];
    let mut sum_r = 0u64;
    let mut sum_g = 0u64;
    let mut sum_b = 0u64;

    for &[r, g, b] in samples {
        let lum = u32::from(r) * 299 + u32::from(g) * 587 + u32::from(b) * 114;
        let dark_lum =
            u32::from(darkest[0]) * 299 + u32::from(darkest[1]) * 587 + u32::from(darkest[2]) * 114;
        let bright_lum = u32::from(brightest[0]) * 299
            + u32::from(brightest[1]) * 587
            + u32::from(brightest[2]) * 114;

        if lum < dark_lum {
            darkest = [r, g, b];
        }
        if lum > bright_lum {
            brightest = [r, g, b];
        }

        let sat = r.max(g).max(b) - r.min(g).min(b);
        let vivid_sat = most_vivid[0].max(most_vivid[1]).max(most_vivid[2])
            - most_vivid[0].min(most_vivid[1]).min(most_vivid[2]);
        if sat > vivid_sat {
            most_vivid = [r, g, b];
        }

        sum_r += u64::from(r);
        sum_g += u64::from(g);
        sum_b += u64::from(b);
    }

    let count = u64::try_from(samples.len()).unwrap_or(1).max(1);
    let avg = [
        u8::try_from(sum_r / count).unwrap_or(255),
        u8::try_from(sum_g / count).unwrap_or(255),
        u8::try_from(sum_b / count).unwrap_or(255),
    ];
    let secondary = [most_vivid[2], most_vivid[0], most_vivid[1]];

    ColorPalette {
        primary: format_hex(most_vivid),
        secondary: format_hex(secondary),
        background: format_hex(darkest),
        surface: format_hex(avg),
        text: format_hex(brightest),
        border: format_hex(secondary),
    }
}

fn format_hex(rgb: [u8; 3]) -> String {
    format!("#{:02X}{:02X}{:02X}", rgb[0], rgb[1], rgb[2])
}

pub fn is_ui_rtl(ui: &UiLayoutSpec, lang: Lang) -> bool {
    match ui.direction.as_str() {
        "rtl" => true,
        "ltr" => false,
        _ => {
            lang == Lang::Ar
                || contains_arabic(&ui.title)
                || ui
                    .regions
                    .iter()
                    .any(|r| contains_arabic(&r.id) || contains_arabic(&r.role))
        }
    }
}

pub fn render_ui_css(ui: &UiLayoutSpec, lang: Lang) -> String {
    let rtl = is_ui_rtl(ui, lang);
    let dir = if rtl { "rtl" } else { "ltr" };
    let align = if rtl { "right" } else { "left" };

    let mut out = String::new();
    let _ = writeln!(out, "/* [GENERATED-START: ui_palette_and_grid] */");
    let _ = writeln!(out, ":root {{");
    let _ = writeln!(out, "  --color-primary: {};", ui.palette.primary);
    let _ = writeln!(out, "  --color-secondary: {};", ui.palette.secondary);
    let _ = writeln!(out, "  --color-background: {};", ui.palette.background);
    let _ = writeln!(out, "  --color-surface: {};", ui.palette.surface);
    let _ = writeln!(out, "  --color-text: {};", ui.palette.text);
    let _ = writeln!(out, "  --color-border: {};", ui.palette.border);
    let _ = writeln!(out, "  --canvas-width: {}px;", ui.canvas_width);
    let _ = writeln!(out, "  --canvas-height: {}px;", ui.canvas_height);
    let _ = writeln!(out, "}}\n");
    let _ = writeln!(out, "* {{ box-sizing: border-box; margin: 0; padding: 0; }}\n");
    let _ = writeln!(
        out,
        "body {{\n  background-color: var(--color-background);\n  color: var(--color-text);\n  font-family: \"Segoe UI\", \"Tahoma\", \"Noto Sans Arabic\", system-ui, sans-serif;\n  direction: {dir};\n  text-align: {align};\n  min-height: 100vh;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".studio-canvas {{\n  position: relative;\n  width: var(--canvas-width);\n  height: var(--canvas-height);\n  margin: 0 auto;\n  background-color: var(--color-background);\n  overflow: hidden;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".studio-region {{\n  position: absolute;\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-border);\n  padding: 12px;\n  overflow: auto;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".studio-region[data-role=\"header\"] {{\n  border-bottom: 2px solid var(--color-primary);\n}}\n"
    );

    for region in &ui.regions {
        let _ = writeln!(
            out,
            "#region-{} {{\n  left: {}px;\n  top: {}px;\n  width: {}px;\n  height: {}px;\n}}\n",
            region.id, region.x, region.y, region.width, region.height
        );
    }
    let _ = writeln!(out, "/* [GENERATED-END: ui_palette_and_grid] */\n");
    let _ = writeln!(out, "/* [USER-UI-START: custom_ui_styles] */");
    let _ = writeln!(out, "/* Add deterministic custom CSS overrides here. */");
    let _ = writeln!(out, "/* [USER-UI-END: custom_ui_styles] */");
    out
}

pub fn render_ui_html(ui: &UiLayoutSpec, lang: Lang) -> String {
    let rtl = is_ui_rtl(ui, lang);
    let html_tag = if rtl {
        "<html lang=\"ar\" dir=\"rtl\">"
    } else {
        "<html lang=\"en\" dir=\"ltr\">"
    };

    let mut out = String::new();
    let escaped_title = escape_html(&ui.title);
    let _ = writeln!(out, "<!DOCTYPE html>");
    let _ = writeln!(out, "{html_tag}");
    let _ = writeln!(out, "<head>");
    let _ = writeln!(out, "  <meta charset=\"utf-8\" />");
    let _ = writeln!(
        out,
        "  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\" />"
    );
    let _ = writeln!(out, "  <title>{escaped_title}</title>");
    let _ = writeln!(out, "  <link rel=\"stylesheet\" href=\"layout.css\" />");
    let _ = writeln!(out, "</head>");
    let _ = writeln!(out, "<body>");
    let _ = writeln!(out, "  <!-- [GENERATED-START: ui_layout_markup] -->");
    let _ = writeln!(
        out,
        "  <div class=\"studio-canvas\" data-title=\"{escaped_title}\">"
    );
    for region in &ui.regions {
        let tag = match region.role.as_str() {
            "header" => "header",
            "sidebar" => "nav",
            "main" => "main",
            "footer" => "footer",
            _ => "section",
        };
        let esc_id = escape_html(&region.id);
        let esc_role = escape_html(&region.role);
        let _ = writeln!(
            out,
            "    <{tag} id=\"region-{esc_id}\" class=\"studio-region\" data-role=\"{esc_role}\">\n      <h2>{esc_id} ({esc_role})</h2>\n    </{tag}>"
        );
    }
    let _ = writeln!(out, "  </div>");
    let _ = writeln!(out, "  <!-- [GENERATED-END: ui_layout_markup] -->");
    let _ = writeln!(out, "  <!-- [USER-UI-START: custom_ui_markup] -->");
    let _ = writeln!(out, "  <!-- Add offline static widgets here. -->");
    let _ = writeln!(out, "  <!-- [USER-UI-END: custom_ui_markup] -->");
    let _ = writeln!(out, "</body>");
    let _ = writeln!(out, "</html>");
    out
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
