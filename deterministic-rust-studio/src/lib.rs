#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used)]

pub mod error;
pub mod generator;
pub mod i18n;
pub mod normalizer;
pub mod prompt_parser;
pub mod rules;
pub mod schema;
pub mod seed_parser;
pub mod validator;

pub use error::{Severity, StudioError, ValidationIssue};
pub use generator::{generate_project, generate_project_with_lang, GenerationSummary};
pub use i18n::{contains_arabic, Lang};
pub use normalizer::{normalize_and_repair_blueprint, RepairNotice, RepairReport};
pub use prompt_parser::parse_prompt_to_blueprint;
pub use schema::{
    load_blueprint_from_file, save_blueprint_to_file, Archetype, ArchitectureStyle,
    BehaviorProfile, BlueprintSpec, ColorPalette, DeletePolicy, EntityKind, EntitySpec,
    FieldConstraints, FieldSpec, FieldType, FileProtectionSpec, LayoutRegion, OperationSpec,
    ParamSpec, ProjectSpec, RecordNumberingMode, RedLineRules, RelationEffectKind, RelationSpec,
    SeedSourcesSpec, SystemTemplate, UiLayoutSpec,
};
pub use seed_parser::{
    extract_entities_from_rust_str, extract_entities_from_schema_str,
    extract_layout_from_image_bytes, hydrate_blueprint_with_seeds, SeedReport,
};
pub use validator::{validate_blueprint, validate_blueprint_with_lang, ValidationReport};
