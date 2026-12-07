import { normalizeAndRepairBlueprint } from './normalizer';
import {
  BlueprintSpec,
  RepairReport,
  StudioLang,
  SystemTemplate,
  ValidationReport,
  createSystemTemplateBlueprint,
} from './types';
import { validateBlueprint } from './validator';

export interface WebFetchTemplateEntry {
  id: SystemTemplate;
  title_ar: string;
  title_en: string;
  keywords: string[];
  summary_ar: string;
  summary_en: string;
}

export const CURATED_TEMPLATE_CATALOG: readonly WebFetchTemplateEntry[] = [
  {
    id: 'inventory',
    title_ar: 'إدارة المخزون المحلي',
    title_en: 'Offline Inventory Core',
    keywords: ['inventory', 'warehouse', 'stock', 'sku', 'مخزون', 'مستودع', 'جرد'],
    summary_ar: 'كيان عناصر مخزون مع قيود الكمية والحالة والتحقق الحتمي.',
    summary_en: 'Warehouse items with bounded stock quantities and enum conditions.',
  },
  {
    id: 'store_pos',
    title_ar: 'نظام المتجر ونقاط البيع',
    title_en: 'Store & POS Relations',
    keywords: ['store', 'pos', 'shop', 'order', 'product', 'متجر', 'مبيعات', 'فاتورة', 'طلب'],
    summary_ar: 'منتجات وطلبات بيع بعلاقة تمنع الحذف غير الآمن وتخصم المخزون تلقائياً.',
    summary_en: 'Products & Orders with restrict delete protection and stock decrement effects.',
  },
  {
    id: 'finance_ledger',
    title_ar: 'دفتر القيود المالية والتدقيق',
    title_en: 'Finance & Audit Ledger',
    keywords: ['finance', 'ledger', 'accounting', 'audit', 'مالي', 'محاسبة', 'قيود', 'تدقيق'],
    summary_ar: 'سجل قيود مالية مع ملف سلوك strict_audit وترقيم سنوي.',
    summary_en: 'Financial ledger entries configured with strict_audit and year-prefixed numbering.',
  },
  {
    id: 'hr_directory',
    title_ar: 'دليل الموظفين والأقسام',
    title_en: 'HR & Departments Directory',
    keywords: ['hr', 'employee', 'department', 'staff', 'موظف', 'أقسام', 'موارد بشرية', 'رواتب'],
    summary_ar: 'ربط الموظفين بالأقسام مع حماية المراجع المرجعية والرواتب.',
    summary_en: 'Employee and Department directory with relational integrity guards.',
  },
  {
    id: 'tasks_ops',
    title_ar: 'لوحة المهام والعمليات',
    title_en: 'Tasks & Operations Board',
    keywords: ['task', 'ops', 'kanban', 'todo', 'project', 'مهام', 'تشغيل', 'متابعة'],
    summary_ar: 'مهام بأولويات محكومة وتخطيط بطاقات وسلوك fast_ops.',
    summary_en: 'Prioritized operational tasks with card_grid layout and fast_ops profile.',
  },
  {
    id: 'simulation',
    title_ar: 'نواة المحاكاة الرقمية',
    title_en: 'Deterministic Simulation Core',
    keywords: ['sim', 'physics', 'particle', 'simulation', 'محاكاة', 'فيزياء', 'رقمي'],
    summary_ar: 'كيانات حسابية دقيقة لمعالجة الخطوات الحتمية بدون اتصال.',
    summary_en: 'Precision simulation entities for deterministic step execution.',
  },
] as const;

export interface OptionalWebFetchOptions {
  enabled: boolean;
  query?: string;
  url?: string;
  lang: StudioLang;
  timeoutMs?: number;
  fetcher?: typeof fetch;
}

export interface WebFetchResult {
  source: 'disabled' | 'remote_verified' | 'offline_fallback';
  spec: BlueprintSpec;
  repairReport: RepairReport;
  validationReport: ValidationReport;
  matchedTemplate: SystemTemplate;
  summary: string;
  error?: string;
}

const MAX_REMOTE_JSON_BYTES = 512_000;

export function isAllowedRemoteUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function matchCatalogTemplate(query: string): WebFetchTemplateEntry {
  const q = query.trim().toLowerCase();
  if (!q) return CURATED_TEMPLATE_CATALOG[0];
  let best = CURATED_TEMPLATE_CATALOG[0];
  let bestScore = -1;
  for (const entry of CURATED_TEMPLATE_CATALOG) {
    let score = 0;
    if (q.includes(entry.id)) score += 5;
    for (const kw of entry.keywords) {
      if (q.includes(kw.toLowerCase())) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      best = entry;
    }
  }
  return bestScore > 0 ? best : CURATED_TEMPLATE_CATALOG[0];
}

function looksLikeBlueprintPayload(raw: unknown): raw is BlueprintSpec {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  return (
    typeof obj.project === 'object' &&
    obj.project !== null &&
    typeof obj.red_line_rules === 'object' &&
    obj.red_line_rules !== null &&
    Array.isArray(obj.entities) &&
    Array.isArray(obj.operations)
  );
}

export async function fetchBlueprintOrTemplateWithFallback(
  options: OptionalWebFetchOptions,
): Promise<WebFetchResult> {
  const isAr = options.lang === 'ar';
  const queryText = (options.query ?? '').trim();
  const matched = matchCatalogTemplate(queryText || (options.url ?? ''));

  const buildOfflineFallback = (
    source: 'disabled' | 'offline_fallback',
    error?: string,
  ): WebFetchResult => {
    const rawTpl = createSystemTemplateBlueprint(matched.id, options.lang);
    const { spec, report: repairReport } = normalizeAndRepairBlueprint(rawTpl, options.lang);
    const validationReport = validateBlueprint(spec, options.lang);
    const title = isAr ? matched.title_ar : matched.title_en;
    const summary =
      source === 'disabled'
        ? isAr
          ? `الجلب الخارجي مغلق افتراضياً: تم اختيار القالب المحلي الموثّق "${title}" والتحقق منه.`
          : `Web fetcher is disabled (default): loaded verified offline template "${title}".`
        : isAr
          ? `تم التحويل الآمن للقالب المحلي "${title}" بعد فحص التوافق والحتمية.`
          : `Loaded verified offline fallback template "${title}" and passed local validator.`;

    return {
      source,
      spec,
      repairReport,
      validationReport,
      matchedTemplate: matched.id,
      summary,
      error,
    };
  };

  if (!options.enabled) {
    return buildOfflineFallback('disabled');
  }

  const targetUrl = (options.url ?? '').trim();
  if (!targetUrl) {
    return buildOfflineFallback('offline_fallback');
  }

  if (!isAllowedRemoteUrl(targetUrl)) {
    return buildOfflineFallback(
      'offline_fallback',
      isAr
        ? 'رابط غير مسموح أمنياً (يُسمح فقط بـ https:// أو http:// أو مسار نسبي /)'
        : 'URL rejected by security policy (only http(s):// or / relative paths allowed)',
    );
  }

  const fetchImpl = options.fetcher ?? (typeof fetch === 'function' ? fetch : undefined);
  if (!fetchImpl) {
    return buildOfflineFallback(
      'offline_fallback',
      isAr ? 'واجهة الشبكة غير متوفرة في هذه البيئة' : 'Fetch API unavailable in runtime',
    );
  }

  const timeoutMs = Math.max(500, Math.min(options.timeoutMs ?? 4000, 15000));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(targetUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      return buildOfflineFallback('offline_fallback', `HTTP ${response.status}`);
    }
    const text = await response.text();
    if (text.length > MAX_REMOTE_JSON_BYTES) {
      return buildOfflineFallback(
        'offline_fallback',
        isAr ? 'حجم القالب الخارجي يتجاوز الحد الآمن' : 'Remote payload exceeds safe byte cap',
      );
    }
    const parsed: unknown = JSON.parse(text);
    if (!looksLikeBlueprintPayload(parsed)) {
      return buildOfflineFallback(
        'offline_fallback',
        isAr ? 'صيغة JSON لا تطابق بنية BlueprintSpec' : 'JSON payload does not match BlueprintSpec schema',
      );
    }

    // Force offline_only and safety guarantees on any imported remote blueprint before verification
    parsed.project.offline_only = true;
    parsed.project.language = options.lang;
    const { spec, report: repairReport } = normalizeAndRepairBlueprint(parsed, options.lang);
    const validationReport = validateBlueprint(spec, options.lang);

    if (!validationReport.valid) {
      return buildOfflineFallback(
        'offline_fallback',
        isAr
          ? `فشل القالب الخارجي في المدقق المحلي (${validationReport.issues.length} أخطاء) — تم استبداله بقالب محلي سليم`
          : `Remote template failed local validator (${validationReport.issues.length} issues) — fell back to verified offline template`,
      );
    }

    return {
      source: 'remote_verified',
      spec,
      repairReport,
      validationReport,
      matchedTemplate: spec.project.system_template ?? 'custom',
      summary: isAr
        ? `تم جلب القالب الخارجي (${spec.project.name}) وتطبيعه والتحقق منه محلياً بنجاح.`
        : `Fetched external blueprint (${spec.project.name}), normalized, and verified locally.`,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Network error';
    return buildOfflineFallback('offline_fallback', reason);
  } finally {
    clearTimeout(timer);
  }
}
