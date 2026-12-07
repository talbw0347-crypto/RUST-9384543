import React, { useState } from 'react';
import { Plus, Trash2, Download, Upload, FileText } from 'lucide-react';
import { parsePromptToBlueprint } from '../engine/promptParser';
import { COLOR_THEME_PRESETS } from '../engine/rules';
import {
  Archetype,
  ArchitectureStyle,
  BehaviorProfile,
  BlueprintSpec,
  DeletePolicy,
  EntityKind,
  EntitySpec,
  FieldSpec,
  OperationSpec,
  RecordNumberingMode,
  RelationEffectKind,
  RelationSpec,
  StudioLang,
  SystemTemplate,
  UiColorTheme,
  UiDensity,
  UiDirection,
  UiFontScale,
  UiLayoutPreset,
  UiMotionStyle,
  UiThemeMode,
  createSystemTemplateBlueprint,
} from '../engine/types';
import { ProjectIntakeReportForm } from './ProjectIntakeReportForm';

type SlotSection = 'intake' | 'project' | 'entities' | 'operations' | 'ui' | 'protection' | 'json';

interface BlueprintEditorProps {
  spec: BlueprintSpec;
  normalizedSpec?: BlueprintSpec;
  onChange: (next: BlueprintSpec) => void;
}

const COMMON_TYPES = [
  'String',
  'u64',
  'i64',
  'f64',
  'bool',
  'Option<String>',
  'Option<u64>',
  'Vec<String>',
  'Vec<u64>',
];

export const BlueprintEditor: React.FC<BlueprintEditorProps> = ({
  spec,
  normalizedSpec,
  onChange,
}) => {
  const isAr = (spec.project.language ?? 'en') === 'ar';
  const effectiveJsonSpec = normalizedSpec ?? spec;
  const [section, setSection] = useState<SlotSection>('intake');
  const [rawJsonText, setRawJsonText] = useState<string>(() =>
    JSON.stringify(effectiveJsonSpec, null, 2),
  );
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [allowedInput, setAllowedInput] = useState<string>(
    spec.red_line_rules.allowed_dependencies.join(', '),
  );
  const [forbiddenInput, setForbiddenInput] = useState<string>(
    spec.red_line_rules.forbidden_dependencies.join(', '),
  );
  const [promptInput, setPromptInput] = useState<string>(
    'أريد نظام إدارة متجر فيه كيان منتج يشمل الاسم والسعر والكمية والحالة، وكيان عميل يشمل الاسم والهاتف، مع عمليات إضافة منتج وحذف منتج والبحث عن عميل',
  );
  const [promptError, setPromptError] = useState<string | null>(null);

  const handleParsePrompt = (rawText: string = promptInput) => {
    try {
      const { spec: parsed } = parsePromptToBlueprint(rawText);
      setPromptError(null);
      onChange(parsed);
      setAllowedInput(parsed.red_line_rules.allowed_dependencies.join(', '));
      setForbiddenInput(parsed.red_line_rules.forbidden_dependencies.join(', '));
    } catch (err) {
      setPromptError(err instanceof Error ? err.message : 'Prompt parse error');
    }
  };

  const switchSection = (next: SlotSection) => {
    if (next === 'json') {
      setRawJsonText(JSON.stringify(effectiveJsonSpec, null, 2));
      setJsonError(null);
    }
    setSection(next);
  };

  const updateProject = <K extends keyof BlueprintSpec['project']>(
    key: K,
    value: BlueprintSpec['project'][K],
  ) => {
    onChange({
      ...spec,
      project: { ...spec.project, [key]: value },
    });
  };

  const updateRules = <K extends keyof BlueprintSpec['red_line_rules']>(
    key: K,
    value: BlueprintSpec['red_line_rules'][K],
  ) => {
    onChange({
      ...spec,
      red_line_rules: { ...spec.red_line_rules, [key]: value },
    });
  };

  const parseDepList = (raw: string): string[] =>
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

  const addEntity = (kind: EntityKind) => {
    const idx = spec.entities.length + 1;
    const newEntity: EntitySpec =
      kind === 'struct'
        ? {
            name: `RecordEntity${idx}`,
            kind: 'struct',
            description: 'Structured domain entity',
            fields: [
              {
                name: 'record_id',
                field_type: 'String',
                required: true,
                constraints: {
                  min_len: 1,
                  max_len: 64,
                  non_empty: true,
                  range_min: null,
                  range_max: null,
                },
              },
            ],
            variants: [],
          }
        : {
            name: `StateKind${idx}`,
            kind: 'enum',
            description: 'Deterministic state enum',
            fields: [],
            variants: ['Draft', 'Active', 'Closed'],
          };
    onChange({ ...spec, entities: [...spec.entities, newEntity] });
  };

  const updateEntity = (index: number, next: EntitySpec) => {
    const entities = spec.entities.map((e, i) => (i === index ? next : e));
    onChange({ ...spec, entities });
  };

  const removeEntity = (index: number) => {
    onChange({ ...spec, entities: spec.entities.filter((_, i) => i !== index) });
  };

  const addField = (entityIdx: number) => {
    const entity = spec.entities[entityIdx];
    const nextField: FieldSpec = {
      name: `field_${entity.fields.length + 1}`,
      field_type: 'String',
      required: true,
      constraints: {
        min_len: null,
        max_len: null,
        non_empty: false,
        range_min: null,
        range_max: null,
      },
    };
    updateEntity(entityIdx, { ...entity, fields: [...entity.fields, nextField] });
  };

  const addOperation = () => {
    const firstStruct = spec.entities.find((e) => e.kind === 'struct')?.name ?? null;
    const nextOp: OperationSpec = {
      name: `execute_op_${spec.operations.length + 1}`,
      description: 'Deterministic offline operation',
      input_entity: firstStruct,
      params: [{ name: 'actor_id', param_type: 'String' }],
      output_type: 'String',
      error_variant: `OperationError${spec.operations.length + 1}`,
      preconditions: ['input passes validation'],
      postconditions: ['returns deterministic output'],
    };
    onChange({ ...spec, operations: [...spec.operations, nextOp] });
  };

  const updateOperation = (index: number, next: OperationSpec) => {
    onChange({
      ...spec,
      operations: spec.operations.map((o, i) => (i === index ? next : o)),
    });
  };

  const removeOperation = (index: number) => {
    onChange({ ...spec, operations: spec.operations.filter((_, i) => i !== index) });
  };

  const relations = spec.relations ?? [];

  const addRelation = () => {
    const structs = spec.entities.filter((e) => e.kind === 'struct');
    const sourceEntity = structs[1]?.name ?? structs[0]?.name ?? 'SourceEntity';
    const targetEntity = structs[0]?.name ?? 'TargetEntity';
    const sourceField =
      structs.find((e) => e.name === sourceEntity)?.fields[0]?.name ?? 'target_id';
    const targetField =
      structs.find((e) => e.name === targetEntity)?.fields[0]?.name ?? 'id';
    const nextRel: RelationSpec = {
      name: `rel_${relations.length + 1}`,
      source_entity: sourceEntity,
      source_field: sourceField,
      target_entity: targetEntity,
      target_field: targetField,
      on_delete: 'restrict',
      effect: 'reference_only',
      source_delta_field: null,
      target_value_field: null,
    };
    onChange({ ...spec, relations: [...relations, nextRel] });
  };

  const updateRelation = (index: number, next: RelationSpec) => {
    onChange({
      ...spec,
      relations: relations.map((r, i) => (i === index ? next : r)),
    });
  };

  const removeRelation = (index: number) => {
    onChange({
      ...spec,
      relations: relations.filter((_, i) => i !== index),
    });
  };

  const handleApplyRawJson = () => {
    try {
      const parsed = JSON.parse(rawJsonText) as BlueprintSpec;
      if (!parsed || typeof parsed !== 'object' || !parsed.project) {
        setJsonError(
          isAr
            ? 'يجب أن يحتوي ملف JSON على كائن "project" صالح.'
            : 'Blueprint JSON must include a valid "project" object.',
        );
        return;
      }
      parsed.project.language = parsed.project.language === 'ar' ? 'ar' : 'en';
      setJsonError(null);
      onChange(parsed);
      setAllowedInput((parsed.red_line_rules?.allowed_dependencies ?? []).join(', '));
      setForbiddenInput((parsed.red_line_rules?.forbidden_dependencies ?? []).join(', '));
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Invalid JSON syntax');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setJsonError(
        isAr ? 'حجم ملف المخطط يتجاوز حد 4 ميجابايت.' : 'Blueprint file exceeds 4 MiB limit.',
      );
      return;
    }
    const text = await file.text();
    setRawJsonText(text);
    try {
      const parsed = JSON.parse(text) as BlueprintSpec;
      if (!parsed || typeof parsed !== 'object' || !parsed.project) {
        setJsonError(
          isAr
            ? 'يجب أن يحتوي ملف JSON على كائن "project" صالح.'
            : 'Blueprint JSON must include a valid "project" object.',
        );
        setSection('json');
        return;
      }
      parsed.project.language = parsed.project.language === 'ar' ? 'ar' : 'en';
      setJsonError(null);
      onChange(parsed);
      setAllowedInput((parsed.red_line_rules?.allowed_dependencies ?? []).join(', '));
      setForbiddenInput((parsed.red_line_rules?.forbidden_dependencies ?? []).join(', '));
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Failed to parse JSON blueprint');
      setSection('json');
    }
    e.target.value = '';
  };

  const handleDownloadJson = () => {
    const blob = new Blob([JSON.stringify(effectiveJsonSpec, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${effectiveJsonSpec.project.name || 'blueprint'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const subTabs: Array<{ id: SlotSection; label: string }> = isAr
    ? [
        { id: 'intake', label: '00. تقرير المشروع الموجّه (سهل)' },
        { id: 'project', label: '01. الهوية والخطوط الحمراء' },
        { id: 'entities', label: `02. الكيانات (${spec.entities.length})` },
        { id: 'operations', label: `03. العمليات (${spec.operations.length})` },
        { id: 'ui', label: '04. تخطيط الواجهة' },
        { id: 'protection', label: '05. حماية الملفات' },
        { id: 'json', label: '06. JSON الخام' },
      ]
    : [
        { id: 'intake', label: '00. Guided Report (Easy)' },
        { id: 'project', label: '01. Project & Red-Line Rules' },
        { id: 'entities', label: `02. Entities (${spec.entities.length})` },
        { id: 'operations', label: `03. Operations (${spec.operations.length})` },
        { id: 'ui', label: '04. UI Layout' },
        { id: 'protection', label: '05. File Protection' },
        { id: 'json', label: '06. Raw JSON' },
      ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
          {subTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => switchSection(t.id)}
              className={`whitespace-nowrap shrink-0 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                section === t.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0">
            <Upload className="h-3.5 w-3.5" />
            {isAr ? 'استيراد JSON' : 'Import JSON'}
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={handleImportFile}
            />
          </label>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            {isAr ? 'تصدير JSON' : 'Export JSON'}
          </button>
        </div>
      </div>

      {section === 'intake' && (
        <ProjectIntakeReportForm
          lang={spec.project.language ?? 'ar'}
          onApplyBlueprint={(nextSpec) => {
            onChange(nextSpec);
            setAllowedInput(nextSpec.red_line_rules.allowed_dependencies.join(', '));
            setForbiddenInput(nextSpec.red_line_rules.forbidden_dependencies.join(', '));
          }}
          onOpenTechnicalEditor={() => switchSection('project')}
        />
      )}

      {section === 'project' && (
        <div className="space-y-6">
          <details className="rounded-xl border border-slate-200 bg-white p-5">
            <summary className="cursor-pointer list-none flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  {isAr
                    ? 'محلل النصوص المباشر (خيار متقدّم — أوفلاين 100%)'
                    : 'Direct Prompt Parser (Advanced — 100% Offline)'}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  {isAr
                    ? 'مخصّص لصياغة الكيانات والحقول نصياً بصيغة مهيكلة، بينما يغطي تبويب التقرير الموجّه الإدخال البسيط.'
                    : 'Optional structured text parser; use Guided Report (00) for plain-language setup.'}
                </p>
              </div>
              <span className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600">
                {isAr ? 'فتح / طي المحلل' : 'Toggle Parser'}
              </span>
            </summary>

            <div className="mt-4 space-y-3 border-t border-slate-100 pt-4">
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const sample =
                      'أريد نظام إدارة متجر فيه كيان منتج يشمل الاسم والسعر والكمية والحالة، وكيان عميل يشمل الاسم والهاتف، مع عمليات إضافة منتج وحذف منتج والبحث عن عميل';
                    setPromptInput(sample);
                    handleParsePrompt(sample);
                  }}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  {isAr ? 'نموذج متجر عربي' : 'Arabic Store Sample'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const sample =
                      'Build offline simulation engine with dashboard ui, entity Particle having weight, velocity, and active status, plus create Particle and calculate Particle';
                    setPromptInput(sample);
                    handleParsePrompt(sample);
                  }}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
                >
                  {isAr ? 'نموذج محاكاة + واجهة' : 'Sim + UI Sample'}
                </button>
                <button
                  type="button"
                  onClick={() => handleParsePrompt(promptInput)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  <FileText className="h-3.5 w-3.5" />
                  {isAr ? 'تحليل وبناء المخطط' : 'Parse Prompt -> Blueprint'}
                </button>
              </div>
              <textarea
                rows={2}
                dir="auto"
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
              {promptError && (
                <p className="text-xs font-medium text-red-700">{promptError}</p>
              )}
            </div>
          </details>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isAr
                  ? '01. هوية المشروع ونمط البناء'
                  : '01. Project Identity & Archetype'}
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {isAr
                  ? 'اسم الحزمة الصريح، نمط التطبيق، لغة المخرجات، وسياسة العزل الأوفلاين.'
                  : 'Explicit crate identifier, target pattern, localization, and offline isolation policy.'}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'اسم الحزمة (snake_case)' : 'Crate Name (snake_case)'}
                </span>
                <input
                  dir="ltr"
                  type="text"
                  value={spec.project.name}
                  onChange={(e) => updateProject('name', e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'إصدار Semver' : 'Semver Version'}
                </span>
                <input
                  dir="ltr"
                  type="text"
                  value={spec.project.version}
                  onChange={(e) => updateProject('version', e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'نمط المشروع' : 'Archetype'}
                </span>
                <select
                  dir="ltr"
                  value={spec.project.archetype}
                  onChange={(e) => updateProject('archetype', e.target.value as Archetype)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="cli_tool">cli_tool</option>
                  <option value="web_service">web_service</option>
                  <option value="simulation_core">simulation_core</option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'الأسلوب المعماري' : 'Architecture Style'}
                </span>
                <select
                  dir="ltr"
                  value={spec.project.architecture_style}
                  onChange={(e) =>
                    updateProject('architecture_style', e.target.value as ArchitectureStyle)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="modular">modular (lib.rs + main.rs)</option>
                  <option value="monolithic_clean">monolithic_clean (main.rs)</option>
                </select>
              </label>

              <label className="block space-y-1.5 sm:col-span-2">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'لغة التوليد والتقارير (CLI & RTL UI)' : 'Studio & Diagnostics Language'}
                </span>
                <select
                  value={spec.project.language ?? 'en'}
                  onChange={(e) => updateProject('language', e.target.value as StudioLang)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="en">English (en / LTR)</option>
                  <option value="ar">العربية (ar / RTL تلقائي)</option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'قالب النظام الأساسي' : 'System Template'}
                </span>
                <select
                  dir="ltr"
                  value={spec.project.system_template ?? 'custom'}
                  onChange={(e) => {
                    const tpl = e.target.value as SystemTemplate;
                    const loaded = createSystemTemplateBlueprint(tpl, spec.project.language ?? 'en');
                    setAllowedInput(loaded.red_line_rules.allowed_dependencies.join(', '));
                    setForbiddenInput(loaded.red_line_rules.forbidden_dependencies.join(', '));
                    onChange(loaded);
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="custom">custom</option>
                  <option value="inventory">inventory</option>
                  <option value="store_pos">store_pos</option>
                  <option value="finance_ledger">finance_ledger</option>
                  <option value="hr_directory">hr_directory</option>
                  <option value="tasks_ops">tasks_ops</option>
                  <option value="simulation">simulation</option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'ملف السلوك (behavior_profile)' : 'Behavior Profile'}
                </span>
                <select
                  dir="ltr"
                  value={spec.project.behavior_profile ?? 'balanced'}
                  onChange={(e) => updateProject('behavior_profile', e.target.value as BehaviorProfile)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="balanced">
                    {isAr ? 'balanced (متوازن - protect)' : 'balanced (default safe)'}
                  </option>
                  <option value="strict_audit">
                    {isAr ? 'strict_audit (تدقيق صارم)' : 'strict_audit (strict checks)'}
                  </option>
                  <option value="resource_guard">
                    {isAr ? 'resource_guard (حماية الموارد)' : 'resource_guard (tight limits)'}
                  </option>
                  <option value="fast_ops">
                    {isAr ? 'fast_ops (تشغيل سريع + cascade آمن)' : 'fast_ops (cascade inference)'}
                  </option>
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'نظام الترقيم (0-9)' : 'Record Numbering (0-9)'}
                </span>
                <select
                  dir="ltr"
                  value={spec.project.numbering_mode ?? 'sequential'}
                  onChange={(e) =>
                    updateProject('numbering_mode', e.target.value as RecordNumberingMode)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                >
                  <option value="sequential">sequential (1, 2, 3)</option>
                  <option value="padded_code">padded_code (001, 002)</option>
                  <option value="prefixed_year">prefixed_year (2026-001)</option>
                </select>
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'البذور الأولية (0-50)' : 'Seed Count (0-50)'}
                  </span>
                  <input
                    dir="ltr"
                    type="number"
                    min={0}
                    max={50}
                    value={spec.project.initial_seed_count ?? 3}
                    onChange={(e) =>
                      updateProject(
                        'initial_seed_count',
                        Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                      )
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'الوحدة الافتراضية' : 'Default Unit'}
                  </span>
                  <input
                    dir="auto"
                    type="text"
                    value={spec.project.default_unit ?? ''}
                    onChange={(e) => updateProject('default_unit', e.target.value)}
                    placeholder={isAr ? 'قطعة / ر.س' : 'pcs / USD'}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                  />
                </label>
              </div>
            </div>

            <label className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 cursor-pointer">
              <input
                type="checkbox"
                checked={spec.project.offline_only}
                onChange={(e) => updateProject('offline_only', e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
              />
              <div>
                <span className="block text-sm font-medium text-slate-900">
                  {isAr ? 'فرض وضع الأوفلاين الصارم offline_only=true' : 'Enforce offline_only=true'}
                </span>
                <span className="block text-xs text-slate-500">
                  {isAr
                    ? 'يمنع حزم الشبكة (reqwest, hyper, ureq, curl) أثناء التحقق في المرحلة الثانية.'
                    : 'Blocks network crates (reqwest, hyper, ureq, curl) during Stage 2 validation.'}
                </span>
              </div>
            </label>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isAr ? '02. درع الأمان والخطوط الحمراء' : '02. Red-Line Safety Shield'}
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                {isAr
                  ? 'الحدود الصارمة، قواعد المصرّف، قوائم الاعتماديات المسموحة والممنوعة، وفحص الأسرار.'
                  : 'Hard bounds, compiler lint directives, dependency lists, and secret checks.'}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  ['forbid_unsafe', isAr ? 'منع unsafe_code' : 'Forbid unsafe_code'],
                  [
                    'forbid_unwrap_in_app_logic',
                    isAr ? 'منع unwrap() / expect()' : 'Forbid unwrap() / expect()',
                  ],
                  ['sanitize_inputs', isAr ? 'تعقيم المدخلات النصية' : 'Sanitize string inputs'],
                  [
                    'forbid_hardcoded_secrets',
                    isAr ? 'منع الأسرار المضمّنة' : 'Forbid hardcoded secrets',
                  ],
                ] as const
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center gap-2.5 rounded-lg border border-slate-200 px-3 py-2.5 text-xs font-medium text-slate-800 cursor-pointer hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={spec.red_line_rules[key]}
                    onChange={(e) => updateRules(key, e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">max_input_bytes</span>
                <input
                  type="number"
                  value={spec.red_line_rules.max_input_bytes}
                  onChange={(e) =>
                    updateRules('max_input_bytes', Number.parseInt(e.target.value, 10) || 0)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">max_depth_or_items</span>
                <input
                  type="number"
                  value={spec.red_line_rules.max_depth_or_items}
                  onChange={(e) =>
                    updateRules('max_depth_or_items', Number.parseInt(e.target.value, 10) || 0)
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 gap-4">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  allowed_dependencies (comma-separated)
                </span>
                <input
                  type="text"
                  value={allowedInput}
                  placeholder="Leave empty for zero external dependencies (std-only offline)"
                  onChange={(e) => {
                    setAllowedInput(e.target.value);
                    updateRules('allowed_dependencies', parseDepList(e.target.value));
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">
                  forbidden_dependencies (comma-separated)
                </span>
                <input
                  type="text"
                  value={forbiddenInput}
                  onChange={(e) => {
                    setForbiddenInput(e.target.value);
                    updateRules('forbidden_dependencies', parseDepList(e.target.value));
                  }}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>
            </div>
          </section>
          </div>
        </div>
      )}

      {section === 'entities' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Domain Entities & Validation Constraints
              </h2>
              <p className="text-xs text-slate-500">
                Owned Rust structs and enums with explicit field types and runtime bounds.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => addEntity('struct')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Struct
              </button>
              <button
                type="button"
                onClick={() => addEntity('enum')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Enum
              </button>
            </div>
          </div>

          {spec.entities.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-sm font-medium text-slate-700">No entities defined yet.</p>
              <p className="mt-1 text-xs text-slate-500">
                Add a Struct or Enum entity above, or extract definitions in the Seeds tab.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {spec.entities.map((entity, eIdx) => (
                <div
                  key={`${eIdx}-${entity.kind}`}
                  className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                    <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">
                          Entity Name (PascalCase)
                        </span>
                        <input
                          type="text"
                          value={entity.name}
                          onChange={(e) =>
                            updateEntity(eIdx, { ...entity, name: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-sm text-slate-900"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">Kind</span>
                        <select
                          value={entity.kind}
                          onChange={(e) =>
                            updateEntity(eIdx, {
                              ...entity,
                              kind: e.target.value as EntityKind,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-900"
                        >
                          <option value="struct">struct</option>
                          <option value="enum">enum</option>
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">Description</span>
                        <input
                          type="text"
                          value={entity.description}
                          onChange={(e) =>
                            updateEntity(eIdx, { ...entity, description: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-900"
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeEntity(eIdx)}
                      aria-label={`Remove ${entity.name}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  </div>

                  {entity.kind === 'struct' ? (
                    <div className="space-y-3">
                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="border-b border-slate-200 text-slate-500">
                              <th className="py-2 pr-3 font-medium">Field (snake_case)</th>
                              <th className="py-2 pr-3 font-medium">Type</th>
                              <th className="py-2 pr-3 font-medium">Req</th>
                              <th className="py-2 pr-3 font-medium">Non-Empty</th>
                              <th className="py-2 pr-3 font-medium">Min / Max Len</th>
                              <th className="py-2 pr-3 font-medium">Range Min / Max</th>
                              <th className="py-2 text-right font-medium">Action</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {entity.fields.map((field, fIdx) => (
                              <tr key={fIdx} className="hover:bg-slate-50">
                                <td className="py-2 pr-3">
                                  <input
                                    type="text"
                                    value={field.name}
                                    onChange={(e) => {
                                      const fields = entity.fields.map((f, i) =>
                                        i === fIdx ? { ...f, name: e.target.value } : f,
                                      );
                                      updateEntity(eIdx, { ...entity, fields });
                                    }}
                                    className="w-36 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                                  />
                                </td>
                                <td className="py-2 pr-3">
                                  <select
                                    value={
                                      COMMON_TYPES.includes(field.field_type)
                                        ? field.field_type
                                        : 'String'
                                    }
                                    onChange={(e) => {
                                      const fields = entity.fields.map((f, i) =>
                                        i === fIdx ? { ...f, field_type: e.target.value } : f,
                                      );
                                      updateEntity(eIdx, { ...entity, fields });
                                    }}
                                    className="rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                                  >
                                    {COMMON_TYPES.map((t) => (
                                      <option key={t} value={t}>
                                        {t}
                                      </option>
                                    ))}
                                  </select>
                                </td>
                                <td className="py-2 pr-3">
                                  <input
                                    type="checkbox"
                                    checked={field.required}
                                    onChange={(e) => {
                                      const fields = entity.fields.map((f, i) =>
                                        i === fIdx ? { ...f, required: e.target.checked } : f,
                                      );
                                      updateEntity(eIdx, { ...entity, fields });
                                    }}
                                  />
                                </td>
                                <td className="py-2 pr-3">
                                  <input
                                    type="checkbox"
                                    checked={field.constraints.non_empty}
                                    onChange={(e) => {
                                      const fields = entity.fields.map((f, i) =>
                                        i === fIdx
                                          ? {
                                              ...f,
                                              constraints: {
                                                ...f.constraints,
                                                non_empty: e.target.checked,
                                              },
                                            }
                                          : f,
                                      );
                                      updateEntity(eIdx, { ...entity, fields });
                                    }}
                                  />
                                </td>
                                <td className="py-2 pr-3">
                                  <div className="flex items-center gap-1 tabular-nums">
                                    <input
                                      type="number"
                                      placeholder="min"
                                      value={field.constraints.min_len ?? ''}
                                      onChange={(e) => {
                                        const val =
                                          e.target.value === ''
                                            ? null
                                            : Number.parseInt(e.target.value, 10);
                                        const fields = entity.fields.map((f, i) =>
                                          i === fIdx
                                            ? {
                                                ...f,
                                                constraints: { ...f.constraints, min_len: val },
                                              }
                                            : f,
                                        );
                                        updateEntity(eIdx, { ...entity, fields });
                                      }}
                                      className="w-16 rounded border border-slate-200 px-1.5 py-1 font-mono text-xs"
                                    />
                                    <input
                                      type="number"
                                      placeholder="max"
                                      value={field.constraints.max_len ?? ''}
                                      onChange={(e) => {
                                        const val =
                                          e.target.value === ''
                                            ? null
                                            : Number.parseInt(e.target.value, 10);
                                        const fields = entity.fields.map((f, i) =>
                                          i === fIdx
                                            ? {
                                                ...f,
                                                constraints: { ...f.constraints, max_len: val },
                                              }
                                            : f,
                                        );
                                        updateEntity(eIdx, { ...entity, fields });
                                      }}
                                      className="w-16 rounded border border-slate-200 px-1.5 py-1 font-mono text-xs"
                                    />
                                  </div>
                                </td>
                                <td className="py-2 pr-3">
                                  <div className="flex items-center gap-1 tabular-nums">
                                    <input
                                      type="number"
                                      placeholder="rmin"
                                      value={field.constraints.range_min ?? ''}
                                      onChange={(e) => {
                                        const val =
                                          e.target.value === '' ? null : Number(e.target.value);
                                        const fields = entity.fields.map((f, i) =>
                                          i === fIdx
                                            ? {
                                                ...f,
                                                constraints: { ...f.constraints, range_min: val },
                                              }
                                            : f,
                                        );
                                        updateEntity(eIdx, { ...entity, fields });
                                      }}
                                      className="w-20 rounded border border-slate-200 px-1.5 py-1 font-mono text-xs"
                                    />
                                    <input
                                      type="number"
                                      placeholder="rmax"
                                      value={field.constraints.range_max ?? ''}
                                      onChange={(e) => {
                                        const val =
                                          e.target.value === '' ? null : Number(e.target.value);
                                        const fields = entity.fields.map((f, i) =>
                                          i === fIdx
                                            ? {
                                                ...f,
                                                constraints: { ...f.constraints, range_max: val },
                                              }
                                            : f,
                                        );
                                        updateEntity(eIdx, { ...entity, fields });
                                      }}
                                      className="w-20 rounded border border-slate-200 px-1.5 py-1 font-mono text-xs"
                                    />
                                  </div>
                                </td>
                                <td className="py-2 text-right">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const fields = entity.fields.filter((_, i) => i !== fIdx);
                                      updateEntity(eIdx, { ...entity, fields });
                                    }}
                                    className="text-xs font-medium text-red-600 hover:underline"
                                  >
                                    Delete
                                  </button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <button
                        type="button"
                        onClick={() => addField(eIdx)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Add Field
                      </button>
                    </div>
                  ) : (
                    <label className="block space-y-1.5">
                      <span className="text-xs font-medium text-slate-700">
                        Enum Variants (comma-separated PascalCase)
                      </span>
                      <input
                        type="text"
                        value={entity.variants.join(', ')}
                        onChange={(e) =>
                          updateEntity(eIdx, {
                            ...entity,
                            variants: e.target.value
                              .split(',')
                              .map((v) => v.trim())
                              .filter(Boolean),
                          })
                        }
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900"
                      />
                    </label>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="space-y-4 border-t border-slate-200 pt-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {isAr ? 'العلاقات بين الكيانات' : 'Entity Relationships'}
                </h3>
                <p className="text-xs text-slate-500">
                  {isAr
                    ? 'الروابط المرجعية، سياسات الحذف، والآثار الجانبية الرقمية'
                    : 'Foreign keys, delete guards (restrict / nullify / cascade), and numeric side effects.'}
                </p>
              </div>
              <button
                type="button"
                onClick={addRelation}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                {isAr ? 'إضافة علاقة' : 'Add Relation'}
              </button>
            </div>

            {relations.length === 0 ? (
              <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500">
                {isAr ? 'لا توجد علاقات معرّفة.' : 'No explicit relationships defined.'}
              </div>
            ) : (
              <div className="space-y-3">
                {relations.map((rel, rIdx) => {
                  const structNames = spec.entities
                    .filter((e) => e.kind === 'struct')
                    .map((e) => e.name);
                  return (
                    <div
                      key={rIdx}
                      className="rounded-xl border border-slate-200 bg-white p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-5">
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-600">
                              {isAr ? 'اسم العلاقة' : 'Name (snake_case)'}
                            </span>
                            <input
                              type="text"
                              dir="ltr"
                              value={rel.name}
                              onChange={(e) =>
                                updateRelation(rIdx, { ...rel, name: e.target.value })
                              }
                              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-600">
                              {isAr ? 'الكيان المصدر' : 'Source Entity'}
                            </span>
                            <input
                              type="text"
                              dir="ltr"
                              list={`rel-src-entities-${rIdx}`}
                              value={rel.source_entity}
                              onChange={(e) =>
                                updateRelation(rIdx, { ...rel, source_entity: e.target.value })
                              }
                              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                            />
                            <datalist id={`rel-src-entities-${rIdx}`}>
                              {structNames.map((n) => (
                                <option key={n} value={n} />
                              ))}
                            </datalist>
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-600">
                              {isAr ? 'حقل المصدر' : 'Source Field'}
                            </span>
                            <input
                              type="text"
                              dir="ltr"
                              value={rel.source_field}
                              onChange={(e) =>
                                updateRelation(rIdx, { ...rel, source_field: e.target.value })
                              }
                              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-600">
                              {isAr ? 'الكيان الهدف' : 'Target Entity'}
                            </span>
                            <input
                              type="text"
                              dir="ltr"
                              list={`rel-tgt-entities-${rIdx}`}
                              value={rel.target_entity}
                              onChange={(e) =>
                                updateRelation(rIdx, { ...rel, target_entity: e.target.value })
                              }
                              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                            />
                            <datalist id={`rel-tgt-entities-${rIdx}`}>
                              {structNames.map((n) => (
                                <option key={n} value={n} />
                              ))}
                            </datalist>
                          </label>
                          <label className="block space-y-1">
                            <span className="text-[11px] font-medium text-slate-600">
                              {isAr ? 'حقل الهدف' : 'Target Field'}
                            </span>
                            <input
                              type="text"
                              dir="ltr"
                              value={rel.target_field}
                              onChange={(e) =>
                                updateRelation(rIdx, { ...rel, target_field: e.target.value })
                              }
                              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                            />
                          </label>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeRelation(rIdx)}
                          className="mt-5 rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title={isAr ? 'حذف العلاقة' : 'Remove relation'}
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">
                            {isAr ? 'سياسة الحذف' : 'Delete Policy'}
                          </span>
                          <select
                            dir="ltr"
                            value={rel.on_delete}
                            onChange={(e) =>
                              updateRelation(rIdx, {
                                ...rel,
                                on_delete: e.target.value as DeletePolicy,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          >
                            <option value="restrict">restrict</option>
                            <option value="nullify">nullify</option>
                            <option value="cascade">cascade</option>
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">
                            {isAr ? 'الأثر الجانبي' : 'Side Effect'}
                          </span>
                          <select
                            dir="ltr"
                            value={rel.effect}
                            onChange={(e) =>
                              updateRelation(rIdx, {
                                ...rel,
                                effect: e.target.value as RelationEffectKind,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          >
                            <option value="reference_only">reference_only</option>
                            <option value="decrement_target">decrement_target</option>
                            <option value="increment_target">increment_target</option>
                          </select>
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">
                            {isAr ? 'حقل الكمية بالمصدر' : 'Source Delta Field'}
                          </span>
                          <input
                            type="text"
                            dir="ltr"
                            placeholder="quantity"
                            value={rel.source_delta_field ?? ''}
                            onChange={(e) =>
                              updateRelation(rIdx, {
                                ...rel,
                                source_delta_field: e.target.value.trim() || null,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          />
                        </label>
                        <label className="block space-y-1">
                          <span className="text-[11px] font-medium text-slate-600">
                            {isAr ? 'حقل القيمة بالهدف' : 'Target Value Field'}
                          </span>
                          <input
                            type="text"
                            dir="ltr"
                            placeholder="stock"
                            value={rel.target_value_field ?? ''}
                            onChange={(e) =>
                              updateRelation(rIdx, {
                                ...rel,
                                target_value_field: e.target.value.trim() || null,
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                          />
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'operations' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Operations, Contracts & Error Variants
              </h2>
              <p className="text-xs text-slate-500">
                Typed function signatures with pre-checks, sanitization, and protected user-code hooks.
              </p>
            </div>
            <button
              type="button"
              onClick={addOperation}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Operation
            </button>
          </div>

          {spec.operations.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <p className="text-sm font-medium text-slate-700">No operations defined.</p>
              <p className="mt-1 text-xs text-slate-500">
                Add an operation to generate typed handlers in src/operations.rs.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {spec.operations.map((op, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
                >
                  <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                    <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-4">
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">
                          Operation (snake_case)
                        </span>
                        <input
                          type="text"
                          value={op.name}
                          onChange={(e) => updateOperation(idx, { ...op, name: e.target.value })}
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">Input Entity</span>
                        <select
                          value={op.input_entity ?? ''}
                          onChange={(e) =>
                            updateOperation(idx, {
                              ...op,
                              input_entity: e.target.value || null,
                            })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        >
                          <option value="">(none)</option>
                          {spec.entities.map((ent) => (
                            <option key={ent.name} value={ent.name}>
                              {ent.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">Output Type</span>
                        <input
                          type="text"
                          value={op.output_type}
                          onChange={(e) =>
                            updateOperation(idx, { ...op, output_type: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-xs font-medium text-slate-600">
                          Error Variant (PascalCase)
                        </span>
                        <input
                          type="text"
                          value={op.error_variant}
                          onChange={(e) =>
                            updateOperation(idx, { ...op, error_variant: e.target.value })
                          }
                          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs"
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      onClick={() => removeOperation(idx)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Remove
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-600">Description</span>
                      <input
                        type="text"
                        value={op.description}
                        onChange={(e) =>
                          updateOperation(idx, { ...op, description: e.target.value })
                        }
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs"
                      />
                    </label>
                    <label className="block space-y-1">
                      <span className="text-xs font-medium text-slate-600">
                        Extra Parameters (name: Type, comma-separated)
                      </span>
                      <input
                        type="text"
                        value={op.params.map((p) => `${p.name}: ${p.param_type}`).join(', ')}
                        onChange={(e) => {
                          const params = e.target.value
                            .split(',')
                            .map((part) => part.trim())
                            .filter(Boolean)
                            .map((part) => {
                              const [name, ty] = part.split(':').map((s) => s.trim());
                              return { name: name || 'arg', param_type: ty || 'String' };
                            });
                          updateOperation(idx, { ...op, params });
                        }}
                        className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs"
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {section === 'ui' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isAr
                  ? 'مواصفات الواجهة الرسومية الحتمية والتخطيط الشبكي'
                  : 'Deterministic UI Palette & Layout Slots'}
              </h2>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'توليد ui/index.html و ui/layout.css و ui/app.js محلياً بالكامل (أوفلاين 100%) مع دعم RTL/LTR والسمات والقوالب.'
                  : 'Emits self-contained offline ui/index.html, ui/layout.css, and ui/app.js from explicit slots, theme, preset, and coordinates.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {spec.ui_layout_spec && (
                <label className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-800 whitespace-nowrap shrink-0">
                  <input
                    type="checkbox"
                    checked={spec.ui_layout_spec.enabled}
                    onChange={(e) =>
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          enabled: e.target.checked,
                        },
                      })
                    }
                    className="h-3.5 w-3.5 rounded border-slate-300"
                  />
                  <span>{isAr ? 'توليد ملفات الواجهة' : 'Emit UI Files'}</span>
                </label>
              )}
              <button
                type="button"
                onClick={() => {
                  if (spec.ui_layout_spec) {
                    onChange({ ...spec, ui_layout_spec: null });
                  } else {
                    onChange({
                      ...spec,
                      ui_layout_spec: {
                        enabled: true,
                        title: isAr ? `واجهة ${spec.project.name}` : `${spec.project.name} UI`,
                        theme_mode: 'dark',
                        direction: 'auto',
                        layout_preset: 'sidebar_dashboard',
                        palette: {
                          primary: '#1D4ED8',
                          secondary: '#0F766E',
                          background: '#0F172A',
                          surface: '#1E293B',
                          text: '#F8FAFC',
                          border: '#334155',
                        },
                        canvas_width: 1280,
                        canvas_height: 800,
                        regions: [
                          {
                            id: 'header_bar',
                            role: 'header',
                            x: 0,
                            y: 0,
                            width: 1280,
                            height: 64,
                          },
                          {
                            id: 'nav_rail',
                            role: 'sidebar',
                            x: 0,
                            y: 64,
                            width: 260,
                            height: 672,
                          },
                          {
                            id: 'main_panel',
                            role: 'main',
                            x: 260,
                            y: 64,
                            width: 1020,
                            height: 672,
                          },
                          {
                            id: 'status_bar',
                            role: 'footer',
                            x: 0,
                            y: 736,
                            width: 1280,
                            height: 64,
                          },
                        ],
                      },
                    });
                  }
                }}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {spec.ui_layout_spec
                  ? isAr
                    ? 'إزالة مواصفات الواجهة'
                    : 'Remove UI Spec'
                  : isAr
                    ? 'إنشاء مواصفات الواجهة'
                    : 'Enable UI Spec'}
              </button>
            </div>
          </div>

          {spec.ui_layout_spec && (
            <div className="space-y-6">
              {!spec.ui_layout_spec.enabled && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-800">
                  {isAr
                    ? 'مواصفات الواجهة محفوظة لكن التوليد معطّل (enabled = false). فعّل "توليد ملفات الواجهة" لإنتاج ui/index.html و ui/layout.css و ui/app.js.'
                    : 'UI layout specification is present with enabled = false. Check "Emit UI Files" above to emit ui/index.html, ui/layout.css, and ui/app.js.'}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'عنوان الواجهة' : 'Window Title'}
                  </span>
                  <input
                    type="text"
                    value={spec.ui_layout_spec.title}
                    onChange={(e) =>
                      onChange({
                        ...spec,
                        ui_layout_spec: { ...spec.ui_layout_spec!, title: e.target.value },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'عرض اللوحة (px)' : 'Canvas Width (px)'}
                  </span>
                  <input
                    type="number"
                    value={spec.ui_layout_spec.canvas_width}
                    onChange={(e) =>
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          canvas_width: Number.parseInt(e.target.value, 10) || 0,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-sm tabular-nums"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'ارتفاع اللوحة (px)' : 'Canvas Height (px)'}
                  </span>
                  <input
                    type="number"
                    value={spec.ui_layout_spec.canvas_height}
                    onChange={(e) =>
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          canvas_height: Number.parseInt(e.target.value, 10) || 0,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-sm tabular-nums"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'نمط التخطيط (layout_preset)' : 'Layout Preset'}
                  </span>
                  <select
                    value={spec.ui_layout_spec.layout_preset}
                    onChange={(e) =>
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          layout_preset: e.target.value as UiLayoutPreset,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm"
                  >
                    <option value="sidebar_dashboard">
                      {isAr ? 'sidebar_dashboard (لوحة بشريط جانبي)' : 'sidebar_dashboard'}
                    </option>
                    <option value="form_table">
                      {isAr ? 'form_table (نموذج + جدول)' : 'form_table'}
                    </option>
                    <option value="split_workspace">
                      {isAr ? 'split_workspace (مساحة منقسمة)' : 'split_workspace'}
                    </option>
                    <option value="card_grid">
                      {isAr ? 'card_grid (شبكة بطاقات)' : 'card_grid'}
                    </option>
                    <option value="compact_topbar">
                      {isAr ? 'compact_topbar (شريط علوي مدمج)' : 'compact_topbar'}
                    </option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'السمة اللونية (theme_mode)' : 'Theme Mode'}
                  </span>
                  <select
                    value={spec.ui_layout_spec.theme_mode}
                    onChange={(e) => {
                      const nextTheme = e.target.value as UiThemeMode;
                      const presetPalettes = {
                        dark: {
                          primary: '#2563EB',
                          secondary: '#0D9488',
                          background: '#0F172A',
                          surface: '#1E293B',
                          text: '#F8FAFC',
                          border: '#334155',
                        },
                        light: {
                          primary: '#1D4ED8',
                          secondary: '#0F766E',
                          background: '#F8FAFC',
                          surface: '#FFFFFF',
                          text: '#0F172A',
                          border: '#CBD5E1',
                        },
                        high_contrast: {
                          primary: '#FACC15',
                          secondary: '#38BDF8',
                          background: '#000000',
                          surface: '#111827',
                          text: '#FFFFFF',
                          border: '#F8FAFC',
                        },
                      } as const;
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          theme_mode: nextTheme,
                          color_theme: nextTheme === 'light' ? 'sand_light' : 'custom',
                          palette: presetPalettes[nextTheme],
                        },
                      });
                    }}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm"
                  >
                    <option value="dark">{isAr ? 'dark (داكن)' : 'dark'}</option>
                    <option value="light">{isAr ? 'light (فاتح)' : 'light'}</option>
                    <option value="high_contrast">
                      {isAr ? 'high_contrast (تباين عالٍ)' : 'high_contrast'}
                    </option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">
                    {isAr ? 'اتجاه النص (direction)' : 'Text Direction'}
                  </span>
                  <select
                    value={spec.ui_layout_spec.direction}
                    onChange={(e) =>
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          direction: e.target.value as UiDirection,
                        },
                      })
                    }
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm"
                  >
                    <option value="auto">{isAr ? 'auto (تلقائي حسب اللغة)' : 'auto'}</option>
                    <option value="rtl">{isAr ? 'rtl (يمين إلى يسار)' : 'rtl'}</option>
                    <option value="ltr">{isAr ? 'ltr (يسار إلى يمين)' : 'ltr'}</option>
                  </select>
                </label>
              </div>

              {/* Curated Color Themes + Typography/Density */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-800">
                    {isAr ? 'ثيمات الألوان المنسّقة للتطبيق المولّد' : 'Curated Generated UI Color Themes'}
                  </span>
                  <span dir="ltr" className="font-mono text-[11px] text-slate-500">
                    {spec.ui_layout_spec.color_theme ?? 'ocean_slate'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {COLOR_THEME_PRESETS.map((preset) => {
                    const active = (spec.ui_layout_spec!.color_theme ?? 'ocean_slate') === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          onChange({
                            ...spec,
                            ui_layout_spec: {
                              ...spec.ui_layout_spec!,
                              color_theme: preset.id as UiColorTheme,
                              theme_mode: preset.theme_mode,
                              palette: {
                                primary: preset.primary,
                                secondary: preset.secondary,
                                background: preset.background,
                                surface: preset.surface,
                                text: preset.text,
                                border: preset.border,
                              },
                            },
                          })
                        }
                        className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-all ${
                          active
                            ? 'border-blue-600 bg-blue-50 text-blue-900 ring-1 ring-blue-600'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-full border border-black/15"
                          style={{ backgroundColor: preset.primary }}
                        />
                        <span>{isAr ? preset.label_ar : preset.label_en}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-4">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      {isAr ? 'نوع الحركة (motion_style)' : 'Motion Style'}
                    </span>
                    <select
                      value={spec.ui_layout_spec.motion_style ?? 'calm'}
                      onChange={(e) =>
                        onChange({
                          ...spec,
                          ui_layout_spec: {
                            ...spec.ui_layout_spec!,
                            motion_style: e.target.value as UiMotionStyle,
                          },
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="calm">{isAr ? 'calm (هادئة)' : 'calm'}</option>
                      <option value="snappy">{isAr ? 'snappy (خفيفة/سريعة)' : 'snappy'}</option>
                      <option value="none">{isAr ? 'none (معطّلة)' : 'none'}</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      {isAr ? 'حجم الخط (font_scale)' : 'Font Scale'}
                    </span>
                    <select
                      value={spec.ui_layout_spec.font_scale ?? 'medium'}
                      onChange={(e) =>
                        onChange({
                          ...spec,
                          ui_layout_spec: {
                            ...spec.ui_layout_spec!,
                            font_scale: e.target.value as UiFontScale,
                          },
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="small">{isAr ? 'small (صغير)' : 'small'}</option>
                      <option value="medium">{isAr ? 'medium (متوسط)' : 'medium'}</option>
                      <option value="large">{isAr ? 'large (كبير)' : 'large'}</option>
                    </select>
                  </label>

                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-slate-700">
                      {isAr ? 'كثافة الواجهة (density)' : 'UI Density'}
                    </span>
                    <select
                      value={spec.ui_layout_spec.density ?? 'comfortable'}
                      onChange={(e) =>
                        onChange({
                          ...spec,
                          ui_layout_spec: {
                            ...spec.ui_layout_spec!,
                            density: e.target.value as UiDensity,
                          },
                        })
                      }
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    >
                      <option value="compact">{isAr ? 'compact (مكثف)' : 'compact'}</option>
                      <option value="comfortable">{isAr ? 'comfortable (مريح)' : 'comfortable'}</option>
                      <option value="spacious">{isAr ? 'spacious (واسع)' : 'spacious'}</option>
                    </select>
                  </label>

                  <label className="flex items-center gap-2 self-end rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={spec.ui_layout_spec.confirm_destructive ?? true}
                      onChange={(e) =>
                        onChange({
                          ...spec,
                          ui_layout_spec: {
                            ...spec.ui_layout_spec!,
                            confirm_destructive: e.target.checked,
                          },
                        })
                      }
                      className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                    />
                    <span>{isAr ? 'تأكيد الحذف (confirm_destructive)' : 'Confirm Destructive'}</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                {(['primary', 'secondary', 'background', 'surface', 'text', 'border'] as const).map(
                  (token) => (
                    <label key={token} className="block space-y-1.5">
                      <span className="text-xs font-medium capitalize text-slate-700">{token}</span>
                      <div
                        dir="ltr"
                        className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5"
                      >
                        <input
                          type="color"
                          value={
                            /^#[0-9a-fA-F]{6}$/.test(spec.ui_layout_spec!.palette[token])
                              ? spec.ui_layout_spec!.palette[token]
                              : '#000000'
                          }
                          onChange={(e) =>
                            onChange({
                              ...spec,
                              ui_layout_spec: {
                                ...spec.ui_layout_spec!,
                                color_theme: 'custom',
                                palette: {
                                  ...spec.ui_layout_spec!.palette,
                                  [token]: e.target.value.toUpperCase(),
                                },
                              },
                            })
                          }
                          className="h-6 w-6 cursor-pointer rounded border-0 bg-transparent p-0"
                        />
                        <input
                          type="text"
                          value={spec.ui_layout_spec!.palette[token]}
                          onChange={(e) =>
                            onChange({
                              ...spec,
                              ui_layout_spec: {
                                ...spec.ui_layout_spec!,
                                color_theme: 'custom',
                                palette: {
                                  ...spec.ui_layout_spec!.palette,
                                  [token]: e.target.value,
                                },
                              },
                            })
                          }
                          className="w-full bg-transparent font-mono text-xs text-slate-900 focus:outline-none"
                        />
                      </div>
                    </label>
                  ),
                )}
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-800">
                    {isAr ? 'مناطق التخطيط الشبكي (إحداثيات px)' : 'Grid Regions (px coordinates)'}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onChange({
                        ...spec,
                        ui_layout_spec: {
                          ...spec.ui_layout_spec!,
                          regions: [
                            ...spec.ui_layout_spec!.regions,
                            {
                              id: `panel_${spec.ui_layout_spec!.regions.length + 1}`,
                              role: 'section',
                              x: 20,
                              y: 80,
                              width: 240,
                              height: 160,
                            },
                          ],
                        },
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {isAr ? 'إضافة منطقة' : 'Add Region'}
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table dir="ltr" className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-2 pr-3 font-medium">Region ID</th>
                        <th className="py-2 pr-3 font-medium">Role</th>
                        <th className="py-2 pr-3 font-medium">X</th>
                        <th className="py-2 pr-3 font-medium">Y</th>
                        <th className="py-2 pr-3 font-medium">Width</th>
                        <th className="py-2 pr-3 font-medium">Height</th>
                        <th className="py-2 text-right font-medium">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {spec.ui_layout_spec.regions.map((region, rIdx) => (
                        <tr key={rIdx}>
                          <td className="py-2 pr-3">
                            <input
                              type="text"
                              value={region.id}
                              onChange={(e) => {
                                const regions = spec.ui_layout_spec!.regions.map((r, i) =>
                                  i === rIdx ? { ...r, id: e.target.value } : r,
                                );
                                onChange({
                                  ...spec,
                                  ui_layout_spec: { ...spec.ui_layout_spec!, regions },
                                });
                              }}
                              className="w-32 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                            />
                          </td>
                          <td className="py-2 pr-3">
                            <select
                              value={region.role}
                              onChange={(e) => {
                                const regions = spec.ui_layout_spec!.regions.map((r, i) =>
                                  i === rIdx ? { ...r, role: e.target.value } : r,
                                );
                                onChange({
                                  ...spec,
                                  ui_layout_spec: { ...spec.ui_layout_spec!, regions },
                                });
                              }}
                              className="rounded border border-slate-200 px-2 py-1 text-xs"
                            >
                              <option value="header">header</option>
                              <option value="sidebar">sidebar</option>
                              <option value="main">main</option>
                              <option value="footer">footer</option>
                              <option value="section">section</option>
                            </select>
                          </td>
                          {(['x', 'y', 'width', 'height'] as const).map((coord) => (
                            <td key={coord} className="py-2 pr-3">
                              <input
                                type="number"
                                value={region[coord]}
                                onChange={(e) => {
                                  const val = Number.parseInt(e.target.value, 10) || 0;
                                  const regions = spec.ui_layout_spec!.regions.map((r, i) =>
                                    i === rIdx ? { ...r, [coord]: val } : r,
                                  );
                                  onChange({
                                    ...spec,
                                    ui_layout_spec: { ...spec.ui_layout_spec!, regions },
                                  });
                                }}
                                className="w-20 rounded border border-slate-200 px-2 py-1 font-mono text-xs"
                              />
                            </td>
                          ))}
                          <td className="py-2 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                const regions = spec.ui_layout_spec!.regions.filter(
                                  (_, i) => i !== rIdx,
                                );
                                onChange({
                                  ...spec,
                                  ui_layout_spec: { ...spec.ui_layout_spec!, regions },
                                });
                              }}
                              className="text-xs font-medium text-red-600 hover:underline"
                            >
                              {isAr ? 'حذف' : 'Delete'}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {section === 'protection' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              File Protection & User-Code Marker Boundaries
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Preserves custom implementation blocks across blueprint updates and project regeneration.
            </p>
          </div>

          <label className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 cursor-pointer">
            <input
              type="checkbox"
              checked={spec.file_protection.preserve_user_blocks}
              onChange={(e) =>
                onChange({
                  ...spec,
                  file_protection: {
                    ...spec.file_protection,
                    preserve_user_blocks: e.target.checked,
                  },
                })
              }
              className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600"
            />
            <div>
              <span className="block text-sm font-medium text-slate-900">
                Preserve [USER-CODE-START ... USER-CODE-END] blocks on regeneration
              </span>
              <span className="block text-xs text-slate-500">
                Generated regions are replaced cleanly while custom user code blocks remain untouched.
              </span>
            </div>
          </label>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {(
              [
                ['generated_start_prefix', 'Generated Start Prefix'],
                ['generated_end_prefix', 'Generated End Prefix'],
                ['user_start_prefix', 'User-Code Start Prefix'],
                ['user_end_prefix', 'User-Code End Prefix'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">{label}</span>
                <input
                  dir="ltr"
                  type="text"
                  value={spec.file_protection[key]}
                  onChange={(e) =>
                    onChange({
                      ...spec,
                      file_protection: {
                        ...spec.file_protection,
                        [key]: e.target.value,
                      },
                    })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs"
                />
              </label>
            ))}
          </div>
        </div>
      )}

      {section === 'json' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isAr ? 'مخطط JSON الهيكلي (BlueprintSpec)' : 'Structured BlueprintSpec JSON'}
              </h2>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'افحص أو عدّل المواصفة المعيارية بصيغة JSON مباشرة.'
                  : 'Inspect or edit the canonical JSON serialized specification directly.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleApplyRawJson}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {isAr ? 'تطبيق JSON على الاستوديو' : 'Apply JSON to Studio'}
            </button>
          </div>
          {jsonError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
              {jsonError}
            </div>
          )}
          <textarea
            dir="ltr"
            value={rawJsonText}
            onChange={(e) => setRawJsonText(e.target.value)}
            rows={22}
            spellCheck={false}
            className="code-editor w-full rounded-lg border border-slate-200 bg-slate-950 p-4 text-left text-xs leading-relaxed text-slate-100 focus:border-blue-500 focus:outline-none"
          />
        </div>
      )}
    </div>
  );
};
