import React, { useState } from 'react';
import { Upload, ShieldAlert, CheckCircle2 } from 'lucide-react';
import {
  extractEntitiesFromRust,
  extractEntitiesFromSchema,
  extractLayoutFromImageBytes,
} from '../engine/seedParser';
import { BlueprintSpec, EntitySpec, UiLayoutSpec } from '../engine/types';
import { validateSeedPathSafety } from '../engine/validator';

interface SeedExtractorPanelProps {
  spec: BlueprintSpec;
  onMergeEntities: (entities: EntitySpec[]) => void;
  onApplyUiLayout: (ui: UiLayoutSpec) => void;
}

const SAMPLE_RUST_SEED = `// Existing local Rust domain models
#[derive(Debug, Clone)]
pub struct TelemetryPacket {
    pub device_serial: String,
    pub sequence_no: u64,
    pub voltage_mv: i64,
    pub tags: Vec<String>,
    pub remark: Option<String>,
}

pub enum LinkState {
    Disconnected,
    Synchronized,
    Faulted,
}`;

const SAMPLE_SCHEMA_SEED = `[AuditEvent]
event_id: String
actor_code: String
severity_level: u64
archived: bool`;

export const SeedExtractorPanel: React.FC<SeedExtractorPanelProps> = ({
  spec,
  onMergeEntities,
  onApplyUiLayout,
}) => {
  const lang = spec.project.language ?? 'en';
  const isAr = lang === 'ar';

  const [rustText, setRustText] = useState<string>(SAMPLE_RUST_SEED);
  const [schemaText, setSchemaText] = useState<string>(SAMPLE_SCHEMA_SEED);
  const [extractedEntities, setExtractedEntities] = useState<EntitySpec[]>([]);
  const [extractedUi, setExtractedUi] = useState<UiLayoutSpec | null>(null);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [extractNote, setExtractNote] = useState<string | null>(null);
  const [seedPathInput, setSeedPathInput] = useState<string>('seeds/existing_models.rs');

  const pathCheckError = validateSeedPathSafety(seedPathInput, lang);

  const handleExtractRust = () => {
    try {
      const byteSize = new TextEncoder().encode(rustText).length;
      if (byteSize > spec.red_line_rules.max_input_bytes) {
        throw new Error(
          isAr
            ? `حجم الإدخال (${byteSize} بايت) يتجاوز الحد الأقصى (${spec.red_line_rules.max_input_bytes})`
            : `input (${byteSize} bytes) exceeds red_line_rules.max_input_bytes (${spec.red_line_rules.max_input_bytes})`,
        );
      }
      const entities = extractEntitiesFromRust(
        rustText,
        spec.red_line_rules.max_depth_or_items,
      );
      setExtractedEntities(entities);
      setExtractError(null);
      setExtractNote(
        isAr
          ? `تم استخراج ${entities.length} كيان حتمياً من كود Rust.`
          : `Extracted ${entities.length} entities deterministically from Rust source.`,
      );
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : 'Rust seed extraction failed');
    }
  };

  const handleExtractSchema = () => {
    try {
      const byteSize = new TextEncoder().encode(schemaText).length;
      if (byteSize > spec.red_line_rules.max_input_bytes) {
        throw new Error(
          isAr
            ? `حجم الإدخال (${byteSize} بايت) يتجاوز الحد الأقصى (${spec.red_line_rules.max_input_bytes})`
            : `input (${byteSize} bytes) exceeds red_line_rules.max_input_bytes (${spec.red_line_rules.max_input_bytes})`,
        );
      }
      const entities = extractEntitiesFromSchema(
        schemaText,
        spec.red_line_rules.max_depth_or_items,
      );
      setExtractedEntities(entities);
      setExtractError(null);
      setExtractNote(
        isAr
          ? `تم استخراج ${entities.length} كيان حتمياً من المخطط.`
          : `Extracted ${entities.length} entities deterministically from schema.`,
      );
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : 'Schema extraction failed');
    }
  };

  const handleLoadTextFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
    target: 'rust' | 'schema',
  ) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > spec.red_line_rules.max_input_bytes) {
      setExtractError(
        isAr
          ? `الملف '${file.name}' (${file.size} بايت) يتجاوز max_input_bytes (${spec.red_line_rules.max_input_bytes}).`
          : `File '${file.name}' (${file.size} bytes) exceeds max_input_bytes (${spec.red_line_rules.max_input_bytes}).`,
      );
      return;
    }
    const text = await file.text();
    if (target === 'rust') setRustText(text);
    else setSchemaText(text);
    setExtractError(null);
    e.target.value = '';
  };

  const handleImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > spec.red_line_rules.max_input_bytes) {
        throw new Error(
          isAr
            ? `الصورة '${file.name}' (${file.size} بايت) تتجاوز max_input_bytes (${spec.red_line_rules.max_input_bytes}).`
            : `Image '${file.name}' (${file.size} bytes) exceeds max_input_bytes (${spec.red_line_rules.max_input_bytes}).`,
        );
      }
      const buf = new Uint8Array(await file.arrayBuffer());
      const ui = extractLayoutFromImageBytes(
        buf,
        spec.project.name,
        spec.red_line_rules.max_depth_or_items,
      );
      setExtractedUi(ui);
      setExtractError(null);
      setExtractNote(
        isAr
          ? `تم اشتقاق تخطيط ${ui.canvas_width}x${ui.canvas_height} من '${file.name}'.`
          : `Derived ${ui.canvas_width}x${ui.canvas_height} layout from '${file.name}'.`,
      );
    } catch (err) {
      setExtractError(err instanceof Error ? err.message : 'Image header parse error');
    }
    e.target.value = '';
  };

  const handleSamplePpmBuffer = () => {
    const header = new TextEncoder().encode('P6\n1280 720\n255\n');
    const pixels = new Uint8Array([
      15, 23, 42,
      30, 41, 59,
      29, 78, 216,
      15, 118, 110,
      248, 250, 252,
    ]);
    const combined = new Uint8Array(header.length + pixels.length);
    combined.set(header, 0);
    combined.set(pixels, header.length);
    const ui = extractLayoutFromImageBytes(
      combined,
      isAr ? `لوحة ألوان ${spec.project.name}` : `${spec.project.name} Palette`,
      spec.red_line_rules.max_depth_or_items,
    );
    setExtractedUi(ui);
    setExtractError(null);
    setExtractNote(
      isAr
        ? 'تم تحليل بايتات PPM P6 النموذجية واستخراج لوحة الألوان وتخطيط من 4 مناطق.'
        : 'Parsed synthetic binary PPM P6 buffer into palette and 4-region layout.',
    );
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isAr
                  ? '01. مستخرج الكيانات من ملفات Rust (.rs)'
                  : '01. Rust Struct & Enum Seed Extractor'}
              </h2>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'محلل حتمي للأقواس والرموز من ملفات .rs المحلية بدون ذكاء اصطناعي.'
                  : 'Deterministic token/brace parser for local .rs files (zero AI).'}
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0">
              <Upload className="h-3.5 w-3.5" />
              {isAr ? 'تحميل .rs' : 'Load .rs'}
              <input
                type="file"
                accept=".rs,text/plain"
                className="hidden"
                onChange={(e) => handleLoadTextFile(e, 'rust')}
              />
            </label>
          </div>
          <textarea
            dir="ltr"
            value={rustText}
            onChange={(e) => setRustText(e.target.value)}
            rows={11}
            spellCheck={false}
            className="code-editor w-full rounded-lg border border-slate-200 bg-slate-950 p-3.5 text-left text-xs text-slate-100 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleExtractRust}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {isAr ? 'استخراج الكيانات من Rust' : 'Extract Entities from Rust'}
          </button>
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {isAr
                  ? '02. مستخرج مخططات JSON / Key-Value'
                  : '02. JSON / Key-Value Schema Seed Extractor'}
              </h2>
              <p className="text-xs text-slate-500">
                {isAr
                  ? 'يدعم صيغة [EntityName] أو مصفوفات كيانات JSON.'
                  : 'Supports [EntityName] key-value blocks or JSON entity arrays.'}
              </p>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0">
              <Upload className="h-3.5 w-3.5" />
              {isAr ? 'تحميل مخطط' : 'Load Schema'}
              <input
                type="file"
                accept=".json,.txt,.schema,.toml"
                className="hidden"
                onChange={(e) => handleLoadTextFile(e, 'schema')}
              />
            </label>
          </div>
          <textarea
            dir="ltr"
            value={schemaText}
            onChange={(e) => setSchemaText(e.target.value)}
            rows={11}
            spellCheck={false}
            className="code-editor w-full rounded-lg border border-slate-200 bg-slate-950 p-3.5 text-left text-xs text-slate-100 focus:outline-none"
          />
          <button
            type="button"
            onClick={handleExtractSchema}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {isAr ? 'استخراج الكيانات من المخطط' : 'Extract Entities from Schema'}
          </button>
        </section>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {isAr
                ? '03. مستخرج ترويسة الصور والألوان الثنائية'
                : '03. Binary Image Header & Palette Extractor'}
            </h2>
            <p className="text-xs text-slate-500">
              {isAr
                ? 'يقرأ ترويسات PPM P6 و BMP 24-bit و PNG IHDR لاستخراج الألوان وتخطيط المناطق حتمياً.'
                : 'Reads raw PPM P6, 24-bit BMP, or PNG IHDR headers to compute deterministic colors and regions.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0">
              <Upload className="h-3.5 w-3.5" />
              {isAr ? 'رفع PPM / BMP / PNG' : 'Upload PPM / BMP / PNG'}
              <input
                type="file"
                accept=".ppm,.bmp,.png"
                className="hidden"
                onChange={handleImageFile}
              />
            </label>
            <button
              type="button"
              onClick={handleSamplePpmBuffer}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {isAr ? 'تحليل عينة PPM P6 ثنائية' : 'Parse Sample PPM P6 Buffer'}
            </button>
          </div>

          {extractedUi && (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-900 tabular-nums">
                  {extractedUi.canvas_width} × {extractedUi.canvas_height} px ·{' '}
                  {extractedUi.regions.length} {isAr ? 'مناطق' : 'regions'}
                </span>
                <button
                  type="button"
                  onClick={() => onApplyUiLayout(extractedUi)}
                  className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  {isAr ? 'اعتماد تخطيط الواجهة' : 'Apply to Blueprint UI'}
                </button>
              </div>
              <div className="grid grid-cols-5 gap-2" dir="ltr">
                {(['primary', 'secondary', 'background', 'surface', 'text'] as const).map(
                  (token) => (
                    <div key={token} className="space-y-1">
                      <div
                        className="h-7 w-full rounded border border-slate-300"
                        style={{ backgroundColor: extractedUi.palette[token] }}
                      />
                      <span className="block font-mono text-[11px] text-slate-700">
                        {extractedUi.palette[token]}
                      </span>
                    </div>
                  ),
                )}
              </div>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {isAr
                ? '04. حارس المسارات ومنع اجتياز المجلدات'
                : '04. Seed Path Traversal & Size Guard'}
            </h2>
            <p className="text-xs text-slate-500">
              {isAr
                ? 'يفحص المسارات النسبية قبل القراءة (يرفض .. والمسارات المطلقة والروابط الرمزية).'
                : 'Verifies relative seed paths before disk read (rejects .. traversal and root prefixes).'}
            </p>
          </div>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-700">
              {isAr ? 'اختبار مسار بذرة نسبي' : 'Test Seed Relative Path'}
            </span>
            <input
              dir="ltr"
              type="text"
              value={seedPathInput}
              onChange={(e) => setSeedPathInput(e.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </label>
          {pathCheckError ? (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-700">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{pathCheckError}</span>
            </div>
          ) : (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                {isAr
                  ? 'مسار نسبي آمن داخل مجلد الأساس (الحد الأقصى للحجم: '
                  : 'Safe relative seed path within base directory (max_input_bytes: '}
                <span className="tabular-nums font-mono">
                  {spec.red_line_rules.max_input_bytes.toLocaleString()}
                </span>
                {isAr ? ' بايت).' : ' bytes).'}
              </span>
            </div>
          )}
        </section>
      </div>

      {extractError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700">
          {extractError}
        </div>
      )}

      {extractNote && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm font-medium text-slate-900">{extractNote}</p>
            {extractedEntities.length > 0 && (
              <button
                type="button"
                onClick={() => onMergeEntities(extractedEntities)}
                className="rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                {isAr
                  ? `دمج ${extractedEntities.length} كيانات في المخطط`
                  : `Merge ${extractedEntities.length} Entities into Blueprint`}
              </button>
            )}
          </div>
          {extractedEntities.length > 0 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2" dir="ltr">
              {extractedEntities.map((ent) => (
                <div
                  key={ent.name}
                  className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-left"
                >
                  <div className="font-mono font-semibold text-slate-900">
                    {ent.kind} {ent.name}
                  </div>
                  <div className="mt-1.5 font-mono text-slate-600">
                    {ent.kind === 'struct'
                      ? ent.fields.map((f) => `${f.name}: ${f.field_type}`).join(' · ')
                      : ent.variants.join(' · ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
