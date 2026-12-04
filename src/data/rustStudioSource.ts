export interface StudioSourceFile {
  path: string;
  category: 'manifest' | 'workflow' | 'rust_core' | 'tests' | 'docs';
  description: string;
  content: string;
}

const CARGO_TOML = String.raw`[package]
name = "deterministic-rust-studio"
version = "0.1.0"
edition = "2021"
rust-version = "1.75"
description = "100% offline, deterministic, rule-driven Rust project and code scaffolding generator"
license = "MIT OR Apache-2.0"

[[bin]]
name = "deterministic-rust-studio"
path = "src/main.rs"

[dependencies]
serde = { version = "1.0", features = ["derive"] }
serde_json = "1.0"
thiserror = "2.0"
toml = "0.8"
`;

const WORKFLOW_YML = String.raw`name: Build Windows EXE (Deterministic Rust Studio)

on:
  push:
    branches:
      - main
      - master
    tags:
      - "v*"
  pull_request:
  workflow_dispatch:

env:
  CARGO_TERM_COLOR: always

jobs:
  verify-ubuntu:
    name: Fast Lint & Test (Ubuntu)
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Install Rust toolchain
        uses: dtolnay/rust-toolchain@stable
        with:
          components: rustfmt, clippy

      - name: Cache Cargo dependencies
        uses: Swatinem/rust-cache@v2

      - name: Check formatting
        run: cargo fmt --all -- --check

      - name: Cargo check all targets
        run: cargo check --all-targets

      - name: Clippy strict check
        run: cargo clippy --all-targets -- -D warnings

      - name: Run unit & integration tests
        run: cargo test --all-targets

  build-windows:
    name: Build Standalone Windows .exe
    runs-on: windows-latest
    permissions:
      contents: write
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Install Rust toolchain (x86_64-pc-windows-msvc)
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: x86_64-pc-windows-msvc
          components: rustfmt, clippy

      - name: Cache Cargo dependencies
        uses: Swatinem/rust-cache@v2

      - name: Check formatting
        run: cargo fmt --all -- --check

      - name: Cargo check all targets
        run: cargo check --all-targets

      - name: Clippy strict check
        run: cargo clippy --all-targets -- -D warnings

      - name: Run unit & integration tests
        run: cargo test --all-targets

      - name: Build release Windows executable
        run: cargo build --release --target x86_64-pc-windows-msvc

      - name: Verify executable and stage distribution bundle
        shell: pwsh
        run: |
          $exePath = "target/x86_64-pc-windows-msvc/release/deterministic-rust-studio.exe"
          if (-not (Test-Path $exePath)) {
            Write-Error "Expected binary not found at $exePath"
            exit 1
          }
          New-Item -ItemType Directory -Force -Path dist | Out-Null
          Copy-Item $exePath -Destination "dist/deterministic-rust-studio.exe"
          Copy-Item "example-blueprint.json" -Destination "dist/example-blueprint.json"
          Copy-Item "README.md" -Destination "dist/README.md"
          Get-ChildItem dist

      - name: Upload Windows artifact
        uses: actions/upload-artifact@v4
        with:
          name: deterministic-rust-studio-windows-x86_64
          path: dist/
          if-no-files-found: error

      - name: Attach release assets on version tags
        if: startsWith(github.ref, 'refs/tags/v')
        uses: softprops/action-gh-release@v2
        with:
          files: |
            dist/deterministic-rust-studio.exe
            dist/example-blueprint.json
            dist/README.md
`;

const LIB_RS = String.raw`#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used)]

pub mod error;
pub mod generator;
pub mod schema;
pub mod seed_parser;
pub mod validator;

pub use error::{Severity, StudioError, ValidationIssue};
pub use generator::{generate_project, GenerationSummary};
pub use schema::{
    load_blueprint_from_file, save_blueprint_to_file, Archetype, ArchitectureStyle, BlueprintSpec,
    ColorPalette, EntityKind, EntitySpec, FieldConstraints, FieldSpec, FieldType,
    FileProtectionSpec, LayoutRegion, OperationSpec, ParamSpec, ProjectSpec, RedLineRules,
    SeedSourcesSpec, UiLayoutSpec,
};
pub use seed_parser::{
    extract_entities_from_rust_str, extract_entities_from_schema_str,
    extract_layout_from_image_bytes, hydrate_blueprint_with_seeds, SeedReport,
};
pub use validator::{validate_blueprint, ValidationReport};
`;

const ERROR_RS = String.raw`use std::fmt;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Error,
    Warning,
}

impl fmt::Display for Severity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Error => f.write_str("ERROR"),
            Self::Warning => f.write_str("WARNING"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub code: String,
    pub severity: Severity,
    pub field: String,
    pub message: String,
}

impl fmt::Display for ValidationIssue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "[{} {}] {}: {}",
            self.severity, self.code, self.field, self.message
        )
    }
}

#[derive(Debug, Error)]
pub enum StudioError {
    #[error("I/O failure at '{path}': {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },

    #[error("JSON parse failure in '{path}': {source}")]
    JsonParse {
        path: PathBuf,
        #[source]
        source: serde_json::Error,
    },

    #[error("TOML parse failure in '{path}': {source}")]
    TomlParse {
        path: PathBuf,
        #[source]
        source: toml::de::Error,
    },

    #[error("serialization failure: {0}")]
    Serialize(String),

    #[error("blueprint validation failed:\n{}", format_issues(.0))]
    ValidationFailed(Vec<ValidationIssue>),

    #[error("seed extraction failure: {0}")]
    SeedParse(String),

    #[error("path safety violation: {0}")]
    PathSafety(String),

    #[error("CLI usage error: {0}")]
    CliUsage(String),
}

fn format_issues(issues: &[ValidationIssue]) -> String {
    let mut out = String::new();
    for (idx, issue) in issues.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        out.push_str("  - ");
        out.push_str(&issue.to_string());
    }
    out
}
`;

const SCHEMA_RS = String.raw`use std::fmt;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::StudioError;

const MAX_BLUEPRINT_FILE_BYTES: u64 = 16 * 1024 * 1024;
const MAX_TYPE_NESTING_DEPTH: usize = 8;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BlueprintSpec {
    pub project: ProjectSpec,
    #[serde(default)]
    pub red_line_rules: RedLineRules,
    #[serde(default)]
    pub entities: Vec<EntitySpec>,
    #[serde(default)]
    pub operations: Vec<OperationSpec>,
    #[serde(default)]
    pub seed_sources: SeedSourcesSpec,
    #[serde(default)]
    pub ui_layout_spec: Option<UiLayoutSpec>,
    #[serde(default)]
    pub file_protection: FileProtectionSpec,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectSpec {
    pub name: String,
    #[serde(default = "default_version")]
    pub version: String,
    pub archetype: Archetype,
    pub architecture_style: ArchitectureStyle,
    #[serde(default = "default_true")]
    pub offline_only: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Archetype {
    CliTool,
    WebService,
    SimulationCore,
}

impl fmt::Display for Archetype {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CliTool => f.write_str("cli_tool"),
            Self::WebService => f.write_str("web_service"),
            Self::SimulationCore => f.write_str("simulation_core"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ArchitectureStyle {
    Modular,
    MonolithicClean,
}

impl fmt::Display for ArchitectureStyle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Modular => f.write_str("modular"),
            Self::MonolithicClean => f.write_str("monolithic_clean"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RedLineRules {
    #[serde(default = "default_true")]
    pub forbid_unsafe: bool,
    #[serde(default = "default_true")]
    pub forbid_unwrap_in_app_logic: bool,
    #[serde(default = "default_max_input_bytes")]
    pub max_input_bytes: u64,
    #[serde(default = "default_max_depth_or_items")]
    pub max_depth_or_items: usize,
    #[serde(default)]
    pub allowed_dependencies: Vec<String>,
    #[serde(default)]
    pub forbidden_dependencies: Vec<String>,
    #[serde(default = "default_true")]
    pub sanitize_inputs: bool,
    #[serde(default = "default_true")]
    pub forbid_hardcoded_secrets: bool,
}

impl Default for RedLineRules {
    fn default() -> Self {
        Self {
            forbid_unsafe: true,
            forbid_unwrap_in_app_logic: true,
            max_input_bytes: default_max_input_bytes(),
            max_depth_or_items: default_max_depth_or_items(),
            allowed_dependencies: Vec::new(),
            forbidden_dependencies: vec![
                "reqwest".to_string(),
                "hyper".to_string(),
                "ureq".to_string(),
                "curl".to_string(),
            ],
            sanitize_inputs: true,
            forbid_hardcoded_secrets: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    #[default]
    Struct,
    Enum,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EntitySpec {
    pub name: String,
    #[serde(default)]
    pub kind: EntityKind,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub fields: Vec<FieldSpec>,
    #[serde(default)]
    pub variants: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FieldSpec {
    pub name: String,
    pub field_type: FieldType,
    #[serde(default = "default_true")]
    pub required: bool,
    #[serde(default)]
    pub constraints: FieldConstraints,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct FieldConstraints {
    #[serde(default)]
    pub min_len: Option<usize>,
    #[serde(default)]
    pub max_len: Option<usize>,
    #[serde(default)]
    pub non_empty: bool,
    #[serde(default)]
    pub range_min: Option<f64>,
    #[serde(default)]
    pub range_max: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FieldType {
    String,
    U64,
    I64,
    F64,
    Bool,
    Option(Box<FieldType>),
    Vec(Box<FieldType>),
}

impl FieldType {
    pub fn parse(raw: &str) -> Result<Self, String> {
        Self::parse_depth(raw.trim(), 0)
    }

    fn parse_depth(raw: &str, depth: usize) -> Result<Self, String> {
        if depth > MAX_TYPE_NESTING_DEPTH {
            return Err("field type nesting exceeds maximum depth of 8".to_string());
        }
        let s = raw.trim();
        match s {
            "String" | "string" | "str" | "&str" => Ok(Self::String),
            "u64" | "U64" | "u32" | "u16" | "u8" | "usize" => Ok(Self::U64),
            "i64" | "I64" | "i32" | "i16" | "i8" | "isize" => Ok(Self::I64),
            "f64" | "F64" | "f32" => Ok(Self::F64),
            "bool" | "Bool" => Ok(Self::Bool),
            _ => {
                if let Some(inner) = strip_generic(s, "Option") {
                    let parsed = Self::parse_depth(inner, depth + 1)?;
                    Ok(Self::Option(Box::new(parsed)))
                } else if let Some(inner) = strip_generic(s, "Vec") {
                    let parsed = Self::parse_depth(inner, depth + 1)?;
                    Ok(Self::Vec(Box::new(parsed)))
                } else {
                    Err(format!(
                        "unsupported field type '{s}' (supported: String, u64, i64, f64, bool, Option<T>, Vec<T>)"
                    ))
                }
            }
        }
    }

    pub fn to_rust_type(&self) -> String {
        match self {
            Self::String => "String".to_string(),
            Self::U64 => "u64".to_string(),
            Self::I64 => "i64".to_string(),
            Self::F64 => "f64".to_string(),
            Self::Bool => "bool".to_string(),
            Self::Option(inner) => format!("Option<{}>", inner.to_rust_type()),
            Self::Vec(inner) => format!("Vec<{}>", inner.to_rust_type()),
        }
    }

    pub fn is_numeric(&self) -> bool {
        match self {
            Self::U64 | Self::I64 | Self::F64 => true,
            Self::Option(inner) | Self::Vec(inner) => inner.is_numeric(),
            Self::String | Self::Bool => false,
        }
    }

    pub fn is_string_like(&self) -> bool {
        match self {
            Self::String => true,
            Self::Option(inner) | Self::Vec(inner) => inner.is_string_like(),
            Self::U64 | Self::I64 | Self::F64 | Self::Bool => false,
        }
    }

    pub fn is_vec(&self) -> bool {
        matches!(self, Self::Vec(_))
    }

    pub fn is_option(&self) -> bool {
        matches!(self, Self::Option(_))
    }
}

impl fmt::Display for FieldType {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_rust_type())
    }
}

impl Serialize for FieldType {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_rust_type())
    }
}

impl<'de> Deserialize<'de> for FieldType {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        Self::parse(&s).map_err(serde::de::Error::custom)
    }
}

fn strip_generic<'a>(raw: &'a str, wrapper: &str) -> Option<&'a str> {
    let trimmed = raw.trim();
    let rest = trimmed.strip_prefix(wrapper)?.trim_start();
    let inner = rest.strip_prefix('<')?.strip_suffix('>')?;
    Some(inner.trim())
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct OperationSpec {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub input_entity: Option<String>,
    #[serde(default)]
    pub params: Vec<ParamSpec>,
    pub output_type: String,
    pub error_variant: String,
    #[serde(default)]
    pub preconditions: Vec<String>,
    #[serde(default)]
    pub postconditions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ParamSpec {
    pub name: String,
    pub param_type: FieldType,
}

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct SeedSourcesSpec {
    #[serde(default)]
    pub rust_files: Vec<String>,
    #[serde(default)]
    pub schema_files: Vec<String>,
    #[serde(default)]
    pub raw_image_files: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UiLayoutSpec {
    pub title: String,
    pub palette: ColorPalette,
    #[serde(default = "default_canvas_width")]
    pub canvas_width: u32,
    #[serde(default = "default_canvas_height")]
    pub canvas_height: u32,
    #[serde(default)]
    pub regions: Vec<LayoutRegion>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ColorPalette {
    pub primary: String,
    pub secondary: String,
    pub background: String,
    pub surface: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LayoutRegion {
    pub id: String,
    pub role: String,
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileProtectionSpec {
    #[serde(default = "default_true")]
    pub preserve_user_blocks: bool,
    #[serde(default = "default_generated_start")]
    pub generated_start_prefix: String,
    #[serde(default = "default_generated_end")]
    pub generated_end_prefix: String,
    #[serde(default = "default_user_start")]
    pub user_start_prefix: String,
    #[serde(default = "default_user_end")]
    pub user_end_prefix: String,
}

impl Default for FileProtectionSpec {
    fn default() -> Self {
        Self {
            preserve_user_blocks: true,
            generated_start_prefix: default_generated_start(),
            generated_end_prefix: default_generated_end(),
            user_start_prefix: default_user_start(),
            user_end_prefix: default_user_end(),
        }
    }
}

impl BlueprintSpec {
    pub fn template() -> Self {
        Self {
            project: ProjectSpec {
                name: "offline_ledger_cli".to_string(),
                version: default_version(),
                archetype: Archetype::CliTool,
                architecture_style: ArchitectureStyle::Modular,
                offline_only: true,
            },
            red_line_rules: RedLineRules::default(),
            entities: vec![
                EntitySpec {
                    name: "LedgerEntry".to_string(),
                    kind: EntityKind::Struct,
                    description: "Validated offline financial or audit record".to_string(),
                    fields: vec![
                        FieldSpec {
                            name: "entry_id".to_string(),
                            field_type: FieldType::String,
                            required: true,
                            constraints: FieldConstraints {
                                min_len: Some(3),
                                max_len: Some(64),
                                non_empty: true,
                                range_min: None,
                                range_max: None,
                            },
                        },
                        FieldSpec {
                            name: "amount_cents".to_string(),
                            field_type: FieldType::I64,
                            required: true,
                            constraints: FieldConstraints {
                                min_len: None,
                                max_len: None,
                                non_empty: false,
                                range_min: Some(0.0),
                                range_max: Some(1_000_000_000.0),
                            },
                        },
                        FieldSpec {
                            name: "tags".to_string(),
                            field_type: FieldType::Vec(Box::new(FieldType::String)),
                            required: false,
                            constraints: FieldConstraints::default(),
                        },
                    ],
                    variants: Vec::new(),
                },
                EntitySpec {
                    name: "EntryStatus".to_string(),
                    kind: EntityKind::Enum,
                    description: "Deterministic entry lifecycle state".to_string(),
                    fields: Vec::new(),
                    variants: vec![
                        "Pending".to_string(),
                        "Verified".to_string(),
                        "Archived".to_string(),
                    ],
                },
            ],
            operations: vec![OperationSpec {
                name: "record_entry".to_string(),
                description: "Validate and normalize a ledger entry offline".to_string(),
                input_entity: Some("LedgerEntry".to_string()),
                params: vec![ParamSpec {
                    name: "operator_id".to_string(),
                    param_type: FieldType::String,
                }],
                output_type: "String".to_string(),
                error_variant: "LedgerValidation".to_string(),
                preconditions: vec![
                    "entry.entry_id is non-empty and within 3..=64 bytes".to_string(),
                    "operator_id is sanitized".to_string(),
                ],
                postconditions: vec!["returns normalized entry_id string".to_string()],
            }],
            seed_sources: SeedSourcesSpec::default(),
            ui_layout_spec: Some(UiLayoutSpec {
                title: "Offline Ledger Studio".to_string(),
                palette: ColorPalette {
                    primary: "#1D4ED8".to_string(),
                    secondary: "#0F766E".to_string(),
                    background: "#0F172A".to_string(),
                    surface: "#1E293B".to_string(),
                    text: "#F8FAFC".to_string(),
                },
                canvas_width: 1280,
                canvas_height: 800,
                regions: vec![
                    LayoutRegion {
                        id: "top_bar".to_string(),
                        role: "header".to_string(),
                        x: 0,
                        y: 0,
                        width: 1280,
                        height: 64,
                    },
                    LayoutRegion {
                        id: "nav_rail".to_string(),
                        role: "sidebar".to_string(),
                        x: 0,
                        y: 64,
                        width: 280,
                        height: 672,
                    },
                    LayoutRegion {
                        id: "workspace".to_string(),
                        role: "main".to_string(),
                        x: 280,
                        y: 64,
                        width: 1000,
                        height: 672,
                    },
                    LayoutRegion {
                        id: "status_bar".to_string(),
                        role: "footer".to_string(),
                        x: 0,
                        y: 736,
                        width: 1280,
                        height: 64,
                    },
                ],
            }),
            file_protection: FileProtectionSpec::default(),
        }
    }
}

pub fn load_blueprint_from_file(path: &Path) -> Result<BlueprintSpec, StudioError> {
    let meta = fs::metadata(path).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    if meta.len() > MAX_BLUEPRINT_FILE_BYTES {
        return Err(StudioError::PathSafety(format!(
            "blueprint file '{}' exceeds maximum allowed size of {} bytes",
            path.display(),
            MAX_BLUEPRINT_FILE_BYTES
        )));
    }
    let content = fs::read_to_string(path).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "toml" {
        toml::from_str::<BlueprintSpec>(&content).map_err(|source| StudioError::TomlParse {
            path: path.to_path_buf(),
            source,
        })
    } else {
        serde_json::from_str::<BlueprintSpec>(&content).map_err(|source| StudioError::JsonParse {
            path: path.to_path_buf(),
            source,
        })
    }
}

pub fn save_blueprint_to_file(spec: &BlueprintSpec, path: &Path) -> Result<(), StudioError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| StudioError::Io {
                path: parent.to_path_buf(),
                source,
            })?;
        }
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let encoded = if ext == "toml" {
        toml::to_string_pretty(spec).map_err(|e| StudioError::Serialize(e.to_string()))?
    } else {
        serde_json::to_string_pretty(spec).map_err(|e| StudioError::Serialize(e.to_string()))?
    };
    fs::write(path, encoded).map_err(|source| StudioError::Io {
        path: path.to_path_buf(),
        source,
    })
}

fn default_true() -> bool {
    true
}

fn default_version() -> String {
    "0.1.0".to_string()
}

fn default_max_input_bytes() -> u64 {
    1_048_576
}

fn default_max_depth_or_items() -> usize {
    10_000
}

fn default_canvas_width() -> u32 {
    1280
}

fn default_canvas_height() -> u32 {
    800
}

fn default_generated_start() -> String {
    "// [GENERATED-START:".to_string()
}

fn default_generated_end() -> String {
    "// [GENERATED-END:".to_string()
}

fn default_user_start() -> String {
    "// [USER-CODE-START:".to_string()
}

fn default_user_end() -> String {
    "// [USER-CODE-END:".to_string()
}
`;

const VALIDATOR_RS = String.raw`use std::collections::BTreeSet;

use crate::error::{Severity, StudioError, ValidationIssue};
use crate::schema::{Archetype, BlueprintSpec, EntityKind};

const RUST_KEYWORDS: &[&str] = &[
    "abstract", "as", "async", "await", "become", "box", "break", "const", "continue", "crate",
    "do", "dyn", "else", "enum", "extern", "false", "final", "fn", "for", "if", "impl", "in",
    "let", "loop", "macro", "match", "mod", "move", "mut", "override", "priv", "pub", "ref",
    "return", "self", "Self", "static", "struct", "super", "trait", "true", "try", "type",
    "typeof", "unsafe", "unsized", "use", "virtual", "where", "while", "yield",
];

const NETWORK_CRATES: &[&str] = &[
    "reqwest",
    "hyper",
    "ureq",
    "isahc",
    "surf",
    "curl",
    "lettre",
    "tonic",
    "tungstenite",
    "tokio_tungstenite",
];

const SECRET_MARKERS: &[&str] = &[
    "sk_live_",
    "sk_test_",
    "ghp_",
    "akia",
    "-----begin private key-----",
    "-----begin rsa private key-----",
    "api_key=",
    "secret_key=",
    "password=",
];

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
    let mut issues = Vec::new();

    validate_project(spec, &mut issues);
    validate_red_lines(spec, &mut issues);
    validate_entities(spec, &mut issues);
    validate_operations(spec, &mut issues);
    validate_ui_layout(spec, &mut issues);
    validate_file_protection(spec, &mut issues);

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

fn validate_project(spec: &BlueprintSpec, issues: &mut Vec<ValidationIssue>) {
    let name = &spec.project.name;
    if !is_valid_snake_ident(name) || name.len() > 64 {
        push_err(
            issues,
            "E001",
            "project.name",
            format!(
                "'{name}' must be a non-keyword snake_case Rust crate identifier (1..=64 chars, [a-z0-9_])"
            ),
        );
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
            "project version must be a non-empty ASCII semver string",
        );
    }

    if spec.project.archetype == Archetype::WebService && spec.project.offline_only {
        push_warn(
            issues,
            "W001",
            "project.archetype",
            "web_service with offline_only=true will bind/dispatch purely locally without external network crates",
        );
    }
}

fn validate_red_lines(spec: &BlueprintSpec, issues: &mut Vec<ValidationIssue>) {
    let rules = &spec.red_line_rules;

    if rules.max_input_bytes == 0 || rules.max_input_bytes > 104_857_600 {
        push_err(
            issues,
            "E003",
            "red_line_rules.max_input_bytes",
            "max_input_bytes must be between 1 and 104_857_600 (100 MiB)",
        );
    }

    if rules.max_depth_or_items == 0 || rules.max_depth_or_items > 1_000_000 {
        push_err(
            issues,
            "E004",
            "red_line_rules.max_depth_or_items",
            "max_depth_or_items must be between 1 and 1_000_000",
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
        push_err(
            issues,
            "E005",
            "red_line_rules.allowed_dependencies",
            format!("dependency conflict: '{dep}' appears in both allowed_dependencies and forbidden_dependencies"),
        );
    }

    if spec.project.offline_only {
        for dep in &allowed_norm {
            if NETWORK_CRATES.contains(&dep.as_str()) {
                push_err(
                    issues,
                    "E006",
                    "red_line_rules.allowed_dependencies",
                    format!(
                        "offline_only conflict: network crate '{dep}' cannot be allowed when project.offline_only=true"
                    ),
                );
            }
        }
    }

    if rules.forbid_hardcoded_secrets {
        check_secret_string(&spec.project.name, "project.name", issues);
        for (idx, ent) in spec.entities.iter().enumerate() {
            check_secret_string(
                &ent.description,
                &format!("entities[{idx}].description"),
                issues,
            );
            for (fidx, field) in ent.fields.iter().enumerate() {
                check_secret_string(
                    &field.name,
                    &format!("entities[{idx}].fields[{fidx}].name"),
                    issues,
                );
            }
        }
        for (idx, op) in spec.operations.iter().enumerate() {
            check_secret_string(
                &op.description,
                &format!("operations[{idx}].description"),
                issues,
            );
            for (pidx, pre) in op.preconditions.iter().enumerate() {
                check_secret_string(
                    pre,
                    &format!("operations[{idx}].preconditions[{pidx}]"),
                    issues,
                );
            }
            for (pidx, post) in op.postconditions.iter().enumerate() {
                check_secret_string(
                    post,
                    &format!("operations[{idx}].postconditions[{pidx}]"),
                    issues,
                );
            }
        }
    }
}

fn check_secret_string(value: &str, field: &str, issues: &mut Vec<ValidationIssue>) {
    let lower = value.to_ascii_lowercase();
    for marker in SECRET_MARKERS {
        if lower.contains(marker) {
            push_err(
                issues,
                "E007",
                field,
                format!("potential hardcoded secret marker '{marker}' rejected by forbid_hardcoded_secrets"),
            );
        }
    }
}

fn validate_entities(spec: &BlueprintSpec, issues: &mut Vec<ValidationIssue>) {
    if spec.entities.len() > spec.red_line_rules.max_depth_or_items {
        push_err(
            issues,
            "E008",
            "entities",
            format!(
                "entity count ({}) exceeds red_line_rules.max_depth_or_items ({})",
                spec.entities.len(),
                spec.red_line_rules.max_depth_or_items
            ),
        );
    }

    let mut seen_entities = BTreeSet::new();
    for (idx, entity) in spec.entities.iter().enumerate() {
        let ent_path = format!("entities[{idx}]");
        if !is_valid_pascal_ident(&entity.name) {
            push_err(
                issues,
                "E009",
                &format!("{ent_path}.name"),
                format!("entity name '{}' must be a valid non-keyword PascalCase Rust identifier", entity.name),
            );
        }
        if !seen_entities.insert(entity.name.clone()) {
            push_err(
                issues,
                "E010",
                &format!("{ent_path}.name"),
                format!("duplicate entity name '{}'", entity.name),
            );
        }

        match entity.kind {
            EntityKind::Struct => {
                if entity.fields.len() > spec.red_line_rules.max_depth_or_items {
                    push_err(
                        issues,
                        "E011",
                        &format!("{ent_path}.fields"),
                        "field count exceeds red_line_rules.max_depth_or_items",
                    );
                }
                let mut seen_fields = BTreeSet::new();
                for (fidx, field) in entity.fields.iter().enumerate() {
                    let f_path = format!("{ent_path}.fields[{fidx}]");
                    if !is_valid_snake_ident(&field.name) {
                        push_err(
                            issues,
                            "E012",
                            &format!("{f_path}.name"),
                            format!(
                                "field name '{}' must be a valid non-keyword snake_case Rust identifier",
                                field.name
                            ),
                        );
                    }
                    if !seen_fields.insert(field.name.clone()) {
                        push_err(
                            issues,
                            "E013",
                            &format!("{f_path}.name"),
                            format!(
                                "duplicate field name '{}' in entity '{}'",
                                field.name, entity.name
                            ),
                        );
                    }

                    if let (Some(min), Some(max)) =
                        (field.constraints.min_len, field.constraints.max_len)
                    {
                        if min > max {
                            push_err(
                                issues,
                                "E014",
                                &format!("{f_path}.constraints"),
                                format!("invalid length bounds: min_len ({min}) > max_len ({max})"),
                            );
                        }
                    }

                    if let Some(rmin) = field.constraints.range_min {
                        if !rmin.is_finite() {
                            push_err(
                                issues,
                                "E015",
                                &format!("{f_path}.constraints.range_min"),
                                "range_min must be a finite number",
                            );
                        }
                    }
                    if let Some(rmax) = field.constraints.range_max {
                        if !rmax.is_finite() {
                            push_err(
                                issues,
                                "E015",
                                &format!("{f_path}.constraints.range_max"),
                                "range_max must be a finite number",
                            );
                        }
                    }
                    if let (Some(rmin), Some(rmax)) =
                        (field.constraints.range_min, field.constraints.range_max)
                    {
                        if rmin > rmax {
                            push_err(
                                issues,
                                "E016",
                                &format!("{f_path}.constraints"),
                                format!(
                                    "invalid numeric bounds: range_min ({rmin}) > range_max ({rmax})"
                                ),
                            );
                        }
                    }

                    if (field.constraints.range_min.is_some()
                        || field.constraints.range_max.is_some())
                        && !field.field_type.is_numeric()
                    {
                        push_err(
                            issues,
                            "E017",
                            &format!("{f_path}.constraints"),
                            format!(
                                "numeric range constraint applied to non-numeric field '{}' ({})",
                                field.name, field.field_type
                            ),
                        );
                    }

                    if (field.constraints.min_len.is_some()
                        || field.constraints.max_len.is_some()
                        || field.constraints.non_empty)
                        && !field.field_type.is_string_like()
                        && !field.field_type.is_vec()
                    {
                        push_err(
                            issues,
                            "E018",
                            &format!("{f_path}.constraints"),
                            format!(
                                "length/non_empty constraint applied to unsupported field '{}' ({})",
                                field.name, field.field_type
                            ),
                        );
                    }
                }
            }
            EntityKind::Enum => {
                if entity.variants.is_empty() {
                    push_err(
                        issues,
                        "E019",
                        &format!("{ent_path}.variants"),
                        format!("enum entity '{}' must declare at least one variant", entity.name),
                    );
                }
                let mut seen_variants = BTreeSet::new();
                for (vidx, variant) in entity.variants.iter().enumerate() {
                    if !is_valid_pascal_ident(variant) {
                        push_err(
                            issues,
                            "E020",
                            &format!("{ent_path}.variants[{vidx}]"),
                            format!("enum variant '{variant}' must be a valid non-keyword PascalCase identifier"),
                        );
                    }
                    if !seen_variants.insert(variant.clone()) {
                        push_err(
                            issues,
                            "E021",
                            &format!("{ent_path}.variants[{vidx}]"),
                            format!("duplicate enum variant '{variant}' in '{}'", entity.name),
                        );
                    }
                }
            }
        }
    }
}

fn validate_operations(spec: &BlueprintSpec, issues: &mut Vec<ValidationIssue>) {
    if spec.operations.len() > spec.red_line_rules.max_depth_or_items {
        push_err(
            issues,
            "E022",
            "operations",
            "operation count exceeds red_line_rules.max_depth_or_items",
        );
    }

    let entity_names: BTreeSet<&str> = spec.entities.iter().map(|e| e.name.as_str()).collect();
    let mut seen_ops = BTreeSet::new();

    for (idx, op) in spec.operations.iter().enumerate() {
        let op_path = format!("operations[{idx}]");
        if !is_valid_snake_ident(&op.name) {
            push_err(
                issues,
                "E023",
                &format!("{op_path}.name"),
                format!("operation name '{}' must be a valid non-keyword snake_case identifier", op.name),
            );
        }
        if !seen_ops.insert(op.name.clone()) {
            push_err(
                issues,
                "E024",
                &format!("{op_path}.name"),
                format!("duplicate operation name '{}'", op.name),
            );
        }

        if !is_valid_pascal_ident(&op.error_variant) {
            push_err(
                issues,
                "E025",
                &format!("{op_path}.error_variant"),
                format!(
                    "error_variant '{}' must be a valid non-keyword PascalCase identifier",
                    op.error_variant
                ),
            );
        }

        if op.output_type.trim().is_empty() {
            push_err(
                issues,
                "E026",
                &format!("{op_path}.output_type"),
                "output_type must not be empty",
            );
        }

        if let Some(ref input_ent) = op.input_entity {
            if !entity_names.contains(input_ent.as_str()) {
                push_err(
                    issues,
                    "E027",
                    &format!("{op_path}.input_entity"),
                    format!("referenced input_entity '{input_ent}' does not exist in entities"),
                );
            }
        }

        let mut seen_params = BTreeSet::new();
        for (pidx, param) in op.params.iter().enumerate() {
            if !is_valid_snake_ident(&param.name) {
                push_err(
                    issues,
                    "E028",
                    &format!("{op_path}.params[{pidx}].name"),
                    format!("param name '{}' must be a valid non-keyword snake_case identifier", param.name),
                );
            }
            if !seen_params.insert(param.name.clone()) {
                push_err(
                    issues,
                    "E029",
                    &format!("{op_path}.params[{pidx}].name"),
                    format!("duplicate param '{}' in operation '{}'", param.name, op.name),
                );
            }
        }
    }
}

fn validate_ui_layout(spec: &BlueprintSpec, issues: &mut Vec<ValidationIssue>) {
    let Some(ref ui) = spec.ui_layout_spec else {
        return;
    };

    if ui.title.trim().is_empty() {
        push_err(
            issues,
            "E030",
            "ui_layout_spec.title",
            "UI title must not be empty",
        );
    }

    if ui.canvas_width == 0 || ui.canvas_height == 0 {
        push_err(
            issues,
            "E031",
            "ui_layout_spec.canvas",
            "canvas_width and canvas_height must be > 0",
        );
    }

    let palette_tokens = [
        ("primary", &ui.palette.primary),
        ("secondary", &ui.palette.secondary),
        ("background", &ui.palette.background),
        ("surface", &ui.palette.surface),
        ("text", &ui.palette.text),
    ];
    for (token_name, hex) in palette_tokens {
        if !is_valid_hex_color(hex) {
            push_err(
                issues,
                "E032",
                &format!("ui_layout_spec.palette.{token_name}"),
                format!("color '{hex}' must be a valid #RRGGBB hex string"),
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
            push_err(
                issues,
                "E033",
                &format!("{r_path}.id"),
                format!("region id '{}' must be non-empty ASCII [a-zA-Z0-9_-]", region.id),
            );
        }
        if !seen_regions.insert(region.id.clone()) {
            push_err(
                issues,
                "E034",
                &format!("{r_path}.id"),
                format!("duplicate UI region id '{}'", region.id),
            );
        }
        if region.width == 0 || region.height == 0 {
            push_err(
                issues,
                "E035",
                &r_path,
                format!("region '{}' width and height must be > 0", region.id),
            );
        }
        let right = region.x.saturating_add(region.width);
        let bottom = region.y.saturating_add(region.height);
        if right > ui.canvas_width || bottom > ui.canvas_height {
            push_err(
                issues,
                "E036",
                &r_path,
                format!(
                    "region '{}' ({}x{} at {},{}) exceeds canvas bounds {}x{}",
                    region.id,
                    region.width,
                    region.height,
                    region.x,
                    region.y,
                    ui.canvas_width,
                    ui.canvas_height
                ),
            );
        }
    }
}

fn validate_file_protection(spec: &BlueprintSpec, issues: &mut Vec<ValidationIssue>) {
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
            "file protection marker prefixes must not be empty",
        );
    }
}

pub fn is_rust_keyword(ident: &str) -> bool {
    RUST_KEYWORDS.contains(&ident)
}

pub fn is_valid_snake_ident(ident: &str) -> bool {
    if ident.is_empty() || is_rust_keyword(ident) {
        return false;
    }
    if ident.starts_with('_') || ident.ends_with('_') || ident.contains("__") {
        return false;
    }
    let mut chars = ident.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

pub fn is_valid_pascal_ident(ident: &str) -> bool {
    if ident.is_empty() || is_rust_keyword(ident) {
        return false;
    }
    let mut chars = ident.chars();
    match chars.next() {
        Some(c) if c.is_ascii_uppercase() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_alphanumeric())
}

fn is_valid_hex_color(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn normalize_crate_name(name: &str) -> String {
    name.trim().to_ascii_lowercase().replace('-', "_")
}
`;

const SEED_PARSER_RS = String.raw`use std::collections::BTreeSet;
use std::fmt::Write;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde::Deserialize;

use crate::error::StudioError;
use crate::schema::{
    BlueprintSpec, ColorPalette, EntityKind, EntitySpec, FieldConstraints, FieldSpec, FieldType,
    LayoutRegion, UiLayoutSpec,
};
use crate::validator::{is_valid_pascal_ident, is_valid_snake_ident};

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
    let bytes = cleaned.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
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
                let body_start = abs_name_start + brace_rel + 1;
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
                    i = body_end + 1;
                    continue;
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
    let mut start = 0usize;

    for (idx, ch) in body.char_indices() {
        match ch {
            '<' => angle_depth += 1,
            '>' => angle_depth = angle_depth.saturating_sub(1),
            '(' => paren_depth += 1,
            ')' => paren_depth = paren_depth.saturating_sub(1),
            ',' if angle_depth == 0 && paren_depth == 0 => {
                parts.push(&body[start..idx]);
                start = idx + 1;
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
                return rest[close + 1..].trim_start();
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
                let field_type =
                    FieldType::parse(&ftype_raw).map_err(StudioError::SeedParse)?;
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
        if line.starts_with('[') && line.ends_with(']') {
            if let Some(ent) = current.take() {
                entities.push(ent);
                if entities.len() >= max_items {
                    return Err(StudioError::SeedParse(
                        "schema entities exceed max_depth_or_items".to_string(),
                    ));
                }
            }
            let name = line[1..line.len() - 1].trim();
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

    Ok(UiLayoutSpec {
        title: title.to_string(),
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
    let data_offset = u32::from_le_bytes([bytes[10], bytes[11], bytes[12], bytes[13]]) as usize;
    let width_i = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]);
    let height_i = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).abs();
    let bpp = u16::from_le_bytes([bytes[28], bytes[29]]);

    if width_i <= 0 || height_i <= 0 {
        return Err(StudioError::SeedParse("invalid BMP dimensions".to_string()));
    }
    let width = width_i as u32;
    let height = height_i as u32;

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
        let vivid_sat =
            most_vivid[0].max(most_vivid[1]).max(most_vivid[2])
                - most_vivid[0].min(most_vivid[1]).min(most_vivid[2]);
        if sat > vivid_sat {
            most_vivid = [r, g, b];
        }

        sum_r += u64::from(r);
        sum_g += u64::from(g);
        sum_b += u64::from(b);
    }

    let count = samples.len() as u64;
    let avg = [
        (sum_r / count) as u8,
        (sum_g / count) as u8,
        (sum_b / count) as u8,
    ];
    let secondary = [most_vivid[2], most_vivid[0], most_vivid[1]];

    ColorPalette {
        primary: format_hex(most_vivid),
        secondary: format_hex(secondary),
        background: format_hex(darkest),
        surface: format_hex(avg),
        text: format_hex(brightest),
    }
}

fn format_hex(rgb: [u8; 3]) -> String {
    format!("#{:02X}{:02X}{:02X}", rgb[0], rgb[1], rgb[2])
}

pub fn render_ui_css(ui: &UiLayoutSpec) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "/* [GENERATED-START: ui_palette_and_grid] */");
    let _ = writeln!(out, ":root {{");
    let _ = writeln!(out, "  --color-primary: {};", ui.palette.primary);
    let _ = writeln!(out, "  --color-secondary: {};", ui.palette.secondary);
    let _ = writeln!(out, "  --color-background: {};", ui.palette.background);
    let _ = writeln!(out, "  --color-surface: {};", ui.palette.surface);
    let _ = writeln!(out, "  --color-text: {};", ui.palette.text);
    let _ = writeln!(out, "  --canvas-width: {}px;", ui.canvas_width);
    let _ = writeln!(out, "  --canvas-height: {}px;", ui.canvas_height);
    let _ = writeln!(out, "}}\n");
    let _ = writeln!(out, "* {{ box-sizing: border-box; margin: 0; padding: 0; }}\n");
    let _ = writeln!(
        out,
        "body {{\n  background-color: var(--color-background);\n  color: var(--color-text);\n  font-family: \"Segoe UI\", system-ui, sans-serif;\n  min-height: 100vh;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".studio-canvas {{\n  position: relative;\n  width: var(--canvas-width);\n  height: var(--canvas-height);\n  margin: 0 auto;\n  background-color: var(--color-background);\n  overflow: hidden;\n}}\n"
    );
    let _ = writeln!(
        out,
        ".studio-region {{\n  position: absolute;\n  background-color: var(--color-surface);\n  border: 1px solid var(--color-secondary);\n  padding: 12px;\n  overflow: auto;\n}}\n"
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
    let _ = writeln!(out, "/* [USER-CODE-START: custom_ui_styles] */");
    let _ = writeln!(out, "/* Add deterministic custom CSS overrides here. */");
    let _ = writeln!(out, "/* [USER-CODE-END: custom_ui_styles] */");
    out
}

pub fn render_ui_html(ui: &UiLayoutSpec) -> String {
    let mut out = String::new();
    let escaped_title = escape_html(&ui.title);
    let _ = writeln!(out, "<!DOCTYPE html>");
    let _ = writeln!(out, "<html lang=\"en\">");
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
    let _ = writeln!(out, "  <div class=\"studio-canvas\" data-title=\"{escaped_title}\">");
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
    let _ = writeln!(out, "  <!-- [USER-CODE-START: custom_ui_markup] -->");
    let _ = writeln!(out, "  <!-- Add offline static widgets here. -->");
    let _ = writeln!(out, "  <!-- [USER-CODE-END: custom_ui_markup] -->");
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
`;

const GENERATOR_RS = String.raw`use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write;
use std::fs;
use std::path::{Component, Path, PathBuf};

use crate::error::StudioError;
use crate::schema::{
    Archetype, ArchitectureStyle, BlueprintSpec, EntityKind, EntitySpec, FieldType, OperationSpec,
};
use crate::seed_parser::{render_ui_css, render_ui_html};
use crate::validator::validate_blueprint;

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
    validate_blueprint(spec)?;
    validate_output_root(output_dir)?;

    fs::create_dir_all(output_dir).map_err(|source| StudioError::Io {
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
        planned_files.insert("ui/layout.css".to_string(), render_ui_css(ui));
        planned_files.insert("ui/index.html".to_string(), render_ui_html(ui));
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

        if let Some(block_id) = parse_marker_id(line, "[USER-CODE-START:") {
            if let Some(saved_lines) = existing_blocks.get(&block_id) {
                for inner in lines.by_ref() {
                    if parse_marker_id(inner, "[USER-CODE-END:").as_deref()
                        == Some(block_id.as_str())
                    {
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
    let mut active_id: Option<String> = None;
    let mut buffer: Vec<String> = Vec::new();

    for line in content.lines() {
        if let Some(ref current_id) = active_id {
            if parse_marker_id(line, "[USER-CODE-END:").as_deref() == Some(current_id.as_str()) {
                map.insert(current_id.clone(), std::mem::take(&mut buffer));
                active_id = None;
            } else {
                buffer.push(line.to_string());
            }
        } else if let Some(start_id) = parse_marker_id(line, "[USER-CODE-START:") {
            active_id = Some(start_id);
            buffer.clear();
        }
    }

    map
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
    let _ = writeln!(
        out,
        "    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {{"
    );
    let _ = writeln!(out, "        match self {{");
    let _ = writeln!(
        out,
        "            Self::Validation(msg) => write!(f, \"validation error: {{msg}}\"),"
    );
    let _ = writeln!(
        out,
        "            Self::LimitExceeded(msg) => write!(f, \"limit exceeded: {{msg}}\"),"
    );
    let _ = writeln!(
        out,
        "            Self::Config(msg) => write!(f, \"config error: {{msg}}\"),"
    );
    let _ = writeln!(
        out,
        "            Self::Io(msg) => write!(f, \"io error: {{msg}}\"),"
    );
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
    let _ = writeln!(
        out,
        "            max_depth_or_items: {},",
        rules.max_depth_or_items
    );
    let _ = writeln!(out, "            offline_only: {},", spec.project.offline_only);
    let _ = writeln!(out, "            sanitize_inputs: {},", rules.sanitize_inputs);
    let _ = writeln!(out, "        }}");
    let _ = writeln!(out, "    }}");
    let _ = writeln!(out, "}}\n");

    let _ = writeln!(out, "impl RuntimeConfig {{");
    let _ = writeln!(
        out,
        "    pub fn validate(&self) -> Result<(), AppError> {{"
    );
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
    let mut out = String::new();
    let _ = writeln!(
        out,
        "use crate::config::{{check_collection_limit, RuntimeConfig}};"
    );
    let _ = writeln!(out, "use crate::error::AppError;\n");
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
                    let lit = format_numeric_literal(&field.field_type, rmin);
                    let _ = writeln!(
                        out,
                        "        if self.{fname} < {lit} {{ return Err(AppError::Validation(\"{}.{fname} must be >= {lit}\".to_string())); }}",
                        entity.name
                    );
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
    let mut out = String::new();
    let _ = writeln!(out, "use crate::config::{{sanitize_text, RuntimeConfig}};");
    let _ = writeln!(out, "use crate::error::AppError;");

    let mut imported_entities = BTreeSet::new();
    for op in &spec.operations {
        if let Some(ref ent) = op.input_entity {
            imported_entities.insert(ent.clone());
        }
        if spec.entities.iter().any(|e| e.name == op.output_type) {
            imported_entities.insert(op.output_type.clone());
        }
    }
    if !imported_entities.is_empty() {
        let list: Vec<String> = imported_entities.into_iter().collect();
        let _ = writeln!(out, "use crate::models::{{{}}};", list.join(", "));
    }
    let _ = writeln!(out);

    let _ = writeln!(out, "// [GENERATED-START: operations_signatures]");
    if spec.operations.is_empty() {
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
    if spec.red_line_rules.sanitize_inputs {
        for param in &op.params {
            if matches!(param.param_type, FieldType::String) {
                let _ = writeln!(
                    out,
                    "    let _{} = sanitize_text({}, config.max_input_bytes.min(usize::MAX as u64) as usize)?;",
                    param.name, param.name
                );
            }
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

fn default_return_expr(output_type: &str) -> String {
    match output_type.trim() {
        "()" => "()".to_string(),
        "String" => "String::new()".to_string(),
        "bool" => "false".to_string(),
        "u64" | "i64" | "usize" | "isize" | "u32" | "i32" => "0".to_string(),
        "f64" | "f32" => "0.0".to_string(),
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
        let _ = writeln!(out, "mod models;");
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
            let _ = writeln!(
                out,
                "    let steps = config.max_depth_or_items.min(10);"
            );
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
`;

const MAIN_RS = String.raw`#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used)]

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use deterministic_rust_studio::{
    extract_entities_from_rust_str, extract_entities_from_schema_str,
    extract_layout_from_image_bytes, generate_project, hydrate_blueprint_with_seeds,
    load_blueprint_from_file, save_blueprint_to_file, validate_blueprint, Archetype,
    ArchitectureStyle, BlueprintSpec, ColorPalette, EntityKind, EntitySpec, FieldConstraints,
    FieldSpec, FieldType, LayoutRegion, OperationSpec, StudioError, UiLayoutSpec,
};

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match dispatch(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}

fn dispatch(args: &[String]) -> Result<(), StudioError> {
    let Some(cmd) = args.first() else {
        print_help();
        return Ok(());
    };

    match cmd.as_str() {
        "-h" | "--help" | "help" => {
            print_help();
            Ok(())
        }
        "-V" | "--version" | "version" => {
            println!("deterministic-rust-studio {VERSION} (100% offline)");
            Ok(())
        }
        "init" => cmd_init(&args[1..]),
        "validate" => cmd_validate(&args[1..]),
        "generate" => cmd_generate(&args[1..]),
        "extract-seed" => cmd_extract_seed(&args[1..]),
        "wizard" => cmd_wizard(&args[1..]),
        other => Err(StudioError::CliUsage(format!(
            "unknown subcommand '{other}'. Run with --help for usage."
        ))),
    }
}

fn print_help() {
    println!(
        "Deterministic Rust Studio {VERSION} — 100% Offline Rule-Driven Code Studio

USAGE:
  deterministic-rust-studio <COMMAND> [OPTIONS]

COMMANDS:
  init --out <file.json|file.toml>
      Write a complete starter blueprint with all structured slots.

  validate --spec <file.json|file.toml> [--base-dir <dir>]
      Load blueprint (plus optional seed_sources) and run Stage 2 conflict & safety checks.

  generate --spec <file.json|file.toml> --out <target_dir> [--base-dir <dir>]
      Validate blueprint and generate/update Rust project while preserving [USER-CODE] blocks.

  extract-seed [--rust <file>]... [--schema <file>]... [--image <file>]... --out <blueprint.json>
      Deterministically extract entities/UI layout from existing local files (zero AI).

  wizard --out <blueprint.json|blueprint.toml> [--generate-to <target_dir>]
      Interactive 100% offline CLI slot editor to build and validate a BlueprintSpec.

OPTIONS:
  -h, --help       Show this help message
  -V, --version    Show version"
    );
}

fn cmd_init(args: &[String]) -> Result<(), StudioError> {
    let out = required_flag(args, "--out")?;
    let spec = BlueprintSpec::template();
    save_blueprint_to_file(&spec, Path::new(&out))?;
    println!("Wrote template blueprint to '{out}'.");
    Ok(())
}

fn cmd_validate(args: &[String]) -> Result<(), StudioError> {
    let spec_path = PathBuf::from(required_flag(args, "--spec")?);
    let base_dir = optional_flag(args, "--base-dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_base_dir(&spec_path));

    let mut spec = load_blueprint_from_file(&spec_path)?;
    let seed_report = hydrate_blueprint_with_seeds(&mut spec, &base_dir)?;
    let report = validate_blueprint(&spec)?;

    println!(
        "Blueprint '{}' is VALID (entities={}, operations={}, seeds_added={}, ui_extracted={}).",
        spec.project.name,
        spec.entities.len(),
        spec.operations.len(),
        seed_report.entities_added,
        seed_report.ui_extracted
    );
    for w in report.warnings() {
        println!("  {w}");
    }
    Ok(())
}

fn cmd_generate(args: &[String]) -> Result<(), StudioError> {
    let spec_path = PathBuf::from(required_flag(args, "--spec")?);
    let out_dir = PathBuf::from(required_flag(args, "--out")?);
    let base_dir = optional_flag(args, "--base-dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| default_base_dir(&spec_path));

    let mut spec = load_blueprint_from_file(&spec_path)?;
    let seed_report = hydrate_blueprint_with_seeds(&mut spec, &base_dir)?;
    let validation = validate_blueprint(&spec)?;
    for w in validation.warnings() {
        eprintln!("  {w}");
    }

    let summary = generate_project(&spec, &out_dir)?;
    println!(
        "Generated project '{}' in '{}' ({} files written, {} [USER-CODE] blocks preserved, {} seed entities added).",
        spec.project.name,
        summary.output_dir.display(),
        summary.files_written.len(),
        summary.preserved_blocks,
        seed_report.entities_added
    );
    for file in &summary.files_written {
        println!("  - {}", file.display());
    }
    Ok(())
}

fn cmd_extract_seed(args: &[String]) -> Result<(), StudioError> {
    let out_path = PathBuf::from(required_flag(args, "--out")?);
    let rust_paths = multi_flag(args, "--rust")?;
    let schema_paths = multi_flag(args, "--schema")?;
    let image_paths = multi_flag(args, "--image")?;

    let mut spec = BlueprintSpec::template();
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

    save_blueprint_to_file(&spec, &out_path)?;
    println!(
        "Extracted {} entities (ui={}) into '{}'.",
        spec.entities.len(),
        spec.ui_layout_spec.is_some(),
        out_path.display()
    );
    Ok(())
}

fn cmd_wizard(args: &[String]) -> Result<(), StudioError> {
    let out_path = PathBuf::from(required_flag(args, "--out")?);
    let gen_dir = optional_flag(args, "--generate-to").map(PathBuf::from);

    println!("=== Deterministic Rust Studio — Offline Slot Wizard ===");
    let mut spec = BlueprintSpec::template();
    spec.entities.clear();
    spec.operations.clear();

    spec.project.name = prompt_with_default("1. Crate name (snake_case)", "offline_studio_app")?;
    let arch_raw = prompt_with_default(
        "2. Archetype (cli_tool | web_service | simulation_core)",
        "cli_tool",
    )?;
    spec.project.archetype = match arch_raw.as_str() {
        "cli_tool" => Archetype::CliTool,
        "web_service" => Archetype::WebService,
        "simulation_core" => Archetype::SimulationCore,
        other => {
            return Err(StudioError::CliUsage(format!(
                "invalid archetype '{other}'"
            )));
        }
    };

    let style_raw = prompt_with_default(
        "3. Architecture style (modular | monolithic_clean)",
        "modular",
    )?;
    spec.project.architecture_style = match style_raw.as_str() {
        "modular" => ArchitectureStyle::Modular,
        "monolithic_clean" => ArchitectureStyle::MonolithicClean,
        other => {
            return Err(StudioError::CliUsage(format!(
                "invalid architecture_style '{other}'"
            )));
        }
    };

    spec.project.offline_only = prompt_bool("4. Enforce offline_only=true?", true)?;
    spec.red_line_rules.forbid_unsafe = prompt_bool("5. Forbid unsafe_code?", true)?;
    spec.red_line_rules.forbid_unwrap_in_app_logic =
        prompt_bool("6. Forbid unwrap/expect in app logic?", true)?;

    let entity_count_raw = prompt_with_default("7. Number of struct entities to define", "1")?;
    let entity_count: usize = entity_count_raw
        .parse()
        .map_err(|_| StudioError::CliUsage("invalid entity count".to_string()))?;

    for idx in 0..entity_count {
        let ename = prompt_with_default(
            &format!("   Entity #{} name (PascalCase)", idx + 1),
            "RecordItem",
        )?;
        let fname = prompt_with_default("     Primary field name (snake_case)", "label")?;
        let ftype_raw = prompt_with_default(
            "     Field type (String | u64 | i64 | f64 | bool | Option<String> | Vec<String>)",
            "String",
        )?;
        let field_type = FieldType::parse(&ftype_raw).map_err(StudioError::CliUsage)?;
        spec.entities.push(EntitySpec {
            name: ename,
            kind: EntityKind::Struct,
            description: "Created via offline wizard".to_string(),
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

    if prompt_bool("8. Add an operation?", true)? {
        let op_name = prompt_with_default("   Operation name (snake_case)", "process_item")?;
        let input_ent = spec.entities.first().map(|e| e.name.clone());
        spec.operations.push(OperationSpec {
            name: op_name,
            description: "Deterministic offline operation".to_string(),
            input_entity: input_ent,
            params: Vec::new(),
            output_type: "String".to_string(),
            error_variant: "Processing".to_string(),
            preconditions: vec!["input entity passes validation".to_string()],
            postconditions: vec!["returns deterministic summary".to_string()],
        });
    }

    if prompt_bool("9. Generate deterministic HTML/CSS UI layout?", true)? {
        let primary = prompt_with_default("   Primary color (#RRGGBB)", "#1D4ED8")?;
        let bg = prompt_with_default("   Background color (#RRGGBB)", "#0F172A")?;
        spec.ui_layout_spec = Some(UiLayoutSpec {
            title: spec.project.name.clone(),
            palette: ColorPalette {
                primary,
                secondary: "#0F766E".to_string(),
                background: bg,
                surface: "#1E293B".to_string(),
                text: "#F8FAFC".to_string(),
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

    validate_blueprint(&spec)?;
    save_blueprint_to_file(&spec, &out_path)?;
    println!("Saved validated blueprint to '{}'.", out_path.display());

    if let Some(target_dir) = gen_dir {
        let summary = generate_project(&spec, &target_dir)?;
        println!(
            "Generated project into '{}' ({} files).",
            summary.output_dir.display(),
            summary.files_written.len()
        );
    }

    Ok(())
}

fn prompt_with_default(label: &str, default: &str) -> Result<String, StudioError> {
    print!("{label} [{default}]: ");
    io::stdout()
        .flush()
        .map_err(|source| StudioError::Io {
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

fn prompt_bool(label: &str, default: bool) -> Result<bool, StudioError> {
    let def_str = if default { "y" } else { "n" };
    let ans = prompt_with_default(label, def_str)?.to_ascii_lowercase();
    match ans.as_str() {
        "y" | "yes" | "true" | "1" => Ok(true),
        "n" | "no" | "false" | "0" => Ok(false),
        _ => Err(StudioError::CliUsage(format!(
            "expected boolean (y/n), got '{ans}'"
        ))),
    }
}

fn required_flag(args: &[String], flag: &str) -> Result<String, StudioError> {
    optional_flag(args, flag)
        .ok_or_else(|| StudioError::CliUsage(format!("missing required flag '{flag}'")))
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

fn multi_flag(args: &[String], flag: &str) -> Result<Vec<String>, StudioError> {
    let mut values = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == flag {
            let val = args.get(i + 1).ok_or_else(|| {
                StudioError::CliUsage(format!("flag '{flag}' requires a value"))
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
`;

const INTEGRATION_TESTS_RS = String.raw`#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used)]

use std::error::Error;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

use deterministic_rust_studio::{
    extract_entities_from_rust_str, extract_entities_from_schema_str,
    extract_layout_from_image_bytes, generate_project, hydrate_blueprint_with_seeds,
    load_blueprint_from_file, save_blueprint_to_file, validate_blueprint, ArchitectureStyle,
    BlueprintSpec, EntityKind, EntitySpec, FieldConstraints, FieldSpec, FieldType, LayoutRegion,
    StudioError,
};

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
    assert_eq!(summary.files_written.len(), 9);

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
    assert_eq!(summary.files_written.len(), 8);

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
fn seed_extraction_rust_schema_and_ppm_image_are_deterministic() -> Result<(), Box<dyn Error>> {
    let rust_src = r#"
        // sample comment with struct Fake { a: u64 }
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
    let ui = extract_layout_from_image_bytes(&ppm, "PPM Derived UI", 100)?;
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
    ];
    for rel in files {
        let a = fs::read_to_string(out_a.join(rel))?;
        let b = fs::read_to_string(out_b.join(rel))?;
        assert_eq!(a, b, "non-deterministic output detected in {rel}");
    }

    Ok(())
}
`;

const EXAMPLE_BLUEPRINT_JSON = String.raw`{
  "project": {
    "name": "offline_inventory_core",
    "version": "0.1.0",
    "archetype": "cli_tool",
    "architecture_style": "modular",
    "offline_only": true
  },
  "red_line_rules": {
    "forbid_unsafe": true,
    "forbid_unwrap_in_app_logic": true,
    "max_input_bytes": 1048576,
    "max_depth_or_items": 10000,
    "allowed_dependencies": [],
    "forbidden_dependencies": [
      "reqwest",
      "hyper",
      "ureq",
      "curl"
    ],
    "sanitize_inputs": true,
    "forbid_hardcoded_secrets": true
  },
  "entities": [
    {
      "name": "WarehouseItem",
      "kind": "struct",
      "description": "Validated inventory record tracked offline",
      "fields": [
        {
          "name": "sku",
          "field_type": "String",
          "required": true,
          "constraints": {
            "min_len": 3,
            "max_len": 32,
            "non_empty": true,
            "range_min": null,
            "range_max": null
          }
        },
        {
          "name": "quantity",
          "field_type": "u64",
          "required": true,
          "constraints": {
            "min_len": null,
            "max_len": null,
            "non_empty": false,
            "range_min": 0.0,
            "range_max": 1000000.0
          }
        },
        {
          "name": "notes",
          "field_type": "Option<String>",
          "required": false,
          "constraints": {
            "min_len": null,
            "max_len": 256,
            "non_empty": false,
            "range_min": null,
            "range_max": null
          }
        },
        {
          "name": "tags",
          "field_type": "Vec<String>",
          "required": false,
          "constraints": {
            "min_len": null,
            "max_len": 64,
            "non_empty": false,
            "range_min": null,
            "range_max": null
          }
        }
      ],
      "variants": []
    },
    {
      "name": "ItemCondition",
      "kind": "enum",
      "description": "Deterministic physical item state",
      "fields": [],
      "variants": [
        "New",
        "Inspected",
        "Quarantined"
      ]
    }
  ],
  "operations": [
    {
      "name": "register_item",
      "description": "Validate and register a warehouse item offline",
      "input_entity": "WarehouseItem",
      "params": [
        {
          "name": "operator_code",
          "param_type": "String"
        }
      ],
      "output_type": "String",
      "error_variant": "InventoryValidation",
      "preconditions": [
        "input.sku length is 3..=32 bytes and non-empty",
        "operator_code passes text sanitization"
      ],
      "postconditions": [
        "returns deterministic registration identifier"
      ]
    }
  ],
  "seed_sources": {
    "rust_files": [],
    "schema_files": [],
    "raw_image_files": []
  },
  "ui_layout_spec": {
    "title": "Offline Inventory Control Panel",
    "palette": {
      "primary": "#1D4ED8",
      "secondary": "#0F766E",
      "background": "#0F172A",
      "surface": "#1E293B",
      "text": "#F8FAFC"
    },
    "canvas_width": 1280,
    "canvas_height": 800,
    "regions": [
      {
        "id": "header_bar",
        "role": "header",
        "x": 0,
        "y": 0,
        "width": 1280,
        "height": 64
      },
      {
        "id": "nav_sidebar",
        "role": "sidebar",
        "x": 0,
        "y": 64,
        "width": 260,
        "height": 672
      },
      {
        "id": "main_grid",
        "role": "main",
        "x": 260,
        "y": 64,
        "width": 1020,
        "height": 672
      },
      {
        "id": "status_footer",
        "role": "footer",
        "x": 0,
        "y": 736,
        "width": 1280,
        "height": 64
      }
    ]
  },
  "file_protection": {
    "preserve_user_blocks": true,
    "generated_start_prefix": "// [GENERATED-START:",
    "generated_end_prefix": "// [GENERATED-END:",
    "user_start_prefix": "// [USER-CODE-START:",
    "user_end_prefix": "// [USER-CODE-END:"
  }
}
`;

const README_MD = [
  '# Deterministic Rust Studio (`deterministic-rust-studio.exe`)',
  '',
  'A **100% offline, deterministic, rule-driven Rust project & UI scaffolding generator**.',
  'Zero network calls, zero AI/LLM dependencies, zero telemetry.',
  '',
  '## 3-Stage Deterministic Pipeline',
  '1. **Stage 1 (`BlueprintSpec`)**: Explicit structured slots (`project`, `red_line_rules`, `entities`, `operations`, `seed_sources`, `ui_layout_spec`, `file_protection`) loaded from JSON/TOML or created via the offline CLI `wizard`.',
  '2. **Stage 2 (`validate_blueprint`)**: Enforces crate identifier rules, dependency allowlist/denylist conflicts, offline safety, numeric/string constraint bounds, UI canvas bounds, secret-marker checks, and path traversal protection before touching disk.',
  '3. **Stage 3 (`generate_project`)**: Emits clean, `std`-first Rust projects (`Cargo.toml`, `src/error.rs`, `src/config.rs`, `src/models.rs`, `src/operations.rs`, `src/main.rs`, `src/lib.rs`, plus optional `ui/layout.css` and `ui/index.html`) while preserving custom code inside `[USER-CODE-START: ...]` / `[USER-CODE-END: ...]` blocks on regeneration.',
  '',
  '## Offline Windows Usage',
  '```powershell',
  '.\\deterministic-rust-studio.exe --version',
  '.\\deterministic-rust-studio.exe validate --spec .\\example-blueprint.json',
  '.\\deterministic-rust-studio.exe generate --spec .\\example-blueprint.json --out C:\\Projects\\offline_inventory_core',
  '```',
].join('\n');

export const RUST_STUDIO_SOURCE_FILES: StudioSourceFile[] = [
  {
    path: '.github/workflows/build-windows-exe.yml',
    category: 'workflow',
    description: 'GitHub Actions workflow compiling and testing deterministic-rust-studio.exe on windows-latest',
    content: WORKFLOW_YML,
  },
  {
    path: 'Cargo.toml',
    category: 'manifest',
    description: 'Standalone Rust binary + library crate manifest (Edition 2021)',
    content: CARGO_TOML,
  },
  {
    path: 'src/lib.rs',
    category: 'rust_core',
    description: 'Library crate root enforcing #![forbid(unsafe_code)] and #![deny(clippy::unwrap_used, clippy::expect_used)]',
    content: LIB_RS,
  },
  {
    path: 'src/error.rs',
    category: 'rust_core',
    description: 'Unified StudioError enum and ValidationIssue structured error diagnostics',
    content: ERROR_RS,
  },
  {
    path: 'src/schema.rs',
    category: 'rust_core',
    description: 'Stage 1 BlueprintSpec slots, FieldType parser, JSON/TOML loaders, and default template',
    content: SCHEMA_RS,
  },
  {
    path: 'src/validator.rs',
    category: 'rust_core',
    description: 'Stage 2 deterministic rule & conflict validator (crate idents, dependency conflicts, bounds, secrets)',
    content: VALIDATOR_RS,
  },
  {
    path: 'src/seed_parser.rs',
    category: 'rust_core',
    description: 'Deterministic offline seed extractor (.rs, JSON/KV schema, PPM/BMP/PNG palette & grid) with path safety',
    content: SEED_PARSER_RS,
  },
  {
    path: 'src/generator.rs',
    category: 'rust_core',
    description: 'Stage 3 code generator with [USER-CODE-START] / [USER-CODE-END] block preservation',
    content: GENERATOR_RS,
  },
  {
    path: 'src/main.rs',
    category: 'rust_core',
    description: 'Offline CLI entrypoint (init, validate, generate, extract-seed, wizard)',
    content: MAIN_RS,
  },
  {
    path: 'tests/integration_tests.rs',
    category: 'tests',
    description: 'End-to-end tests verifying offline cargo check, conflict rejection, seed safety, and user-code preservation',
    content: INTEGRATION_TESTS_RS,
  },
  {
    path: 'example-blueprint.json',
    category: 'docs',
    description: 'Ready-to-run sample BlueprintSpec exercising all structured slots',
    content: EXAMPLE_BLUEPRINT_JSON,
  },
  {
    path: 'README.md',
    category: 'docs',
    description: 'Documentation and offline Windows PowerShell commands',
    content: README_MD,
  },
];
