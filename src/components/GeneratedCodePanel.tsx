import React, { useState } from 'react';
import { Copy, Check, Download, RefreshCw } from 'lucide-react';
import { GeneratedFile, StudioLang, ValidationReport } from '../engine/types';
import { buildDeterministicZip, triggerBinaryDownload } from '../engine/zipBuilder';

interface GeneratedCodePanelProps {
  crateName: string;
  lang: StudioLang;
  files: GeneratedFile[];
  totalPreservedBlocks: number;
  report: ValidationReport;
  preserveEnabled: boolean;
  onSaveUserEdit: (filePath: string, editedContent: string) => void;
  onRegenerate: () => void;
}

export const GeneratedCodePanel: React.FC<GeneratedCodePanelProps> = ({
  crateName,
  lang,
  files,
  totalPreservedBlocks,
  report,
  preserveEnabled,
  onSaveUserEdit,
  onRegenerate,
}) => {
  const isAr = lang === 'ar';
  const [selectedPath, setSelectedPath] = useState<string>(files[0]?.path ?? 'Cargo.toml');
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const activeFile = files.find((f) => f.path === selectedPath) ?? files[0];
  const displayedContent = draftContent !== null ? draftContent : (activeFile?.content ?? '');

  const handleSelectFile = (path: string) => {
    setSelectedPath(path);
    setDraftContent(null);
    setCopied(false);
  };

  const handleCopy = async () => {
    if (!displayedContent) return;
    await navigator.clipboard.writeText(displayedContent);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadZip = () => {
    const zipBytes = buildDeterministicZip(
      files.map((f) => ({ path: `${crateName}/${f.path}`, content: f.content })),
    );
    triggerBinaryDownload(zipBytes, `${crateName}.zip`, 'application/zip');
  };

  if (!report.valid) {
    return (
      <div className="rounded-xl border border-red-200 bg-white p-8 space-y-3">
        <h2 className="text-base font-semibold text-red-700">
          {isAr
            ? 'المرحلة 3 متوقفة بسبب أخطاء التحقق'
            : 'Stage 3 Generation Blocked by Validation Errors'}
        </h2>
        <p className="text-sm text-slate-600">
          {isAr
            ? 'عالج جميع أخطاء التحقق في الشريط الجانبي أو محرر المخطط قبل توليد ملفات Rust.'
            : 'Resolve all Stage 2 validation errors in the sidebar or Blueprint editor before emitting target Rust files.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
          <span className="font-semibold text-slate-900">
            {isAr ? `الهدف: ${crateName}` : `Target: ${crateName}`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {isAr ? `${files.length} ملفات مولّدة` : `${files.length} generated files`}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {isAr
              ? `تم الحفاظ على ${totalPreservedBlocks} كتلة [USER-CODE]`
              : `${totalPreservedBlocks} [USER-CODE] blocks preserved on last run`}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (activeFile && draftContent !== null) {
                onSaveUserEdit(activeFile.path, draftContent);
                setDraftContent(null);
              }
              onRegenerate();
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {isAr ? 'إعادة التوليد وحفظ كتل المستخدم' : 'Regenerate & Preserve Blocks'}
          </button>
          <button
            type="button"
            onClick={handleDownloadZip}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            {isAr ? `تنزيل ${crateName}.zip` : `Download ${crateName}.zip`}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <aside className="rounded-xl border border-slate-200 bg-white p-3 lg:col-span-3">
          <p className="px-2 pb-2 text-xs font-semibold text-slate-500">
            {isAr ? 'الملفات المولّدة' : 'Generated Files'}
          </p>
          <div className="space-y-1">
            {files.map((file) => {
              const isSelected = activeFile?.path === file.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => handleSelectFile(file.path)}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left font-mono text-xs transition-colors ${
                    isSelected
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span dir="ltr" className="truncate">
                    {file.path}
                  </span>
                  <span
                    className={`ml-2 shrink-0 tabular-nums text-[11px] ${
                      isSelected ? 'text-slate-300' : 'text-slate-400'
                    }`}
                  >
                    {file.content.length}B
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden lg:col-span-9">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <div className="flex items-center gap-2 text-xs">
              <span dir="ltr" className="font-mono font-semibold text-slate-900">
                {activeFile?.path}
              </span>
              {preserveEnabled && (
                <>
                  <span aria-hidden="true" className="text-slate-400">
                    ·
                  </span>
                  <span className="text-slate-500">
                    {isAr
                      ? 'عدّل داخل [USER-CODE-START ... USER-CODE-END] واضغط إعادة التوليد لاختبار الحفظ'
                      : 'Edit inside [USER-CODE-START ... USER-CODE-END] and click Regenerate to test preservation'}
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-2">
              {draftContent !== null && activeFile && (
                <button
                  type="button"
                  onClick={() => {
                    onSaveUserEdit(activeFile.path, draftContent);
                    setDraftContent(null);
                  }}
                  className="rounded-md bg-emerald-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-800 whitespace-nowrap shrink-0"
                >
                  {isAr ? 'حفظ التعديل' : 'Save Buffer'}
                </button>
              )}
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ' : 'Copy'}
              </button>
            </div>
          </div>

          <textarea
            dir="ltr"
            value={displayedContent}
            onChange={(e) => setDraftContent(e.target.value)}
            rows={26}
            spellCheck={false}
            className="code-editor block w-full bg-slate-950 p-4 text-left text-xs leading-relaxed text-slate-100 focus:outline-none"
          />
        </div>
      </div>
    </div>
  );
};
