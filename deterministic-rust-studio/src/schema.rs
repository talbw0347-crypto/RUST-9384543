use std::fmt;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::error::StudioError;
use crate::i18n::Lang;
use crate::rules::get_color_theme_preset;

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
    pub relations: Vec<RelationSpec>,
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
    #[serde(default)]
    pub language: Lang,
    #[serde(default)]
    pub system_template: SystemTemplate,
    #[serde(default = "default_initial_seed_count")]
    pub initial_seed_count: usize,
    #[serde(default)]
    pub numbering_mode: RecordNumberingMode,
    #[serde(default = "default_currency_unit")]
    pub default_unit: String,
    #[serde(default)]
    pub behavior_profile: BehaviorProfile,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum BehaviorProfile {
    #[default]
    Balanced,
    StrictAudit,
    ResourceGuard,
    FastOps,
}

impl fmt::Display for BehaviorProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Balanced => f.write_str("balanced"),
            Self::StrictAudit => f.write_str("strict_audit"),
            Self::ResourceGuard => f.write_str("resource_guard"),
            Self::FastOps => f.write_str("fast_ops"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SystemTemplate {
    #[default]
    Custom,
    Inventory,
    StorePos,
    FinanceLedger,
    HrDirectory,
    TasksOps,
    Simulation,
}

impl fmt::Display for SystemTemplate {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Custom => f.write_str("custom"),
            Self::Inventory => f.write_str("inventory"),
            Self::StorePos => f.write_str("store_pos"),
            Self::FinanceLedger => f.write_str("finance_ledger"),
            Self::HrDirectory => f.write_str("hr_directory"),
            Self::TasksOps => f.write_str("tasks_ops"),
            Self::Simulation => f.write_str("simulation"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RecordNumberingMode {
    #[default]
    Sequential,
    PaddedCode,
    PrefixedYear,
}

impl fmt::Display for RecordNumberingMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Sequential => f.write_str("sequential"),
            Self::PaddedCode => f.write_str("padded_code"),
            Self::PrefixedYear => f.write_str("prefixed_year"),
        }
    }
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

    pub fn nesting_depth(&self) -> usize {
        match self {
            Self::Option(inner) | Self::Vec(inner) => 1 + inner.nesting_depth(),
            _ => 0,
        }
    }

    pub fn innermost_base(&self) -> Self {
        match self {
            Self::Option(inner) | Self::Vec(inner) => inner.innermost_base(),
            other => other.clone(),
        }
    }

    pub fn flatten_safe(&self, max_depth: usize) -> (Self, bool) {
        match self {
            Self::Option(inner) => {
                let (flat_inner, inner_changed) = inner.flatten_safe(max_depth);
                if matches!(flat_inner, Self::Option(_)) {
                    return (flat_inner, true);
                }
                let depth = 1 + flat_inner.nesting_depth();
                if depth > max_depth {
                    let capped = Self::Option(Box::new(flat_inner.innermost_base()));
                    return (capped, true);
                }
                (Self::Option(Box::new(flat_inner)), inner_changed)
            }
            Self::Vec(inner) => {
                let (flat_inner, inner_changed) = inner.flatten_safe(max_depth);
                let depth = 1 + flat_inner.nesting_depth();
                if depth > max_depth {
                    let capped = Self::Vec(Box::new(flat_inner.innermost_base()));
                    return (capped, true);
                }
                (Self::Vec(Box::new(flat_inner)), inner_changed)
            }
            other => (other.clone(), false),
        }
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DeletePolicy {
    #[default]
    Restrict,
    Nullify,
    Cascade,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RelationEffectKind {
    #[default]
    ReferenceOnly,
    DecrementTarget,
    IncrementTarget,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RelationSpec {
    pub name: String,
    pub source_entity: String,
    pub source_field: String,
    pub target_entity: String,
    #[serde(default = "default_target_field")]
    pub target_field: String,
    #[serde(default)]
    pub on_delete: DeletePolicy,
    #[serde(default)]
    pub effect: RelationEffectKind,
    #[serde(default)]
    pub source_delta_field: Option<String>,
    #[serde(default)]
    pub target_value_field: Option<String>,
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
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub title: String,
    #[serde(default = "default_theme_mode")]
    pub theme_mode: String,
    #[serde(default = "default_direction")]
    pub direction: String,
    #[serde(default = "default_layout_preset")]
    pub layout_preset: String,
    #[serde(default = "default_font_scale")]
    pub font_scale: String,
    #[serde(default = "default_density")]
    pub density: String,
    #[serde(default = "default_motion_style")]
    pub motion_style: String,
    #[serde(default = "default_true")]
    pub confirm_destructive: bool,
    #[serde(default = "default_color_theme")]
    pub color_theme: String,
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
    #[serde(default = "default_border_color")]
    pub border: String,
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
        Self::template_for_lang(Lang::En)
    }

    pub fn template_for_lang(language: Lang) -> Self {
        let is_ar = language == Lang::Ar;
        Self {
            project: ProjectSpec {
                name: "offline_ledger_cli".to_string(),
                version: default_version(),
                archetype: Archetype::CliTool,
                architecture_style: ArchitectureStyle::Modular,
                offline_only: true,
                language,
                system_template: SystemTemplate::FinanceLedger,
                initial_seed_count: default_initial_seed_count(),
                numbering_mode: RecordNumberingMode::Sequential,
                default_unit: if is_ar {
                    "ر.س".to_string()
                } else {
                    "USD".to_string()
                },
                behavior_profile: BehaviorProfile::Balanced,
            },
            red_line_rules: RedLineRules::default(),
            entities: vec![
                EntitySpec {
                    name: "LedgerEntry".to_string(),
                    kind: EntityKind::Struct,
                    description: if is_ar {
                        "سجل مالي أو تدقيقي محلي يتم التحقق منه بدون اتصال".to_string()
                    } else {
                        "Validated offline financial or audit record".to_string()
                    },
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
                    description: if is_ar {
                        "حالة دورة حياة السجل الحتمية".to_string()
                    } else {
                        "Deterministic entry lifecycle state".to_string()
                    },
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
                description: if is_ar {
                    "التحقق من السجل وتوحيده محلياً بدون إنترنت".to_string()
                } else {
                    "Validate and normalize a ledger entry offline".to_string()
                },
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
            relations: Vec::new(),
            seed_sources: SeedSourcesSpec::default(),
            ui_layout_spec: Some(UiLayoutSpec {
                enabled: true,
                title: if is_ar {
                    "استوديو السجل المحلي".to_string()
                } else {
                    "Offline Ledger Studio".to_string()
                },
                theme_mode: default_theme_mode(),
                direction: if is_ar {
                    "rtl".to_string()
                } else {
                    default_direction()
                },
                layout_preset: default_layout_preset(),
                font_scale: default_font_scale(),
                density: default_density(),
                motion_style: default_motion_style(),
                confirm_destructive: true,
                color_theme: default_color_theme(),
                palette: ColorPalette {
                    primary: "#2563EB".to_string(),
                    secondary: "#0D9488".to_string(),
                    background: "#0F172A".to_string(),
                    surface: "#1E293B".to_string(),
                    text: "#F8FAFC".to_string(),
                    border: default_border_color(),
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

    pub fn template_for_system(system: SystemTemplate, language: Lang) -> Self {
        let is_ar = language == Lang::Ar;
        let mut spec = Self::template_for_lang(language);
        spec.project.system_template = system;

        match system {
            SystemTemplate::Custom => {
                spec.project.name = "custom_offline_app".to_string();
                if let Some(ref mut ui) = spec.ui_layout_spec {
                    ui.title = if is_ar {
                        "تطبيق إداري مخصص".to_string()
                    } else {
                        "Custom Workspace App".to_string()
                    };
                }
            }
            SystemTemplate::Inventory => {
                spec.project.name = "offline_inventory_core".to_string();
                spec.project.behavior_profile = BehaviorProfile::ResourceGuard;
                spec.project.default_unit = if is_ar {
                    "قطعة".to_string()
                } else {
                    "pcs".to_string()
                };
                spec.entities = vec![
                    EntitySpec {
                        name: "WarehouseItem".to_string(),
                        kind: EntityKind::Struct,
                        description: if is_ar {
                            "عنصر مخزون محلي يتم التحقق منه بدون إنترنت".to_string()
                        } else {
                            "Validated inventory record tracked offline".to_string()
                        },
                        fields: vec![
                            FieldSpec {
                                name: "sku".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    min_len: Some(2),
                                    max_len: Some(32),
                                    non_empty: true,
                                    range_min: None,
                                    range_max: None,
                                },
                            },
                            FieldSpec {
                                name: "name".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "quantity".to_string(),
                                field_type: FieldType::U64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(0.0),
                                    range_max: Some(1_000_000.0),
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "notes".to_string(),
                                field_type: FieldType::Option(Box::new(FieldType::String)),
                                required: false,
                                constraints: FieldConstraints {
                                    max_len: Some(256),
                                    ..FieldConstraints::default()
                                },
                            },
                        ],
                        variants: Vec::new(),
                    },
                    EntitySpec {
                        name: "ItemCondition".to_string(),
                        kind: EntityKind::Enum,
                        description: if is_ar {
                            "حالة الصنف في المستودع".to_string()
                        } else {
                            "Warehouse item condition".to_string()
                        },
                        fields: Vec::new(),
                        variants: vec![
                            "Available".to_string(),
                            "Inspected".to_string(),
                            "Quarantined".to_string(),
                        ],
                    },
                ];
                spec.operations = vec![OperationSpec {
                    name: "register_item".to_string(),
                    description: if is_ar {
                        "التحقق من الصنف وتسجيله في المستودع".to_string()
                    } else {
                        "Validate and register warehouse item".to_string()
                    },
                    input_entity: Some("WarehouseItem".to_string()),
                    params: vec![ParamSpec {
                        name: "operator_code".to_string(),
                        param_type: FieldType::String,
                    }],
                    output_type: "String".to_string(),
                    error_variant: "InventoryValidation".to_string(),
                    preconditions: vec!["sku is non-empty".to_string()],
                    postconditions: vec!["returns registration identifier".to_string()],
                }];
                spec.relations.clear();
                if let Some(ref mut ui) = spec.ui_layout_spec {
                    ui.title = if is_ar {
                        "نظام إدارة المخزون والمستودع".to_string()
                    } else {
                        "Offline Inventory System".to_string()
                    };
                }
            }
            SystemTemplate::StorePos => {
                spec.project.name = "offline_store_pos".to_string();
                spec.project.behavior_profile = BehaviorProfile::ResourceGuard;
                spec.project.numbering_mode = RecordNumberingMode::PaddedCode;
                spec.project.default_unit = if is_ar {
                    "ر.س".to_string()
                } else {
                    "USD".to_string()
                };
                spec.entities = vec![
                    EntitySpec {
                        name: "Product".to_string(),
                        kind: EntityKind::Struct,
                        description: if is_ar {
                            "بيانات المنتج والكمية المتاحة في المتجر".to_string()
                        } else {
                            "Store product catalog record".to_string()
                        },
                        fields: vec![
                            FieldSpec {
                                name: "name".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "price".to_string(),
                                field_type: FieldType::F64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(0.0),
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "stock".to_string(),
                                field_type: FieldType::U64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(0.0),
                                    ..FieldConstraints::default()
                                },
                            },
                        ],
                        variants: Vec::new(),
                    },
                    EntitySpec {
                        name: "Order".to_string(),
                        kind: EntityKind::Struct,
                        description: if is_ar {
                            "طلب بيع مرتبط بالمنتج ويخصم من المخزون تلقائياً".to_string()
                        } else {
                            "Sales order linked to product stock".to_string()
                        },
                        fields: vec![
                            FieldSpec {
                                name: "product_name".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "quantity".to_string(),
                                field_type: FieldType::U64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(1.0),
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "customer_name".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                        ],
                        variants: Vec::new(),
                    },
                ];
                spec.operations = vec![OperationSpec {
                    name: "create_order".to_string(),
                    description: if is_ar {
                        "إنشاء طلب بيع والتحقق من توفر الكمية".to_string()
                    } else {
                        "Validate and create store order".to_string()
                    },
                    input_entity: Some("Order".to_string()),
                    params: Vec::new(),
                    output_type: "Order".to_string(),
                    error_variant: "OrderValidation".to_string(),
                    preconditions: vec!["product stock is sufficient".to_string()],
                    postconditions: vec!["decrements product stock".to_string()],
                }];
                spec.relations = vec![RelationSpec {
                    name: "order_product_ref".to_string(),
                    source_entity: "Order".to_string(),
                    source_field: "product_name".to_string(),
                    target_entity: "Product".to_string(),
                    target_field: "name".to_string(),
                    on_delete: DeletePolicy::Restrict,
                    effect: RelationEffectKind::DecrementTarget,
                    source_delta_field: Some("quantity".to_string()),
                    target_value_field: Some("stock".to_string()),
                }];
                if let Some(ref mut ui) = spec.ui_layout_spec {
                    ui.title = if is_ar {
                        "نظام المتجر ونقاط البيع".to_string()
                    } else {
                        "Store & POS Manager".to_string()
                    };
                }
            }
            SystemTemplate::FinanceLedger => {
                // Uses the ledger baseline cleanly
                spec.project.numbering_mode = RecordNumberingMode::PrefixedYear;
            }
            SystemTemplate::HrDirectory => {
                spec.project.name = "offline_hr_directory".to_string();
                spec.project.default_unit = if is_ar {
                    "ر.س".to_string()
                } else {
                    "USD".to_string()
                };
                spec.entities = vec![
                    EntitySpec {
                        name: "Employee".to_string(),
                        kind: EntityKind::Struct,
                        description: if is_ar {
                            "ملف الموظف والراتب والقسم".to_string()
                        } else {
                            "Employee directory record".to_string()
                        },
                        fields: vec![
                            FieldSpec {
                                name: "name".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "department".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "salary".to_string(),
                                field_type: FieldType::F64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(0.0),
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "active".to_string(),
                                field_type: FieldType::Bool,
                                required: true,
                                constraints: FieldConstraints::default(),
                            },
                        ],
                        variants: Vec::new(),
                    },
                    EntitySpec {
                        name: "Department".to_string(),
                        kind: EntityKind::Struct,
                        description: if is_ar {
                            "إدارة الأقسام والميزانيات".to_string()
                        } else {
                            "Organization department".to_string()
                        },
                        fields: vec![
                            FieldSpec {
                                name: "name".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "budget".to_string(),
                                field_type: FieldType::F64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(0.0),
                                    ..FieldConstraints::default()
                                },
                            },
                        ],
                        variants: Vec::new(),
                    },
                ];
                spec.operations = vec![OperationSpec {
                    name: "register_employee".to_string(),
                    description: if is_ar {
                        "إضافة موظف والتحقق من بياناته".to_string()
                    } else {
                        "Validate and register employee".to_string()
                    },
                    input_entity: Some("Employee".to_string()),
                    params: Vec::new(),
                    output_type: "Employee".to_string(),
                    error_variant: "HrValidation".to_string(),
                    preconditions: vec!["name is non-empty".to_string()],
                    postconditions: vec!["employee saved locally".to_string()],
                }];
                spec.relations = vec![RelationSpec {
                    name: "employee_department_ref".to_string(),
                    source_entity: "Employee".to_string(),
                    source_field: "department".to_string(),
                    target_entity: "Department".to_string(),
                    target_field: "name".to_string(),
                    on_delete: DeletePolicy::Restrict,
                    effect: RelationEffectKind::ReferenceOnly,
                    source_delta_field: None,
                    target_value_field: None,
                }];
                if let Some(ref mut ui) = spec.ui_layout_spec {
                    ui.title = if is_ar {
                        "نظام الموارد البشرية والموظفين".to_string()
                    } else {
                        "HR & Employee Directory".to_string()
                    };
                }
            }
            SystemTemplate::TasksOps => {
                spec.project.name = "offline_tasks_board".to_string();
                spec.project.default_unit = if is_ar {
                    "ساعة".to_string()
                } else {
                    "hrs".to_string()
                };
                spec.entities = vec![
                    EntitySpec {
                        name: "Task".to_string(),
                        kind: EntityKind::Struct,
                        description: if is_ar {
                            "مهمة عمل وحالتها ومدتها".to_string()
                        } else {
                            "Tracked operational task".to_string()
                        },
                        fields: vec![
                            FieldSpec {
                                name: "title".to_string(),
                                field_type: FieldType::String,
                                required: true,
                                constraints: FieldConstraints {
                                    non_empty: true,
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "priority".to_string(),
                                field_type: FieldType::U64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(1.0),
                                    range_max: Some(5.0),
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "estimated_hours".to_string(),
                                field_type: FieldType::F64,
                                required: true,
                                constraints: FieldConstraints {
                                    range_min: Some(0.0),
                                    ..FieldConstraints::default()
                                },
                            },
                            FieldSpec {
                                name: "completed".to_string(),
                                field_type: FieldType::Bool,
                                required: true,
                                constraints: FieldConstraints::default(),
                            },
                        ],
                        variants: Vec::new(),
                    },
                    EntitySpec {
                        name: "TaskStatus".to_string(),
                        kind: EntityKind::Enum,
                        description: if is_ar {
                            "حالة تنفيذ المهمة".to_string()
                        } else {
                            "Task execution status".to_string()
                        },
                        fields: Vec::new(),
                        variants: vec![
                            "Todo".to_string(),
                            "InProgress".to_string(),
                            "Done".to_string(),
                        ],
                    },
                ];
                spec.operations = vec![OperationSpec {
                    name: "create_task".to_string(),
                    description: if is_ar {
                        "إضافة مهمة جديدة والتحقق من أولويتها".to_string()
                    } else {
                        "Create and validate task".to_string()
                    },
                    input_entity: Some("Task".to_string()),
                    params: Vec::new(),
                    output_type: "Task".to_string(),
                    error_variant: "TaskValidation".to_string(),
                    preconditions: vec!["title is non-empty".to_string()],
                    postconditions: vec!["task added offline".to_string()],
                }];
                spec.relations.clear();
                if let Some(ref mut ui) = spec.ui_layout_spec {
                    ui.title = if is_ar {
                        "لوحة المهام والمتابعة".to_string()
                    } else {
                        "Tasks & Operations Board".to_string()
                    };
                    ui.layout_preset = "card_grid".to_string();
                }
            }
            SystemTemplate::Simulation => {
                spec.project.name = "offline_simulation_core".to_string();
                spec.project.archetype = Archetype::SimulationCore;
                spec.project.default_unit = if is_ar {
                    "وحدة".to_string()
                } else {
                    "unit".to_string()
                };
                spec.entities = vec![EntitySpec {
                    name: "Particle".to_string(),
                    kind: EntityKind::Struct,
                    description: if is_ar {
                        "عنصر محاكاة رقمية بخصائص الكتلة والسرعة".to_string()
                    } else {
                        "Deterministic simulation particle".to_string()
                    },
                    fields: vec![
                        FieldSpec {
                            name: "name".to_string(),
                            field_type: FieldType::String,
                            required: true,
                            constraints: FieldConstraints {
                                non_empty: true,
                                ..FieldConstraints::default()
                            },
                        },
                        FieldSpec {
                            name: "mass".to_string(),
                            field_type: FieldType::F64,
                            required: true,
                            constraints: FieldConstraints {
                                range_min: Some(0.0),
                                ..FieldConstraints::default()
                            },
                        },
                        FieldSpec {
                            name: "velocity".to_string(),
                            field_type: FieldType::F64,
                            required: true,
                            constraints: FieldConstraints::default(),
                        },
                    ],
                    variants: Vec::new(),
                }];
                spec.operations = vec![OperationSpec {
                    name: "step_particle".to_string(),
                    description: if is_ar {
                        "حساب خطوة المحاكاة الحتمية".to_string()
                    } else {
                        "Step deterministic particle metric".to_string()
                    },
                    input_entity: Some("Particle".to_string()),
                    params: vec![ParamSpec {
                        name: "delta_time".to_string(),
                        param_type: FieldType::F64,
                    }],
                    output_type: "f64".to_string(),
                    error_variant: "SimulationError".to_string(),
                    preconditions: vec!["delta_time is finite".to_string()],
                    postconditions: vec!["returns finite energy metric".to_string()],
                }];
                spec.relations.clear();
                if let Some(ref mut ui) = spec.ui_layout_spec {
                    ui.title = if is_ar {
                        "مختبر المحاكاة الحتمية".to_string()
                    } else {
                        "Deterministic Simulation Lab".to_string()
                    };
                }
            }
        }

        let (default_profile, theme_id) = match system {
            SystemTemplate::Inventory => (BehaviorProfile::ResourceGuard, "ocean_slate"),
            SystemTemplate::StorePos => (BehaviorProfile::ResourceGuard, "emerald_forest"),
            SystemTemplate::FinanceLedger => (BehaviorProfile::StrictAudit, "royal_indigo"),
            SystemTemplate::HrDirectory => (BehaviorProfile::StrictAudit, "amber_graphite"),
            SystemTemplate::TasksOps => (BehaviorProfile::FastOps, "emerald_forest"),
            SystemTemplate::Simulation => (BehaviorProfile::Balanced, "crimson_noir"),
            SystemTemplate::Custom => (BehaviorProfile::Balanced, "ocean_slate"),
        };
        spec.project.behavior_profile = default_profile;
        if let Some(ref mut ui) = spec.ui_layout_spec {
            ui.color_theme = theme_id.to_string();
            if let Some(preset) = get_color_theme_preset(theme_id) {
                ui.theme_mode = preset.theme_mode.to_string();
                ui.palette = ColorPalette {
                    primary: preset.primary.to_string(),
                    secondary: preset.secondary.to_string(),
                    background: preset.background.to_string(),
                    surface: preset.surface.to_string(),
                    text: preset.text.to_string(),
                    border: preset.border.to_string(),
                };
            }
        }

        spec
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

fn default_theme_mode() -> String {
    "dark".to_string()
}

fn default_direction() -> String {
    "auto".to_string()
}

fn default_layout_preset() -> String {
    "sidebar_dashboard".to_string()
}

fn default_border_color() -> String {
    "#334155".to_string()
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

fn default_target_field() -> String {
    "name".to_string()
}

fn default_initial_seed_count() -> usize {
    3
}

fn default_currency_unit() -> String {
    String::new()
}

fn default_font_scale() -> String {
    "medium".to_string()
}

fn default_density() -> String {
    "comfortable".to_string()
}

fn default_motion_style() -> String {
    "calm".to_string()
}

fn default_color_theme() -> String {
    "ocean_slate".to_string()
}

