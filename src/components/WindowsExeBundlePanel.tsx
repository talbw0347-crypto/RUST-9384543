import React, { useState } from 'react';
import { Copy, Check, Download } from 'lucide-react';
import { RUST_STUDIO_SOURCE_FILES } from '../data/rustStudioSource';
import { StudioLang } from '../engine/types';
import { buildDeterministicZip, triggerBinaryDownload } from '../engine/zipBuilder';

interface WindowsExeBundlePanelProps {
  lang: StudioLang;
}

export const WindowsExeBundlePanel: React.FC<WindowsExeBundlePanelProps> = ({ lang }) => {
  const isAr = lang === 'ar';
  const [selectedPath, setSelectedPath] = useState<string>(
    RUST_STUDIO_SOURCE_FILES[0].path,
  );
  const [copied, setCopied] = useState(false);

  const activeFile =
    RUST_STUDIO_SOURCE_FILES.find((f) => f.path === selectedPath) ??
    RUST_STUDIO_SOURCE_FILES[0];

  const handleCopy = async () => {
    await navigator.clipboard.writeText(activeFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleDownloadSourceZip = () => {
    const bytes = buildDeterministicZip(
      RUST_STUDIO_SOURCE_FILES.map((f) => ({
        path: `deterministic-rust-studio/${f.path}`,
        content: f.content,
      })),
    );
    triggerBinaryDownload(bytes, 'deterministic-rust-studio-source.zip', 'application/zip');
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            {isAr
              ? 'حزمة أداة ويندوز المستقلة (deterministic-rust-studio.exe)'
              : 'Standalone Windows CLI Crate (deterministic-rust-studio.exe)'}
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            {isAr
              ? 'كود Rust كامل (Edition 2021) مع اختبارات التكامل ومسار GitHub Actions لبناء ملف .exe لنظام x86_64-pc-windows-msvc.'
              : 'Complete Edition 2021 Rust crate, integration tests, and GitHub Actions workflow targeting x86_64-pc-windows-msvc.'}
          </p>
        </div>
        <button
          type="button"
          onClick={handleDownloadSourceZip}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
        >
          <Download className="h-3.5 w-3.5" />
          {isAr ? 'تنزيل حزمة Rust + CI كاملة (.zip)' : 'Download Full Rust + CI Bundle (.zip)'}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <aside className="rounded-xl border border-slate-200 bg-white p-3 lg:col-span-4 space-y-1">
          <p className="px-2 pb-2 text-xs font-semibold text-slate-500">
            {isAr
              ? `ملفات الحزمة ومسار البناء (${RUST_STUDIO_SOURCE_FILES.length})`
              : `Crate & Workflow Files (${RUST_STUDIO_SOURCE_FILES.length})`}
          </p>
          {RUST_STUDIO_SOURCE_FILES.map((file) => {
            const isSelected = activeFile.path === file.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => {
                  setSelectedPath(file.path);
                  setCopied(false);
                }}
                className={`flex w-full flex-col rounded-lg px-2.5 py-2 transition-colors ${
                  isAr ? 'text-right' : 'text-left'
                } ${
                  isSelected
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <span dir="ltr" className="truncate font-mono text-xs font-medium">
                  {file.path}
                </span>
                <span
                  className={`mt-0.5 truncate text-[11px] ${
                    isSelected ? 'text-slate-300' : 'text-slate-500'
                  }`}
                >
                  {file.description}
                </span>
              </button>
            );
          })}
        </aside>

        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden lg:col-span-8">
          <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
            <span dir="ltr" className="font-mono text-xs font-semibold text-slate-900">
              {activeFile.path}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? (isAr ? 'تم النسخ' : 'Copied') : isAr ? 'نسخ الملف' : 'Copy File'}
            </button>
          </div>
          <pre
            dir="ltr"
            className="max-h-[560px] overflow-auto bg-slate-950 p-4 text-left text-xs leading-relaxed text-slate-100"
          >
            {activeFile.content}
          </pre>
        </div>
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
        <h3 className="text-sm font-semibold text-slate-900">
          {isAr
            ? 'أوامر التشغيل الأوفلاين على ويندوز (PowerShell)'
            : 'Offline Windows Execution Commands (PowerShell)'}
        </h3>
        <pre
          dir="ltr"
          className="overflow-x-auto rounded-lg bg-slate-950 p-4 text-left text-xs leading-relaxed text-slate-100"
        >
{`# 1. Verify standalone Windows binary (zero internet required)
.\\deterministic-rust-studio.exe --lang ar --version
.\\deterministic-rust-studio.exe --lang en --version

# 2. Validate blueprint against Stage 2 conflict & red-line rules
.\\deterministic-rust-studio.exe --lang ar validate --spec .\\example-blueprint.json

# 3. Generate target Rust + RTL/LTR UI project
.\\deterministic-rust-studio.exe --lang ar generate --spec .\\example-blueprint.json --out C:\\Projects\\offline_inventory_core

# 4. Run interactive Arabic/English slot wizard offline
.\\deterministic-rust-studio.exe --lang ar wizard --out .\\custom-blueprint.json --generate-to C:\\Projects\\custom_app

# 5. Compile, Clippy-check & test generated project offline (std-only)
cd C:\\Projects\\offline_inventory_core
cargo check --all-targets --offline
cargo clippy --all-targets --offline -- -D warnings
cargo test --all-targets --offline`}
        </pre>
      </section>
    </div>
  );
};
