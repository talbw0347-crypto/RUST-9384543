import {
  BlueprintSpec,
  ParsedFieldType,
  ValidationIssue,
  ValidationReport,
  isNumericType,
  isStringLikeType,
  parseFieldType,
} from './types';

const RUST_KEYWORDS = new Set([
  'abstract', 'as', 'async', 'await', 'become', 'box', 'break', 'const', 'continue', 'crate',
  'do', 'dyn', 'else', 'enum', 'extern', 'false', 'final', 'fn', 'for', 'if', 'impl', 'in',
  'let', 'loop', 'macro', 'match', 'mod', 'move', 'mut', 'override', 'priv', 'pub', 'ref',
  'return', 'self', 'Self', 'static', 'struct', 'super', 'trait', 'true', 'try', 'type',
  'typeof', 'unsafe', 'unsized', 'use', 'virtual', 'where', 'while', 'yield',
]);

const NETWORK_CRATES = new Set([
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

const SECRET_MARKERS = [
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

function normalizeCrateName(name: string): string {
  return name.trim().toLowerCase().replace(/-/g, '_');
}

function pushErr(issues: ValidationIssue[], code: string, field: string, message: string): void {
  issues.push({ code, severity: 'error', field, message });
}

function pushWarn(issues: ValidationIssue[], code: string, field: string, message: string): void {
  issues.push({ code, severity: 'warning', field, message });
}

function checkSecretString(value: string, field: string, issues: ValidationIssue[]): void {
  const lower = value.toLowerCase();
  for (const marker of SECRET_MARKERS) {
    if (lower.includes(marker)) {
      pushErr(
        issues,
        'E007',
        field,
        `potential hardcoded secret marker '${marker}' rejected by forbid_hardcoded_secrets`,
      );
    }
  }
}

export function validateSeedPathSafety(rawRel: string): string | null {
  const trimmed = rawRel.trim();
  if (!trimmed) {
    return 'empty seed path';
  }
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^[a-zA-Z]:/.test(trimmed)
  ) {
    return `unsafe seed path '${rawRel}': absolute or drive-prefixed paths are forbidden`;
  }
  const segments = trimmed.split(/[\\/]/);
  for (const seg of segments) {
    if (seg === '..') {
      return `unsafe seed path '${rawRel}': parent directory traversal ('..') is forbidden`;
    }
  }
  return null;
}

export function validateBlueprint(spec: BlueprintSpec): ValidationReport {
  const issues: ValidationIssue[] = [];

  // Project checks
  if (!isValidSnakeIdent(spec.project.name) || spec.project.name.length > 64) {
    pushErr(
      issues,
      'E001',
      'project.name',
      `'${spec.project.name}' must be a non-keyword snake_case Rust crate identifier (1..=64 chars, [a-z0-9_])`,
    );
  }

  if (
    !spec.project.version.trim() ||
    !/^[a-zA-Z0-9.\-+]+$/.test(spec.project.version)
  ) {
    pushErr(
      issues,
      'E002',
      'project.version',
      'project version must be a non-empty ASCII semver string',
    );
  }

  if (spec.project.archetype === 'web_service' && spec.project.offline_only) {
    pushWarn(
      issues,
      'W001',
      'project.archetype',
      'web_service with offline_only=true will bind/dispatch purely locally without external network crates',
    );
  }

  // Red-line rules
  const rules = spec.red_line_rules;
  if (
    !Number.isFinite(rules.max_input_bytes) ||
    rules.max_input_bytes <= 0 ||
    rules.max_input_bytes > 104_857_600
  ) {
    pushErr(
      issues,
      'E003',
      'red_line_rules.max_input_bytes',
      'max_input_bytes must be between 1 and 104,857,600 (100 MiB)',
    );
  }

  if (
    !Number.isFinite(rules.max_depth_or_items) ||
    rules.max_depth_or_items <= 0 ||
    rules.max_depth_or_items > 1_000_000
  ) {
    pushErr(
      issues,
      'E004',
      'red_line_rules.max_depth_or_items',
      'max_depth_or_items must be between 1 and 1,000,000',
    );
  }

  const allowedNorm = new Set(rules.allowed_dependencies.map(normalizeCrateName).filter(Boolean));
  const forbiddenNorm = new Set(
    rules.forbidden_dependencies.map(normalizeCrateName).filter(Boolean),
  );

  for (const dep of allowedNorm) {
    if (forbiddenNorm.has(dep)) {
      pushErr(
        issues,
        'E005',
        'red_line_rules.allowed_dependencies',
        `dependency conflict: '${dep}' appears in both allowed_dependencies and forbidden_dependencies`,
      );
    }
    if (spec.project.offline_only && NETWORK_CRATES.has(dep)) {
      pushErr(
        issues,
        'E006',
        'red_line_rules.allowed_dependencies',
        `offline_only conflict: network crate '${dep}' cannot be allowed when project.offline_only=true`,
      );
    }
  }

  if (rules.forbid_hardcoded_secrets) {
    checkSecretString(spec.project.name, 'project.name', issues);
    spec.entities.forEach((ent, idx) => {
      checkSecretString(ent.description, `entities[${idx}].description`, issues);
      ent.fields.forEach((f, fidx) => {
        checkSecretString(f.name, `entities[${idx}].fields[${fidx}].name`, issues);
      });
    });
    spec.operations.forEach((op, idx) => {
      checkSecretString(op.description, `operations[${idx}].description`, issues);
      op.preconditions.forEach((p, pidx) => {
        checkSecretString(p, `operations[${idx}].preconditions[${pidx}]`, issues);
      });
      op.postconditions.forEach((p, pidx) => {
        checkSecretString(p, `operations[${idx}].postconditions[${pidx}]`, issues);
      });
    });
  }

  // Seed path safety checks
  const allSeeds = [
    ...spec.seed_sources.rust_files.map((p, i) => ({ field: `seed_sources.rust_files[${i}]`, p })),
    ...spec.seed_sources.schema_files.map((p, i) => ({
      field: `seed_sources.schema_files[${i}]`,
      p,
    })),
    ...spec.seed_sources.raw_image_files.map((p, i) => ({
      field: `seed_sources.raw_image_files[${i}]`,
      p,
    })),
  ];
  for (const item of allSeeds) {
    const err = validateSeedPathSafety(item.p);
    if (err) {
      pushErr(issues, 'E038', item.field, err);
    }
  }

  // Entities
  if (spec.entities.length > rules.max_depth_or_items) {
    pushErr(
      issues,
      'E008',
      'entities',
      `entity count (${spec.entities.length}) exceeds red_line_rules.max_depth_or_items (${rules.max_depth_or_items})`,
    );
  }

  const seenEntities = new Set<string>();
  spec.entities.forEach((entity, idx) => {
    const entPath = `entities[${idx}]`;
    if (!isValidPascalIdent(entity.name)) {
      pushErr(
        issues,
        'E009',
        `${entPath}.name`,
        `entity name '${entity.name}' must be a valid non-keyword PascalCase Rust identifier`,
      );
    }
    if (seenEntities.has(entity.name)) {
      pushErr(issues, 'E010', `${entPath}.name`, `duplicate entity name '${entity.name}'`);
    }
    seenEntities.add(entity.name);

    if (entity.kind === 'struct') {
      if (entity.fields.length > rules.max_depth_or_items) {
        pushErr(
          issues,
          'E011',
          `${entPath}.fields`,
          'field count exceeds red_line_rules.max_depth_or_items',
        );
      }
      const seenFields = new Set<string>();
      entity.fields.forEach((field, fidx) => {
        const fPath = `${entPath}.fields[${fidx}]`;
        if (!isValidSnakeIdent(field.name)) {
          pushErr(
            issues,
            'E012',
            `${fPath}.name`,
            `field name '${field.name}' must be a valid non-keyword snake_case Rust identifier`,
          );
        }
        if (seenFields.has(field.name)) {
          pushErr(
            issues,
            'E013',
            `${fPath}.name`,
            `duplicate field name '${field.name}' in entity '${entity.name}'`,
          );
        }
        seenFields.add(field.name);

        let parsedType: ParsedFieldType | null = null;
        try {
          parsedType = parseFieldType(field.field_type);
        } catch (err) {
          pushErr(
            issues,
            'E039',
            `${fPath}.field_type`,
            err instanceof Error ? err.message : 'invalid field type',
          );
        }

        const c = field.constraints;
        if (c.min_len !== null && c.max_len !== null && c.min_len > c.max_len) {
          pushErr(
            issues,
            'E014',
            `${fPath}.constraints`,
            `invalid length bounds: min_len (${c.min_len}) > max_len (${c.max_len})`,
          );
        }
        if (c.range_min !== null && !Number.isFinite(c.range_min)) {
          pushErr(
            issues,
            'E015',
            `${fPath}.constraints.range_min`,
            'range_min must be a finite number',
          );
        }
        if (c.range_max !== null && !Number.isFinite(c.range_max)) {
          pushErr(
            issues,
            'E015',
            `${fPath}.constraints.range_max`,
            'range_max must be a finite number',
          );
        }
        if (
          c.range_min !== null &&
          c.range_max !== null &&
          c.range_min > c.range_max
        ) {
          pushErr(
            issues,
            'E016',
            `${fPath}.constraints`,
            `invalid numeric bounds: range_min (${c.range_min}) > range_max (${c.range_max})`,
          );
        }

        if (parsedType) {
          if ((c.range_min !== null || c.range_max !== null) && !isNumericType(parsedType)) {
            pushErr(
              issues,
              'E017',
              `${fPath}.constraints`,
              `numeric range constraint applied to non-numeric field '${field.name}' (${field.field_type})`,
            );
          }
          if (
            (c.min_len !== null || c.max_len !== null || c.non_empty) &&
            !isStringLikeType(parsedType) &&
            parsedType.kind !== 'Vec'
          ) {
            pushErr(
              issues,
              'E018',
              `${fPath}.constraints`,
              `length/non_empty constraint applied to unsupported field '${field.name}' (${field.field_type})`,
            );
          }
        }
      });
    } else {
      if (entity.variants.length === 0) {
        pushErr(
          issues,
          'E019',
          `${entPath}.variants`,
          `enum entity '${entity.name}' must declare at least one variant`,
        );
      }
      const seenVariants = new Set<string>();
      entity.variants.forEach((variant, vidx) => {
        if (!isValidPascalIdent(variant)) {
          pushErr(
            issues,
            'E020',
            `${entPath}.variants[${vidx}]`,
            `enum variant '${variant}' must be a valid non-keyword PascalCase identifier`,
          );
        }
        if (seenVariants.has(variant)) {
          pushErr(
            issues,
            'E021',
            `${entPath}.variants[${vidx}]`,
            `duplicate enum variant '${variant}' in '${entity.name}'`,
          );
        }
        seenVariants.add(variant);
      });
    }
  });

  // Operations
  if (spec.operations.length > rules.max_depth_or_items) {
    pushErr(
      issues,
      'E022',
      'operations',
      'operation count exceeds red_line_rules.max_depth_or_items',
    );
  }

  const seenOps = new Set<string>();
  spec.operations.forEach((op, idx) => {
    const opPath = `operations[${idx}]`;
    if (!isValidSnakeIdent(op.name)) {
      pushErr(
        issues,
        'E023',
        `${opPath}.name`,
        `operation name '${op.name}' must be a valid non-keyword snake_case identifier`,
      );
    }
    if (seenOps.has(op.name)) {
      pushErr(issues, 'E024', `${opPath}.name`, `duplicate operation name '${op.name}'`);
    }
    seenOps.add(op.name);

    if (!isValidPascalIdent(op.error_variant)) {
      pushErr(
        issues,
        'E025',
        `${opPath}.error_variant`,
        `error_variant '${op.error_variant}' must be a valid non-keyword PascalCase identifier`,
      );
    }

    if (!op.output_type.trim()) {
      pushErr(issues, 'E026', `${opPath}.output_type`, 'output_type must not be empty');
    }

    if (op.input_entity && !seenEntities.has(op.input_entity)) {
      pushErr(
        issues,
        'E027',
        `${opPath}.input_entity`,
        `referenced input_entity '${op.input_entity}' does not exist in entities`,
      );
    }

    const seenParams = new Set<string>();
    op.params.forEach((param, pidx) => {
      if (!isValidSnakeIdent(param.name)) {
        pushErr(
          issues,
          'E028',
          `${opPath}.params[${pidx}].name`,
          `param name '${param.name}' must be a valid non-keyword snake_case identifier`,
        );
      }
      if (seenParams.has(param.name)) {
        pushErr(
          issues,
          'E029',
          `${opPath}.params[${pidx}].name`,
          `duplicate param '${param.name}' in operation '${op.name}'`,
        );
      }
      seenParams.add(param.name);

      try {
        parseFieldType(param.param_type);
      } catch (err) {
        pushErr(
          issues,
          'E040',
          `${opPath}.params[${pidx}].param_type`,
          err instanceof Error ? err.message : 'invalid parameter type',
        );
      }
    });
  });

  // UI layout
  if (spec.ui_layout_spec) {
    const ui = spec.ui_layout_spec;
    if (!ui.title.trim()) {
      pushErr(issues, 'E030', 'ui_layout_spec.title', 'UI title must not be empty');
    }
    if (ui.canvas_width <= 0 || ui.canvas_height <= 0) {
      pushErr(
        issues,
        'E031',
        'ui_layout_spec.canvas',
        'canvas_width and canvas_height must be > 0',
      );
    }
    const paletteTokens: Array<[string, string]> = [
      ['primary', ui.palette.primary],
      ['secondary', ui.palette.secondary],
      ['background', ui.palette.background],
      ['surface', ui.palette.surface],
      ['text', ui.palette.text],
    ];
    for (const [tokenName, hex] of paletteTokens) {
      if (!isValidHexColor(hex)) {
        pushErr(
          issues,
          'E032',
          `ui_layout_spec.palette.${tokenName}`,
          `color '${hex}' must be a valid #RRGGBB hex string`,
        );
      }
    }

    const seenRegions = new Set<string>();
    ui.regions.forEach((region, idx) => {
      const rPath = `ui_layout_spec.regions[${idx}]`;
      if (!region.id.trim() || !/^[a-zA-Z0-9_-]+$/.test(region.id)) {
        pushErr(
          issues,
          'E033',
          `${rPath}.id`,
          `region id '${region.id}' must be non-empty ASCII [a-zA-Z0-9_-]`,
        );
      }
      if (seenRegions.has(region.id)) {
        pushErr(issues, 'E034', `${rPath}.id`, `duplicate UI region id '${region.id}'`);
      }
      seenRegions.add(region.id);
      if (region.width <= 0 || region.height <= 0) {
        pushErr(issues, 'E035', rPath, `region '${region.id}' width and height must be > 0`);
      }
      if (
        region.x + region.width > ui.canvas_width ||
        region.y + region.height > ui.canvas_height
      ) {
        pushErr(
          issues,
          'E036',
          rPath,
          `region '${region.id}' (${region.width}x${region.height} at ${region.x},${region.y}) exceeds canvas bounds ${ui.canvas_width}x${ui.canvas_height}`,
        );
      }
    });
  }

  // File protection prefixes
  const fp = spec.file_protection;
  if (
    !fp.generated_start_prefix.trim() ||
    !fp.generated_end_prefix.trim() ||
    !fp.user_start_prefix.trim() ||
    !fp.user_end_prefix.trim()
  ) {
    pushErr(
      issues,
      'E037',
      'file_protection',
      'file protection marker prefixes must not be empty',
    );
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  return { valid: !hasErrors, issues };
}
