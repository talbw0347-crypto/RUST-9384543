import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BlueprintSpec, StudioLang } from '../engine/types';
import {
  renderProjectUiCss,
  renderProjectUiHtml,
  renderProjectUiJs,
  resolveUiRtl,
} from '../engine/generator';
import { normalizeAndRepairBlueprint } from '../engine/normalizer';

interface UiLayoutPreviewPanelProps {
  spec: BlueprintSpec;
  lang: StudioLang;
}

type PreviewTab = 'live' | 'schematic' | 'html' | 'css' | 'js';

const PREVIEW_STORAGE_PREFIX = 'drs_preview:';

export const UiLayoutPreviewPanel: React.FC<UiLayoutPreviewPanelProps> = ({ spec, lang }) => {
  const isAr = lang === 'ar';
  const normalizedSpec = useMemo(
    () => normalizeAndRepairBlueprint(spec, lang).spec,
    [spec, lang],
  );
  const ui = normalizedSpec.ui_layout_spec;
  const [viewMode, setViewMode] = useState<PreviewTab>('live');
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const expectedStorageKey = `drs_app_state_${normalizedSpec.project.name}`;

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) {
        return;
      }
      const data = event.data as {
        type?: unknown;
        key?: unknown;
        payload?: unknown;
      } | null;
      if (
        !data ||
        data.type !== 'drs-preview-save' ||
        typeof data.key !== 'string' ||
        data.key !== expectedStorageKey ||
        !data.payload ||
        typeof data.payload !== 'object'
      ) {
        return;
      }
      try {
        const serialized = JSON.stringify(data.payload);
        if (serialized.length <= 2_000_000) {
          window.localStorage.setItem(`${PREVIEW_STORAGE_PREFIX}${data.key}`, serialized);
        }
      } catch {
        // Ignore storage quota or private browsing errors
      }
    };

    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, [expectedStorageKey]);

  const generatedAssets = useMemo(() => {
    if (!ui) return null;
    const html = renderProjectUiHtml(normalizedSpec, ui, lang);
    const css = renderProjectUiCss(normalizedSpec, ui, lang);
    const js = renderProjectUiJs(normalizedSpec, ui, lang);

    let initialStateScript = '';
    if (viewMode === 'live') {
      try {
        const saved = window.localStorage.getItem(`${PREVIEW_STORAGE_PREFIX}${expectedStorageKey}`);
        if (saved) {
          const parsed: unknown = JSON.parse(saved);
          if (parsed && typeof parsed === 'object') {
            const safeJson = JSON.stringify(parsed).replace(/</g, '\\u003c');
            initialStateScript = `<script>try{window.__DRS_INITIAL_STATE__=${safeJson};}catch(_e){}</script>\n`;
          }
        }
      } catch {
        // Ignore invalid cached preview state
      }
    }

    // For browser sandbox preview only, inline the locally generated CSS and JS so zero network requests occur.
    const inlinedPreviewDoc = html
      .replace('<link rel="stylesheet" href="layout.css" />', `<style>\n${css}\n</style>`)
      .replace(
        '<script src="app.js" defer></script>',
        `${initialStateScript}<script>\n${js}\n</script>`,
      );
    return { html, css, js, inlinedPreviewDoc };
  }, [normalizedSpec, ui, lang, viewMode, expectedStorageKey]);

  if (!ui || !generatedAssets) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-800">
          {isAr ? 'الواجهة غير مفعّلة' : 'UI disabled'}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          {isAr ? 'فعّل الواجهة من تبويب المخطط.' : 'Enable it in Blueprint settings.'}
        </p>
      </div>
    );
  }

  const maxPreviewWidth = 920;
  const scale = Math.min(1, maxPreviewWidth / Math.max(1, ui.canvas_width));
  const scaledHeight = Math.round(ui.canvas_height * scale);
  const rtl = resolveUiRtl(spec, ui, lang);

  const tabs: Array<{ id: PreviewTab; label: string }> = [
    { id: 'live', label: isAr ? 'المعاينة' : 'Preview' },
    { id: 'schematic', label: isAr ? 'التخطيط والألوان' : 'Layout & Colors' },
    { id: 'html', label: 'HTML' },
    { id: 'css', label: 'CSS' },
    { id: 'js', label: 'JS' },
  ];

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-semibold text-slate-900">{ui.title}</h2>
            {!ui.enabled && (
              <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 whitespace-nowrap shrink-0">
                {isAr ? 'غير مفعّل في التصدير' : 'Disabled on export'}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setViewMode(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                  viewMode === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {viewMode === 'live' && (
          <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
            <iframe
              ref={iframeRef}
              title={ui.title}
              sandbox="allow-scripts allow-downloads"
              srcDoc={generatedAssets.inlinedPreviewDoc}
              className="h-[680px] w-full bg-white"
            />
          </div>
        )}

        {viewMode === 'schematic' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
              <p className="text-xs text-slate-600 tabular-nums">
                {isAr
                  ? `${ui.layout_preset} · ${ui.theme_mode} · ${ui.canvas_width}×${ui.canvas_height} · ${rtl ? 'RTL' : 'LTR'}`
                  : `${ui.layout_preset} · ${ui.theme_mode} · ${ui.canvas_width}×${ui.canvas_height} px · ${rtl ? 'RTL' : 'LTR'}`}
              </p>
              <div className="flex flex-wrap items-center gap-3" dir="ltr">
                {(['primary', 'secondary', 'background', 'surface', 'text', 'border'] as const).map(
                  (token) => (
                    <div key={token} className="flex items-center gap-1.5 text-xs">
                      <span
                        className="inline-block h-4 w-4 rounded border border-slate-300"
                        style={{ backgroundColor: ui.palette[token] }}
                        title={token}
                      />
                      <span className="font-mono text-slate-600">{ui.palette[token]}</span>
                    </div>
                  ),
                )}
              </div>
            </div>

            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-100 p-4">
              <div
                dir={rtl ? 'rtl' : 'ltr'}
                className="relative mx-auto overflow-hidden rounded border border-slate-300 shadow-sm"
                style={{
                  width: `${Math.round(ui.canvas_width * scale)}px`,
                  height: `${scaledHeight}px`,
                  backgroundColor: ui.palette.background,
                  color: ui.palette.text,
                  textAlign: rtl ? 'right' : 'left',
                }}
              >
                {ui.regions.map((region) => (
                  <div
                    key={region.id}
                    style={{
                      position: 'absolute',
                      left: `${Math.round(region.x * scale)}px`,
                      top: `${Math.round(region.y * scale)}px`,
                      width: `${Math.round(region.width * scale)}px`,
                      height: `${Math.round(region.height * scale)}px`,
                      backgroundColor: ui.palette.surface,
                      borderColor:
                        region.role === 'header' ? ui.palette.primary : ui.palette.border,
                      borderStyle: 'solid',
                      borderWidth: region.role === 'header' ? '1px 1px 2px 1px' : '1px',
                      padding: '8px',
                    }}
                    className="overflow-hidden"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs font-medium">
                      <span className="truncate font-mono">{region.id}</span>
                      <span className="shrink-0 opacity-75">{region.role}</span>
                    </div>
                    <div className="mt-1 font-mono text-[10px] opacity-65 tabular-nums" dir="ltr">
                      ({region.x}, {region.y}) · {region.width}×{region.height}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {(viewMode === 'html' || viewMode === 'css' || viewMode === 'js') && (
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div
              dir="ltr"
              className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-mono font-semibold text-slate-800"
            >
              {viewMode === 'html'
                ? 'ui/index.html'
                : viewMode === 'css'
                  ? 'ui/layout.css'
                  : 'ui/app.js'}
            </div>
            <pre
              dir="ltr"
              className="max-h-[520px] overflow-auto bg-slate-950 p-4 text-xs leading-relaxed text-slate-100 text-left"
            >
              {viewMode === 'html'
                ? generatedAssets.html
                : viewMode === 'css'
                  ? generatedAssets.css
                  : generatedAssets.js}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
};
