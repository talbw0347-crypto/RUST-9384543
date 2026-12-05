use std::fmt;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::i18n::Lang;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Error,
    Warning,
}

impl Severity {
    pub fn localized(self, lang: Lang) -> &'static str {
        match (self, lang) {
            (Self::Error, Lang::En) => "ERROR",
            (Self::Warning, Lang::En) => "WARNING",
            (Self::Error, Lang::Ar) => "خطأ",
            (Self::Warning, Lang::Ar) => "تحذير",
        }
    }
}

impl fmt::Display for Severity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.localized(Lang::En))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ValidationIssue {
    pub code: String,
    pub severity: Severity,
    pub field: String,
    pub message: String,
}

impl ValidationIssue {
    pub fn localized(&self, lang: Lang) -> String {
        format!(
            "[{} {}] {}: {}",
            self.severity.localized(lang),
            self.code,
            self.field,
            self.message
        )
    }
}

impl fmt::Display for ValidationIssue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "[{} {}] {}: {}", self.severity, self.code, self.field, self.message)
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

    #[error("blueprint validation failed:\n{}", format_issues(.0, Lang::En))]
    ValidationFailed(Vec<ValidationIssue>),

    #[error("seed extraction failure: {0}")]
    SeedParse(String),

    #[error("path safety violation: {0}")]
    PathSafety(String),

    #[error("CLI usage error: {0}")]
    CliUsage(String),
}

impl StudioError {
    pub fn localized(&self, lang: Lang) -> String {
        if lang == Lang::En {
            return self.to_string();
        }
        match self {
            Self::Io { path, source } => format!(
                "فشل إدخال/إخراج عند المسار '{}': {source}",
                path.display()
            ),
            Self::JsonParse { path, source } => format!(
                "فشل تحليل ملف JSON '{}': {source}",
                path.display()
            ),
            Self::TomlParse { path, source } => format!(
                "فشل تحليل ملف TOML '{}': {source}",
                path.display()
            ),
            Self::Serialize(msg) => format!("فشل التسلسل (Serialization): {msg}"),
            Self::ValidationFailed(issues) => format!(
                "فشل التحقق من المخطط:\n{}",
                format_issues(issues, Lang::Ar)
            ),
            Self::SeedParse(msg) => format!("فشل استخراج البذور البرمجية: {msg}"),
            Self::PathSafety(msg) => format!("مخالفة أمان المسارات: {msg}"),
            Self::CliUsage(msg) => format!("خطأ في استخدام الأوامر: {msg}"),
        }
    }
}

fn format_issues(issues: &[ValidationIssue], lang: Lang) -> String {
    let mut out = String::new();
    for (idx, issue) in issues.iter().enumerate() {
        if idx > 0 {
            out.push('\n');
        }
        out.push_str("  - ");
        out.push_str(&issue.localized(lang));
    }
    out
}
