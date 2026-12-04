import React from 'react';
import { UiLayoutSpec } from '../engine/types';
import { renderUiCss } from '../engine/generator';

interface UiLayoutPreviewPanelProps {
  ui: UiLayoutSpec | null;
}

export const UiLayoutPreviewPanel: React.FC<UiLayoutPreviewPanelProps> = ({ ui }) => {
  if (!ui) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-800">
          No UI layout specification configured.
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Enable UI Assets under Blueprint &rarr; 04. UI Layout, or derive a palette from an image in Seeds.
        </p>
      </div>
    );
  }

  const maxPreviewWidth = 920;
  const scale = Math.min(1, maxPreviewWidth / Math.max(1, ui.canvas_width));
  const scaledHeight = Math.round(ui.canvas_height * scale);
  const cssOutput = renderUiCss(ui);

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{ui.title}</h2>
            <p className="text-xs text-slate-500 tabular-nums">
              Canvas {ui.canvas_width} × {ui.canvas_height} px · {ui.regions.length} grid regions ·
              Preview scale {Math.round(scale * 100)}%
            </p>
          </div>
          <div className="flex items-center gap-3">
            {(['primary', 'secondary', 'background', 'surface', 'text'] as const).map((token) => (
              <div key={token} className="flex items-center gap-1.5 text-xs">
                <span
                  className="inline-block h-4 w-4 rounded border border-slate-300"
                  style={{ backgroundColor: ui.palette[token] }}
                />
                <span className="font-mono text-slate-600">{ui.palette[token]}</span>
              </div>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-slate-100 p-4">
          <div
            className="relative mx-auto overflow-hidden rounded border border-slate-300 shadow-sm"
            style={{
              width: `${Math.round(ui.canvas_width * scale)}px`,
              height: `${scaledHeight}px`,
              backgroundColor: ui.palette.background,
              color: ui.palette.text,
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
                    region.role === 'header' ? ui.palette.primary : ui.palette.secondary,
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
                <div className="mt-1 font-mono text-[10px] opacity-65 tabular-nums">
                  ({region.x}, {region.y}) · {region.width}×{region.height}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-mono font-semibold text-slate-800">
          Generated ui/layout.css
        </div>
        <pre className="max-h-72 overflow-auto bg-slate-950 p-4 text-xs leading-relaxed text-slate-100">
          {cssOutput}
        </pre>
      </div>
    </div>
  );
};
