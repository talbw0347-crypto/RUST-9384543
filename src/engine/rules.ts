// Unified deterministic rules, Arabic normalization, and identifier sanitization.
// Shared Single Source of Truth mirrored by `deterministic-rust-studio/src/rules.rs`.

export const MAX_TYPE_NESTING_DEPTH = 8;
export const MAX_INPUT_BYTES_CAP = 104_857_600;
export const MAX_ITEMS_CAP = 1_000_000;

export const RUST_KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'become', 'box', 'break', 'const', 'continue', 'crate',
  'do', 'dyn', 'else', 'enum', 'extern', 'false', 'final', 'fn', 'for', 'if', 'impl', 'in',
  'let', 'loop', 'macro', 'match', 'mod', 'move', 'mut', 'override', 'priv', 'pub', 'ref',
  'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true', 'try', 'type',
  'typeof', 'unsafe', 'unsized', 'use', 'virtual', 'where', 'while', 'yield',
]);

export const NETWORK_CRATES = new Set([
  'reqwest',
  'hyper',
  'ureq',
  'isahc',
  'surf',
  'curl',
  'lettre',
  'tonic',
  'tungstenite',
  'tokio_tungstenite',
]);

export const SECRET_MARKERS = [
  'sk_live_',
  'sk_test_',
  'ghp_',
  'akia',
  '-----begin private key-----',
  '-----begin rsa private key-----',
  'api_key=',
  'secret_key=',
  'password=',
];

export function isRustKeyword(ident: string): boolean {
  return RUST_KEYWORDS.has(ident);
}

export function isValidSnakeIdent(ident: string): boolean {
  if (!ident || isRustKeyword(ident)) return false;
  if (ident.startsWith('_') || ident.endsWith('_') || ident.includes('__')) return false;
  return /^[a-z][a-z0-9_]*$/.test(ident);
}

export function isValidPascalIdent(ident: string): boolean {
  if (!ident || isRustKeyword(ident)) return false;
  return /^[A-Z][a-zA-Z0-9]*$/.test(ident);
}

export function isValidHexColor(raw: string): boolean {
  return /^#[0-9a-fA-F]{6}$/.test(raw);
}

export function normalizeHexColor(raw: string): string | null {
  const trimmed = raw.trim();
  const hexBody = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed;
  if (/^[0-9a-fA-F]{6}$/.test(hexBody)) {
    return `#${hexBody.toUpperCase()}`;
  }
  if (/^[0-9a-fA-F]{3}$/.test(hexBody)) {
    const up = hexBody.toUpperCase();
    return `#${up[0]}${up[0]}${up[1]}${up[1]}${up[2]}${up[2]}`;
  }
  return null;
}

export function normalizeCrateName(name: string): string {
  return name.trim().toLowerCase().replace(/-/g, '_');
}

export function isDiacriticOrTatweel(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (code >= 0x064b && code <= 0x065f) || code === 0x0670 || code === 0x0640;
}

export function normalizeArabicSurface(raw: string): string {
  let out = '';
  for (const ch of raw) {
    if (isDiacriticOrTatweel(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === 'أ' || ch === 'إ' || ch === 'آ' || ch === '\u0671') {
      out += 'ا';
    } else if (cp >= 0x0660 && cp <= 0x0669) {
      out += String.fromCodePoint('0'.codePointAt(0)! + (cp - 0x0660));
    } else if (cp >= 0x06f0 && cp <= 0x06f9) {
      out += String.fromCodePoint('0'.codePointAt(0)! + (cp - 0x06f0));
    } else {
      out += ch;
    }
  }
  return out;
}

export function normalizeAsciiDigits(raw: string): string {
  let out = '';
  for (const ch of raw) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x0660 && cp <= 0x0669) {
      out += String.fromCodePoint('0'.codePointAt(0)! + (cp - 0x0660));
    } else if (cp >= 0x06f0 && cp <= 0x06f9) {
      out += String.fromCodePoint('0'.codePointAt(0)! + (cp - 0x06f0));
    } else if (ch === '٫') {
      out += '.';
    } else if (ch === '٬') {
      continue;
    } else {
      out += ch;
    }
  }
  return out;
}

export function semanticKey(word: string): string {
  const surface = normalizeArabicSurface(word);
  let out = '';
  for (const ch of surface) {
    let mapped = ch;
    if (ch === 'ة') mapped = 'ه';
    else if (ch === 'ى') mapped = 'ي';
    out += mapped.toLowerCase();
  }
  return out;
}

const ARABIC_TRANSLIT_MAP: Record<string, string> = {
  ا: 'a',
  أ: 'a',
  إ: 'a',
  آ: 'a',
  '\u0671': 'a',
  ى: 'a',
  ب: 'b',
  ت: 't',
  ط: 't',
  ث: 'th',
  ج: 'j',
  ح: 'h',
  ه: 'h',
  خ: 'kh',
  د: 'd',
  ض: 'd',
  ذ: 'dh',
  ر: 'r',
  ز: 'z',
  ظ: 'z',
  س: 's',
  ص: 's',
  ش: 'sh',
  ع: 'a',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  ة: 'a',
  و: 'w',
  ؤ: 'w',
  ي: 'y',
  ئ: 'y',
};

export function transliterateArabicCharsToAscii(raw: string): string {
  const normalized = normalizeArabicSurface(raw);
  let out = '';
  for (const ch of normalized) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_') {
      out += ch;
    } else if (ch >= 'A' && ch <= 'Z') {
      if (out && !out.endsWith('_')) out += '_';
      out += ch.toLowerCase();
    } else if (ARABIC_TRANSLIT_MAP[ch]) {
      out += ARABIC_TRANSLIT_MAP[ch];
    } else if (ch === '-' || ch === '.' || ch === '/' || ch === ':' || /\s/.test(ch)) {
      if (out && !out.endsWith('_')) out += '_';
    }
  }
  return out;
}

export function transliterateToSnakeWithPrefix(raw: string, digitPrefix: string): string {
  return sanitizeSnakeIdent(transliterateArabicCharsToAscii(raw), digitPrefix);
}

export function transliterateToSnake(raw: string): string {
  return transliterateToSnakeWithPrefix(raw, 'item');
}

export function sanitizeSnakeIdent(raw: string, digitPrefix = 'item'): string {
  const isAscii = /^[\x00-\x7F]*$/.test(raw);
  const ascii = isAscii ? raw : transliterateArabicCharsToAscii(raw);

  let collapsed = '';
  let prevUnderscore = true;
  for (const ch of ascii) {
    if (ch >= 'A' && ch <= 'Z') {
      if (collapsed && !prevUnderscore) collapsed += '_';
      collapsed += ch.toLowerCase();
      prevUnderscore = false;
    } else if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) {
      collapsed += ch;
      prevUnderscore = false;
    } else if ((ch === '_' || ch === '-' || ch === '.' || /\s/.test(ch)) && !prevUnderscore) {
      collapsed += '_';
      prevUnderscore = true;
    }
  }

  const trimmed = collapsed.replace(/^_+|_+$/g, '');
  const prefix = digitPrefix.trim() || 'item';

  let ident = !trimmed
    ? prefix
    : /^[0-9]/.test(trimmed)
      ? `${prefix}_${trimmed}`
      : trimmed;

  if (ident === 'type') ident = 'kind';
  else if (isRustKeyword(ident) || ident === 'Self') ident = `${ident}_val`;
  return ident;
}

export function sanitizePascalIdent(raw: string): string {
  const isAscii = /^[\x00-\x7F]*$/.test(raw);
  const source = isAscii ? raw : transliterateArabicCharsToAscii(raw);

  let out = '';
  let capNext = true;
  for (const ch of source) {
    if (ch === '_' || ch === '-' || ch === '.' || /\s/.test(ch)) {
      capNext = true;
      continue;
    }
    if (/[a-zA-Z0-9]/.test(ch)) {
      if (!out && /[0-9]/.test(ch)) {
        out += 'Item';
      }
      if (capNext) {
        out += ch.toUpperCase();
        capNext = false;
      } else {
        out += ch;
      }
    }
  }
  if (!out) out = 'RecordItem';
  if (!/^[A-Z]/.test(out)) out = `Item${out}`;
  if (isRustKeyword(out)) out = `${out}Item`;
  return out;
}

export function pascalToSnake(pascal: string): string {
  let out = '';
  for (let i = 0; i < pascal.length; i += 1) {
    const ch = pascal[i];
    if (ch >= 'A' && ch <= 'Z') {
      if (i > 0) out += '_';
      out += ch.toLowerCase();
    } else {
      out += ch;
    }
  }
  return sanitizeSnakeIdent(out, 'item');
}
