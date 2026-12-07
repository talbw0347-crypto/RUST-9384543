use crate::error::StudioError;
use crate::i18n::{contains_arabic, Lang};
use crate::normalizer::normalize_and_repair_blueprint;
use crate::rules::{
    get_color_theme_preset, normalize_arabic_surface, pascal_to_snake, pick_color_theme_for_seed,
    pick_layout_preset_for_seed, sanitize_pascal_ident,
    sanitize_snake_ident as rules_sanitize_snake_ident, semantic_key, transliterate_to_snake,
    transliterate_to_snake_with_prefix,
};
use crate::schema::{
    Archetype, ArchitectureStyle, BehaviorProfile, BlueprintSpec, ColorPalette, EntityKind,
    EntitySpec, FieldConstraints, FieldSpec, FieldType, FileProtectionSpec, LayoutRegion,
    OperationSpec, ParamSpec, ProjectSpec, RecordNumberingMode, RedLineRules, SeedSourcesSpec,
    SystemTemplate, UiLayoutSpec,
};
use crate::validator::validate_blueprint;

const MAX_PROMPT_BYTES: u64 = 1_048_576;

const ROOT_W_WORDS: &[&str] = &[
    "وصف",
    "وزن",
    "وقت",
    "وسم",
    "وسوم",
    "وضع",
    "وظيفه",
    "واجهه",
    "وكيل",
    "وصول",
    "وجود",
    "وثيقه",
    "ورقه",
    "وسيله",
    "ولاده",
    "واحد",
    "وحيد",
    "والد",
    "والده",
    "ورشه",
    "ورديه",
    "وقود",
];

const SIMULATION_KEYWORDS: &[&str] = &[
    "محاكاه",
    "فيزياء",
    "فيزيائي",
    "لعبه",
    "العاب",
    "نواه",
    "simulation",
    "simulator",
    "physics",
    "game",
    "engine",
];

const UI_KEYWORDS: &[&str] = &[
    "واجهه",
    "رسوميه",
    "رسومي",
    "تخطيط",
    "لوحه",
    "شاشه",
    "نماذج",
    "بطاقات",
    "بطاقه",
    "dashboard",
    "ui",
    "gui",
    "layout",
    "screen",
    "forms",
    "cards",
    "form_table",
    "sidebar_dashboard",
    "split_workspace",
    "card_grid",
];

const FILLER_WORDS: &[&str] = &[
    "اريد",
    "ابغي",
    "ابي",
    "اعمل",
    "اصنع",
    "صمم",
    "انشئ",
    "ابني",
    "تطوير",
    "بناء",
    "انشاء",
    "عمل",
    "برنامج",
    "تطبيق",
    "نظام",
    "بنظام",
    "اداه",
    "مشروع",
    "منصه",
    "بسيط",
    "متكامل",
    "شامل",
    "سريع",
    "اوفلاين",
    "محلي",
    "بدون",
    "انترنت",
    "واجهه",
    "رسوميه",
    "رسومي",
    "تخطيط",
    "لوحه",
    "شاشه",
    "داكن",
    "داكنه",
    "ليلي",
    "ليليه",
    "فاتح",
    "فاتحه",
    "نهاري",
    "تباين",
    "بطاقات",
    "بطاقه",
    "نماذج",
    "جانبيه",
    "احصائيات",
    "مقسمه",
    "مقسم",
    "gui",
    "ui",
    "dashboard",
    "layout",
    "screen",
    "dark",
    "light",
    "high_contrast",
    "contrast",
    "cards",
    "forms",
    "sidebar",
    "split",
    "workspace",
    "rtl",
    "ltr",
    "مع",
    "في",
    "فيه",
    "فيها",
    "من",
    "عن",
    "علي",
    "الي",
    "هذا",
    "هذه",
    "التي",
    "الذي",
    "want",
    "need",
    "build",
    "create",
    "make",
    "design",
    "write",
    "generate",
    "app",
    "application",
    "system",
    "program",
    "tool",
    "project",
    "offline",
    "rust",
    "simple",
    "clean",
    "deterministic",
    "for",
    "with",
    "that",
    "has",
    "have",
    "having",
    "a",
    "an",
    "the",
    "to",
    "of",
    "in",
    "and",
    "plus",
];

const PREPOSITIONS: &[&str] = &[
    "عن", "على", "علي", "من", "في", "الي", "الى", "ل", "ب", "مع", "ثم", "او", "of", "for", "on",
    "from", "by", "to", "in", "into", "about", "a", "an", "the", "all",
];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Word { raw: String, key: String },
    Conj,
    Break,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OpVerb {
    Create,
    Delete,
    Update,
    Find,
    List,
    Calculate,
    Validate,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Mode {
    Preamble,
    ExpectEntityName,
    EntityFields(usize),
    Operations,
}

pub fn parse_prompt_to_blueprint(prompt: &str) -> Result<BlueprintSpec, StudioError> {
    let prompt_bytes = u64::try_from(prompt.len()).unwrap_or(u64::MAX);
    if prompt_bytes > MAX_PROMPT_BYTES {
        return Err(StudioError::SeedParse(format!(
            "prompt length ({prompt_bytes} bytes) exceeds maximum ({MAX_PROMPT_BYTES} bytes)"
        )));
    }

    let is_arabic = contains_arabic(prompt);
    let language = if is_arabic { Lang::Ar } else { Lang::En };

    let tokens = tokenize_prompt(prompt);
    let archetype = detect_archetype(&tokens);
    let wants_ui = detect_ui_requested(&tokens);

    let mut entities: Vec<EntitySpec> = Vec::new();
    let mut entity_keys: Vec<String> = Vec::new();
    let mut operations: Vec<OperationSpec> = Vec::new();
    let mut preamble_keys: Vec<String> = Vec::new();

    let mut mode = Mode::Preamble;
    let mut active_entity_idx: Option<usize> = None;
    let mut pending_field_tokens: Vec<(String, String)> = Vec::new();
    let mut current_op_verb: Option<OpVerb> = None;
    let mut current_op_target_tokens: Vec<(String, String)> = Vec::new();

    let mut i = 0usize;
    while i < tokens.len() {
        match &tokens[i] {
            Token::Break => {
                if let Mode::EntityFields(eidx) = mode {
                    flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
                    if let Some(next_mode) = peek_break_transition(&tokens, i + 1, &entity_keys) {
                        mode = next_mode;
                    }
                } else if mode == Mode::Operations {
                    flush_pending_operation(
                        &mut current_op_verb,
                        &mut current_op_target_tokens,
                        &mut entities,
                        &mut entity_keys,
                        &mut operations,
                        active_entity_idx,
                        is_arabic,
                    );
                }
                i += 1;
            }
            Token::Conj => {
                if let Mode::EntityFields(eidx) = mode {
                    flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
                    if let Some(next_mode) = peek_conj_transition(&tokens, i + 1, &entity_keys) {
                        mode = next_mode;
                    }
                } else if mode == Mode::Operations
                    && next_non_conj_verb(&tokens, i + 1).is_some()
                {
                    flush_pending_operation(
                        &mut current_op_verb,
                        &mut current_op_target_tokens,
                        &mut entities,
                        &mut entity_keys,
                        &mut operations,
                        active_entity_idx,
                        is_arabic,
                    );
                }
                i += 1;
            }
            Token::Word { raw, key } => {
                let stem = strip_al_key(key);

                if is_operations_cue(stem) {
                    if let Mode::EntityFields(eidx) = mode {
                        flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
                    }
                    mode = Mode::Operations;
                    i += 1;
                    continue;
                }

                if is_strict_entity_cue(stem)
                    && mode != Mode::Operations
                    && !is_ui_layout_noun_in_context(&tokens, i, stem)
                {
                    if let Mode::EntityFields(eidx) = mode {
                        flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
                    }
                    mode = Mode::ExpectEntityName;
                    i += 1;
                    continue;
                }

                match mode {
                    Mode::Preamble => {
                        if is_fields_introducer(stem) {
                            if let Some(prev_key) = pop_candidate_entity_key(&mut preamble_keys) {
                                let idx = ensure_entity(
                                    &prev_key,
                                    &prev_key,
                                    &mut entities,
                                    &mut entity_keys,
                                    is_arabic,
                                );
                                active_entity_idx = Some(idx);
                                mode = Mode::EntityFields(idx);
                            }
                            i += 1;
                            continue;
                        }

                        if is_has_connector(stem) {
                            i += 1;
                            continue;
                        }

                        if let Some(verb) = classify_op_verb(stem) {
                            if is_clear_operation_verb(stem)
                                || matches!(
                                    next_meaningful_word(&tokens, i + 1),
                                    Some(nk) if is_known_entity_word(strip_al_key(nk))
                                )
                            {
                                mode = Mode::Operations;
                                current_op_verb = Some(verb);
                                i += 1;
                                continue;
                            }
                        }

                        if matches!(
                            peek_next_word_key(&tokens, i + 1),
                            Some(nk) if is_fields_introducer(strip_al_key(nk))
                        ) {
                            let idx = ensure_entity(
                                raw,
                                key,
                                &mut entities,
                                &mut entity_keys,
                                is_arabic,
                            );
                            active_entity_idx = Some(idx);
                            mode = Mode::EntityFields(idx);
                            i += 1;
                            continue;
                        }

                        if is_standalone_entity_noun(stem)
                            && !is_domain_title_context(&tokens, i)
                        {
                            let idx = ensure_entity(
                                raw,
                                key,
                                &mut entities,
                                &mut entity_keys,
                                is_arabic,
                            );
                            active_entity_idx = Some(idx);
                        } else if !is_filler_word(stem) {
                            preamble_keys.push(key.clone());
                        }
                    }
                    Mode::ExpectEntityName => {
                        if is_filler_word(stem)
                            || is_preposition(stem)
                            || matches!(stem, "باسم" | "يدعي" | "تسمي" | "called" | "named")
                        {
                            i += 1;
                            continue;
                        }
                        if is_fields_introducer(stem) {
                            let fallback_idx = ensure_entity(
                                "Item",
                                "item",
                                &mut entities,
                                &mut entity_keys,
                                is_arabic,
                            );
                            active_entity_idx = Some(fallback_idx);
                            mode = Mode::EntityFields(fallback_idx);
                            i += 1;
                            continue;
                        }
                        let idx =
                            ensure_entity(raw, key, &mut entities, &mut entity_keys, is_arabic);
                        active_entity_idx = Some(idx);
                        mode = Mode::EntityFields(idx);
                    }
                    Mode::EntityFields(eidx) => {
                        if is_fields_introducer(stem)
                            || matches!(
                                stem,
                                "علي"
                                    | "على"
                                    | "هي"
                                    | "هو"
                                    | "وهي"
                                    | "التاليه"
                                    | "التاليه:"
                                    | "حقول"
                                    | "خصائص"
                                    | "fields"
                                    | "properties"
                                    | "attributes"
                                    | "are"
                            )
                        {
                            i += 1;
                            continue;
                        }

                        if is_has_connector(stem) && !pending_field_tokens.is_empty() {
                            flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
                            i += 1;
                            continue;
                        }

                        if matches!(stem, "مع" | "plus" | "then" | "ثم" | "also") {
                            flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
                            if let Some(next_mode) =
                                peek_break_transition(&tokens, i + 1, &entity_keys)
                            {
                                mode = next_mode;
                            }
                            i += 1;
                            continue;
                        }

                        if is_clear_operation_verb(stem)
                            && pending_field_tokens.is_empty()
                            && matches!(
                                next_meaningful_word(&tokens, i + 1),
                                Some(nk) if is_known_or_existing_entity(strip_al_key(nk), &entity_keys)
                            )
                        {
                            mode = Mode::Operations;
                            current_op_verb = classify_op_verb(stem);
                            i += 1;
                            continue;
                        }

                        if is_preposition(stem) {
                            i += 1;
                            continue;
                        }

                        pending_field_tokens.push((raw.clone(), key.clone()));
                    }
                    Mode::Operations => {
                        if is_soft_entity_cue(stem) && current_op_verb.is_none() {
                            mode = Mode::ExpectEntityName;
                            i += 1;
                            continue;
                        }

                        if let Some(verb) = classify_op_verb(stem) {
                            flush_pending_operation(
                                &mut current_op_verb,
                                &mut current_op_target_tokens,
                                &mut entities,
                                &mut entity_keys,
                                &mut operations,
                                active_entity_idx,
                                is_arabic,
                            );
                            current_op_verb = Some(verb);
                            i += 1;
                            continue;
                        }

                        if is_preposition(stem)
                            || is_filler_word(stem)
                            || is_soft_entity_cue(stem)
                        {
                            i += 1;
                            continue;
                        }

                        current_op_target_tokens.push((raw.clone(), key.clone()));
                    }
                }

                i += 1;
            }
        }
    }

    if let Mode::EntityFields(eidx) = mode {
        flush_pending_field(&mut pending_field_tokens, &mut entities, eidx);
    }
    if mode == Mode::Operations || current_op_verb.is_some() {
        flush_pending_operation(
            &mut current_op_verb,
            &mut current_op_target_tokens,
            &mut entities,
            &mut entity_keys,
            &mut operations,
            active_entity_idx,
            is_arabic,
        );
    }

    apply_deterministic_fallbacks(&mut entities, &mut operations, is_arabic);

    let project_name = derive_project_name(&preamble_keys, &entities);
    let detected_template = detect_system_template(&project_name, archetype, &entities);
    let detected_unit = detect_default_unit(&tokens, language, detected_template);
    let detected_numbering = detect_numbering_mode(&tokens);
    let detected_behavior = detect_behavior_profile(&tokens, detected_template);

    let ui_layout_spec = Some(build_configured_ui(
        &project_name,
        language,
        wants_ui,
        &tokens,
        &entities,
        detected_template,
    ));

    let mut spec = BlueprintSpec {
        project: ProjectSpec {
            name: project_name,
            version: "0.1.0".to_string(),
            archetype,
            architecture_style: ArchitectureStyle::Modular,
            offline_only: true,
            language,
            system_template: detected_template,
            initial_seed_count: 3,
            numbering_mode: detected_numbering,
            default_unit: detected_unit,
            behavior_profile: detected_behavior,
        },
        red_line_rules: RedLineRules::default(),
        entities,
        operations,
        relations: Vec::new(),
        seed_sources: SeedSourcesSpec::default(),
        ui_layout_spec,
        file_protection: FileProtectionSpec::default(),
    };

    let _repair = normalize_and_repair_blueprint(&mut spec, language);
    validate_blueprint(&spec)?;
    Ok(spec)
}

fn tokenize_prompt(prompt: &str) -> Vec<Token> {
    let normalized = normalize_arabic_surface(prompt);

    let mut raw_tokens: Vec<Token> = Vec::new();
    let mut current = String::new();

    for ch in normalized.chars() {
        if matches!(ch, '،' | ',' | '.' | ';' | '؛' | '\n' | '\r') {
            if !current.is_empty() {
                push_split_word(&current, &mut raw_tokens);
                current.clear();
            }
            if !matches!(raw_tokens.last(), Some(Token::Break)) {
                raw_tokens.push(Token::Break);
            }
        } else if ch.is_whitespace()
            || matches!(
                ch,
                ':' | '/' | '\\' | '(' | ')' | '[' | ']' | '{' | '}' | '"' | '\'' | '«' | '»'
                    | '—' | '–' | '!' | '?' | '؟' | '|' | '+' | '*'
            )
        {
            if !current.is_empty() {
                push_split_word(&current, &mut raw_tokens);
                current.clear();
            }
        } else if ch == '-' {
            if !current.is_empty() {
                current.push('_');
            }
        } else {
            current.push(ch);
        }
    }
    if !current.is_empty() {
        push_split_word(&current, &mut raw_tokens);
    }

    raw_tokens
}

fn push_split_word(word: &str, out: &mut Vec<Token>) {
    let lower = word.to_lowercase();
    if lower == "&" || lower == "and" || lower == "و" {
        out.push(Token::Conj);
        return;
    }

    if let Some(after_w) = lower.strip_prefix('و') {
        let base_key = semantic_key(&lower);
        let no_al_full = strip_al_key(&base_key);
        if !ROOT_W_WORDS.contains(&no_al_full) {
            let after_w_chars = after_w.chars().count();
            let after_key = semantic_key(after_w);
            let after_no_al = strip_al_key(&after_key);

            let starts_with_al_conj = after_w.starts_with("ال") && after_w_chars >= 4;
            let known_after_w = after_w_chars >= 2
                && (is_known_token(after_no_al)
                    || is_strict_entity_cue(after_no_al)
                    || is_operations_cue(after_no_al)
                    || classify_op_verb(after_no_al).is_some()
                    || is_fields_introducer(after_no_al));
            let long_unknown_after_w =
                after_w_chars >= 4 && contains_arabic(after_w) && !ROOT_W_WORDS.contains(&after_no_al);

            if starts_with_al_conj || known_after_w || long_unknown_after_w {
                out.push(Token::Conj);
                push_clitic_trimmed_word(after_w, out);
                return;
            }
        }
    }

    push_clitic_trimmed_word(&lower, out);
}

fn push_clitic_trimmed_word(word: &str, out: &mut Vec<Token>) {
    let mut chosen = word.to_string();
    if let Some(after_b) = word.strip_prefix("بال") {
        let cand = format!("ال{after_b}");
        let k = semantic_key(&cand);
        if after_b.chars().count() >= 2 && is_known_token(strip_al_key(&k)) {
            chosen = cand;
        }
    } else if let Some(after_ll) = word.strip_prefix("لل") {
        let cand = format!("ال{after_ll}");
        let k = semantic_key(&cand);
        if after_ll.chars().count() >= 2 && is_known_token(strip_al_key(&k)) {
            chosen = cand;
        }
    }

    let key = semantic_key(&chosen);
    out.push(Token::Word { raw: chosen, key });
}

fn strip_al_key(key: &str) -> &str {
    if dictionary_entity_lookup(key).is_some() || dictionary_field_lookup(key).is_some() {
        return key;
    }
    if let Some(rest) = key.strip_prefix("ال") {
        if rest.chars().count() >= 2 {
            return rest;
        }
    }
    key
}

fn detect_archetype(tokens: &[Token]) -> Archetype {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if SIMULATION_KEYWORDS.contains(&key.as_str())
                || SIMULATION_KEYWORDS.contains(&stem)
            {
                return Archetype::SimulationCore;
            }
        }
    }
    Archetype::CliTool
}

fn detect_ui_requested(tokens: &[Token]) -> bool {
    for (idx, tok) in tokens.iter().enumerate() {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if UI_KEYWORDS.contains(&key.as_str()) || UI_KEYWORDS.contains(&stem) {
                return true;
            }
            if is_ui_layout_noun_in_context(tokens, idx, stem) {
                return true;
            }
        }
    }
    false
}

fn is_ui_layout_noun_in_context(tokens: &[Token], idx: usize, stem: &str) -> bool {
    if !matches!(
        stem,
        "جدول" | "جداول" | "نموذج" | "بيانات" | "table" | "tables" | "form"
    ) {
        return false;
    }

    if idx > 0 {
        if let Some(Token::Word { key: prev_key, .. }) = tokens.get(idx - 1) {
            let prev_stem = strip_al_key(prev_key);
            if matches!(
                prev_stem,
                "بنظام" | "شكل" | "بشكل" | "عرض" | "تخطيط" | "واجهه" | "شاشه" | "لوحه"
                    | "نوع"
                    | "نمط"
                    | "preset"
                    | "mode"
                    | "style"
                    | "layout"
            ) {
                return true;
            }
        }
    }

    for next_tok in tokens.iter().skip(idx + 1).take(3) {
        match next_tok {
            Token::Break => break,
            Token::Conj => continue,
            Token::Word { key: next_key, .. } => {
                let ns = strip_al_key(next_key);
                if matches!(
                    ns,
                    "فيها" | "فيه" | "لها" | "له" | "كيان" | "entity" | "struct"
                        | "عرض"
                        | "نماذج"
                        | "جدول"
                        | "table"
                        | "form"
                ) || UI_KEYWORDS.contains(&ns)
                {
                    return true;
                }
                break;
            }
        }
    }
    false
}

fn is_strict_entity_cue(stem: &str) -> bool {
    matches!(
        stem,
        "كيان" | "جدول" | "نموذج" | "بيانات" | "entity" | "model" | "struct" | "table"
    )
}

fn is_soft_entity_cue(stem: &str) -> bool {
    is_strict_entity_cue(stem) || matches!(stem, "عنصر" | "سجل" | "item" | "record")
}

fn is_standalone_entity_noun(stem: &str) -> bool {
    matches!(
        stem,
        "منتج"
            | "مستخدم"
            | "طالب"
            | "عميل"
            | "فاتوره"
            | "مهمه"
            | "طلب"
            | "كتاب"
            | "موظف"
            | "تذكره"
            | "مريض"
            | "شحنه"
            | "product"
            | "user"
            | "student"
            | "customer"
            | "invoice"
            | "task"
            | "order"
            | "book"
            | "employee"
            | "ticket"
    )
}

fn is_fields_introducer(stem: &str) -> bool {
    matches!(
        stem,
        "يشمل"
            | "تشمل"
            | "يضم"
            | "تضم"
            | "حقوله"
            | "حقولها"
            | "includes"
            | "including"
            | "having"
            | "has_fields"
            | "contains"
    )
}

fn is_has_connector(stem: &str) -> bool {
    matches!(
        stem,
        "فيه" | "فيها" | "يحتوي" | "تحتوي" | "لديه" | "لديها" | "with" | "has" | "have"
    )
}

fn is_operations_cue(stem: &str) -> bool {
    matches!(
        stem,
        "عمليات"
            | "عمليه"
            | "وظائف"
            | "اجراءات"
            | "operations"
            | "actions"
            | "functions"
            | "commands"
    )
}

fn is_filler_word(stem: &str) -> bool {
    FILLER_WORDS.contains(&stem)
}

fn is_preposition(stem: &str) -> bool {
    PREPOSITIONS.contains(&stem)
}

fn classify_op_verb(stem: &str) -> Option<OpVerb> {
    match stem {
        "اضافه" | "انشاء" | "تسجيل" | "ادخال" | "add" | "create" | "register" | "insert" => {
            Some(OpVerb::Create)
        }
        "حذف" | "ازاله" | "مسح" | "الغاء" | "delete" | "remove" | "erase" => {
            Some(OpVerb::Delete)
        }
        "تعديل" | "تحديث" | "تغيير" | "تحرير" | "اكمال" | "update" | "edit" | "modify"
        | "complete" => Some(OpVerb::Update),
        "بحث" | "ابحث" | "استعلام" | "find" | "search" | "lookup" | "query" => {
            Some(OpVerb::Find)
        }
        "عرض" | "جلب" | "سرد" | "قراءه" | "list" | "get" | "show" | "fetch" => {
            Some(OpVerb::List)
        }
        "حساب" | "احتساب" | "جمع" | "تقييم" | "calculate" | "compute" => {
            Some(OpVerb::Calculate)
        }
        "تحقق" | "فحص" | "تدقيق" | "validate" | "check" | "verify" => Some(OpVerb::Validate),
        _ => None,
    }
}

fn is_clear_operation_verb(stem: &str) -> bool {
    matches!(
        classify_op_verb(stem),
        Some(OpVerb::Create | OpVerb::Delete | OpVerb::Update | OpVerb::Find | OpVerb::Validate)
    )
}

fn peek_next_word_key(tokens: &[Token], start: usize) -> Option<&str> {
    for tok in tokens.iter().skip(start) {
        match tok {
            Token::Word { key, .. } => return Some(key.as_str()),
            Token::Conj | Token::Break => return None,
        }
    }
    None
}

fn next_meaningful_word(tokens: &[Token], start: usize) -> Option<&str> {
    for tok in tokens.iter().skip(start) {
        match tok {
            Token::Word { key, .. } => {
                let stem = strip_al_key(key);
                if is_preposition(stem) || is_soft_entity_cue(stem) {
                    continue;
                }
                return Some(key.as_str());
            }
            Token::Conj | Token::Break => return None,
        }
    }
    None
}

fn next_non_conj_verb(tokens: &[Token], start: usize) -> Option<OpVerb> {
    for tok in tokens.iter().skip(start) {
        match tok {
            Token::Word { key, .. } => return classify_op_verb(strip_al_key(key)),
            Token::Conj | Token::Break => continue,
        }
    }
    None
}

fn peek_break_transition(tokens: &[Token], start: usize, entity_keys: &[String]) -> Option<Mode> {
    let mut idx = start;
    while idx < tokens.len() {
        match &tokens[idx] {
            Token::Conj | Token::Break => {
                idx += 1;
            }
            Token::Word { key, .. } => {
                let stem = strip_al_key(key);
                if matches!(stem, "مع" | "ثم" | "plus" | "then" | "also") {
                    idx += 1;
                    continue;
                }
                if is_operations_cue(stem) {
                    return Some(Mode::Operations);
                }
                if is_strict_entity_cue(stem) {
                    return Some(Mode::ExpectEntityName);
                }
                if classify_op_verb(stem).is_some()
                    && (is_clear_operation_verb(stem)
                        || matches!(
                            next_meaningful_word(tokens, idx + 1),
                            Some(nk) if is_known_or_existing_entity(strip_al_key(nk), entity_keys)
                        ))
                {
                    return Some(Mode::Operations);
                }
                if matches!(
                    peek_next_word_key(tokens, idx + 1),
                    Some(nk) if is_fields_introducer(strip_al_key(nk))
                ) {
                    return Some(Mode::Preamble);
                }
                return None;
            }
        }
    }
    None
}

fn peek_conj_transition(tokens: &[Token], start: usize, entity_keys: &[String]) -> Option<Mode> {
    let Some(Token::Word { key, .. }) = tokens.get(start) else {
        return None;
    };
    let stem = strip_al_key(key);
    if is_operations_cue(stem) {
        return Some(Mode::Operations);
    }
    if is_strict_entity_cue(stem) {
        return Some(Mode::ExpectEntityName);
    }
    if is_clear_operation_verb(stem)
        && matches!(
            next_meaningful_word(tokens, start + 1),
            Some(nk) if is_known_or_existing_entity(strip_al_key(nk), entity_keys)
        )
    {
        return Some(Mode::Operations);
    }
    if matches!(
        peek_next_word_key(tokens, start + 1),
        Some(nk) if is_fields_introducer(strip_al_key(nk))
    ) {
        return Some(Mode::Preamble);
    }
    None
}

fn is_domain_title_context(tokens: &[Token], idx: usize) -> bool {
    if let Some(Token::Word { key, .. }) = tokens.get(idx + 1) {
        let next_stem = strip_al_key(key);
        if matches!(
            next_stem,
            "manager" | "tracker" | "system" | "app" | "service" | "engine" | "studio" | "tool"
        ) {
            return true;
        }
    }
    if idx == 0 {
        return false;
    }
    for back in (0..idx).rev() {
        match &tokens[back] {
            Token::Word { key, .. } => {
                let s = strip_al_key(key);
                if matches!(
                    s,
                    "نظام" | "تطبيق" | "برنامج" | "اداره" | "منصه" | "system" | "app" | "manager"
                ) {
                    return true;
                }
                if is_has_connector(s) || is_strict_entity_cue(s) {
                    return false;
                }
            }
            Token::Break | Token::Conj => return false,
        }
    }
    false
}

fn pop_candidate_entity_key(preamble_keys: &mut Vec<String>) -> Option<String> {
    while let Some(last) = preamble_keys.pop() {
        let stem = strip_al_key(&last);
        if !is_filler_word(stem) {
            return Some(last);
        }
    }
    None
}

fn is_known_entity_word(stem: &str) -> bool {
    dictionary_entity_lookup(stem).is_some()
}

fn is_known_or_existing_entity(stem: &str, entity_keys: &[String]) -> bool {
    is_known_entity_word(stem) || entity_keys.iter().any(|k| strip_al_key(k) == stem)
}

fn is_known_token(stem: &str) -> bool {
    is_known_entity_word(stem)
        || dictionary_field_lookup(stem).is_some()
        || classify_op_verb(stem).is_some()
        || is_strict_entity_cue(stem)
        || is_soft_entity_cue(stem)
        || is_operations_cue(stem)
        || is_fields_introducer(stem)
        || is_has_connector(stem)
        || SIMULATION_KEYWORDS.contains(&stem)
        || UI_KEYWORDS.contains(&stem)
        || is_filler_word(stem)
}

fn ensure_entity(
    raw: &str,
    key: &str,
    entities: &mut Vec<EntitySpec>,
    entity_keys: &mut Vec<String>,
    is_arabic: bool,
) -> usize {
    let stem = strip_al_key(key);
    let english_base = dictionary_entity_lookup(stem)
        .map(str::to_string)
        .unwrap_or_else(|| transliterate_to_snake(strip_al_raw(raw)));
    let pascal_name = sanitize_pascal_ident(&english_base);

    if let Some(pos) = entities.iter().position(|e| e.name == pascal_name) {
        return pos;
    }

    let description = if is_arabic {
        format!("كيان {pascal_name} مولّد حتمياً بدون إنترنت")
    } else {
        format!("Deterministic offline entity {pascal_name}")
    };

    entities.push(EntitySpec {
        name: pascal_name,
        kind: EntityKind::Struct,
        description,
        fields: Vec::new(),
        variants: Vec::new(),
    });
    entity_keys.push(stem.to_string());
    entities.len() - 1
}

fn flush_pending_field(
    pending: &mut Vec<(String, String)>,
    entities: &mut [EntitySpec],
    entity_idx: usize,
) {
    if pending.is_empty() {
        return;
    }
    let tokens = std::mem::take(pending);
    let Some(entity) = entities.get_mut(entity_idx) else {
        return;
    };

    if let Some(field) = build_field_from_tokens(&tokens) {
        if !entity.fields.iter().any(|f| f.name == field.name) {
            entity.fields.push(field);
        }
    }
}

fn build_field_from_tokens(tokens: &[(String, String)]) -> Option<FieldSpec> {
    let mut meaningful: Vec<(String, String)> = Vec::new();
    for (raw, key) in tokens {
        let stem = strip_al_key(key);
        if is_filler_word(stem) || is_preposition(stem) {
            continue;
        }
        meaningful.push((raw.clone(), stem.to_string()));
    }
    if meaningful.is_empty() {
        return None;
    }

    let mut explicit_type: Option<FieldType> = None;
    if meaningful.len() >= 2 {
        if let Some((_, last_stem)) = meaningful.last() {
            if let Ok(parsed) = FieldType::parse(last_stem) {
                explicit_type = Some(parsed);
                meaningful.pop();
            }
        }
    }

    let mut is_list = false;
    let mut is_optional = false;
    let mut kept_parts: Vec<(String, String)> = Vec::new();

    for (raw, stem) in &meaningful {
        if matches!(
            stem.as_str(),
            "قائمه" | "مجموعه" | "list" | "array" | "vec"
        ) {
            is_list = true;
            if meaningful.len() > 1 {
                continue;
            }
        }
        if matches!(stem.as_str(), "اختياري" | "optional" | "nullable") {
            is_optional = true;
            if meaningful.len() > 1 {
                continue;
            }
        }
        kept_parts.push((raw.clone(), stem.clone()));
    }
    if kept_parts.is_empty() {
        kept_parts = meaningful;
    }

    let joined_stems = kept_parts
        .iter()
        .map(|(_, s)| s.as_str())
        .collect::<Vec<_>>()
        .join("_");

    let (field_name, inferred_type, constraints, required) =
        resolve_compound_or_single_field(&kept_parts, &joined_stems);

    let final_type = if let Some(exp) = explicit_type {
        exp
    } else if is_list {
        match inferred_type {
            FieldType::Vec(_) => inferred_type,
            other => FieldType::Vec(Box::new(other)),
        }
    } else if is_optional {
        match inferred_type {
            FieldType::Option(_) => inferred_type,
            other => FieldType::Option(Box::new(other)),
        }
    } else {
        inferred_type
    };

    let mut final_constraints = constraints;
    if !final_type.is_numeric() {
        final_constraints.range_min = None;
        final_constraints.range_max = None;
    }
    if !final_type.is_string_like() && !final_type.is_vec() {
        final_constraints.non_empty = false;
        final_constraints.min_len = None;
        final_constraints.max_len = None;
    }

    let final_required = if final_type.is_option() {
        false
    } else {
        required
    };

    Some(FieldSpec {
        name: sanitize_field_ident(&field_name),
        field_type: final_type,
        required: final_required,
        constraints: final_constraints,
    })
}

fn resolve_compound_or_single_field(
    parts: &[(String, String)],
    joined_stems: &str,
) -> (String, FieldType, FieldConstraints, bool) {
    if parts.len() == 1 {
        let (raw, stem) = &parts[0];
        if let Some((name, ftype, constraints, required)) = dictionary_field_lookup(stem) {
            return (name.to_string(), ftype, constraints, required);
        }
        if let Some(ent_name) = dictionary_entity_lookup(stem) {
            let (ftype, constraints, required) = infer_type_from_identifier(ent_name);
            return (ent_name.to_string(), ftype, constraints, required);
        }
        let translit = transliterate_to_snake_with_prefix(strip_al_raw(raw), "field");
        let (ftype, constraints, required) = infer_type_from_identifier(&translit);
        return (translit, ftype, constraints, required);
    }

    if let Some((name, ftype, constraints, required)) = dictionary_field_lookup(joined_stems) {
        return (name.to_string(), ftype, constraints, required);
    }

    if matches!(
        joined_stems,
        "رقم_هاتف" | "رقم_جوال" | "رقم_موبايل" | "phone_number"
    ) {
        return (
            "phone_number".to_string(),
            FieldType::String,
            FieldConstraints {
                non_empty: true,
                ..FieldConstraints::default()
            },
            true,
        );
    }

    if matches!(joined_stems, "بريد_الكتروني" | "email_address") {
        return (
            "email".to_string(),
            FieldType::String,
            FieldConstraints {
                non_empty: true,
                ..FieldConstraints::default()
            },
            true,
        );
    }

    if matches!(
        joined_stems,
        "اسم_مستخدم" | "اسم_المستخدم" | "user_name" | "username"
    ) {
        return (
            "username".to_string(),
            FieldType::String,
            FieldConstraints {
                non_empty: true,
                ..FieldConstraints::default()
            },
            true,
        );
    }

    if matches!(
        joined_stems,
        "active_status" | "حاله_تفعيل" | "حاله_نشاط"
    ) {
        return (
            "is_active".to_string(),
            FieldType::Bool,
            FieldConstraints::default(),
            true,
        );
    }

    if matches!(
        joined_stems,
        "completed_status" | "done_status" | "حاله_اكمال" | "حاله_انجاز"
    ) {
        return (
            "is_completed".to_string(),
            FieldType::Bool,
            FieldConstraints::default(),
            true,
        );
    }

    if matches!(
        joined_stems,
        "enabled_status" | "available_status" | "paid_status"
    ) {
        let name = match joined_stems {
            "enabled_status" => "is_enabled",
            "available_status" => "is_available",
            _ => "is_paid",
        };
        return (
            name.to_string(),
            FieldType::Bool,
            FieldConstraints::default(),
            true,
        );
    }

    let translated_parts: Vec<String> = parts
        .iter()
        .map(|(raw, stem)| {
            if let Some((dict_name, _, _, _)) = dictionary_field_lookup(stem) {
                dict_name.to_string()
            } else if let Some(ent_name) = dictionary_entity_lookup(stem) {
                ent_name.to_string()
            } else {
                transliterate_to_snake(strip_al_raw(raw))
            }
        })
        .collect();

    let combined_name = sanitize_snake_ident(&translated_parts.join("_"));
    let last_stem = parts.last().map_or("", |(_, s)| s.as_str());
    if let Some((_, ftype, constraints, required)) = dictionary_field_lookup(last_stem) {
        return (combined_name, ftype, constraints, required);
    }

    let (ftype, constraints, required) = infer_type_from_identifier(&combined_name);
    (combined_name, ftype, constraints, required)
}

fn infer_type_from_identifier(ident: &str) -> (FieldType, FieldConstraints, bool) {
    if ident.starts_with("is_")
        || ident.starts_with("has_")
        || matches!(ident, "active" | "enabled" | "completed" | "available" | "paid" | "verified")
    {
        return (FieldType::Bool, FieldConstraints::default(), true);
    }
    if matches!(
        ident,
        "price"
            | "cost"
            | "weight"
            | "mass"
            | "amount"
            | "salary"
            | "budget"
            | "balance"
            | "rate"
            | "ratio"
            | "score"
            | "velocity"
            | "speed"
            | "distance"
            | "area"
            | "width"
            | "height"
            | "length"
            | "temperature"
    ) {
        let range_min = if matches!(
            ident,
            "price" | "cost" | "weight" | "mass" | "amount" | "salary" | "budget" | "area"
                | "width"
                | "height"
                | "length"
        ) {
            Some(0.0)
        } else {
            None
        };
        return (
            FieldType::F64,
            FieldConstraints {
                range_min,
                ..FieldConstraints::default()
            },
            true,
        );
    }
    if matches!(ident, "id" | "quantity" | "count" | "age" | "year" | "priority") {
        return (FieldType::U64, FieldConstraints::default(), true);
    }
    if matches!(ident, "tags" | "items" | "categories" | "attachments" | "list") {
        return (
            FieldType::Vec(Box::new(FieldType::String)),
            FieldConstraints::default(),
            false,
        );
    }
    if matches!(ident, "notes" | "note" | "comment" | "remarks") {
        return (
            FieldType::Option(Box::new(FieldType::String)),
            FieldConstraints::default(),
            false,
        );
    }
    (
        FieldType::String,
        FieldConstraints {
            non_empty: true,
            ..FieldConstraints::default()
        },
        true,
    )
}

fn flush_pending_operation(
    verb_slot: &mut Option<OpVerb>,
    target_tokens: &mut Vec<(String, String)>,
    entities: &mut Vec<EntitySpec>,
    entity_keys: &mut Vec<String>,
    operations: &mut Vec<OperationSpec>,
    fallback_entity_idx: Option<usize>,
    is_arabic: bool,
) {
    let Some(verb) = verb_slot.take() else {
        target_tokens.clear();
        return;
    };
    let targets = std::mem::take(target_tokens);

    let target_entity_idx = if let Some((raw, key)) = targets.first() {
        let stem = strip_al_key(key);
        let pascal = sanitize_pascal_ident(
            dictionary_entity_lookup(stem)
                .unwrap_or(&transliterate_to_snake(strip_al_raw(raw))),
        );
        if let Some(pos) = entities.iter().position(|e| e.name == pascal) {
            pos
        } else if let Some(pos) = entity_keys.iter().position(|k| k == stem) {
            pos
        } else {
            ensure_entity(raw, key, entities, entity_keys, is_arabic)
        }
    } else if let Some(idx) = fallback_entity_idx {
        idx
    } else {
        ensure_entity("RecordItem", "record_item", entities, entity_keys, is_arabic)
    };

    let Some(entity_name) = entities.get(target_entity_idx).map(|e| e.name.clone()) else {
        return;
    };
    let entity_snake = pascal_to_snake(&entity_name);

    let op = match verb {
        OpVerb::Create => OperationSpec {
            name: sanitize_snake_ident(&format!("create_{entity_snake}")),
            description: if is_arabic {
                format!("التحقق من {entity_name} وإنشاؤه محلياً بدون إنترنت")
            } else {
                format!("Validate and create {entity_name} offline")
            },
            input_entity: Some(entity_name.clone()),
            params: Vec::new(),
            output_type: entity_name.clone(),
            error_variant: sanitize_pascal_ident(&format!("Create{entity_name}")),
            preconditions: vec![format!("input {entity_name} passes validation")],
            postconditions: vec![format!("returns validated {entity_name}")],
        },
        OpVerb::Delete => OperationSpec {
            name: sanitize_snake_ident(&format!("delete_{entity_snake}")),
            description: if is_arabic {
                format!("حذف سجل {entity_name} بناءً على المعرف الرقمي")
            } else {
                format!("Delete {entity_name} record by numeric identifier")
            },
            input_entity: None,
            params: vec![ParamSpec {
                name: "id".to_string(),
                param_type: FieldType::U64,
            }],
            output_type: "bool".to_string(),
            error_variant: sanitize_pascal_ident(&format!("Delete{entity_name}")),
            preconditions: vec!["id is non-zero".to_string()],
            postconditions: vec!["returns true if deleted deterministically".to_string()],
        },
        OpVerb::Update => OperationSpec {
            name: sanitize_snake_ident(&format!("update_{entity_snake}")),
            description: if is_arabic {
                format!("تحديث بيانات {entity_name} بعد التحقق الصارم من الحقول")
            } else {
                format!("Update {entity_name} after strict field validation")
            },
            input_entity: Some(entity_name.clone()),
            params: Vec::new(),
            output_type: "bool".to_string(),
            error_variant: sanitize_pascal_ident(&format!("Update{entity_name}")),
            preconditions: vec![format!("updated {entity_name} passes bounds check")],
            postconditions: vec!["returns deterministic update status".to_string()],
        },
        OpVerb::Find => OperationSpec {
            name: sanitize_snake_ident(&format!("find_{entity_snake}")),
            description: if is_arabic {
                format!("البحث الحتمي في سجلات {entity_name} مع تعقيم نص الاستعلام")
            } else {
                format!("Deterministically search {entity_name} records with sanitized query")
            },
            input_entity: None,
            params: vec![ParamSpec {
                name: "query".to_string(),
                param_type: FieldType::String,
            }],
            output_type: "String".to_string(),
            error_variant: sanitize_pascal_ident(&format!("Find{entity_name}")),
            preconditions: vec!["query passes length and sanitization rules".to_string()],
            postconditions: vec!["returns deterministic match summary".to_string()],
        },
        OpVerb::List => OperationSpec {
            name: sanitize_snake_ident(&format!("list_{entity_snake}")),
            description: if is_arabic {
                format!("عرض قائمة سجلات {entity_name} ضمن حدود الكمية القصوى")
            } else {
                format!("List {entity_name} records within max_depth_or_items")
            },
            input_entity: None,
            params: vec![ParamSpec {
                name: "filter".to_string(),
                param_type: FieldType::String,
            }],
            output_type: "Vec<String>".to_string(),
            error_variant: sanitize_pascal_ident(&format!("List{entity_name}")),
            preconditions: vec!["filter passes sanitization".to_string()],
            postconditions: vec!["returns bounded deterministic records".to_string()],
        },
        OpVerb::Calculate => OperationSpec {
            name: sanitize_snake_ident(&format!("calculate_{entity_snake}")),
            description: if is_arabic {
                format!("حساب القيمة الحتمية لبيانات {entity_name}")
            } else {
                format!("Compute deterministic metric for {entity_name}")
            },
            input_entity: Some(entity_name.clone()),
            params: Vec::new(),
            output_type: "f64".to_string(),
            error_variant: sanitize_pascal_ident(&format!("Calculate{entity_name}")),
            preconditions: vec![format!("{entity_name} numeric bounds are valid")],
            postconditions: vec!["returns finite deterministic value".to_string()],
        },
        OpVerb::Validate => OperationSpec {
            name: sanitize_snake_ident(&format!("validate_{entity_snake}")),
            description: if is_arabic {
                format!("فحص والتحقق من سلامة {entity_name}")
            } else {
                format!("Validate integrity of {entity_name}")
            },
            input_entity: Some(entity_name.clone()),
            params: Vec::new(),
            output_type: "bool".to_string(),
            error_variant: "Validation".to_string(),
            preconditions: vec![format!("{entity_name} meets red-line bounds")],
            postconditions: vec!["returns true when valid".to_string()],
        },
    };

    if !operations.iter().any(|existing| existing.name == op.name) {
        operations.push(op);
    }
}

fn apply_deterministic_fallbacks(
    entities: &mut Vec<EntitySpec>,
    operations: &mut Vec<OperationSpec>,
    is_arabic: bool,
) {
    if entities.is_empty() {
        entities.push(EntitySpec {
            name: "RecordItem".to_string(),
            kind: EntityKind::Struct,
            description: if is_arabic {
                "كيان افتراضي حتمي يعمل أوفلاين بالكامل".to_string()
            } else {
                "Deterministic offline default entity".to_string()
            },
            fields: vec![
                FieldSpec {
                    name: "id".to_string(),
                    field_type: FieldType::U64,
                    required: true,
                    constraints: FieldConstraints::default(),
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
            ],
            variants: Vec::new(),
        });
    }

    for entity in entities.iter_mut() {
        if entity.kind == EntityKind::Struct && entity.fields.is_empty() {
            entity.fields.push(FieldSpec {
                name: "id".to_string(),
                field_type: FieldType::U64,
                required: true,
                constraints: FieldConstraints::default(),
            });
            entity.fields.push(FieldSpec {
                name: "name".to_string(),
                field_type: FieldType::String,
                required: true,
                constraints: FieldConstraints {
                    non_empty: true,
                    ..FieldConstraints::default()
                },
            });
        }
    }

    if operations.is_empty() {
        if let Some(first_entity) = entities.first() {
            let entity_name = first_entity.name.clone();
            let entity_snake = pascal_to_snake(&entity_name);
            operations.push(OperationSpec {
                name: sanitize_snake_ident(&format!("process_{entity_snake}")),
                description: if is_arabic {
                    format!("معالجة وتنفيذ عملية حتمية على {entity_name}")
                } else {
                    format!("Process {entity_name} deterministically offline")
                },
                input_entity: Some(entity_name.clone()),
                params: Vec::new(),
                output_type: "String".to_string(),
                error_variant: "Processing".to_string(),
                preconditions: vec![format!("{entity_name} passes validation")],
                postconditions: vec!["returns deterministic summary string".to_string()],
            });
        }
    }
}

fn derive_project_name(preamble_keys: &[String], entities: &[EntitySpec]) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut has_management = false;

    for raw_key in preamble_keys {
        let stem = strip_al_key(raw_key);
        if is_filler_word(stem) || is_preposition(stem) {
            continue;
        }
        if matches!(stem, "اداره" | "management" | "manager") {
            has_management = true;
            continue;
        }
        let eng = dictionary_entity_lookup(stem)
            .or_else(|| dictionary_domain_lookup(stem))
            .map(str::to_string)
            .unwrap_or_else(|| transliterate_to_snake(stem));
        if !eng.is_empty() && !parts.contains(&eng) {
            parts.push(eng);
        }
        if parts.len() >= 2 {
            break;
        }
    }

    if has_management {
        parts.push("management".to_string());
    }

    if parts.is_empty() {
        if let Some(first) = entities.first() {
            let snake = pascal_to_snake(&first.name);
            if snake != "record_item" {
                return sanitize_snake_ident(&format!("{snake}_app"));
            }
        }
        return "generated_offline_app".to_string();
    }

    let joined = parts.join("_");
    let mut ident = sanitize_snake_ident(&joined);
    if ident.len() > 64 {
        ident.truncate(64);
        ident = ident.trim_end_matches('_').to_string();
    }
    if ident.is_empty() {
        "generated_offline_app".to_string()
    } else {
        ident
    }
}

fn format_friendly_ui_title(project_name: &str, lang: Lang, entities: &[EntitySpec]) -> String {
    let lower_proj = project_name.to_ascii_lowercase();
    let first_entity = entities
        .iter()
        .find(|e| e.kind == EntityKind::Struct)
        .map(|e| e.name.as_str())
        .unwrap_or("");

    if lang == Lang::Ar {
        if lower_proj.contains("store") {
            return if first_entity == "Product" {
                "إدارة المتجر والمنتجات".to_string()
            } else {
                "إدارة المتجر".to_string()
            };
        }
        if lower_proj.contains("inventory") || lower_proj.contains("warehouse") {
            return "إدارة المخزون".to_string();
        }
        if lower_proj.contains("library") {
            return "إدارة المكتبة".to_string();
        }
        if lower_proj.contains("school") {
            return "إدارة المدرسة".to_string();
        }
        if lower_proj.contains("clinic") {
            return "إدارة العيادة".to_string();
        }
        if lower_proj.contains("finance") {
            return "الإدارة المالية".to_string();
        }
        if lower_proj.contains("booking") {
            return "إدارة الحجوزات".to_string();
        }
        if lower_proj.contains("physics") {
            return "محاكاة الفيزياء".to_string();
        }

        let mapped = match first_entity {
            "Product" => Some("إدارة المنتجات"),
            "Order" => Some("إدارة الطلبات"),
            "Task" => Some("إدارة المهام"),
            "Item" | "WarehouseItem" => Some("إدارة المخزون"),
            "Customer" => Some("إدارة العملاء"),
            "Invoice" => Some("إدارة الفواتير"),
            "Employee" => Some("إدارة الموظفين"),
            "Book" => Some("إدارة الكتب"),
            "Student" => Some("إدارة الطلاب"),
            "Patient" => Some("إدارة المرضى"),
            "Ticket" => Some("إدارة التذاكر"),
            "Account" | "Transaction" | "Payment" => Some("إدارة الحسابات"),
            "Course" => Some("إدارة الدورات"),
            "Particle" => Some("محاكاة الجسيمات"),
            "Device" | "Sensor" => Some("إدارة الأجهزة"),
            "Booking" | "Appointment" => Some("إدارة المواعيد"),
            "Vehicle" => Some("إدارة المركبات"),
            "User" => Some("إدارة المستخدمين"),
            "Message" => Some("إدارة الرسائل"),
            "Report" => Some("إدارة التقارير"),
            _ => None,
        };
        if let Some(title) = mapped {
            return title.to_string();
        }
        return "تطبيق الإدارة".to_string();
    }

    let cleaned = project_name
        .trim_end_matches("_management")
        .trim_end_matches("_app")
        .trim_end_matches("_cli")
        .trim_end_matches("_core");
    if cleaned.is_empty() || cleaned == "generated_offline" || cleaned == "generated_offline_app"
    {
        if !first_entity.is_empty() && first_entity != "RecordItem" {
            return format!("{first_entity} Manager");
        }
        return "Workspace App".to_string();
    }
    let words: Vec<String> = cleaned
        .split('_')
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => {
                    let mut s = String::new();
                    s.push(first.to_ascii_uppercase());
                    s.push_str(chars.as_str());
                    s
                }
                None => String::new(),
            }
        })
        .collect();
    if words.is_empty() {
        "Workspace App".to_string()
    } else if project_name.ends_with("_management") {
        format!("{} Manager", words.join(" "))
    } else {
        words.join(" ")
    }
}

fn build_configured_ui(
    project_name: &str,
    lang: Lang,
    enabled: bool,
    tokens: &[Token],
    entities: &[EntitySpec],
    template: SystemTemplate,
) -> UiLayoutSpec {
    let title = format_friendly_ui_title(project_name, lang, entities);

    let explicit_theme_mode = detect_explicit_ui_theme_mode(tokens);
    let color_theme = detect_ui_color_theme(tokens, project_name, template, explicit_theme_mode.as_deref());
    let layout_preset = detect_ui_preset(tokens, project_name, &template.to_string());
    let direction = detect_ui_direction(tokens, lang, entities);

    let (theme_mode, palette) = if explicit_theme_mode.as_deref() == Some("high_contrast") {
        (
            "high_contrast".to_string(),
            ColorPalette {
                primary: "#FACC15".to_string(),
                secondary: "#38BDF8".to_string(),
                background: "#000000".to_string(),
                surface: "#111827".to_string(),
                text: "#FFFFFF".to_string(),
                border: "#FFFFFF".to_string(),
            },
        )
    } else if let Some(preset) = get_color_theme_preset(&color_theme) {
        (
            explicit_theme_mode.unwrap_or_else(|| preset.theme_mode.to_string()),
            ColorPalette {
                primary: preset.primary.to_string(),
                secondary: preset.secondary.to_string(),
                background: preset.background.to_string(),
                surface: preset.surface.to_string(),
                text: preset.text.to_string(),
                border: preset.border.to_string(),
            },
        )
    } else {
        (
            explicit_theme_mode.unwrap_or_else(|| "dark".to_string()),
            ColorPalette {
                primary: "#2563EB".to_string(),
                secondary: "#0D9488".to_string(),
                background: "#0F172A".to_string(),
                surface: "#1E293B".to_string(),
                text: "#F8FAFC".to_string(),
                border: "#334155".to_string(),
            },
        )
    };

    let regions = match layout_preset.as_str() {
        "form_table" => vec![
            LayoutRegion {
                id: "header_bar".to_string(),
                role: "header".to_string(),
                x: 0,
                y: 0,
                width: 1280,
                height: 64,
            },
            LayoutRegion {
                id: "entry_form".to_string(),
                role: "section".to_string(),
                x: 0,
                y: 64,
                width: 1280,
                height: 280,
            },
            LayoutRegion {
                id: "records_table".to_string(),
                role: "main".to_string(),
                x: 0,
                y: 344,
                width: 1280,
                height: 392,
            },
            LayoutRegion {
                id: "footer_status".to_string(),
                role: "footer".to_string(),
                x: 0,
                y: 736,
                width: 1280,
                height: 64,
            },
        ],
        "card_grid" => vec![
            LayoutRegion {
                id: "header_bar".to_string(),
                role: "header".to_string(),
                x: 0,
                y: 0,
                width: 1280,
                height: 64,
            },
            LayoutRegion {
                id: "cards_grid".to_string(),
                role: "main".to_string(),
                x: 0,
                y: 64,
                width: 1280,
                height: 672,
            },
            LayoutRegion {
                id: "footer_status".to_string(),
                role: "footer".to_string(),
                x: 0,
                y: 736,
                width: 1280,
                height: 64,
            },
        ],
        "split_workspace" => vec![
            LayoutRegion {
                id: "header_bar".to_string(),
                role: "header".to_string(),
                x: 0,
                y: 0,
                width: 1280,
                height: 64,
            },
            LayoutRegion {
                id: "left_editor".to_string(),
                role: "section".to_string(),
                x: 0,
                y: 64,
                width: 640,
                height: 672,
            },
            LayoutRegion {
                id: "right_table".to_string(),
                role: "main".to_string(),
                x: 640,
                y: 64,
                width: 640,
                height: 672,
            },
            LayoutRegion {
                id: "footer_status".to_string(),
                role: "footer".to_string(),
                x: 0,
                y: 736,
                width: 1280,
                height: 64,
            },
        ],
        _ => vec![
            LayoutRegion {
                id: "header_bar".to_string(),
                role: "header".to_string(),
                x: 0,
                y: 0,
                width: 1280,
                height: 64,
            },
            LayoutRegion {
                id: "sidebar_nav".to_string(),
                role: "sidebar".to_string(),
                x: 0,
                y: 64,
                width: 260,
                height: 672,
            },
            LayoutRegion {
                id: "main_content".to_string(),
                role: "main".to_string(),
                x: 260,
                y: 64,
                width: 1020,
                height: 672,
            },
            LayoutRegion {
                id: "footer_status".to_string(),
                role: "footer".to_string(),
                x: 0,
                y: 736,
                width: 1280,
                height: 64,
            },
        ],
    };

    UiLayoutSpec {
        enabled,
        title,
        theme_mode,
        direction,
        layout_preset,
        font_scale: detect_ui_font_scale(tokens),
        density: detect_ui_density(tokens),
        motion_style: detect_ui_motion_style(tokens),
        confirm_destructive: true,
        color_theme,
        palette,
        canvas_width: 1280,
        canvas_height: 800,
        regions,
    }
}

fn detect_ui_font_scale(tokens: &[Token]) -> String {
    for (idx, tok) in tokens.iter().enumerate() {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "كبير" | "كبيره" | "عريض" | "large") {
                if let Some(Token::Word { key: prev_k, .. }) = idx.checked_sub(1).and_then(|p| tokens.get(p)) {
                    if matches!(strip_al_key(prev_k), "خط" | "حجم" | "font") {
                        return "large".to_string();
                    }
                }
            }
            if matches!(stem, "صغير" | "صغيره" | "دقيق" | "small") {
                if let Some(Token::Word { key: prev_k, .. }) = idx.checked_sub(1).and_then(|p| tokens.get(p)) {
                    if matches!(strip_al_key(prev_k), "خط" | "حجم" | "font") {
                        return "small".to_string();
                    }
                }
            }
        }
    }
    "medium".to_string()
}

fn detect_ui_density(tokens: &[Token]) -> String {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "مضغوط" | "مكثف" | "compact") {
                return "compact".to_string();
            }
            if matches!(stem, "واسع" | "مريح" | "spacious") {
                return "spacious".to_string();
            }
        }
    }
    "comfortable".to_string()
}

fn detect_ui_motion_style(tokens: &[Token]) -> String {
    let words: Vec<&str> = tokens
        .iter()
        .filter_map(|tok| match tok {
            Token::Word { key, .. } => Some(strip_al_key(key)),
            _ => None,
        })
        .collect();
    for (i, &stem) in words.iter().enumerate() {
        let next = words.get(i + 1).copied().unwrap_or("");
        if matches!(stem, "بدون" | "بلا" | "لا")
            && matches!(next, "حركه" | "حركات" | "انيميشن" | "motion")
        {
            return "none".to_string();
        }
        if matches!(stem, "ساكن" | "ساكنه" | "معطله" | "معطل" | "static" | "reduced") {
            return "none".to_string();
        }
        if matches!(stem, "سريعه" | "سريع" | "خفيفه" | "خفيف" | "snappy" | "fast") {
            return "snappy".to_string();
        }
    }
    "calm".to_string()
}

fn detect_system_template(
    project_name: &str,
    archetype: Archetype,
    entities: &[EntitySpec],
) -> SystemTemplate {
    if archetype == Archetype::SimulationCore {
        return SystemTemplate::Simulation;
    }
    let lower = project_name.to_ascii_lowercase();
    if lower.contains("store") || lower.contains("shop") || entities.iter().any(|e| e.name == "Product" || e.name == "Order") {
        return SystemTemplate::StorePos;
    }
    if lower.contains("inventory") || lower.contains("warehouse") || entities.iter().any(|e| e.name == "WarehouseItem") {
        return SystemTemplate::Inventory;
    }
    if lower.contains("finance") || lower.contains("ledger") || entities.iter().any(|e| e.name == "LedgerEntry" || e.name == "Invoice" || e.name == "Account") {
        return SystemTemplate::FinanceLedger;
    }
    if lower.contains("hr") || lower.contains("employee") || entities.iter().any(|e| e.name == "Employee") {
        return SystemTemplate::HrDirectory;
    }
    if entities.iter().any(|e| e.name == "Task") {
        return SystemTemplate::TasksOps;
    }
    SystemTemplate::Custom
}

fn detect_numbering_mode(tokens: &[Token]) -> RecordNumberingMode {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "كود" | "رمز" | "padded" | "code") {
                return RecordNumberingMode::PaddedCode;
            }
            if matches!(stem, "سنوي" | "سنه" | "year") {
                return RecordNumberingMode::PrefixedYear;
            }
        }
    }
    RecordNumberingMode::Sequential
}

fn detect_default_unit(tokens: &[Token], lang: Lang, template: SystemTemplate) -> String {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "ريال" | "sar") {
                return if lang == Lang::Ar { "ر.س" } else { "SAR" }.to_string();
            }
            if matches!(stem, "دولار" | "usd") {
                return "USD".to_string();
            }
            if matches!(stem, "يورو" | "eur") {
                return "EUR".to_string();
            }
            if matches!(stem, "درهم" | "aed") {
                return if lang == Lang::Ar { "د.إ" } else { "AED" }.to_string();
            }
            if matches!(stem, "دينار" | "kwd") {
                return if lang == Lang::Ar { "د.ك" } else { "KWD" }.to_string();
            }
            if matches!(stem, "جنيه" | "egp") {
                return if lang == Lang::Ar { "ج.م" } else { "EGP" }.to_string();
            }
        }
    }
    match template {
        SystemTemplate::StorePos | SystemTemplate::FinanceLedger | SystemTemplate::HrDirectory => {
            if lang == Lang::Ar { "ر.س" } else { "USD" }.to_string()
        }
        SystemTemplate::Inventory => if lang == Lang::Ar { "قطعة" } else { "pcs" }.to_string(),
        SystemTemplate::TasksOps => if lang == Lang::Ar { "ساعة" } else { "hrs" }.to_string(),
        _ => String::new(),
    }
}

fn detect_behavior_profile(tokens: &[Token], template: SystemTemplate) -> BehaviorProfile {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "صارم" | "تدقيق" | "strict" | "audit" | "strict_audit") {
                return BehaviorProfile::StrictAudit;
            }
            if matches!(stem, "حمايه" | "مخزون_محمي" | "guard" | "resource_guard") {
                return BehaviorProfile::ResourceGuard;
            }
            if matches!(stem, "سريع" | "مباشر" | "fast" | "fast_ops") {
                return BehaviorProfile::FastOps;
            }
            if matches!(stem, "متوازن" | "balanced") {
                return BehaviorProfile::Balanced;
            }
        }
    }
    match template {
        SystemTemplate::Inventory | SystemTemplate::StorePos => BehaviorProfile::ResourceGuard,
        SystemTemplate::FinanceLedger | SystemTemplate::HrDirectory => BehaviorProfile::StrictAudit,
        SystemTemplate::TasksOps => BehaviorProfile::FastOps,
        SystemTemplate::Simulation | SystemTemplate::Custom => BehaviorProfile::Balanced,
    }
}

fn detect_explicit_ui_theme_mode(tokens: &[Token]) -> Option<String> {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "تباين" | "high_contrast" | "contrast") {
                return Some("high_contrast".to_string());
            }
            if matches!(stem, "فاتح" | "فاتحه" | "نهاري" | "ابيض" | "light") {
                return Some("light".to_string());
            }
            if matches!(stem, "داكن" | "داكنه" | "ليلي" | "ليليه" | "اسود" | "dark") {
                return Some("dark".to_string());
            }
        }
    }
    None
}

fn detect_ui_color_theme(
    tokens: &[Token],
    project_name: &str,
    template: SystemTemplate,
    explicit_theme_mode: Option<&str>,
) -> String {
    if explicit_theme_mode == Some("high_contrast") {
        return "custom".to_string();
    }
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "زمرد" | "زمردي" | "اخضر" | "emerald" | "emerald_forest") {
                return "emerald_forest".to_string();
            }
            if matches!(stem, "كهرمان" | "كهرماني" | "ذهبي" | "amber" | "amber_graphite") {
                return "amber_graphite".to_string();
            }
            if matches!(stem, "نيلي" | "بنفسجي" | "indigo" | "royal_indigo") {
                return "royal_indigo".to_string();
            }
            if matches!(stem, "رملي" | "sand" | "sand_light") {
                return "sand_light".to_string();
            }
            if matches!(stem, "قرمزي" | "احمر" | "crimson" | "crimson_noir") {
                return "crimson_noir".to_string();
            }
            if matches!(stem, "محيط" | "ازرق" | "ocean" | "ocean_slate") {
                return "ocean_slate".to_string();
            }
        }
    }
    if explicit_theme_mode == Some("light") {
        return "sand_light".to_string();
    }
    pick_color_theme_for_seed(project_name, &template.to_string()).id.to_string()
}

fn detect_ui_preset(tokens: &[Token], project_name: &str, template_hint: &str) -> String {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "شريط" | "علوي" | "topbar" | "compact_topbar") {
                return "compact_topbar".to_string();
            }
            if matches!(
                stem,
                "جدول"
                    | "جداول"
                    | "نموذج"
                    | "نماذج"
                    | "table"
                    | "tables"
                    | "forms"
                    | "form_table"
                    | "form"
            ) {
                return "form_table".to_string();
            }
            if matches!(
                stem,
                "بطاقات" | "بطاقه" | "كروت" | "cards" | "card" | "grid" | "card_grid"
            ) {
                return "card_grid".to_string();
            }
            if matches!(
                stem,
                "مقسمه" | "مقسم" | "تقسيم" | "split" | "workspace" | "split_workspace"
            ) {
                return "split_workspace".to_string();
            }
            if matches!(stem, "جانبيه" | "جانبي" | "sidebar" | "sidebar_dashboard") {
                return "sidebar_dashboard".to_string();
            }
        }
    }
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if matches!(stem, "لوحه" | "احصائيات" | "dashboard") {
                return "sidebar_dashboard".to_string();
            }
            if matches!(stem, "قائمه" | "بيانات") {
                return "form_table".to_string();
            }
        }
    }
    pick_layout_preset_for_seed(project_name, template_hint).to_string()
}

fn detect_ui_direction(tokens: &[Token], lang: Lang, entities: &[EntitySpec]) -> String {
    for tok in tokens {
        if let Token::Word { key, .. } = tok {
            let stem = strip_al_key(key);
            if stem == "ltr" || stem == "يسار" {
                return "ltr".to_string();
            }
            if stem == "rtl" || stem == "يمين" {
                return "rtl".to_string();
            }
        }
    }
    if lang == Lang::Ar || entities.iter().any(|e| contains_arabic(&e.description)) {
        "rtl".to_string()
    } else {
        "ltr".to_string()
    }
}

fn dictionary_domain_lookup(stem: &str) -> Option<&'static str> {
    match stem {
        "متجر" | "محل" | "دكان" | "سوق" => Some("store"),
        "مخزون" | "مستودع" | "مخزن" => Some("inventory"),
        "مكتبه" => Some("library"),
        "مدرسه" | "جامعه" => Some("school"),
        "عياده" | "مستشفي" => Some("clinic"),
        "شركه" | "مؤسسه" => Some("company"),
        "عقارات" | "عقار" => Some("real_estate"),
        "محاكاه" | "فيزياء" => Some("physics_sim"),
        "لعبه" | "العاب" => Some("game"),
        "مبيعات" => Some("sales"),
        "ماليه" | "محاسبه" => Some("finance"),
        "حجوزات" | "حجز" => Some("booking"),
        "مراقبه" => Some("monitor"),
        _ => None,
    }
}

fn dictionary_entity_lookup(stem: &str) -> Option<&'static str> {
    match stem {
        "متجر" | "محل" | "دكان" | "store" | "shop" => Some("store"),
        "مخزون" | "مستودع" | "inventory" | "warehouse" => Some("inventory"),
        "منتج" | "منتجات" | "سلعه" | "بضاعه" | "product" | "products" => Some("product"),
        "مستخدم" | "مستخدمين" | "مستخدمون" | "user" | "users" => Some("user"),
        "طالب" | "طلاب" | "تلميذ" | "student" | "students" => Some("student"),
        "عميل" | "عملاء" | "زبون" | "زبائن" | "customer" | "customers" | "client" | "clients" => {
            Some("customer")
        }
        "مورد" | "موردين" | "supplier" | "vendor" => Some("supplier"),
        "فاتوره" | "فواتير" | "invoice" | "invoices" => Some("invoice"),
        "طلب" | "طلبات" | "طلبيه" | "order" | "orders" => Some("order"),
        "مهمه" | "مهام" | "task" | "tasks" => Some("task"),
        "كتاب" | "كتب" | "book" | "books" => Some("book"),
        "مقال" | "مقاله" | "مقالات" | "article" | "post" => Some("article"),
        "موظف" | "موظفين" | "عامل" | "employee" | "employees" | "staff" => Some("employee"),
        "قسم" | "اقسام" | "department" => Some("department"),
        "فئه" | "تصنيف" | "تصنيفات" | "صنف" | "category" | "categories" => Some("category"),
        "حساب" | "حسابات" | "account" | "accounts" => Some("account"),
        "معامله" | "معاملات" | "transaction" => Some("transaction"),
        "دفعه" | "مدفوعات" | "سداد" | "payment" => Some("payment"),
        "تقرير" | "تقارير" | "report" | "reports" => Some("report"),
        "رساله" | "رسائل" | "message" | "messages" => Some("message"),
        "اشعار" | "تنبيه" | "notification" => Some("notification"),
        "تذكره" | "تذاكر" | "ticket" | "tickets" => Some("ticket"),
        "جلسه" | "session" => Some("session"),
        "ملف" | "ملفات" | "file" => Some("file_record"),
        "سجل" | "سجلات" | "record" | "records" => Some("record_item"),
        "عنصر" | "عناصر" | "item" | "items" => Some("item"),
        "جهاز" | "اجهزه" | "device" => Some("device"),
        "مستشعر" | "حساس" | "sensor" => Some("sensor"),
        "مركبه" | "سياره" | "سيارات" | "vehicle" | "car" => Some("vehicle"),
        "رحله" | "رحلات" | "trip" => Some("trip"),
        "موعد" | "مواعيد" | "حجز" | "حجوزات" | "booking" | "appointment" => Some("booking"),
        "مريض" | "مرضي" | "patient" | "patients" => Some("patient"),
        "طبيب" | "دكتور" | "doctor" => Some("doctor"),
        "دواء" | "ادويه" | "medicine" => Some("medicine"),
        "دوره" | "ماده" | "كورس" | "course" => Some("course"),
        "شقه" | "apartment" => Some("apartment"),
        "جسيم" | "جسم" | "particle" | "body" => Some("particle"),
        _ => None,
    }
}

fn dictionary_field_lookup(stem: &str) -> Option<(&'static str, FieldType, FieldConstraints, bool)> {
    let non_empty = FieldConstraints {
        non_empty: true,
        ..FieldConstraints::default()
    };
    let non_neg_f64 = FieldConstraints {
        range_min: Some(0.0),
        ..FieldConstraints::default()
    };

    let entry = match stem {
        "اسم" | "name" => ("name", FieldType::String, non_empty, true),
        "عنوان" | "title" => ("title", FieldType::String, non_empty, true),
        "موقع" | "مكان" | "address" | "location" => ("address", FieldType::String, non_empty, true),
        "وصف" | "تفاصيل" | "نبذه" | "description" | "details" => {
            ("description", FieldType::String, FieldConstraints::default(), false)
        }
        "سعر" | "ثمن" | "price" => ("price", FieldType::F64, non_neg_f64, true),
        "تكلفه" | "كلفه" | "cost" => ("cost", FieldType::F64, non_neg_f64, true),
        "مبلغ" | "قيمه" | "اجمالي" | "مجموع" | "amount" | "total" => {
            ("amount", FieldType::F64, non_neg_f64, true)
        }
        "رصيد" | "balance" => ("balance", FieldType::F64, FieldConstraints::default(), true),
        "راتب" | "ميزانيه" | "salary" | "budget" => {
            ("salary", FieldType::F64, non_neg_f64, true)
        }
        "وزن" | "كتله" | "weight" | "mass" => ("weight", FieldType::F64, non_neg_f64, true),
        "نسبه" | "معدل" | "rate" | "ratio" => {
            ("rate", FieldType::F64, FieldConstraints::default(), true)
        }
        "سرعه" | "speed" | "velocity" => {
            ("velocity", FieldType::F64, FieldConstraints::default(), true)
        }
        "مساحه" | "area" => ("area", FieldType::F64, non_neg_f64, true),
        "طول" | "length" => ("length", FieldType::F64, non_neg_f64, true),
        "عرض" | "width" => ("width", FieldType::F64, non_neg_f64, true),
        "ارتفاع" | "height" => ("height", FieldType::F64, non_neg_f64, true),
        "نقاط" | "درجه" | "علامه" | "score" | "grade" => {
            ("score", FieldType::F64, FieldConstraints::default(), true)
        }
        "كميه" | "مقدار" | "quantity" | "qty" => {
            ("quantity", FieldType::U64, FieldConstraints::default(), true)
        }
        "عدد" | "عداد" | "count" => ("count", FieldType::U64, FieldConstraints::default(), true),
        "عمر" | "سن" | "age" => ("age", FieldType::U64, FieldConstraints::default(), true),
        "رقم" | "معرف" | "id" => ("id", FieldType::U64, FieldConstraints::default(), true),
        "كود" | "رمز" | "code" | "sku" => ("code", FieldType::String, non_empty, true),
        "حاله" | "نشط" | "status" | "active" | "is_active" => {
            ("is_active", FieldType::Bool, FieldConstraints::default(), true)
        }
        "مفعل" | "enabled" | "is_enabled" => {
            ("is_enabled", FieldType::Bool, FieldConstraints::default(), true)
        }
        "مكتمل" | "منجز" | "completed" | "done" | "is_completed" => {
            ("is_completed", FieldType::Bool, FieldConstraints::default(), true)
        }
        "متاح" | "متوفر" | "available" | "is_available" => {
            ("is_available", FieldType::Bool, FieldConstraints::default(), true)
        }
        "مدفوع" | "paid" | "is_paid" => {
            ("is_paid", FieldType::Bool, FieldConstraints::default(), true)
        }
        "هاتف" | "جوال" | "موبايل" | "تلفون" | "تليفون" | "phone" | "mobile" => {
            ("phone", FieldType::String, non_empty, true)
        }
        "بريد" | "ايميل" | "email" => ("email", FieldType::String, non_empty, true),
        "تاريخ" | "date" | "created_at" => ("created_at", FieldType::String, non_empty, true),
        "وقت" | "time" | "timestamp" => ("timestamp", FieldType::String, non_empty, true),
        "مؤلف" | "كاتب" | "author" => ("author", FieldType::String, non_empty, true),
        "مالك" | "صاحب" | "owner" => ("owner", FieldType::String, non_empty, true),
        "لون" | "color" => ("color", FieldType::String, non_empty, true),
        "نوع" | "صنف" | "kind" | "category" => ("kind", FieldType::String, non_empty, true),
        "غرف" | "rooms" => ("rooms", FieldType::U64, FieldConstraints::default(), true),
        "وسوم" | "tags" => (
            "tags",
            FieldType::Vec(Box::new(FieldType::String)),
            FieldConstraints::default(),
            false,
        ),
        "قائمه" | "عناصر" | "list" | "items" => (
            "items",
            FieldType::Vec(Box::new(FieldType::String)),
            FieldConstraints::default(),
            false,
        ),
        "مرفقات" | "attachments" => (
            "attachments",
            FieldType::Vec(Box::new(FieldType::String)),
            FieldConstraints::default(),
            false,
        ),
        "ملاحظات" | "ملاحظه" | "تعليق" | "notes" | "note" | "comment" => (
            "notes",
            FieldType::Option(Box::new(FieldType::String)),
            FieldConstraints::default(),
            false,
        ),
        _ => return None,
    };
    Some(entry)
}

fn strip_al_raw(raw: &str) -> &str {
    if let Some(rest) = raw.strip_prefix("ال") {
        if rest.chars().count() >= 2 {
            return rest;
        }
    }
    raw
}

fn sanitize_snake_ident(raw: &str) -> String {
    rules_sanitize_snake_ident(raw, "item")
}

fn sanitize_field_ident(raw: &str) -> String {
    rules_sanitize_snake_ident(raw, "field")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_alef_and_preserves_root_w_words() {
        let spec = parse_prompt_to_blueprint(
            "نظام متجر فيه كيان منتج يشمل الاسم والوصف والوزن والسعر",
        );
        assert!(spec.is_ok());
        if let Ok(parsed) = spec {
            assert_eq!(parsed.entities.len(), 1);
            let field_names: Vec<&str> = parsed.entities[0]
                .fields
                .iter()
                .map(|f| f.name.as_str())
                .collect();
            assert_eq!(field_names, vec!["name", "description", "weight", "price"]);
        }
    }

    #[test]
    fn short_vague_prompt_produces_valid_fallback() {
        let res = parse_prompt_to_blueprint("برنامج بسيط");
        assert!(res.is_ok());
        if let Ok(spec) = res {
            assert!(!spec.entities.is_empty());
            assert!(!spec.operations.is_empty());
            assert!(spec.project.offline_only);
        }
    }

    #[test]
    fn simulation_and_ui_keywords_enable_simulation_core_and_rtl_layout() {
        let res = parse_prompt_to_blueprint(
            "أريد محاكاة فيزياء مع واجهة لوحة تحكم وكيان جسيم يشمل الاسم والوزن",
        );
        assert!(res.is_ok());
        if let Ok(spec) = res {
            assert_eq!(spec.project.archetype, Archetype::SimulationCore);
            assert_eq!(spec.project.language, Lang::Ar);
            assert!(spec.ui_layout_spec.is_some());
        }
    }
}
