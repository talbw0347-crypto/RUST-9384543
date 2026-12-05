use std::fmt;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Lang {
    #[default]
    En,
    Ar,
}

impl Lang {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ar" | "arabic" | "عربي" | "العربية" => Ok(Self::Ar),
            "en" | "english" | "إنجليزي" | "الإنجليزية" => Ok(Self::En),
            other => Err(format!(
                "unsupported language '{other}' (use 'ar' or 'en' / استخدم 'ar' أو 'en')"
            )),
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Ar => "ar",
        }
    }
}

impl fmt::Display for Lang {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

pub fn pick<'a>(lang: Lang, en: &'a str, ar: &'a str) -> &'a str {
    match lang {
        Lang::En => en,
        Lang::Ar => ar,
    }
}

pub fn contains_arabic(text: &str) -> bool {
    text.chars().any(|c| {
        matches!(
            c as u32,
            0x0600..=0x06FF | 0x0750..=0x077F | 0x08A0..=0x08FF | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF
        )
    })
}
