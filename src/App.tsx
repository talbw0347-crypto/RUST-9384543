import { useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Play } from 'lucide-react';
import { BlueprintEditor } from './components/BlueprintEditor';
import { GeneratedCodePanel } from './components/GeneratedCodePanel';
import { SeedExtractorPanel } from './components/SeedExtractorPanel';
import { UiLayoutPreviewPanel } from './components/UiLayoutPreviewPanel';
import { WindowsExeBundlePanel } from './components/WindowsExeBundlePanel';
import { generateProject } from './engine/generator';
import { normalizeAndRepairBlueprint } from './engine/normalizer';
import {
  BlueprintSpec,
  EntitySpec,
  GenerationResult,
  StudioLang,
  UiLayoutSpec,
  createTemplateBlueprint,
} from './engine/types';
import { validateBlueprint } from './engine/validator';

type WorkspaceTab = 'blueprint' | 'seeds' | 'generated' | 'preview' | 'windows_exe';

export default function App() {
  const [spec, setSpec] = useState<BlueprintSpec>(() => createTemplateBlueprint('en'));
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('blueprint');
  const [existingWorkspaceFiles, setExistingWorkspaceFiles] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [lastGeneration, setLastGeneration] = useState<GenerationResult>(() =>
    generateProject(createTemplateBlueprint('en')),
  );

  const lang: StudioLang = spec.project.language ?? 'en';
  const isAr = lang === 'ar';

  const { spec: normalizedSpec, report: repairReport } = useMemo(
    () => normalizeAndRepairBlueprint(spec, lang),
    [spec, lang],
  );
  const liveReport = useMemo(
    () => validateBlueprint(normalizedSpec, lang),
    [normalizedSpec, lang],
  );
  const errorCount = liveReport.issues.filter((i) => i.severity === 'error').length;
  const warningCount = liveReport.issues.filter((i) => i.severity === 'warning').length;
  const semanticRepairCount = repairReport.notices.filter((n) => n.semantic_impact).length;

  const runGenerate = (targetSpec: BlueprintSpec = spec, workspace = existingWorkspaceFiles) => {
    const activeLang = targetSpec.project.language ?? 'en';
    const result = generateProject(targetSpec, workspace, activeLang);
    setLastGeneration(result);
    if (result.report.valid) {
      const nextMap = new Map<string, string>(workspace);
      for (const f of result.files) {
        nextMap.set(f.path, f.content);
      }
      setExistingWorkspaceFiles(nextMap);
    }
    return result;
  };

  const handleLanguageSwitch = (nextLang: StudioLang) => {
    const nextSpec: BlueprintSpec = {
      ...spec,
      project: { ...spec.project, language: nextLang },
    };
    setSpec(nextSpec);
    runGenerate(nextSpec, existingWorkspaceFiles);
  };

  const handlePrimaryGenerate = () => {
    runGenerate(spec, existingWorkspaceFiles);
    setActiveTab('generated');
  };

  const handleMergeSeedEntities = (incoming: EntitySpec[]) => {
    const existingNames = new Set(spec.entities.map((e) => e.name));
    const additions = incoming.filter((e) => !existingNames.has(e.name));
    if (additions.length === 0) return;
    const nextSpec: BlueprintSpec = {
      ...spec,
      entities: [...spec.entities, ...additions],
    };
    const activeLang: StudioLang = nextSpec.project.language ?? 'en';
    const { spec: normalizedMerged } = normalizeAndRepairBlueprint(nextSpec, activeLang);
    setSpec(normalizedMerged);
    setActiveTab('blueprint');
  };

  const handleApplyUiLayout = (ui: UiLayoutSpec) => {
    setSpec({ ...spec, ui_layout_spec: ui });
    setActiveTab('preview');
  };

  const handleSaveUserEdit = (filePath: string, editedContent: string) => {
    const nextMap = new Map(existingWorkspaceFiles);
    nextMap.set(filePath, editedContent);
    setExistingWorkspaceFiles(nextMap);
    setLastGeneration((prev) => ({
      ...prev,
      files: prev.files.map((f) =>
        f.path === filePath ? { ...f, content: editedContent } : f,
      ),
    }));
  };

  const loadSimulationPreset = () => {
    const sim = createTemplateBlueprint(lang);
    sim.project = {
      name: 'orbital_sim_core',
      version: '0.1.0',
      archetype: 'simulation_core',
      architecture_style: 'monolithic_clean',
      offline_only: true,
      language: lang,
    };
    sim.entities = [
      {
        name: 'BodyState',
        kind: 'struct',
        description: isAr
          ? 'إطار حالة فيزيائية حتمية'
          : 'Deterministic physics state frame',
        fields: [
          {
            name: 'body_id',
            field_type: 'String',
            required: true,
            constraints: {
              min_len: 1,
              max_len: 32,
              non_empty: true,
              range_min: null,
              range_max: null,
            },
          },
          {
            name: 'mass_kg',
            field_type: 'f64',
            required: true,
            constraints: {
              min_len: null,
              max_len: null,
              non_empty: false,
              range_min: 0.001,
              range_max: 1_000_000_000,
            },
          },
        ],
        variants: [],
      },
    ];
    sim.operations = [
      {
        name: 'advance_step',
        description: isAr
          ? 'تقديم خطوة المحاكاة الحتمية بمقدار dt ثانية'
          : 'Advance deterministic simulation frame by dt seconds',
        input_entity: 'BodyState',
        params: [{ name: 'dt_seconds', param_type: 'f64' }],
        output_type: 'f64',
        error_variant: 'SimulationBounds',
        preconditions: ['mass_kg > 0', 'dt_seconds is finite'],
        postconditions: ['returns updated kinetic energy'],
      },
    ];
    setSpec(sim);
    setExistingWorkspaceFiles(new Map());
    runGenerate(sim, new Map());
  };

  const loadConflictDemo = () => {
    const broken = createTemplateBlueprint(lang);
    broken.red_line_rules.allowed_dependencies = ['reqwest'];
    broken.red_line_rules.forbidden_dependencies = ['reqwest'];
    broken.entities[0].fields[1].constraints.range_min = 500;
    broken.entities[0].fields[1].constraints.range_max = 10;
    setSpec(broken);
    setActiveTab('blueprint');
  };

  const navItems: Array<{ id: WorkspaceTab; label: string }> = isAr
    ? [
        { id: 'blueprint', label: 'المخطط' },
        { id: 'seeds', label: 'البذور' },
        { id: 'generated', label: 'الكود المولّد' },
        { id: 'preview', label: 'معاينة الواجهة' },
        { id: 'windows_exe', label: 'ملف EXE' },
      ]
    : [
        { id: 'blueprint', label: 'Blueprint' },
        { id: 'seeds', label: 'Seeds' },
        { id: 'generated', label: 'Generated' },
        { id: 'preview', label: 'UI Preview' },
        { id: 'windows_exe', label: 'Windows EXE' },
      ];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-8 border-b border-slate-200 bg-white px-6 py-3.5">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('blueprint');
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          Deterministic Rust Studio
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-colors ${
                  active
                    ? 'border-blue-700 text-slate-900'
                    : 'border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={handlePrimaryGenerate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="h-3.5 w-3.5" />
            {isAr ? 'توليد المشروع' : 'Generate Project'}
          </button>
        </div>
      </header>

      <div className="md:hidden flex items-center gap-4 overflow-x-auto border-b border-slate-200 bg-white px-4 py-2">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`whitespace-nowrap shrink-0 text-xs font-medium py-1 ${
              activeTab === item.id ? 'text-blue-700 underline underline-offset-4' : 'text-slate-600'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        dir={isAr ? 'rtl' : 'ltr'}
        className="mx-auto flex max-w-[1440px] flex-col gap-6 px-6 py-6 lg:flex-row"
      >
        <aside className="w-full shrink-0 space-y-5 lg:w-[270px]">
          <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h1 dir="ltr" className="text-sm font-semibold text-slate-900 truncate">
                {spec.project.name || 'unnamed_crate'}
              </h1>
              <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-semibold shrink-0">
                <button
                  type="button"
                  onClick={() => handleLanguageSwitch('en')}
                  className={`rounded px-2 py-0.5 transition-colors whitespace-nowrap ${
                    lang === 'en' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => handleLanguageSwitch('ar')}
                  className={`rounded px-2 py-0.5 transition-colors whitespace-nowrap ${
                    lang === 'ar' ? 'bg-slate-900 text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  العربية
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
              <span dir="ltr">{spec.project.archetype}</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr">{spec.project.architecture_style}</span>
              <span aria-hidden="true">·</span>
              <span>
                {spec.entities.length} {isAr ? 'كيانات' : 'entities'}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {spec.operations.length} {isAr ? 'عمليات' : 'ops'}
              </span>
            </div>
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold text-slate-800">
                {isAr ? 'المرحلة 2: مدقق القواعد' : 'Stage 2 Rule Validator'}
              </h2>
              <span dir="ltr" className="text-xs font-mono tabular-nums text-slate-500">
                {errorCount}E / {warningCount}W
              </span>
            </div>

            {liveReport.issues.length === 0 ? (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5 text-xs font-medium text-emerald-800">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {isAr
                    ? 'تم اجتياز جميع قواعد الأمان والتعارض'
                    : 'All conflict & safety rules passed'}
                </span>
              </div>
            ) : (
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {liveReport.issues.map((issue, idx) => {
                  const isErr = issue.severity === 'error';
                  return (
                    <div
                      key={`${issue.code}-${idx}`}
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        isErr
                          ? 'border-red-200 bg-red-50 text-red-800'
                          : 'border-amber-200 bg-amber-50 text-amber-800'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 font-mono font-semibold">
                        {isErr ? (
                          <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        )}
                        <span>
                          {isAr ? (isErr ? 'خطأ' : 'تحذير') : issue.severity.toUpperCase()}{' '}
                          {issue.code}
                        </span>
                      </div>
                      <div dir="ltr" className="mt-1 font-mono text-[11px] opacity-85 break-all">
                        {issue.field}
                      </div>
                      <p className="mt-1 leading-snug">{issue.message}</p>
                    </div>
                  );
                })}
              </div>
            )}

            {repairReport.notices.length > 0 && (
              <div className="space-y-1.5 border-t border-slate-100 pt-2.5">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-700">
                  <span>{isAr ? 'التطبيع والإصلاح المسبق' : 'Pre-Check Normalization'}</span>
                  <span dir="ltr" className="font-mono tabular-nums text-slate-500">
                    {repairReport.repaired_count}
                    {semanticRepairCount > 0 ? ` (${semanticRepairCount}!)` : ''}
                  </span>
                </div>
                <div className="max-h-40 space-y-1.5 overflow-y-auto">
                  {repairReport.notices.map((notice, nIdx) => (
                    <div
                      key={`${notice.code}-${notice.field}-${nIdx}`}
                      className={`rounded-md border px-2.5 py-1.5 text-[11px] ${
                        notice.semantic_impact
                          ? 'border-amber-200 bg-amber-50 text-amber-900'
                          : 'border-slate-200 bg-slate-50 text-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1 font-mono font-semibold">
                        <span>{notice.code}</span>
                        {notice.semantic_impact && (
                          <span className="text-[10px]">
                            {isAr ? 'تغيير تسمية/بنية' : 'Review change'}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 leading-snug">{notice.message}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <h2 className="text-xs font-semibold text-slate-800">
              {isAr ? 'قوالب واختبارات القواعد' : 'Blueprints & Rule Tests'}
            </h2>
            <button
              type="button"
              onClick={() => {
                const tpl = createTemplateBlueprint(lang);
                setSpec(tpl);
                setExistingWorkspaceFiles(new Map());
                runGenerate(tpl, new Map());
              }}
              className={`w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 ${
                isAr ? 'text-right' : 'text-left'
              }`}
            >
              {isAr ? 'استعادة قالب المخزون الافتراضي' : 'Reset to Inventory CLI Template'}
            </button>
            <button
              type="button"
              onClick={loadSimulationPreset}
              className={`w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 ${
                isAr ? 'text-right' : 'text-left'
              }`}
            >
              {isAr ? 'تحميل قالب نواة المحاكاة' : 'Load Simulation Core Preset'}
            </button>
            <button
              type="button"
              onClick={loadConflictDemo}
              className={`w-full rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-red-700 hover:bg-red-50 ${
                isAr ? 'text-right' : 'text-left'
              }`}
            >
              {isAr ? 'حقن تعارضات لاختبار المرحلة 2' : 'Inject Rule Conflicts (Test Stage 2)'}
            </button>
          </section>
        </aside>

        <main className="min-w-0 flex-1">
          {activeTab === 'blueprint' && (
            <BlueprintEditor spec={spec} normalizedSpec={normalizedSpec} onChange={setSpec} />
          )}
          {activeTab === 'seeds' && (
            <SeedExtractorPanel
              spec={spec}
              onMergeEntities={handleMergeSeedEntities}
              onApplyUiLayout={handleApplyUiLayout}
            />
          )}
          {activeTab === 'generated' && (
            <GeneratedCodePanel
              crateName={spec.project.name}
              lang={lang}
              files={lastGeneration.files}
              totalPreservedBlocks={lastGeneration.totalPreservedBlocks}
              report={lastGeneration.report}
              preserveEnabled={spec.file_protection.preserve_user_blocks}
              onSaveUserEdit={handleSaveUserEdit}
              onRegenerate={() => runGenerate(spec, existingWorkspaceFiles)}
            />
          )}
          {activeTab === 'preview' && (
            <UiLayoutPreviewPanel spec={normalizedSpec} lang={lang} />
          )}
          {activeTab === 'windows_exe' && <WindowsExeBundlePanel lang={lang} />}
        </main>
      </div>
    </div>
  );
}
