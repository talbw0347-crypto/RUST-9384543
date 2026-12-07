//! Unified deterministic rules, Arabic normalization, and identifier sanitization.
//! Shared Single Source of Truth mirrored by `src/engine/rules.ts`.

pub const MAX_TYPE_NESTING_DEPTH: usize = 8;
pub const MAX_INPUT_BYTES_CAP: u64 = 104_857_600;
pub const MAX_ITEMS_CAP: usize = 1_000_000;

pub const RUST_KEYWORDS: &[&str] = &[
    "abstract", "as", "async", "await", "become", "box", "break", "const", "continue", "crate",
    "do", "dyn", "else", "enum", "extern", "false", "final", "fn", "for", "if", "impl", "in",
    "let", "loop", "macro", "match", "mod", "move", "mut", "override", "priv", "pub", "ref",
    "return", "self", "Self", "static", "struct", "super", "trait", "true", "try", "type",
    "typeof", "unsafe", "unsized", "use", "virtual", "where", "while", "yield",
];

pub const NETWORK_CRATES: &[&str] = &[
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

pub const SECRET_MARKERS: &[&str] = &[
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

pub fn is_valid_hex_color(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

pub fn normalize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let hex_body = trimmed.strip_prefix('#').unwrap_or(trimmed);
    if hex_body.len() == 6 && hex_body.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Some(format!("#{}", hex_body.to_ascii_uppercase()));
    }
    if hex_body.len() == 3 && hex_body.bytes().all(|b| b.is_ascii_hexdigit()) {
        let mut expanded = String::with_capacity(7);
        expanded.push('#');
        for ch in hex_body.chars() {
            let up = ch.to_ascii_uppercase();
            expanded.push(up);
            expanded.push(up);
        }
        return Some(expanded);
    }
    None
}

pub fn normalize_crate_name(name: &str) -> String {
    name.trim().to_ascii_lowercase().replace('-', "_")
}

pub fn is_arabic_diacritic_or_tatweel(ch: char) -> bool {
    matches!(ch as u32, 0x064B..=0x065F | 0x0670 | 0x0640)
}

pub fn normalize_arabic_surface(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        if is_arabic_diacritic_or_tatweel(ch) {
            continue;
        }
        let mapped = match ch {
            'أ' | 'إ' | 'آ' | '\u{0671}' => 'ا',
            '٠'..='٩' => char::from_u32(u32::from('0') + (ch as u32 - 0x0660)).unwrap_or(ch),
            '۰'..='۹' => char::from_u32(u32::from('0') + (ch as u32 - 0x06F0)).unwrap_or(ch),
            _ => ch,
        };
        out.push(mapped);
    }
    out
}

pub fn normalize_ascii_digits(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '٠'..='٩' => {
                out.push(char::from_u32(u32::from('0') + (ch as u32 - 0x0660)).unwrap_or(ch));
            }
            '۰'..='۹' => {
                out.push(char::from_u32(u32::from('0') + (ch as u32 - 0x06F0)).unwrap_or(ch));
            }
            '٫' => out.push('.'),
            '٬' => {}
            other => out.push(other),
        }
    }
    out
}

pub fn semantic_key(word: &str) -> String {
    let surface = normalize_arabic_surface(word);
    let mut out = String::with_capacity(surface.len());
    for ch in surface.chars() {
        let mapped = match ch {
            'ة' => 'ه',
            'ى' => 'ي',
            other => other,
        };
        for lc in mapped.to_lowercase() {
            out.push(lc);
        }
    }
    out
}

pub fn transliterate_arabic_chars_to_ascii(raw: &str) -> String {
    let normalized = normalize_arabic_surface(raw);
    let mut out = String::with_capacity(normalized.len());
    for ch in normalized.chars() {
        match ch {
            'a'..='z' | '0'..='9' | '_' => out.push(ch),
            'A'..='Z' => {
                if !out.is_empty() && !out.ends_with('_') {
                    out.push('_');
                }
                out.push(ch.to_ascii_lowercase());
            }
            'ا' | 'أ' | 'إ' | 'آ' | '\u{0671}' | 'ى' => out.push('a'),
            'ب' => out.push('b'),
            'ت' | 'ط' => out.push('t'),
            'ث' => out.push_str("th"),
            'ج' => out.push('j'),
            'ح' | 'ه' => out.push('h'),
            'خ' => out.push_str("kh"),
            'د' | 'ض' => out.push('d'),
            'ذ' => out.push_str("dh"),
            'ر' => out.push('r'),
            'ز' | 'ظ' => out.push('z'),
            'س' | 'ص' => out.push('s'),
            'ش' => out.push_str("sh"),
            'ع' => out.push('a'),
            'غ' => out.push_str("gh"),
            'ف' => out.push('f'),
            'ق' => out.push('q'),
            'ك' => out.push('k'),
            'ل' => out.push('l'),
            'م' => out.push('m'),
            'ن' => out.push('n'),
            'ة' => out.push('a'),
            'و' | 'ؤ' => out.push('w'),
            'ي' | 'ئ' => out.push('y'),
            '-' | ' ' | '\t' | '\n' | '\r' | '.' | '/' | ':' => {
                if !out.is_empty() && !out.ends_with('_') {
                    out.push('_');
                }
            }
            _ => {}
        }
    }
    out
}

pub fn transliterate_to_snake_with_prefix(raw: &str, digit_prefix: &str) -> String {
    let ascii = transliterate_arabic_chars_to_ascii(raw);
    sanitize_snake_ident(&ascii, digit_prefix)
}

pub fn transliterate_to_snake(raw: &str) -> String {
    transliterate_to_snake_with_prefix(raw, "item")
}

pub fn sanitize_snake_ident(raw: &str, digit_prefix: &str) -> String {
    let ascii = if raw.is_ascii() {
        raw.to_string()
    } else {
        transliterate_arabic_chars_to_ascii(raw)
    };

    let mut collapsed = String::new();
    let mut prev_underscore = true;

    for ch in ascii.chars() {
        if ch.is_ascii_uppercase() {
            if !collapsed.is_empty() && !prev_underscore {
                collapsed.push('_');
            }
            collapsed.push(ch.to_ascii_lowercase());
            prev_underscore = false;
        } else if ch.is_ascii_lowercase() || ch.is_ascii_digit() {
            collapsed.push(ch);
            prev_underscore = false;
        } else if (ch == '_' || ch == '-' || ch.is_whitespace() || ch == '.') && !prev_underscore {
            collapsed.push('_');
            prev_underscore = true;
        }
    }

    let trimmed = collapsed.trim_matches('_').to_string();
    let prefix = if digit_prefix.trim().is_empty() {
        "item"
    } else {
        digit_prefix.trim()
    };

    let mut ident = if trimmed.is_empty() {
        prefix.to_string()
    } else if trimmed.chars().next().is_some_and(|c| c.is_ascii_digit()) {
        format!("{prefix}_{trimmed}")
    } else {
        trimmed
    };

    if ident == "type" {
        ident = "kind".to_string();
    } else if is_rust_keyword(&ident) || ident == "Self" {
        ident.push_str("_val");
    }

    ident
}

pub fn sanitize_pascal_ident(raw: &str) -> String {
    let source = if raw.is_ascii() {
        raw.to_string()
    } else {
        transliterate_arabic_chars_to_ascii(raw)
    };

    let mut out = String::new();
    let mut capitalize_next = true;

    for ch in source.chars() {
        if ch == '_' || ch == '-' || ch == '.' || ch.is_whitespace() {
            capitalize_next = true;
            continue;
        }
        if ch.is_ascii_alphanumeric() {
            if out.is_empty() && ch.is_ascii_digit() {
                out.push_str("Item");
            }
            if capitalize_next {
                out.push(ch.to_ascii_uppercase());
                capitalize_next = false;
            } else {
                out.push(ch);
            }
        }
    }

    if out.is_empty() {
        out = "RecordItem".to_string();
    }
    if out.chars().next().is_some_and(|c| !c.is_ascii_uppercase()) {
        let mut fixed = String::from("Item");
        fixed.push_str(&out);
        out = fixed;
    }
    if is_rust_keyword(&out) {
        out.push_str("Item");
    }
    out
}

pub fn pascal_to_snake(pascal: &str) -> String {
    let mut out = String::new();
    for (idx, ch) in pascal.chars().enumerate() {
        if ch.is_ascii_uppercase() {
            if idx > 0 {
                out.push('_');
            }
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch);
        }
    }
    sanitize_snake_ident(&out, "item")
}
