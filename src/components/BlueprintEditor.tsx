import React, { useState } from 'react';
import { Plus, Trash2, Download, Upload } from 'lucide-react';
import {
  Archetype,
  ArchitectureStyle,
  BlueprintSpec,
  EntityKind,
  EntitySpec,
  FieldSpec,
  OperationSpec,
} from '../engine/types';

type SlotSection = 'project' | 'entities' | 'operations' | 'ui' | 'protection' | 'json';

interface BlueprintEditorProps {
  spec: BlueprintSpec;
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

export const BlueprintEditor: React.FC<BlueprintEditorProps> = ({ spec, onChange }) => {
  const [section, setSection] = useState<SlotSection>('project');
  const [rawJsonText, setRawJsonText] = useState<string>(() => JSON.stringify(spec, null, 2));
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [allowedInput, setAllowedInput] = useState<string>(
    spec.red_line_rules.allowed_dependencies.join(', '),
  );
  const [forbiddenInput, setForbiddenInput] = useState<string>(
    spec.red_line_rules.forbidden_dependencies.join(', '),
  );

  const switchSection = (next: SlotSection) => {
    if (next === 'json') {
      setRawJsonText(JSON.stringify(spec, null, 2));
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

  const handleApplyRawJson = () => {
    try {
      const parsed = JSON.parse(rawJsonText) as BlueprintSpec;
      if (!parsed || typeof parsed !== 'object' || !parsed.project) {
        setJsonError('Blueprint JSON must include a valid "project" object.');
        return;
      }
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
      setJsonError('Blueprint file exceeds 4 MiB limit.');
      return;
    }
    const text = await file.text();
    setRawJsonText(text);
    try {
      const parsed = JSON.parse(text) as BlueprintSpec;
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
    const blob = new Blob([JSON.stringify(spec, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${spec.project.name || 'blueprint'}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const subTabs: Array<{ id: SlotSection; label: string }> = [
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
            Import JSON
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
            Export JSON
          </button>
        </div>
      </div>

      {section === 'project' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                01. Project Identity & Archetype
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Explicit crate identifier, target pattern, and offline isolation policy.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Crate Name (snake_case)</span>
                <input
                  type="text"
                  value={spec.project.name}
                  onChange={(e) => updateProject('name', e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Semver Version</span>
                <input
                  type="text"
                  value={spec.project.version}
                  onChange={(e) => updateProject('version', e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-700">Archetype</span>
                <select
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
                <span className="text-xs font-medium text-slate-700">Architecture Style</span>
                <select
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
                  Enforce offline_only=true
                </span>
                <span className="block text-xs text-slate-500">
                  Blocks network crates (reqwest, hyper, ureq, curl) during Stage 2 validation.
                </span>
              </div>
            </label>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                02. Red-Line Safety Shield
              </h2>
              <p className="mt-1 text-xs text-slate-500">
                Hard bounds, compiler lint directives, dependency lists, and secret checks.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  ['forbid_unsafe', 'Forbid unsafe_code'],
                  ['forbid_unwrap_in_app_logic', 'Forbid unwrap() / expect()'],
                  ['sanitize_inputs', 'Sanitize string inputs'],
                  ['forbid_hardcoded_secrets', 'Forbid hardcoded secrets'],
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
                Deterministic UI Palette & Grid Layout Slots
              </h2>
              <p className="text-xs text-slate-500">
                Emits ui/layout.css and ui/index.html directly from explicit hex tokens and pixel coordinates.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (spec.ui_layout_spec) {
                  onChange({ ...spec, ui_layout_spec: null });
                } else {
                  onChange({
                    ...spec,
                    ui_layout_spec: {
                      title: `${spec.project.name} UI`,
                      palette: {
                        primary: '#1D4ED8',
                        secondary: '#0F766E',
                        background: '#0F172A',
                        surface: '#1E293B',
                        text: '#F8FAFC',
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
                          id: 'main_panel',
                          role: 'main',
                          x: 0,
                          y: 64,
                          width: 1280,
                          height: 736,
                        },
                      ],
                    },
                  });
                }
              }}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
            >
              {spec.ui_layout_spec ? 'Disable UI Assets' : 'Enable UI Assets'}
            </button>
          </div>

          {spec.ui_layout_spec && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="block space-y-1">
                  <span className="text-xs font-medium text-slate-700">Window Title</span>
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
                  <span className="text-xs font-medium text-slate-700">Canvas Width (px)</span>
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
                  <span className="text-xs font-medium text-slate-700">Canvas Height (px)</span>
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

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
                {(['primary', 'secondary', 'background', 'surface', 'text'] as const).map(
                  (token) => (
                    <label key={token} className="block space-y-1.5">
                      <span className="text-xs font-medium capitalize text-slate-700">{token}</span>
                      <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5">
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
                    Grid Regions (px coordinates)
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
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Region
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-xs">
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
                              Delete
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
                Structured BlueprintSpec JSON
              </h2>
              <p className="text-xs text-slate-500">
                Inspect or edit the canonical JSON serialized specification directly.
              </p>
            </div>
            <button
              type="button"
              onClick={handleApplyRawJson}
              className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
            >
              Apply JSON to Studio
            </button>
          </div>
          {jsonError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
              {jsonError}
            </div>
          )}
          <textarea
            value={rawJsonText}
            onChange={(e) => setRawJsonText(e.target.value)}
            rows={22}
            spellCheck={false}
            className="code-editor w-full rounded-lg border border-slate-200 bg-slate-950 p-4 text-xs leading-relaxed text-slate-100 focus:border-blue-500 focus:outline-none"
          />
        </div>
      )}
    </div>
  );
};
