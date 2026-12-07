import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  COLOR_THEME_PRESETS,
  pickColorThemeForSeed,
  pickLayoutPresetForSeed,
} from './rules.ts';
import {
  createSystemTemplateBlueprint,
  createTemplateBlueprint,
} from './types.ts';
import { validateBlueprint } from './validator.ts';
import { normalizeAndRepairBlueprint } from './normalizer.ts';
import { generateProject } from './generator.ts';
import { parsePromptToBlueprint } from './promptParser.ts';
import {
  applyAssistantAction,
  getCompanionSuggestions,
  processAssistantQuery,
  registerLocalTranslator,
} from './assistantEngine.ts';
import { fetchBlueprintOrTemplateWithFallback } from './webFetcher.ts';
import {
  RECORD_NATURE_OPTIONS,
  buildBlueprintFromIntakeReport,
  buildDefaultIntakeReport,
} from './projectIntake.ts';
import { RUST_STUDIO_SOURCE_FILES } from '../data/rustStudioSource.ts';

test('validator enforces E007, E044-E053 and behavior_profile inference', () => {
  const broken = createTemplateBlueprint('ar');
  broken.project.initial_seed_count = 99;
  broken.project.behavior_profile = 'invalid_mode' as unknown as 'balanced';
  broken.red_line_rules.allowed_dependencies = ['reqwest'];
  broken.red_line_rules.forbidden_dependencies = ['reqwest'];
  broken.entities[0].description = 'key sk_live_123456';
  if (broken.ui_layout_spec) {
    broken.ui_layout_spec.color_theme = 'invalid_theme';
    broken.ui_layout_spec.layout_preset = 'nonexistent_layout';
    broken.ui_layout_spec.font_scale = 'huge';
  }
  broken.relations = [
    {
      name: 'self_loop',
      source_entity: 'WarehouseItem',
      source_field: 'sku',
      target_entity: 'WarehouseItem',
      target_field: 'sku',
      on_delete: 'cascade',
      effect: 'reference_only',
      source_delta_field: null,
      target_value_field: null,
    },
  ];

  const report = validateBlueprint(broken, 'ar');
  assert.equal(report.valid, false);
  const codes = new Set(report.issues.map((i) => i.code));
  for (const expected of ['E005', 'E006', 'E007', 'E043', 'E048', 'E050', 'E051', 'E052', 'E053']) {
    assert.ok(codes.has(expected), `Expected validation code ${expected}`);
  }

  // Relation inference respects behavior_profile: fast_ops -> cascade (cycle-safe), strict_audit -> restrict
  const fastSpec = createTemplateBlueprint('en');
  fastSpec.project.behavior_profile = 'fast_ops';
  fastSpec.entities = [
    {
      name: 'Customer',
      kind: 'struct',
      description: 'Customer record',
      fields: [
        {
          name: 'name',
          field_type: 'String',
          required: true,
          constraints: { min_len: 1, max_len: 64, non_empty: true, range_min: null, range_max: null },
        },
      ],
      variants: [],
    },
    {
      name: 'Invoice',
      kind: 'struct',
      description: 'Customer invoice',
      fields: [
        {
          name: 'customer',
          field_type: 'String',
          required: true,
          constraints: { min_len: 1, max_len: 64, non_empty: true, range_min: null, range_max: null },
        },
      ],
      variants: [],
    },
  ];
  const normFast = normalizeAndRepairBlueprint(fastSpec, 'en');
  assert.equal(normFast.spec.relations?.[0]?.on_delete, 'cascade');

  fastSpec.project.behavior_profile = 'strict_audit';
  const normStrict = normalizeAndRepairBlueprint(fastSpec, 'en');
  assert.equal(normStrict.spec.relations?.[0]?.on_delete, 'restrict');
});

test('controlled diversification outputs cohesive themes, compact_topbar, config.rs profile, and ASCII 0-9 digits', () => {
  assert.ok(COLOR_THEME_PRESETS.length >= 6);
  const themeA = pickColorThemeForSeed('clinic_seed', 'custom');
  const themeA2 = pickColorThemeForSeed('clinic_seed', 'custom');
  assert.equal(themeA.id, themeA2.id);

  const layout = pickLayoutPresetForSeed('clinic_seed', 'cli_tool');
  assert.ok(
    ['sidebar_dashboard', 'form_table', 'split_workspace', 'card_grid', 'compact_topbar'].includes(
      layout,
    ),
  );

  const parsed = parsePromptToBlueprint('نظام إدارة متجر فيه منتج وطلب مع تخطيط compact_topbar وثيم زمردي');
  assert.equal(parsed.spec.project.language, 'ar');

  const spec = createSystemTemplateBlueprint('store_pos', 'ar');
  spec.project.behavior_profile = 'strict_audit';
  if (spec.ui_layout_spec) {
    spec.ui_layout_spec.layout_preset = 'compact_topbar';
    spec.ui_layout_spec.font_scale = 'large';
    spec.ui_layout_spec.density = 'compact';
  }

  const gen = generateProject(spec, new Map(), 'ar');
  assert.equal(gen.report.valid, true);

  const configRs = gen.files.find((f) => f.path === 'src/config.rs')?.content ?? '';
  assert.ok(configRs.includes('BEHAVIOR_PROFILE: &str = "strict_audit"'));
  assert.ok(configRs.includes('pub fn behavior_profile(&self)'));

  const indexHtml = gen.files.find((f) => f.path === 'ui/index.html')?.content ?? '';
  const layoutCss = gen.files.find((f) => f.path === 'ui/layout.css')?.content ?? '';
  const appJs = gen.files.find((f) => f.path === 'ui/app.js')?.content ?? '';

  assert.ok(indexHtml.includes('data-preset="compact_topbar"'));
  assert.ok(indexHtml.includes('data-behavior-profile="strict_audit"'));
  assert.ok(layoutCss.includes('.preset-compact_topbar'));
  assert.ok(layoutCss.includes('[data-theme-switched="true"][data-theme="light"]'));
  assert.ok(appJs.includes("toLocaleString('en-US'"));
  assert.ok(!appJs.includes('ar-EG'));

  for (const f of gen.files) {
    assert.equal(/[٠-٩۰-۹]/.test(f.content), false, `Found non-ASCII digits in ${f.path}`);
  }
});

test('generator is deterministic and preserves USER-CODE and USER-UI blocks', () => {
  const spec = createSystemTemplateBlueprint('finance_ledger', 'ar');
  const first = generateProject(spec, new Map(), 'ar');
  const second = generateProject(spec, new Map(), 'ar');
  assert.equal(first.files.length, second.files.length);
  for (let i = 0; i < first.files.length; i += 1) {
    assert.equal(first.files[i].path, second.files[i].path);
    assert.equal(first.files[i].content, second.files[i].content);
  }

  const existing = new Map<string, string>();
  for (const f of first.files) {
    let content = f.content;
    if (f.path === 'src/config.rs') {
      assert.ok(content.includes('// [USER-CODE-START: custom_config]'));
      content = content.replace(
        '// [USER-CODE-END: custom_config]',
        'const CUSTOM_PIN: u64 = 526;\n// [USER-CODE-END: custom_config]',
      );
    }
    if (f.path === 'ui/app.js') {
      assert.ok(content.includes('// [USER-UI-START: custom_ui_logic]'));
      content = content.replace(
        '// [USER-UI-END: custom_ui_logic]',
        'window.__CUSTOM_UI_TAG = 526;\n  // [USER-UI-END: custom_ui_logic]',
      );
    }
    existing.set(f.path, content);
  }

  const regen = generateProject(spec, existing, 'ar');
  const configAfter = regen.files.find((f) => f.path === 'src/config.rs')?.content ?? '';
  const jsAfter = regen.files.find((f) => f.path === 'ui/app.js')?.content ?? '';
  assert.ok(configAfter.includes('CUSTOM_PIN: u64 = 526'));
  assert.ok(jsAfter.includes('window.__CUSTOM_UI_TAG = 526'));
});

test('Companion Assistant targeted repairs, Arabic entities, suggestions, and translator hook work offline', () => {
  const broken = createTemplateBlueprint('ar');
  broken.project.initial_seed_count = 120;
  broken.red_line_rules.allowed_dependencies = ['reqwest'];
  broken.red_line_rules.forbidden_dependencies = ['reqwest'];
  broken.entities[0].description = 'secret sk_live_demo';
  broken.relations = [
    {
      name: 'bad_cycle',
      source_entity: 'WarehouseItem',
      source_field: 'sku',
      target_entity: 'WarehouseItem',
      target_field: 'sku',
      on_delete: 'cascade',
      effect: 'reference_only',
      source_delta_field: null,
      target_value_field: null,
    },
  ];
  if (broken.ui_layout_spec) {
    broken.ui_layout_spec.color_theme = 'bad_theme';
  }

  const initialReport = validateBlueprint(broken, 'ar');
  const suggestions = getCompanionSuggestions('blueprint', broken, initialReport.issues, undefined, 'ar');
  assert.ok(suggestions.length >= 1);
  assert.equal(suggestions[0].action.type, 'fix_issue');

  let current = broken;
  for (const code of ['E005', 'E006', 'E007', 'E048', 'E050', 'E052']) {
    const issue = validateBlueprint(current, 'ar').issues.find((i) => i.code === code);
    if (issue) {
      current = applyAssistantAction(
        current,
        { type: 'fix_issue', label: code, payload: { code, field: issue.field } },
        'ar',
      ).spec;
    }
  }
  assert.equal(validateBlueprint(current, 'ar').valid, true);

  // Arabic entity addition uses transliteration rather than stripping Arabic characters
  const addRes = processAssistantQuery('أضف كيان فاتورة', {
    spec: current,
    issues: [],
    lang: 'ar',
    webBridgeEnabled: false,
  });
  const candidate = addRes.message.suggestedAction?.payload as { name?: string } | undefined;
  assert.ok(candidate?.name && candidate.name !== 'CustomEntity' && candidate.name !== 'RecordItem');

  // Translator hook invokes cleanly and resets safely
  registerLocalTranslator((txt) => `[LOCAL] ${txt}`);
  const translated = applyAssistantAction(
    current,
    { type: 'set_behavior_profile', label: 'strict_audit', payload: { profile: 'strict_audit' } },
    'ar',
  );
  assert.ok(translated.summary.startsWith('[LOCAL] '));
  registerLocalTranslator(null);
});

test('Optional Web Fetcher is strictly off-by-default and validates/falls back deterministically', async () => {
  let networkCalled = false;
  const mockFetcher: typeof fetch = async () => {
    networkCalled = true;
    throw new Error('Should not call network when disabled');
  };

  const disabledRes = await fetchBlueprintOrTemplateWithFallback({
    enabled: false,
    query: 'store_pos',
    url: 'https://example.com/blueprint.json',
    lang: 'ar',
    fetcher: mockFetcher,
  });
  assert.equal(networkCalled, false);
  assert.equal(disabledRes.source, 'disabled');
  assert.equal(disabledRes.validationReport.valid, true);
  assert.equal(disabledRes.matchedTemplate, 'store_pos');

  // Even when enabled, invalid remote payloads fall back safely to verified offline template
  const badRemoteRes = await fetchBlueprintOrTemplateWithFallback({
    enabled: true,
    query: 'hr_directory',
    url: 'https://example.com/broken.json',
    lang: 'en',
    fetcher: async () =>
      new Response(JSON.stringify({ not: 'a blueprint' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  assert.equal(badRemoteRes.source, 'offline_fallback');
  assert.equal(badRemoteRes.validationReport.valid, true);
  assert.equal(badRemoteRes.matchedTemplate, 'hr_directory');

  // Valid remote payload is verified and enforced offline_only = true
  const remotePayload = createSystemTemplateBlueprint('tasks_ops', 'en');
  remotePayload.project.offline_only = false;
  const goodRemoteRes = await fetchBlueprintOrTemplateWithFallback({
    enabled: true,
    url: 'https://example.com/tasks.json',
    lang: 'en',
    fetcher: async () =>
      new Response(JSON.stringify(remotePayload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
  });
  assert.equal(goodRemoteRes.source, 'remote_verified');
  assert.equal(goodRemoteRes.validationReport.valid, true);
  assert.equal(goodRemoteRes.spec.project.offline_only, true);
});

test('RUST_STUDIO_SOURCE_FILES maintains exact byte-for-byte parity with deterministic-rust-studio/', () => {
  const diskRoot = path.resolve(process.cwd(), 'deterministic-rust-studio');
  for (const entry of RUST_STUDIO_SOURCE_FILES) {
    const diskPath = path.join(diskRoot, entry.path);
    assert.ok(fs.existsSync(diskPath), `Missing Rust studio source file on disk: ${entry.path}`);
    const diskContent = fs.readFileSync(diskPath, 'utf8');
    assert.equal(entry.content, diskContent, `Parity mismatch for ${entry.path}`);
  }
});

test('Project Intake Report deterministically builds valid 100% offline RTL blueprints with ASCII 0-9', () => {
  for (const opt of RECORD_NATURE_OPTIONS) {
    const report = {
      ...buildDefaultIntakeReport('ar'),
      projectTitle: `تطبيق ${opt.id} رقم ٥٢٦`,
      projectIdea: 'وصف بسيط لإدارة السجلات بدون تعقيد',
      recordNature: opt.id,
      uiStyle: 'compact_topbar' as const,
      backgroundPreference: 'custom_bg' as const,
      customBackgroundHex: '#FFFFFF',
      motionStyle: 'none' as const,
      seedCount: 4,
    };

    const runA = buildBlueprintFromIntakeReport(report);
    const runB = buildBlueprintFromIntakeReport(report);

    assert.deepEqual(runA.spec, runB.spec);
    assert.equal(runA.validationReport.valid, true, `Expected valid blueprint for ${opt.id}`);
    assert.equal(runA.spec.project.offline_only, true);
    assert.equal(runA.spec.ui_layout_spec?.direction, 'rtl');
    assert.equal(runA.spec.ui_layout_spec?.layout_preset, 'compact_topbar');
    assert.equal(runA.spec.ui_layout_spec?.motion_style, 'none');
    // Light custom background (#FFFFFF) must yield dark readable text and light theme mode
    assert.equal(runA.spec.ui_layout_spec?.theme_mode, 'light');
    assert.equal(runA.spec.ui_layout_spec?.palette.background, '#FFFFFF');
    assert.equal(runA.spec.ui_layout_spec?.palette.text, '#0F172A');
    assert.ok(runA.spec.project.name.includes('526'), 'Hindi digits converted to ASCII 526');
    assert.equal(/[٠-٩۰-۹]/.test(runA.summary), false, 'Summary must use ASCII 0-9');
  }
});

test('motion_style enforces E051, prompt detection, CSS/HTML generation, and preserves user blocks', () => {
  const promptNone = parsePromptToBlueprint(
    'نظام متجر عربي واجهة بدون حركة فيه كيان منتج يشمل الاسم والسعر مع عملية إضافة منتج',
  );
  assert.equal(promptNone.spec.ui_layout_spec?.motion_style, 'none');

  const promptSnappy = parsePromptToBlueprint(
    'Build offline task dashboard with fast snappy motion, entity Task having title, plus create Task',
  );
  assert.equal(promptSnappy.spec.ui_layout_spec?.motion_style, 'snappy');

  const invalidSpec = createSystemTemplateBlueprint('inventory', 'ar');
  if (invalidSpec.ui_layout_spec) {
    invalidSpec.ui_layout_spec.motion_style = 'elastic_invalid' as unknown as 'calm';
  }
  const invalidValidation = validateBlueprint(invalidSpec, 'ar');
  assert.equal(invalidValidation.valid, false);
  assert.ok(invalidValidation.issues.some((i) => i.code === 'E051'));

  const intakeRes = buildBlueprintFromIntakeReport({
    ...buildDefaultIntakeReport('ar'),
    motionStyle: 'none',
    uiStyle: 'split_workspace',
    backgroundPreference: 'emerald_forest',
  });
  assert.equal(intakeRes.validationReport.valid, true);

  const firstGen = generateProject(intakeRes.spec, new Map(), 'ar');
  const htmlFile = firstGen.files.find((f) => f.path === 'ui/index.html');
  const cssFile = firstGen.files.find((f) => f.path === 'ui/layout.css');
  const mainFile = firstGen.files.find((f) => f.path === 'src/main.rs');
  assert.ok(htmlFile && cssFile && mainFile);
  assert.ok(htmlFile.content.includes('data-motion="none"'));
  assert.ok(cssFile.content.includes('html[data-motion="none"]'));
  assert.ok(cssFile.content.includes('animation: none !important;'));

  const existingFiles = new Map<string, string>();
  for (const f of firstGen.files) {
    let content = f.content;
    if (f.path === 'src/main.rs') {
      assert.ok(content.includes('// [USER-CODE-END: main_run_logic]'));
      content = content.replace(
        '// [USER-CODE-END: main_run_logic]',
        'const CUSTOM_INTAKE_SENTINEL: u64 = 526;\n    // [USER-CODE-END: main_run_logic]',
      );
    }
    if (f.path === 'ui/app.js') {
      assert.ok(content.includes('// [USER-UI-END: custom_ui_logic]'));
      content = content.replace(
        '// [USER-UI-END: custom_ui_logic]',
        'window.__CUSTOM_INTAKE_TAG = 526;\n  // [USER-UI-END: custom_ui_logic]',
      );
    }
    existingFiles.set(f.path, content);
  }

  const secondGen = generateProject(intakeRes.spec, existingFiles, 'ar');
  const regeneratedMain = secondGen.files.find((f) => f.path === 'src/main.rs');
  const regeneratedJs = secondGen.files.find((f) => f.path === 'ui/app.js');
  assert.ok(regeneratedMain?.content.includes('CUSTOM_INTAKE_SENTINEL: u64 = 526'));
  assert.ok(regeneratedJs?.content.includes('window.__CUSTOM_INTAKE_TAG = 526;'));
});

