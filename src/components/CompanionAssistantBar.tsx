import React, { useState } from 'react';
import { Sparkles, ChevronDown, ChevronUp, ArrowUpRight, Send, Wrench } from 'lucide-react';
import {
  AssistantAction,
  StudioStage,
  applyAssistantAction,
  getCompanionSuggestions,
  processAssistantQuery,
} from '../engine/assistantEngine';
import { BlueprintSpec, RepairReport, StudioLang, ValidationIssue } from '../engine/types';

interface CompanionAssistantBarProps {
  stage: StudioStage;
  spec: BlueprintSpec;
  issues: ValidationIssue[];
  repairReport: RepairReport;
  lang: StudioLang;
  onApplySpec: (next: BlueprintSpec) => void;
  onOpenAssistant: () => void;
}

const STAGE_LABELS: Record<StudioStage, { en: string; ar: string }> = {
  blueprint: { en: 'Stage 1: Blueprint', ar: 'المرحلة 1: المخطط' },
  seeds: { en: 'Seeds Extractor', ar: 'استخراج البذور' },
  generated: { en: 'Generated Code', ar: 'الكود المولّد' },
  preview: { en: 'UI Preview', ar: 'معاينة الواجهة' },
  windows_exe: { en: 'Windows EXE', ar: 'حزمة EXE' },
  assistant: { en: 'Assistant', ar: 'المساعد الملازم' },
};

export const CompanionAssistantBar: React.FC<CompanionAssistantBarProps> = ({
  stage,
  spec,
  issues,
  repairReport,
  lang,
  onApplySpec,
  onOpenAssistant,
}) => {
  const isAr = lang === 'ar';
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [quickCommand, setQuickCommand] = useState<string>('');
  const [lastFeedback, setLastFeedback] = useState<string | null>(null);

  const suggestions = getCompanionSuggestions(stage, spec, issues, repairReport, lang);
  const errorCount = issues.filter((i) => i.severity === 'error').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;

  const handleRunSuggestion = (action: AssistantAction) => {
    const res = applyAssistantAction(spec, action, lang);
    onApplySpec(res.spec);
    setLastFeedback(res.summary);
  };

  const handleQuickSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!quickCommand.trim()) return;
    const { nextSpec, message } = processAssistantQuery(quickCommand, {
      spec,
      issues,
      lang,
      webBridgeEnabled: false,
    });
    if (nextSpec !== spec) {
      onApplySpec(nextSpec);
    } else if (message.suggestedAction) {
      const res = applyAssistantAction(
        spec,
        {
          type:
            message.suggestedAction.actionType === 'fix_validation'
              ? 'apply_fix'
              : message.suggestedAction.actionType === 'load_template'
                ? 'apply_template'
                : message.suggestedAction.actionType,
          label: message.suggestedAction.label,
          payload:
            message.suggestedAction.actionType === 'add_entity'
              ? { entity: message.suggestedAction.payload }
              : undefined,
        },
        lang,
      );
      onApplySpec(res.spec);
    }
    setLastFeedback(message.text);
    setQuickCommand('');
  };

  const stageLabel = isAr ? STAGE_LABELS[stage].ar : STAGE_LABELS[stage].en;

  return (
    <section className="studio-card mb-5 rounded-xl border px-4 py-3 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-white"
            style={{ backgroundColor: 'var(--primary-color)' }}
          >
            <Sparkles className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold">
                {isAr ? 'المساعد الملازم' : 'Companion Assistant'}
              </span>
              <span className="rounded border border-[var(--border-color)] px-1.5 py-0.5 text-[11px] font-medium opacity-85">
                {stageLabel}
              </span>
              <span
                dir="ltr"
                className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                  errorCount > 0
                    ? 'bg-red-100 text-red-800'
                    : warningCount > 0
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {errorCount}E / {warningCount}W / {repairReport.repaired_count}R
              </span>
            </div>
            {lastFeedback && (
              <p className="mt-0.5 truncate text-[11px] text-emerald-600 dark:text-emerald-400">
                {lastFeedback}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenAssistant}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-color)] px-2.5 py-1 text-[11px] font-medium hover:opacity-80"
          >
            <span>{isAr ? 'فتح المحادثة' : 'Open Chat'}</span>
            <ArrowUpRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="inline-flex items-center justify-center rounded-lg border border-[var(--border-color)] p-1 hover:opacity-80"
            title={isAr ? 'طي / توسيع' : 'Collapse / Expand'}
          >
            {collapsed ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-3 flex flex-col gap-2.5 border-t border-[var(--border-color)] pt-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            {suggestions.map((sug) => {
              const badgeClass =
                sug.severity === 'error'
                  ? 'border-red-300 bg-red-50 text-red-800 hover:bg-red-100'
                  : sug.severity === 'warning'
                    ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                    : 'border-[var(--border-color)] bg-[var(--bg-color)] hover:opacity-85';
              return (
                <button
                  key={sug.id}
                  type="button"
                  onClick={() => handleRunSuggestion(sug.action)}
                  title={sug.detail}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${badgeClass}`}
                >
                  <Wrench className="h-3 w-3 shrink-0" />
                  <span>{sug.action.label}</span>
                </button>
              );
            })}
          </div>

          <form onSubmit={handleQuickSubmit} className="flex items-center gap-1.5 lg:w-80">
            <input
              dir="auto"
              type="text"
              value={quickCommand}
              onChange={(e) => setQuickCommand(e.target.value)}
              placeholder={
                isAr
                  ? 'أمر سريع (إصلاح، ثيم زمردي، أضف كيان...)'
                  : 'Quick command (fix, emerald, strict_audit...)'
              }
              className="flex-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-2.5 py-1.5 text-xs focus:border-[var(--primary-color)] focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white hover:opacity-90"
              style={{ backgroundColor: 'var(--primary-color)' }}
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
        </div>
      )}
    </section>
  );
};
