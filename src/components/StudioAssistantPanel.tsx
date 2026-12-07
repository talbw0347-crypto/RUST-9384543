import React, { useState } from 'react';
import {
  Send,
  Bot,
  User,
  CheckCircle2,
  AlertTriangle,
  Globe,
  Sparkles,
  Wrench,
  Languages,
} from 'lucide-react';
import { BlueprintSpec, StudioLang } from '../engine/types';
import {
  AssistantMessage,
  applyAssistantAction,
  getRegisteredLocalTranslator,
  processAssistantQuery,
} from '../engine/assistantEngine';
import {
  CURATED_TEMPLATE_CATALOG,
  WebFetchResult,
  fetchBlueprintOrTemplateWithFallback,
} from '../engine/webFetcher';
import { validateBlueprint } from '../engine/validator';
import { normalizeAndRepairBlueprint } from '../engine/normalizer';

interface StudioAssistantPanelProps {
  spec: BlueprintSpec;
  lang: StudioLang;
  onChange: (next: BlueprintSpec) => void;
}

function asciiTime(): string {
  return new Date().toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const StudioAssistantPanel: React.FC<StudioAssistantPanelProps> = ({
  spec,
  lang,
  onChange,
}) => {
  const isAr = lang === 'ar';
  const [webBridgeEnabled, setWebBridgeEnabled] = useState<boolean>(false);
  const [webQueryOrUrl, setWebQueryOrUrl] = useState<string>('store_pos');
  const [webLoading, setWebLoading] = useState<boolean>(false);
  const [webResult, setWebResult] = useState<WebFetchResult | null>(null);
  const [inputQuery, setInputQuery] = useState<string>('');
  const [messages, setMessages] = useState<AssistantMessage[]>([
    {
      id: 'msg_welcome',
      sender: 'assistant',
      text: isAr
        ? 'أهلاً بك! أنا المساعد المعماري الملازم (100% offline). يمكنك طلب إصلاح الأخطاء، إضافة كيان عربي أو إنجليزي، تغيير الثيم أو ملف السلوك، أو فحص العلاقات.'
        : 'Welcome! I am your embedded Companion Assistant (100% offline). Ask me to fix blueprint errors, add entities, switch behavior profiles/themes, or inspect relations.',
      timestamp: asciiTime(),
    },
  ]);

  const liveReport = validateBlueprint(spec, lang);
  const issues = liveReport.issues;
  const hasTranslatorAdapter = Boolean(getRegisteredLocalTranslator());

  const appendAssistantMessage = (text: string, suggestedAction?: AssistantMessage['suggestedAction']) => {
    setMessages((prev) => [
      ...prev,
      {
        id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        sender: 'assistant',
        text,
        timestamp: asciiTime(),
        suggestedAction,
      },
    ]);
  };

  const handleSendMessage = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputQuery.trim()) return;

    const userText = inputQuery.trim();
    const userMsg: AssistantMessage = {
      id: `msg_${Date.now()}`,
      sender: 'user',
      text: userText,
      timestamp: asciiTime(),
    };

    setMessages((prev) => [...prev, userMsg]);
    setInputQuery('');

    const { nextSpec, message: assistantMsg } = processAssistantQuery(userText, {
      spec,
      issues,
      lang,
      webBridgeEnabled,
    });

    if (nextSpec !== spec) {
      onChange(nextSpec);
    }

    setMessages((prev) => [...prev, assistantMsg]);
  };

  const handleActionClick = (action: NonNullable<AssistantMessage['suggestedAction']>) => {
    if (action.actionType === 'add_entity' && action.payload) {
      const res = applyAssistantAction(
        spec,
        { type: 'add_entity', label: action.label, payload: { entity: action.payload } },
        lang,
      );
      onChange(res.spec);
      appendAssistantMessage(res.summary);
      return;
    }

    const mappedType =
      action.actionType === 'fix_validation'
        ? 'apply_fix'
        : action.actionType === 'load_template'
          ? 'apply_template'
          : action.actionType;

    const res = applyAssistantAction(
      spec,
      {
        type: mappedType,
        label: action.label,
        payload: (action.payload as Record<string, unknown> | undefined) ?? undefined,
      },
      lang,
    );
    onChange(res.spec);
    appendAssistantMessage(res.summary);
  };

  const handleSingleIssueFix = (code: string, field: string) => {
    const res = applyAssistantAction(
      spec,
      { type: 'fix_issue', label: code, payload: { code, field } },
      lang,
    );
    onChange(res.spec);
    appendAssistantMessage(res.summary);
  };

  const handleRunWebFetcher = async (overrideQuery?: string) => {
    const target = (overrideQuery ?? webQueryOrUrl).trim();
    const isUrl = /^https?:\/\//i.test(target) || target.startsWith('/');
    setWebLoading(true);
    try {
      const res = await fetchBlueprintOrTemplateWithFallback({
        enabled: webBridgeEnabled,
        query: isUrl ? undefined : target,
        url: isUrl ? target : undefined,
        lang,
      });
      setWebResult(res);
      appendAssistantMessage(res.summary);
    } finally {
      setWebLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
      {/* Chat Column */}
      <div className="studio-card flex h-[740px] flex-col rounded-xl border shadow-xs lg:col-span-2">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-color)] px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-8 w-8 items-center justify-center rounded-lg text-white"
              style={{ backgroundColor: 'var(--primary-color)' }}
            >
              <Bot className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold">
                {isAr ? 'مساعد الاستوديو الملازم' : 'Embedded Companion Assistant'}
              </h2>
              <p className="text-[11px] opacity-70">
                {isAr
                  ? 'محرك قواعد محلي 100% offline + إصلاح سياقي موجه + أرقام قياسية 0-9'
                  : '100% offline rule intent parser + targeted validator auto-fixer'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1 rounded-md border border-[var(--border-color)] bg-[var(--bg-color)] px-2 py-1 text-[11px]"
              title={
                isAr
                  ? 'نقطة ربط اختيارية لمترجم محلي بدون مكتبات ثقيلة'
                  : 'Lightweight optional LocalTranslatorAdapter hook'
              }
            >
              <Languages className="h-3 w-3 opacity-75" />
              <span>{hasTranslatorAdapter ? (isAr ? 'مترجم مخصص' : 'Custom Translator') : isAr ? 'محلي قياسي' : 'Native Hook'}</span>
            </span>

            <label className="flex items-center gap-2 rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-3 py-1.5 text-xs font-medium cursor-pointer">
              <Globe className={`h-3.5 w-3.5 ${webBridgeEnabled ? 'text-blue-600' : 'opacity-50'}`} />
              <span>{isAr ? 'جلب الويب الاختياري' : 'Optional Web Fetcher'}</span>
              <input
                type="checkbox"
                checked={webBridgeEnabled}
                onChange={(e) => setWebBridgeEnabled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
            </label>
          </div>
        </div>

        {/* Message List */}
        <div className="flex-1 space-y-4 overflow-y-auto bg-[var(--bg-color)]/60 p-6">
          {messages.map((msg) => {
            const isUser = msg.sender === 'user';
            return (
              <div
                key={msg.id}
                className={`flex items-start gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}
              >
                <div
                  className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs text-white ${
                    isUser ? 'bg-slate-800' : 'bg-blue-600'
                  }`}
                >
                  {isUser ? <User className="h-3.5 w-3.5" /> : <Bot className="h-3.5 w-3.5" />}
                </div>

                <div
                  className={`max-w-[82%] rounded-xl px-4 py-3 text-xs leading-relaxed shadow-xs ${
                    isUser
                      ? 'bg-slate-900 text-white'
                      : 'border border-[var(--border-color)] bg-[var(--card-bg)] text-[var(--text-color)]'
                  }`}
                >
                  <p className="whitespace-pre-wrap">{msg.text}</p>
                  <div className="mt-1.5 flex items-center justify-between text-[10px] tabular-nums opacity-60">
                    <span>{msg.timestamp}</span>
                  </div>

                  {msg.suggestedAction && (
                    <button
                      type="button"
                      onClick={() => handleActionClick(msg.suggestedAction!)}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      {msg.suggestedAction.label}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Quick Prompts */}
        <div className="flex items-center gap-2 overflow-x-auto border-t border-[var(--border-color)] px-4 py-2.5">
          <span className="text-[11px] font-medium opacity-70 shrink-0">
            {isAr ? 'اقتراحات سريعة:' : 'Quick Prompts:'}
          </span>
          {[
            isAr ? 'إصلاح الأخطاء' : 'Fix errors',
            isAr ? 'أضف كيان فاتورة' : 'Add entity Invoice',
            isAr ? 'تفعيل strict_audit' : 'Enable strict_audit',
            isAr ? 'ثيم زمردي' : 'Emerald theme',
            isAr ? 'فحص حالة المخطط' : 'Inspect blueprint status',
          ].map((prompt) => (
            <button
              key={prompt}
              type="button"
              onClick={() => setInputQuery(prompt)}
              className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-2.5 py-1 text-[11px] font-medium hover:opacity-80 whitespace-nowrap shrink-0"
            >
              {prompt}
            </button>
          ))}
        </div>

        {/* Input Form */}
        <form
          onSubmit={handleSendMessage}
          className="flex items-center gap-3 border-t border-[var(--border-color)] p-4"
        >
          <input
            dir="auto"
            type="text"
            value={inputQuery}
            onChange={(e) => setInputQuery(e.target.value)}
            placeholder={
              isAr
                ? 'اكتب طلبك للمساعد (مثال: إصلاح الأخطاء، أضف كيان عميل، ثيم نيلي)...'
                : 'Type your instruction (e.g., fix errors, add entity Product, emerald theme)...'
            }
            className="flex-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-3.5 py-2.5 text-xs focus:border-[var(--primary-color)] focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2.5 text-xs font-semibold text-white hover:opacity-90 transition-opacity shrink-0"
            style={{ backgroundColor: 'var(--primary-color)' }}
          >
            <Send className="h-3.5 w-3.5" />
            {isAr ? 'إرسال' : 'Send'}
          </button>
        </form>
      </div>

      {/* Diagnostics & Optional Web Fetcher Sidebar */}
      <div className="space-y-5">
        <div className="studio-card rounded-xl border p-5 space-y-4 shadow-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold">
              {isAr ? 'تشخيص المخطط والإصلاح الموجّه' : 'Targeted Diagnostics & Fixes'}
            </h3>
            <span
              dir="ltr"
              className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                issues.length === 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'
              }`}
            >
              {issues.length} {isAr ? 'مشاكل' : 'issues'}
            </span>
          </div>

          {issues.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
              <span>{isAr ? 'المخطط سليم وخالٍ من التعارضات.' : 'Blueprint is valid and conflict-free.'}</span>
            </div>
          ) : (
            <div className="max-h-[300px] space-y-2.5 overflow-y-auto">
              {issues.map((issue, idx) => (
                <div
                  key={`${issue.code}-${idx}`}
                  className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-900 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-mono font-semibold">
                      <AlertTriangle className="h-3.5 w-3.5 text-red-600 shrink-0" />
                      <span>{issue.code}</span>
                    </div>
                    {issue.severity === 'error' && (
                      <button
                        type="button"
                        onClick={() => handleSingleIssueFix(issue.code, issue.field)}
                        className="inline-flex items-center gap-1 rounded bg-red-700 px-2 py-0.5 text-[11px] font-semibold text-white hover:bg-red-800"
                      >
                        <Wrench className="h-3 w-3" />
                        {isAr ? `إصلاح ${issue.code}` : `Fix ${issue.code}`}
                      </button>
                    )}
                  </div>
                  <div dir="ltr" className="font-mono text-[11px] text-red-700 break-all">
                    {issue.field}
                  </div>
                  <p className="leading-snug">{issue.message}</p>
                </div>
              ))}

              <button
                type="button"
                onClick={() => {
                  const res = applyAssistantAction(spec, { type: 'apply_fix', label: 'All' }, lang);
                  const { spec: finalFixed } = normalizeAndRepairBlueprint(res.spec, lang);
                  onChange(finalFixed);
                  appendAssistantMessage(res.summary);
                }}
                className="w-full rounded-lg bg-red-600 py-2 text-xs font-semibold text-white hover:bg-red-700 transition-colors shadow-xs"
              >
                {isAr ? 'تشغيل الإصلاح التلقائي الشامل' : 'Run Full Auto-Fixer'}
              </button>
            </div>
          )}
        </div>

        {/* Isolated Optional Web Fetcher Card (Off by Default) */}
        <div className="studio-card rounded-xl border p-5 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold">
              {isAr ? 'وحدة جلب القوالب (معزولة)' : 'Isolated Template Fetcher'}
            </h3>
            <span
              className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                webBridgeEnabled ? 'bg-blue-100 text-blue-800' : 'bg-slate-200 text-slate-700'
              }`}
            >
              {webBridgeEnabled ? (isAr ? 'مفعّل' : 'Enabled') : isAr ? 'مغلق افتراضياً' : 'Off by Default'}
            </span>
          </div>

          <p className="text-[11px] opacity-75 leading-relaxed">
            {isAr
              ? 'عند التعطيل يعمل محلياً 100%. عند التفعيل يمكنك تمرير رابط JSON أو كلمة مفتاحية، ويتم تمرير الناتج إلزامياً عبر المدقق.'
              : '100% offline when off. When enabled, accepts a template keyword or https JSON URL and enforces local Validator checks.'}
          </p>

          <div className="flex gap-2">
            <input
              dir="ltr"
              type="text"
              value={webQueryOrUrl}
              onChange={(e) => setWebQueryOrUrl(e.target.value)}
              placeholder="store_pos / https://..."
              className="flex-1 rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] px-2.5 py-1.5 font-mono text-xs"
            />
            <button
              type="button"
              disabled={webLoading}
              onClick={() => handleRunWebFetcher()}
              className="rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-900 disabled:opacity-60"
            >
              {webLoading ? '...' : isAr ? 'فحص وجلب' : 'Load'}
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {CURATED_TEMPLATE_CATALOG.slice(0, 4).map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => {
                  setWebQueryOrUrl(entry.id);
                  handleRunWebFetcher(entry.id);
                }}
                className="rounded border border-[var(--border-color)] bg-[var(--bg-color)] px-2 py-1 text-[11px] hover:opacity-80"
              >
                {isAr ? entry.title_ar : entry.title_en}
              </button>
            ))}
          </div>

          {webResult && (
            <div className="rounded-lg border border-[var(--border-color)] bg-[var(--bg-color)] p-3 text-xs space-y-2">
              <div className="flex items-center justify-between font-mono text-[10px]">
                <span>source: {webResult.source}</span>
                <span>{webResult.validationReport.valid ? 'VALID' : 'INVALID'}</span>
              </div>
              <p className="text-[11px] leading-snug">{webResult.summary}</p>
              {webResult.error && (
                <p className="text-[10px] text-amber-600">{webResult.error}</p>
              )}
              <button
                type="button"
                onClick={() => {
                  onChange(webResult.spec);
                  appendAssistantMessage(
                    isAr
                      ? `تم تطبيق قالب '${webResult.spec.project.name}' على المخطط النشط.`
                      : `Applied verified template '${webResult.spec.project.name}' to active blueprint.`,
                  );
                }}
                className="w-full rounded-lg py-1.5 text-xs font-semibold text-white hover:opacity-90"
                style={{ backgroundColor: 'var(--primary-color)' }}
              >
                {isAr ? 'اعتماد القالب في المخطط' : 'Apply Template to Blueprint'}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
