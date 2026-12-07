import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Layers,
  Palette,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Wrench,
} from 'lucide-react';
import {
  BACKGROUND_PREFERENCE_OPTIONS,
  IntakeAdvancedOverrides,
  IntakeBuildResult,
  MOTION_STYLE_OPTIONS,
  ProjectIntakeReport,
  RECORD_NATURE_OPTIONS,
  UI_STYLE_OPTIONS,
  buildBlueprintFromIntakeReport,
  buildDefaultIntakeReport,
} from '../engine/projectIntake';
import {
  BehaviorProfile,
  BlueprintSpec,
  DeletePolicy,
  RecordNumberingMode,
  StudioLang,
  UiDensity,
  UiFontScale,
} from '../engine/types';

interface ProjectIntakeReportFormProps {
  lang: StudioLang;
  onApplyBlueprint: (spec: BlueprintSpec) => void;
  onOpenTechnicalEditor?: () => void;
}

export const ProjectIntakeReportForm: React.FC<ProjectIntakeReportFormProps> = ({
  lang,
  onApplyBlueprint,
  onOpenTechnicalEditor,
}) => {
  const isAr = lang === 'ar';
  const [report, setReport] = useState<ProjectIntakeReport>(() => buildDefaultIntakeReport(lang));
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [lastResult, setLastResult] = useState<IntakeBuildResult | null>(null);

  useEffect(() => {
    setReport((prev) => ({ ...prev, language: lang }));
  }, [lang]);

  const updateReport = <K extends keyof ProjectIntakeReport>(
    key: K,
    value: ProjectIntakeReport[K],
  ) => {
    setReport((prev) => ({ ...prev, [key]: value }));
  };

  const updateAdvanced = <K extends keyof IntakeAdvancedOverrides>(
    key: K,
    value: IntakeAdvancedOverrides[K],
  ) => {
    setReport((prev) => ({
      ...prev,
      advancedOverrides: {
        ...(prev.advancedOverrides ?? {}),
        [key]: value,
      },
    }));
  };

  const handleResetDefaults = () => {
    setReport(buildDefaultIntakeReport(lang));
    setLastResult(null);
  };

  const handleApplyReport = (e: React.FormEvent) => {
    e.preventDefault();
    const result = buildBlueprintFromIntakeReport(report);
    setLastResult(result);
    if (result.validationReport.valid) {
      onApplyBlueprint(result.spec);
    }
  };

  const adv = report.advancedOverrides ?? {};

  return (
    <form onSubmit={handleApplyReport} className="space-y-6">
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-blue-600" />
              <h2 className="text-base font-semibold text-slate-900">
                {isAr
                  ? 'تقرير المشروع الوصفي (بدون تعقيد برمجي)'
                  : 'Guided Project Report (Plain-Language Setup)'}
              </h2>
            </div>
            <p className="text-xs text-slate-600">
              {isAr
                ? 'أجب بلغة بسيطة عن فكرة مشروعك، طبيعة السجلات، والأسلوب البصري المطلوب؛ وسيقوم المحرك الحتمي بتجهيز المخطط وفحصه تلقائياً أوفلاين 100%.'
                : 'Describe your project goal, record style, and visual feel in plain language; the offline deterministic engine converts and validates it into a Rust blueprint.'}
            </p>
          </div>
          {onOpenTechnicalEditor && (
            <button
              type="button"
              onClick={onOpenTechnicalEditor}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              <Wrench className="h-3.5 w-3.5" />
              {isAr ? 'فتح التعديل الهندسي الدقيق' : 'Open Engineering Slots'}
            </button>
          )}
        </div>

        {/* Section 1: Idea & Basics */}
        <div className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            {isAr ? '1. فكرة المشروع والهوية' : '1. Project Concept & Identity'}
          </h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-800">
                {isAr ? 'اسم أو عنوان المشروع' : 'Project Title'}
              </span>
              <input
                type="text"
                dir="auto"
                value={report.projectTitle}
                onChange={(e) => updateReport('projectTitle', e.target.value)}
                placeholder={
                  isAr ? 'مثال: نظام متابعة المبيعات والمخزون' : 'e.g. Offline Inventory Tracker'
                }
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
              <span className="block text-[11px] text-slate-500">
                {isAr
                  ? 'يُحوَّل تلقائياً إلى اسم حزمة Rust قياسي وعنوان للواجهة.'
                  : 'Automatically formatted into a valid Rust crate name and UI header.'}
              </span>
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-800">
                  {isAr ? 'عدد السجلات التجريبية (0-50)' : 'Sample Seed Records (0-50)'}
                </span>
                <input
                  type="number"
                  dir="ltr"
                  min={0}
                  max={50}
                  value={report.seedCount}
                  onChange={(e) =>
                    updateReport(
                      'seedCount',
                      Math.max(0, Math.min(50, Number.parseInt(e.target.value, 10) || 0)),
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none tabular-nums"
                />
                <span className="block text-[11px] text-slate-500">
                  {isAr ? 'تظهر بأرقام عادية (0-9).' : 'Generated using standard 0-9 digits.'}
                </span>
              </label>

              <label className="flex flex-col justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 cursor-pointer">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={report.enableUi}
                    onChange={(e) => updateReport('enableUi', e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300 text-blue-600"
                  />
                  <span className="text-xs font-semibold text-slate-800">
                    {isAr ? 'تضمين واجهة محلية' : 'Include Local UI'}
                  </span>
                </div>
                <span className="text-[11px] text-slate-500">
                  {isAr
                    ? 'توليد شاشات تفاعلية متكاملة أوفلاين.'
                    : 'Generate interactive offline HTML/CSS/JS screens.'}
                </span>
              </label>
            </div>
          </div>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-800">
              {isAr ? 'اشرح فكرة المشروع بإيجاز' : 'Briefly describe what your app should manage'}
            </span>
            <textarea
              rows={2}
              dir="auto"
              value={report.projectIdea}
              onChange={(e) => updateReport('projectIdea', e.target.value)}
              placeholder={
                isAr
                  ? 'مثال: تتبّع المنتجات والعملاء محلياً مع تنبيه تلقائي عند انخفاض المخزون...'
                  : 'e.g. Track inventory items, suppliers, and sales locally with stock warnings...'
              }
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
            />
          </label>
        </div>
      </section>

      {/* Section 2: Nature of records & operations */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-blue-600" />
          <h3 className="text-sm font-semibold text-slate-900">
            {isAr ? '2. طبيعة السجلات والعمليات الأساسية' : '2. Nature of Records & Operations'}
          </h3>
        </div>
        <p className="text-xs text-slate-600">
          {isAr
            ? 'اختر القالب الأقرب لطبيعة بياناتك؛ سيضبط المحرك الكيانات والعلاقات والقواعد الأمنية المناسبة تلقائياً.'
            : 'Pick the domain pattern closest to your workflow; entities, relations, and validation rules are wired automatically.'}
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {RECORD_NATURE_OPTIONS.map((opt) => {
            const active = report.recordNature === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => updateReport('recordNature', opt.id)}
                className={`rounded-xl border p-3.5 text-start transition-all ${
                  active
                    ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                    : 'border-slate-200 bg-slate-50/60 hover:bg-white hover:border-slate-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-slate-900">
                    {isAr ? opt.label_ar : opt.label_en}
                  </span>
                  {active && <CheckCircle2 className="h-4 w-4 text-blue-600 shrink-0" />}
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                  {isAr ? opt.description_ar : opt.description_en}
                </p>
              </button>
            );
          })}
        </div>

        <label className="block space-y-1.5 pt-1">
          <span className="text-xs font-medium text-slate-800">
            {isAr
              ? 'إضافات اختيارية (اذكر أي كيان أو عملية إضافية بلغة طبيعية)'
              : 'Optional Additions (mention any extra record or action in plain words)'}
          </span>
          <input
            type="text"
            dir="auto"
            value={report.extraRecordsNote}
            onChange={(e) => updateReport('extraRecordsNote', e.target.value)}
            placeholder={
              isAr
                ? 'مثال اختياري: أضف كيان مورد يشمل الاسم والهاتف مع عملية تسجيل مورد'
                : 'Optional example: entity Supplier having name and phone, plus create Supplier'
            }
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
          />
        </label>
      </section>

      {/* Section 3: Visual & Motion preferences with short inline explanations */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex items-center gap-2">
          <Palette className="h-4 w-4 text-blue-600" />
          <h3 className="text-sm font-semibold text-slate-900">
            {isAr
              ? '3. التصور البصري ولون الخلفية ونوع الحركة (مع شرح مدمج)'
              : '3. Visual Layout, Background & Motion Feel (With Built-in Notes)'}
          </h3>
        </div>

        {/* UI Style */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-800">
            {isAr ? 'أسلوب تنظيم الواجهة' : 'Interface Layout Style'}
          </span>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {UI_STYLE_OPTIONS.map((opt) => {
              const active = report.uiStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateReport('uiStyle', opt.id)}
                  className={`rounded-lg border p-3 text-start transition-all ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      {isAr ? opt.label_ar : opt.label_en}
                    </span>
                    <span dir="ltr" className="font-mono text-[10px] text-slate-400">
                      {opt.id}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-600">
                    {isAr ? opt.description_ar : opt.description_en}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Background preference */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-800">
            {isAr ? 'لون الخلفية المفضّل' : 'Preferred Background Color'}
          </span>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {BACKGROUND_PREFERENCE_OPTIONS.map((opt) => {
              const active = report.backgroundPreference === opt.id;
              const previewBg =
                opt.id === 'custom_bg' ? report.customBackgroundHex || opt.swatchBg : opt.swatchBg;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateReport('backgroundPreference', opt.id)}
                  className={`rounded-lg border p-3 text-start transition-all ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="h-5 w-5 rounded-md border border-black/15 shrink-0 flex items-center justify-center"
                      style={{ backgroundColor: previewBg }}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: opt.swatchPrimary }}
                      />
                    </span>
                    <span className="text-xs font-semibold text-slate-900">
                      {isAr ? opt.label_ar : opt.label_en}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                    {isAr ? opt.description_ar : opt.description_en}
                  </p>
                </button>
              );
            })}
          </div>

          {report.backgroundPreference === 'custom_bg' && (
            <div className="mt-2 flex flex-wrap items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
              <span className="text-xs font-medium text-slate-700">
                {isAr ? 'اختر لون الخلفية المخصص:' : 'Pick custom background color:'}
              </span>
              <input
                type="color"
                value={
                  /^#[0-9a-fA-F]{6}$/.test(report.customBackgroundHex)
                    ? report.customBackgroundHex
                    : '#0F172A'
                }
                onChange={(e) => updateReport('customBackgroundHex', e.target.value.toUpperCase())}
                className="h-8 w-10 cursor-pointer rounded border border-slate-300 bg-transparent p-0"
              />
              <input
                type="text"
                dir="ltr"
                value={report.customBackgroundHex}
                onChange={(e) => updateReport('customBackgroundHex', e.target.value)}
                placeholder="#0F172A"
                className="w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-900"
              />
              <span className="text-[11px] text-slate-500">
                {isAr
                  ? 'سيتم حساب تباين النص والبطاقات تلقائياً (فاتح أو داكن) لضمان وضوح القراءة.'
                  : 'Text and surface contrast are automatically calibrated for readability.'}
              </span>
            </div>
          )}
        </div>

        {/* Motion / Animation preference */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-slate-800">
            {isAr ? 'نوع الحركة (Animation)' : 'Motion & Animation Style'}
          </span>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {MOTION_STYLE_OPTIONS.map((opt) => {
              const active = report.motionStyle === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => updateReport('motionStyle', opt.id)}
                  className={`rounded-lg border p-3.5 text-start transition-all ${
                    active
                      ? 'border-blue-600 bg-blue-50/70 ring-1 ring-blue-600'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900">
                      {isAr ? opt.label_ar : opt.label_en}
                    </span>
                    <span dir="ltr" className="font-mono text-[10px] text-slate-400">
                      {opt.id}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                    {isAr ? opt.description_ar : opt.description_en}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Section 4: Optional & Collapsible Advanced Technical Settings */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-6 py-4 text-start hover:bg-slate-50 transition-colors"
        >
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="h-4 w-4 text-slate-600" />
            <div>
              <span className="block text-xs font-semibold text-slate-900">
                {isAr
                  ? 'خيارات تقنية متقدمة (اختيارية ومُعدّة افتراضياً بأمان)'
                  : 'Advanced Technical Options (Optional — Safe Defaults Active)'}
              </span>
              <span className="block text-[11px] text-slate-500">
                {isAr
                  ? 'يمكنك تجاهلها تماماً؛ فهي مضبوطة مسبقاً على سياسة الحماية الافتراضية والأرقام العادية (0-9).'
                  : 'You can safely leave these collapsed; safe integrity, numbering, and typography defaults are pre-configured.'}
              </span>
            </div>
          </div>
          {showAdvanced ? (
            <ChevronUp className="h-4 w-4 text-slate-500 shrink-0" />
          ) : (
            <ChevronDown className="h-4 w-4 text-slate-500 shrink-0" />
          )}
        </button>

        {showAdvanced && (
          <div className="border-t border-slate-100 bg-slate-50/60 p-6 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'ملف السلوك والأمان' : 'Behavior Profile'}
                </span>
                <select
                  value={adv.behaviorProfile ?? ''}
                  onChange={(e) =>
                    updateAdvanced(
                      'behaviorProfile',
                      (e.target.value || undefined) as BehaviorProfile | undefined,
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="">{isAr ? 'افتراضي حسب نوع المشروع' : 'Auto from Domain'}</option>
                  <option value="balanced">{isAr ? 'balanced (متوازن)' : 'balanced'}</option>
                  <option value="strict_audit">
                    {isAr ? 'strict_audit (تدقيق صارم)' : 'strict_audit'}
                  </option>
                  <option value="fast_entry">{isAr ? 'fast_entry (إدخال سريع)' : 'fast_entry'}</option>
                </select>
                <span className="block text-[11px] text-slate-500">
                  {isAr
                    ? 'strict_audit يشدد تأكيد العمليات والقيود.'
                    : 'strict_audit adds stricter safety confirmations.'}
                </span>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'سياسة حذف السجلات المرتبطة' : 'Linked Record Delete Policy'}
                </span>
                <select
                  value={adv.defaultDeletePolicy ?? ''}
                  onChange={(e) =>
                    updateAdvanced(
                      'defaultDeletePolicy',
                      (e.target.value || undefined) as DeletePolicy | undefined,
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="">{isAr ? 'الافتراضي الآمن (منع الخطأ)' : 'Safe Default'}</option>
                  <option value="restrict">{isAr ? 'restrict (منع الحذف إذا كان مستخدماً)' : 'restrict'}</option>
                  <option value="nullify">{isAr ? 'nullify (فك الارتباط بأمان)' : 'nullify'}</option>
                  <option value="cascade">{isAr ? 'cascade (حذف التوابع)' : 'cascade'}</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'نمط ترقيم السجلات (0-9)' : 'Record Numbering (0-9)'}
                </span>
                <select
                  value={adv.numberingMode ?? ''}
                  onChange={(e) =>
                    updateAdvanced(
                      'numberingMode',
                      (e.target.value || undefined) as RecordNumberingMode | undefined,
                    )
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="">{isAr ? 'افتراضي حسب القالب' : 'Template Default'}</option>
                  <option value="sequential">sequential (1, 2, 3...)</option>
                  <option value="padded_code">padded_code (REC-0001...)</option>
                  <option value="custom_prefix">custom_prefix</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'حجم الخط' : 'Font Scale'}
                </span>
                <select
                  value={adv.fontScale ?? 'medium'}
                  onChange={(e) => updateAdvanced('fontScale', e.target.value as UiFontScale)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="small">{isAr ? 'صغير (small)' : 'small'}</option>
                  <option value="medium">{isAr ? 'متوسط (medium)' : 'medium'}</option>
                  <option value="large">{isAr ? 'كبير (large)' : 'large'}</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'تباعد العناصر' : 'Spacing Density'}
                </span>
                <select
                  value={adv.density ?? 'comfortable'}
                  onChange={(e) => updateAdvanced('density', e.target.value as UiDensity)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="compact">{isAr ? 'مضغوط (compact)' : 'compact'}</option>
                  <option value="comfortable">{isAr ? 'مريح (comfortable)' : 'comfortable'}</option>
                  <option value="spacious">{isAr ? 'واسع (spacious)' : 'spacious'}</option>
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">
                  {isAr ? 'وحدة القياس الافتراضية' : 'Default Measurement Unit'}
                </span>
                <input
                  type="text"
                  dir="auto"
                  value={adv.defaultUnit ?? ''}
                  onChange={(e) => updateAdvanced('defaultUnit', e.target.value)}
                  placeholder={isAr ? 'مثال: قطعة / SAR / kg' : 'e.g. unit / USD / kg'}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                />
              </label>
            </div>

            <div className="flex items-center justify-between pt-2">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={adv.confirmDestructive ?? true}
                  onChange={(e) => updateAdvanced('confirmDestructive', e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
                />
                <span>
                  {isAr
                    ? 'طلب تأكيد قبل عمليات الحذف داخل التطبيق المولّد'
                    : 'Confirm destructive delete actions inside generated app'}
                </span>
              </label>
            </div>
          </div>
        )}
      </section>

      {/* Action bar & Validation status */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 px-5 py-4">
        <div className="space-y-0.5">
          {lastResult ? (
            <p
              className={`text-xs font-medium ${
                lastResult.validationReport.valid ? 'text-emerald-700' : 'text-red-700'
              }`}
            >
              {lastResult.summary}
            </p>
          ) : (
            <p className="text-xs text-slate-600">
              {isAr
                ? 'عند الضغط على الزر سيتم تحويل التقرير وفحصه بالمدقق الحتمي وتحديث الاستوديو فوراً.'
                : 'Applying converts the report, runs deterministic validation, and updates the studio blueprint immediately.'}
            </p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleResetDefaults}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            {isAr ? 'استعادة الافتراضي' : 'Reset'}
          </button>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 whitespace-nowrap"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {isAr ? 'اعتماد التقرير وبناء المخطط' : 'Apply Report & Build Blueprint'}
          </button>
        </div>
      </div>
    </form>
  );
};
