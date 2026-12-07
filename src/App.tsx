import { useEffect, useMemo, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Play } from 'lucide-react';
import { BlueprintEditor } from './components/BlueprintEditor';
import { CompanionAssistantBar } from './components/CompanionAssistantBar';
import { GeneratedCodePanel } from './components/GeneratedCodePanel';
import { SeedExtractorPanel } from './components/SeedExtractorPanel';
import { UiLayoutPreviewPanel } from './components/UiLayoutPreviewPanel';
import { WindowsExeBundlePanel } from './components/WindowsExeBundlePanel';
import { StudioAssistantPanel } from './components/StudioAssistantPanel';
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

type WorkspaceTab = 'blueprint' | 'seeds' | 'generated' | 'preview' | 'windows_exe' | 'assistant';

export default function App() {
  const [spec, setSpec] = useState<BlueprintSpec>(() => createTemplateBlueprint('en'));
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('blueprint');
  const [studioTheme, setStudioTheme] = useState<'light' | 'dark'>(() => {
    return (localStorage.getItem('drs_studio_theme') as 'light' | 'dark') || 'light';
  });
  const [accentColor, setAccentColor] = useState<string>(() => {
    return localStorage.getItem('drs_accent_color') || '#1d4ed8';
  });
  const [existingWorkspaceFiles, setExistingWorkspaceFiles] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [lastGeneration, setLastGeneration] = useState<GenerationResult>(() =>
    generateProject(createTemplateBlueprint('en')),
  );

  const lang: StudioLang = spec.project.language ?? 'en';
  const isAr = lang === 'ar';

  useEffect(() => {
    document.documentElement.setAttribute('data-studio-theme', studioTheme);
    document.documentElement.style.setProperty('--primary-color', accentColor);
  }, [studioTheme, accentColor]);

  const toggleStudioTheme = (mode: 'light' | 'dark') => {
    setStudioTheme(mode);
    localStorage.setItem('drs_studio_theme', mode);
  };

  const handleAccentChange = (hex: string) => {
    setAccentColor(hex);
    localStorage.setItem('drs_accent_color', hex);
  };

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
        { id: 'assistant', label: 'المساعد الذكي' },
      ]
    : [
        { id: 'blueprint', label: 'Blueprint' },
        { id: 'seeds', label: 'Seeds' },
        { id: 'generated', label: 'Generated' },
        { id: 'preview', label: 'UI Preview' },
        { id: 'windows_exe', label: 'Windows EXE' },
        { id: 'assistant', label: 'Assistant' },
      ];

  return (
    <div className="min-h-screen bg-[var(--bg-color)] text-[var(--text-color)] transition-colors duration-200">
      <header className="sticky top-0 z-20 flex items-center justify-between gap-6 border-b border-[var(--border-color)] bg-[var(--card-bg)] px-6 py-3.5 shadow-xs transition-colors duration-200">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('blueprint');
          }}
          className="text-base font-bold tracking-tight whitespace-nowrap shrink-0 flex items-center gap-2"
        >
          <span className="h-3 w-3 rounded-full bg-[var(--primary-color)] inline-block"></span>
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
                className={`whitespace-nowrap shrink-0 border-b-2 py-1 transition-all duration-200 ${
                  active
                    ? 'border-[var(--primary-color)] font-semibold text-[var(--text-color)]'
                    : 'border-transparent text-slate-500 hover:text-[var(--text-color)]'
                }`}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-2 py-1 text-xs">
            <span className="text-[11px] text-slate-500 font-medium">
              {isAr ? 'اللون:' : 'Accent:'}
            </span>
            {['#1d4ed8', '#0f766e', '#7c3aed', '#b91c1c', '#047857'].map((hex) => (
              <button
                key={hex}
                type="button"
                onClick={() => handleAccentChange(hex)}
                className={`h-4 w-4 rounded-full transition-transform ${
                  accentColor === hex ? 'scale-125 ring-2 ring-offset-1 ring-slate-400' : 'hover:scale-110'
                }`}
                style={{ backgroundColor: hex }}
                title={hex}
              />
            ))}
          </div>

          <button
            type="button"
            onClick={() => toggleStudioTheme(studioTheme === 'light' ? 'dark' : 'light')}
            className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-2.5 py-1.5 text-xs font-medium hover:opacity-80 transition-opacity"
            title={isAr ? 'تبديل المظهر' : 'Toggle theme'}
          >
            {studioTheme === 'light' ? '🌙' : '☀️'}
          </button>

          <button
            type="button"
            onClick={handlePrimaryGenerate}
            className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold text-white shadow-xs hover:opacity-90 transition-all transform active:scale-95 whitespace-nowrap shrink-0"
            style={{ backgroundColor: 'var(--primary-color)' }}
          >
            <Play className="h-3.5 w-3.5" />
            {isAr ? 'توليد المشروع' : 'Generate Project'}
          </button>
        </div>
      </header>

      <div className="md:hidden flex items-center gap-4 overflow-x-auto border-b border-[var(--border-color)] bg-[var(--card-bg)] px-4 py-2">
        {navItems.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setActiveTab(item.id)}
            className={`whitespace-nowrap shrink-0 text-xs font-medium py-1 ${
              activeTab === item.id ? 'text-[var(--primary-color)] underline underline-offset-4 font-semibold' : 'text-slate-500'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        dir={isAr ? 'rtl' : 'ltr'}
        className="mx-auto flex max-w-[1440px] flex-col gap-6 px-6 py-6 lg:flex-row animate-fade-in"
      >
        <aside className="w-full shrink-0 space-y-5 lg:w-[270px]">
          <section className="studio-card rounded-xl border p-4 space-y-3 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h1 dir="ltr" className="text-sm font-semibold truncate">
                {spec.project.name || 'unnamed_crate'}
              </h1>
              <div className="inline-flex rounded-md border border-[var(--border-color)] bg-[var(--bg-color)] p-0.5 text-[11px] font-semibold shrink-0">
                <button
                  type="button"
                  onClick={() => handleLanguageSwitch('en')}
                  className={`rounded px-2 py-0.5 transition-colors whitespace-nowrap ${
                    lang === 'en' ? 'bg-[var(--primary-color)] text-white' : 'text-slate-500 hover:text-[var(--text-color)]'
                  }`}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => handleLanguageSwitch('ar')}
                  className={`rounded px-2 py-0.5 transition-colors whitespace-nowrap ${
                    lang === 'ar' ? 'bg-[var(--primary-color)] text-white' : 'text-slate-500 hover:text-[var(--text-color)]'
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

          <section className="studio-card rounded-xl border p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold">
                {isAr ? 'المرحلة 2: مدقق القواعد' : 'Stage 2 Rule Validator'}
              </h2>
              <span dir="ltr" className="text-xs font-mono tabular-nums opacity-70">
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

          <section className="studio-card rounded-xl border p-4 space-y-2">
            <h2 className="text-xs font-semibold">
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
              className={`w-full rounded-lg border border-[var(--border-color)] px-3 py-2 text-xs font-medium hover:opacity-80 ${
                isAr ? 'text-right' : 'text-left'
              }`}
            >
              {isAr ? 'استعادة قالب المخزون الافتراضي' : 'Reset to Inventory CLI Template'}
            </button>
            <button
              type="button"
              onClick={loadSimulationPreset}
              className={`w-full rounded-lg border border-[var(--border-color)] px-3 py-2 text-xs font-medium hover:opacity-80 ${
                isAr ? 'text-right' : 'text-left'
              }`}
            >
              {isAr ? 'تحميل قالب نواة المحاكاة' : 'Load Simulation Core Preset'}
            </button>
            <button
              type="button"
              onClick={loadConflictDemo}
              className={`w-full rounded-lg border border-red-300 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-500/10 ${
                isAr ? 'text-right' : 'text-left'
              }`}
            >
              {isAr ? 'حقن تعارضات لاختبار المرحلة 2' : 'Inject Rule Conflicts (Test Stage 2)'}
            </button>
          </section>
        </aside>

        <main className="min-w-0 flex-1">
          {activeTab !== 'assistant' && (
            <CompanionAssistantBar
              stage={activeTab}
              spec={normalizedSpec}
              issues={liveReport.issues}
              repairReport={repairReport}
              lang={lang}
              onApplySpec={(next) => {
                setSpec(next);
                if (activeTab === 'generated' || activeTab === 'preview') {
                  runGenerate(next, existingWorkspaceFiles);
                }
              }}
              onOpenAssistant={() => setActiveTab('assistant')}
            />
          )}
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
          {activeTab === 'assistant' && (
            <StudioAssistantPanel spec={spec} lang={lang} onChange={setSpec} />
          )}
        </main>
      </div>
    </div>
  );
}
