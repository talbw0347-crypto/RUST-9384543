import {
  ColorPalette,
  EntitySpec,
  FieldSpec,
  LayoutRegion,
  UiLayoutSpec,
  containsArabicText,
  parseFieldType,
  toRustType,
} from './types';
import { isValidPascalIdent, isValidSnakeIdent } from './rules';

function stripRustComments(source: string): string {
  let out = '';
  let i = 0;
  let inStr = false;
  let escaped = false;

  while (i < source.length) {
    const c = source[i];
    if (inStr) {
      out += c;
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        inStr = false;
      }
      i += 1;
      continue;
    }

    if (c === '"') {
      inStr = true;
      out += c;
      i += 1;
      continue;
    }

    if (c === '/' && source[i + 1] === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    if (c === '/' && source[i + 1] === '*') {
      i += 2;
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        i += 1;
      }
      i = Math.min(i + 2, source.length);
      out += ' ';
      continue;
    }

    out += c;
    i += 1;
  }

  return out;
}

function findMatchingBrace(s: string, openBodyStart: number): number | null {
  let depth = 1;
  let inStr = false;
  let escaped = false;

  for (let i = openBodyStart; i < s.length; i += 1) {
    const ch = s[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return null;
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let angleDepth = 0;
  let parenDepth = 0;
  let inStr = false;
  let escaped = false;
  let start = 0;

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '<') angleDepth += 1;
    else if (ch === '>') angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === '(') parenDepth += 1;
    else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === ',' && angleDepth === 0 && parenDepth === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  if (start < body.length) {
    parts.push(body.slice(start));
  }
  return parts;
}

function stripAttributes(raw: string): string {
  return raw
    .split('\n')
    .filter((line) => !line.trim().startsWith('#['))
    .join('\n');
}

function stripVisibilityPrefix(raw: string): string {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('pub')) {
    const afterPub = trimmed.slice(3);
    const rest = afterPub.trimStart();
    if (rest.startsWith('(')) {
      const close = rest.indexOf(')');
      if (close >= 0) {
        return rest.slice(close + 1).trimStart();
      }
    }
    if (/^\s/.test(afterPub)) {
      return rest;
    }
  }
  return trimmed;
}

export function extractEntitiesFromRust(source: string, maxItems: number): EntitySpec[] {
  const cleaned = stripRustComments(source);
  const entities: EntitySpec[] = [];
  let i = 0;

  while (i < cleaned.length) {
    const slice = cleaned.slice(i);
    const prevChar = i > 0 ? cleaned[i - 1] : ' ';
    const prevIsIdent = /[a-zA-Z0-9_]/.test(prevChar);
    let isStruct: boolean | null = null;
    let nameStartOffset = 0;

    if (!prevIsIdent && slice.startsWith('struct') && /^\s/.test(slice.slice(6))) {
      isStruct = true;
      nameStartOffset = 6 + (slice.slice(6).length - slice.slice(6).trimStart().length);
    } else if (!prevIsIdent && slice.startsWith('enum') && /^\s/.test(slice.slice(4))) {
      isStruct = false;
      nameStartOffset = 4 + (slice.slice(4).length - slice.slice(4).trimStart().length);
    }

    if (isStruct !== null) {
      const absNameStart = i + nameStartOffset;
      const rest = cleaned.slice(absNameStart);
      const braceRel = rest.indexOf('{');
      if (braceRel >= 0) {
        const header = rest.slice(0, braceRel).trim();
        const entityName = (header.split(/[\s<]/)[0] ?? '').trim();
        const bodyStart = absNameStart + braceRel + 1;
        const bodyEnd = findMatchingBrace(cleaned, bodyStart);
        if (bodyEnd !== null) {
          const body = cleaned.slice(bodyStart, bodyEnd);
          if (isValidPascalIdent(entityName)) {
            if (isStruct) {
              const fields: FieldSpec[] = [];
              for (const rawItem of splitTopLevelCommas(body)) {
                if (fields.length >= maxItems) {
                  throw new Error(`struct '${entityName}' exceeds max_depth_or_items fields`);
                }
                const trimmed = stripAttributes(rawItem).trim();
                if (!trimmed) continue;
                const noVis = stripVisibilityPrefix(trimmed);
                const colonIdx = noVis.indexOf(':');
                if (colonIdx < 0) continue;
                const fname = noVis.slice(0, colonIdx).trim();
                if (!isValidSnakeIdent(fname)) continue;
                const rawFtype = noVis.slice(colonIdx + 1).replace(/\s+/g, '');
                let normalizedType = 'String';
                let required = true;
                try {
                  const parsed = parseFieldType(rawFtype);
                  normalizedType = toRustType(parsed);
                  required = parsed.kind !== 'Option';
                } catch {
                  normalizedType = 'String';
                  required = true;
                }
                fields.push({
                  name: fname,
                  field_type: normalizedType,
                  required,
                  constraints: {
                    min_len: null,
                    max_len: null,
                    non_empty: false,
                    range_min: null,
                    range_max: null,
                  },
                });
              }
              entities.push({
                name: entityName,
                kind: 'struct',
                description: `Extracted deterministically from Rust struct ${entityName}`,
                fields,
                variants: [],
              });
            } else {
              const variants: string[] = [];
              for (const rawItem of splitTopLevelCommas(body)) {
                if (variants.length >= maxItems) {
                  throw new Error(`enum '${entityName}' exceeds max_depth_or_items variants`);
                }
                const cleanedItem = stripAttributes(rawItem).trim();
                const candidate = (cleanedItem.split(/[\s({=]/)[0] ?? '').trim();
                if (isValidPascalIdent(candidate) && !variants.includes(candidate)) {
                  variants.push(candidate);
                }
              }
              entities.push({
                name: entityName,
                kind: 'enum',
                description: `Extracted deterministically from Rust enum ${entityName}`,
                fields: [],
                variants,
              });
            }
            if (entities.length > maxItems) {
              throw new Error('extracted Rust entities exceed max_depth_or_items');
            }
          }
          i = bodyEnd + 1;
          continue;
        }
      }
    }
    i += 1;
  }

  return entities;
}

interface JsonSeedItem {
  entity?: unknown;
  fields?: Record<string, unknown>;
}

export function extractEntitiesFromSchema(source: string, maxItems: number): EntitySpec[] {
  const trimmed = source.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    const parsed: unknown = JSON.parse(trimmed);
    const items: JsonSeedItem[] = Array.isArray(parsed) ? parsed : [parsed as JsonSeedItem];
    if (items.length > maxItems) {
      throw new Error('JSON schema seed exceeds max_depth_or_items');
    }
    const entities: EntitySpec[] = [];
    for (const item of items) {
      if (typeof item.entity !== 'string' || !isValidPascalIdent(item.entity)) {
        throw new Error(`invalid PascalCase entity name '${String(item.entity)}' in JSON schema`);
      }
      const fields: FieldSpec[] = [];
      const rawFields = item.fields ?? {};
      for (const [fname, ftypeRaw] of Object.entries(rawFields)) {
        if (!isValidSnakeIdent(fname)) {
          throw new Error(`invalid snake_case field name '${fname}' in JSON schema`);
        }
        const parsedType = parseFieldType(String(ftypeRaw));
        fields.push({
          name: fname,
          field_type: toRustType(parsedType),
          required: parsedType.kind !== 'Option',
          constraints: {
            min_len: null,
            max_len: null,
            non_empty: false,
            range_min: null,
            range_max: null,
          },
        });
      }
      entities.push({
        name: item.entity,
        kind: 'struct',
        description: 'Extracted deterministically from JSON schema',
        fields,
        variants: [],
      });
    }
    return entities;
  }

  // Key-value format:
  // [EntityName]
  // field_name: String
  const entities: EntitySpec[] = [];
  let current: EntitySpec | null = null;
  const lines = trimmed.split('\n');

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) return;

    if (line.startsWith('[') && line.endsWith(']')) {
      if (current) {
        entities.push(current);
        if (entities.length >= maxItems) {
          throw new Error('schema entities exceed max_depth_or_items');
        }
      }
      const name = line.slice(1, -1).trim();
      if (!isValidPascalIdent(name)) {
        throw new Error(`line ${idx + 1}: invalid PascalCase entity header '[${name}]'`);
      }
      current = {
        name,
        kind: 'struct',
        description: 'Extracted deterministically from key-value schema',
        fields: [],
        variants: [],
      };
      return;
    }

    const colonIdx = line.indexOf(':');
    if (colonIdx < 0) {
      throw new Error(`line ${idx + 1}: expected 'field: Type' or '[EntityName]'`);
    }
    if (!current) {
      throw new Error(`line ${idx + 1}: field declared before any [EntityName] header`);
    }
    const fname = line.slice(0, colonIdx).trim();
    const ftypeRaw = line.slice(colonIdx + 1).trim();
    if (!isValidSnakeIdent(fname)) {
      throw new Error(`line ${idx + 1}: invalid snake_case field '${fname}'`);
    }
    const parsedType = parseFieldType(ftypeRaw);
    current.fields.push({
      name: fname,
      field_type: toRustType(parsedType),
      required: parsedType.kind !== 'Option',
      constraints: {
        min_len: null,
        max_len: null,
        non_empty: false,
        range_min: null,
        range_max: null,
      },
    });
  });

  if (current) entities.push(current);
  return entities;
}

type RgbTriplet = [number, number, number];

function formatHex([r, g, b]: RgbTriplet): string {
  const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function derivePaletteFromSamples(samples: RgbTriplet[]): ColorPalette {
  if (samples.length === 0) {
    return {
      primary: '#2563EB',
      secondary: '#0D9488',
      background: '#0F172A',
      surface: '#1E293B',
      text: '#F8FAFC',
      border: '#334155',
    };
  }

  let darkest = samples[0];
  let brightest = samples[0];
  let mostVivid = samples[0];
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (const [r, g, b] of samples) {
    const lum = r * 299 + g * 587 + b * 114;
    const darkLum = darkest[0] * 299 + darkest[1] * 587 + darkest[2] * 114;
    const brightLum = brightest[0] * 299 + brightest[1] * 587 + brightest[2] * 114;
    if (lum < darkLum) darkest = [r, g, b];
    if (lum > brightLum) brightest = [r, g, b];

    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    const vividSat =
      Math.max(mostVivid[0], mostVivid[1], mostVivid[2]) -
      Math.min(mostVivid[0], mostVivid[1], mostVivid[2]);
    if (sat > vividSat) mostVivid = [r, g, b];

    sumR += r;
    sumG += g;
    sumB += b;
  }

  const avg: RgbTriplet = [
    Math.floor(sumR / samples.length),
    Math.floor(sumG / samples.length),
    Math.floor(sumB / samples.length),
  ];
  const secondary: RgbTriplet = [mostVivid[2], mostVivid[0], mostVivid[1]];

  return {
    primary: formatHex(mostVivid),
    secondary: formatHex(secondary),
    background: formatHex(darkest),
    surface: formatHex(avg),
    text: formatHex(brightest),
    border: formatHex(secondary),
  };
}

function parsePpmP6(bytes: Uint8Array, maxItems: number): [number, number, RgbTriplet[]] {
  let idx = 0;
  const tokens: string[] = [];

  while (tokens.length < 4 && idx < bytes.length) {
    while (idx < bytes.length && /\s/.test(String.fromCharCode(bytes[idx]))) idx += 1;
    if (idx < bytes.length && bytes[idx] === 0x23) {
      while (idx < bytes.length && bytes[idx] !== 0x0a) idx += 1;
      continue;
    }
    const start = idx;
    while (
      idx < bytes.length &&
      !/\s/.test(String.fromCharCode(bytes[idx])) &&
      bytes[idx] !== 0x23
    ) {
      idx += 1;
    }
    if (start < idx) {
      tokens.push(new TextDecoder().decode(bytes.slice(start, idx)));
    }
  }

  if (tokens.length < 4 || tokens[0] !== 'P6') {
    throw new Error('malformed PPM P6 header');
  }
  const width = Number.parseInt(tokens[1], 10);
  const height = Number.parseInt(tokens[2], 10);
  const maxval = Number.parseInt(tokens[3], 10);
  if (!width || !height || !maxval || maxval > 255) {
    throw new Error('unsupported PPM dimensions or maxval');
  }

  if (idx < bytes.length && /\s/.test(String.fromCharCode(bytes[idx]))) idx += 1;

  const pixelBytes = bytes.slice(idx);
  const totalTriplets = Math.floor(pixelBytes.length / 3);
  const sampleCap = Math.min(maxItems, 4096);
  const step = Math.max(1, Math.floor(totalTriplets / Math.max(1, sampleCap)));
  const samples: RgbTriplet[] = [];
  for (let t = 0; t < totalTriplets && samples.length < sampleCap; t += step) {
    const off = t * 3;
    samples.push([pixelBytes[off], pixelBytes[off + 1], pixelBytes[off + 2]]);
  }
  return [width, height, samples];
}

function parseBmp24(bytes: Uint8Array, maxItems: number): [number, number, RgbTriplet[]] {
  if (bytes.length < 54) throw new Error('truncated BMP header');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dataOffset = view.getUint32(10, true);
  const width = view.getInt32(18, true);
  const height = Math.abs(view.getInt32(22, true));
  const bpp = view.getUint16(28, true);
  if (width <= 0 || height <= 0) throw new Error('invalid BMP dimensions');

  const samples: RgbTriplet[] = [];
  if (bpp === 24 && dataOffset < bytes.length) {
    const pixelBytes = bytes.slice(dataOffset);
    const totalTriplets = Math.floor(pixelBytes.length / 3);
    const sampleCap = Math.min(maxItems, 4096);
    const step = Math.max(1, Math.floor(totalTriplets / Math.max(1, sampleCap)));
    for (let t = 0; t < totalTriplets && samples.length < sampleCap; t += step) {
      const off = t * 3;
      samples.push([pixelBytes[off + 2], pixelBytes[off + 1], pixelBytes[off]]);
    }
  }
  return [width, height, samples];
}

function parsePngHeader(bytes: Uint8Array): [number, number, RgbTriplet[]] {
  if (bytes.length < 24) throw new Error('truncated PNG header');
  const ihdr = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (ihdr !== 'IHDR') throw new Error('invalid PNG IHDR chunk');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  if (width === 0 || height === 0) throw new Error('invalid PNG dimensions');
  return [width, height, []];
}

export function extractLayoutFromImageBytes(
  bytes: Uint8Array,
  title: string,
  maxItems: number,
): UiLayoutSpec {
  let rawW = 0;
  let rawH = 0;
  let samples: RgbTriplet[] = [];

  const isPpm = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x36;
  const isBmp = bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d;
  const isPng =
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;

  if (isPpm) {
    [rawW, rawH, samples] = parsePpmP6(bytes, maxItems);
  } else if (isBmp) {
    [rawW, rawH, samples] = parseBmp24(bytes, maxItems);
  } else if (isPng) {
    [rawW, rawH, samples] = parsePngHeader(bytes);
  } else {
    throw new Error(
      'unsupported image format (supported deterministic formats: PPM P6, BMP, PNG header)',
    );
  }

  const canvasWidth = Math.min(3840, Math.max(320, rawW));
  const canvasHeight = Math.min(2160, Math.max(240, rawH));
  const palette = derivePaletteFromSamples(samples);

  const headerH = Math.max(40, Math.floor(canvasHeight / 12));
  const footerH = Math.max(36, Math.floor(canvasHeight / 14));
  const bodyH = Math.max(0, canvasHeight - (headerH + footerH));
  const sidebarW = Math.min(Math.floor(canvasWidth / 2), Math.max(120, Math.floor(canvasWidth / 5)));
  const mainW = Math.max(0, canvasWidth - sidebarW);

  const regions: LayoutRegion[] = [
    { id: 'header_bar', role: 'header', x: 0, y: 0, width: canvasWidth, height: headerH },
    { id: 'side_panel', role: 'sidebar', x: 0, y: headerH, width: sidebarW, height: bodyH },
    { id: 'main_content', role: 'main', x: sidebarW, y: headerH, width: mainW, height: bodyH },
    {
      id: 'footer_bar',
      role: 'footer',
      x: 0,
      y: headerH + bodyH,
      width: canvasWidth,
      height: footerH,
    },
  ];

  const finalTitle = title || 'Derived Studio Layout';
  return {
    enabled: true,
    title: finalTitle,
    theme_mode: 'dark',
    direction: containsArabicText(finalTitle) ? 'rtl' : 'auto',
    layout_preset: 'sidebar_dashboard',
    font_scale: 'medium',
    density: 'comfortable',
    motion_style: 'calm',
    confirm_destructive: true,
    color_theme: 'ocean_slate',
    palette,
    canvas_width: canvasWidth,
    canvas_height: canvasHeight,
    regions,
  };
}
