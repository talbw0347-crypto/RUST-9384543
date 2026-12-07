import {
  Archetype,
  BehaviorProfile,
  BlueprintSpec,
  EntitySpec,
  FieldConstraints,
  FieldSpec,
  OperationSpec,
  ParamSpec,
  RecordNumberingMode,
  StudioLang,
  SystemTemplate,
  UiLayoutSpec,
  ValidationReport,
  containsArabicText,
  parseFieldType,
  toRustType,
} from './types';
import { RepairReport, normalizeAndRepairBlueprint } from './normalizer';
import {
  getColorThemePreset,
  normalizeArabicSurface,
  pascalToSnake,
  pickColorThemeForSeed,
  pickLayoutPresetForSeed,
  sanitizePascalIdent,
  sanitizeSnakeIdent,
  semanticKey,
  transliterateToSnake,
  transliterateToSnakeWithPrefix,
} from './rules';
import { validateBlueprint } from './validator';

const MAX_PROMPT_BYTES = 1_048_576;

const ROOT_W_WORDS = new Set([
  'وصف',
  'وزن',
  'وقت',
  'وسم',
  'وسوم',
  'وضع',
  'وظيفه',
  'واجهه',
  'وكيل',
  'وصول',
  'وجود',
  'وثيقه',
  'ورقه',
  'وسيله',
  'ولاده',
  'واحد',
  'وحيد',
  'والد',
  'والده',
  'ورشه',
  'ورديه',
  'وقود',
]);

const SIMULATION_KEYWORDS = new Set([
  'محاكاه',
  'فيزياء',
  'فيزيائي',
  'لعبه',
  'العاب',
  'نواه',
  'simulation',
  'simulator',
  'physics',
  'game',
  'engine',
]);

const UI_KEYWORDS = new Set([
  'واجهه',
  'رسوميه',
  'رسومي',
  'تخطيط',
  'لوحه',
  'شاشه',
  'نماذج',
  'بطاقات',
  'بطاقه',
  'dashboard',
  'ui',
  'gui',
  'layout',
  'screen',
  'forms',
  'cards',
  'form_table',
  'sidebar_dashboard',
  'split_workspace',
  'card_grid',
]);

const FILLER_WORDS = new Set([
  'اريد',
  'ابغي',
  'ابي',
  'اعمل',
  'اصنع',
  'صمم',
  'انشئ',
  'ابني',
  'تطوير',
  'بناء',
  'انشاء',
  'عمل',
  'برنامج',
  'تطبيق',
  'نظام',
  'بنظام',
  'اداه',
  'مشروع',
  'منصه',
  'بسيط',
  'متكامل',
  'شامل',
  'سريع',
  'اوفلاين',
  'محلي',
  'بدون',
  'انترنت',
  'واجهه',
  'رسوميه',
  'رسومي',
  'تخطيط',
  'لوحه',
  'شاشه',
  'داكن',
  'داكنه',
  'ليلي',
  'ليليه',
  'فاتح',
  'فاتحه',
  'نهاري',
  'تباين',
  'بطاقات',
  'بطاقه',
  'نماذج',
  'جانبيه',
  'احصائيات',
  'مقسمه',
  'مقسم',
  'gui',
  'ui',
  'dashboard',
  'layout',
  'screen',
  'dark',
  'light',
  'high_contrast',
  'contrast',
  'cards',
  'forms',
  'sidebar',
  'split',
  'workspace',
  'rtl',
  'ltr',
  'مع',
  'في',
  'فيه',
  'فيها',
  'من',
  'عن',
  'علي',
  'الي',
  'هذا',
  'هذه',
  'التي',
  'الذي',
  'want',
  'need',
  'build',
  'create',
  'make',
  'design',
  'write',
  'generate',
  'app',
  'application',
  'system',
  'program',
  'tool',
  'project',
  'offline',
  'rust',
  'simple',
  'clean',
  'deterministic',
  'for',
  'with',
  'that',
  'has',
  'have',
  'having',
  'a',
  'an',
  'the',
  'to',
  'of',
  'in',
  'and',
  'plus',
]);

const PREPOSITIONS = new Set([
  'عن',
  'على',
  'علي',
  'من',
  'في',
  'الي',
  'الى',
  'ل',
  'ب',
  'مع',
  'ثم',
  'او',
  'of',
  'for',
  'on',
  'from',
  'by',
  'to',
  'in',
  'into',
  'about',
  'a',
  'an',
  'the',
  'all',
]);

type Token =
  | { kind: 'word'; raw: string; key: string }
  | { kind: 'conj' }
  | { kind: 'break' };

type OpVerb =
  | 'create'
  | 'delete'
  | 'update'
  | 'find'
  | 'list'
  | 'calculate'
  | 'validate';

type Mode =
  | { kind: 'preamble' }
  | { kind: 'expect_entity' }
  | { kind: 'entity_fields'; entityIdx: number }
  | { kind: 'operations' };

interface DictFieldEntry {
  name: string;
  fieldType: string;
  constraints: FieldConstraints;
  required: boolean;
}

function defaultConstraints(): FieldConstraints {
  return {
    min_len: null,
    max_len: null,
    non_empty: false,
    range_min: null,
    range_max: null,
  };
}

function stripAlRaw(raw: string): string {
  if (raw.startsWith('ال') && Array.from(raw.slice(2)).length >= 2) {
    return raw.slice(2);
  }
  return raw;
}

function stripAlKey(key: string): string {
  if (dictionaryEntityLookup(key) || dictionaryFieldLookup(key)) {
    return key;
  }
  if (key.startsWith('ال')) {
    const rest = key.slice(2);
    if (Array.from(rest).length >= 2) {
      return rest;
    }
  }
  return key;
}

function isStrictEntityCue(stem: string): boolean {
  return (
    stem === 'كيان' ||
    stem === 'جدول' ||
    stem === 'نموذج' ||
    stem === 'بيانات' ||
    stem === 'entity' ||
    stem === 'model' ||
    stem === 'struct' ||
    stem === 'table'
  );
}

function isSoftEntityCue(stem: string): boolean {
  return (
    isStrictEntityCue(stem) ||
    stem === 'عنصر' ||
    stem === 'سجل' ||
    stem === 'item' ||
    stem === 'record'
  );
}

function isStandaloneEntityNoun(stem: string): boolean {
  return new Set([
    'منتج',
    'مستخدم',
    'طالب',
    'عميل',
    'فاتوره',
    'مهمه',
    'طلب',
    'كتاب',
    'موظف',
    'تذكره',
    'مريض',
    'شحنه',
    'product',
    'user',
    'student',
    'customer',
    'invoice',
    'task',
    'order',
    'book',
    'employee',
    'ticket',
  ]).has(stem);
}

function isFieldsIntroducer(stem: string): boolean {
  return new Set([
    'يشمل',
    'تشمل',
    'يضم',
    'تضم',
    'حقوله',
    'حقولها',
    'includes',
    'including',
    'having',
    'has_fields',
    'contains',
  ]).has(stem);
}

function isHasConnector(stem: string): boolean {
  return new Set([
    'فيه',
    'فيها',
    'يحتوي',
    'تحتوي',
    'لديه',
    'لديها',
    'with',
    'has',
    'have',
  ]).has(stem);
}

function isOperationsCue(stem: string): boolean {
  return new Set([
    'عمليات',
    'عمليه',
    'وظائف',
    'اجراءات',
    'operations',
    'actions',
    'functions',
    'commands',
  ]).has(stem);
}

function classifyOpVerb(stem: string): OpVerb | null {
  switch (stem) {
    case 'اضافه':
    case 'انشاء':
    case 'تسجيل':
    case 'ادخال':
    case 'add':
    case 'create':
    case 'register':
    case 'insert':
      return 'create';
    case 'حذف':
    case 'ازاله':
    case 'مسح':
    case 'الغاء':
    case 'delete':
    case 'remove':
    case 'erase':
      return 'delete';
    case 'تعديل':
    case 'تحديث':
    case 'تغيير':
    case 'تحرير':
    case 'اكمال':
    case 'update':
    case 'edit':
    case 'modify':
    case 'complete':
      return 'update';
    case 'بحث':
    case 'ابحث':
    case 'استعلام':
    case 'find':
    case 'search':
    case 'lookup':
    case 'query':
      return 'find';
    case 'عرض':
    case 'جلب':
    case 'سرد':
    case 'قراءه':
    case 'list':
    case 'get':
    case 'show':
    case 'fetch':
      return 'list';
    case 'حساب':
    case 'احتساب':
    case 'جمع':
    case 'تقييم':
    case 'calculate':
    case 'compute':
      return 'calculate';
    case 'تحقق':
    case 'فحص':
    case 'تدقيق':
    case 'validate':
    case 'check':
    case 'verify':
      return 'validate';
    default:
      return null;
  }
}

function isClearOperationVerb(stem: string): boolean {
  const v = classifyOpVerb(stem);
  return v === 'create' || v === 'delete' || v === 'update' || v === 'find' || v === 'validate';
}

function isKnownToken(stem: string): boolean {
  return (
    dictionaryEntityLookup(stem) !== null ||
    dictionaryFieldLookup(stem) !== null ||
    classifyOpVerb(stem) !== null ||
    isStrictEntityCue(stem) ||
    isSoftEntityCue(stem) ||
    isOperationsCue(stem) ||
    isFieldsIntroducer(stem) ||
    isHasConnector(stem) ||
    SIMULATION_KEYWORDS.has(stem) ||
    UI_KEYWORDS.has(stem) ||
    FILLER_WORDS.has(stem)
  );
}

function pushCliticTrimmedWord(word: string, out: Token[]): void {
  let chosen = word;
  if (word.startsWith('بال')) {
    const afterB = word.slice(3);
    const cand = `ال${afterB}`;
    const k = semanticKey(cand);
    if (Array.from(afterB).length >= 2 && isKnownToken(stripAlKey(k))) {
      chosen = cand;
    }
  } else if (word.startsWith('لل')) {
    const afterLl = word.slice(2);
    const cand = `ال${afterLl}`;
    const k = semanticKey(cand);
    if (Array.from(afterLl).length >= 2 && isKnownToken(stripAlKey(k))) {
      chosen = cand;
    }
  }
  out.push({ kind: 'word', raw: chosen, key: semanticKey(chosen) });
}

function pushSplitWord(word: string, out: Token[]): void {
  const lower = word.toLowerCase();
  if (lower === '&' || lower === 'and' || lower === 'و') {
    out.push({ kind: 'conj' });
    return;
  }

  if (lower.startsWith('و')) {
    const afterW = lower.slice(1);
    const baseKey = semanticKey(lower);
    const noAlFull = stripAlKey(baseKey);
    if (!ROOT_W_WORDS.has(noAlFull)) {
      const afterWChars = Array.from(afterW).length;
      const afterKey = semanticKey(afterW);
      const afterNoAl = stripAlKey(afterKey);

      const startsWithAlConj = afterW.startsWith('ال') && afterWChars >= 4;
      const knownAfterW =
        afterWChars >= 2 &&
        (isKnownToken(afterNoAl) ||
          isStrictEntityCue(afterNoAl) ||
          isOperationsCue(afterNoAl) ||
          classifyOpVerb(afterNoAl) !== null ||
          isFieldsIntroducer(afterNoAl));
      const longUnknownAfterW =
        afterWChars >= 4 && containsArabicText(afterW) && !ROOT_W_WORDS.has(afterNoAl);

      if (startsWithAlConj || knownAfterW || longUnknownAfterW) {
        out.push({ kind: 'conj' });
        pushCliticTrimmedWord(afterW, out);
        return;
      }
    }
  }

  pushCliticTrimmedWord(lower, out);
}

function tokenizePrompt(prompt: string): Token[] {
  const normalized = normalizeArabicSurface(prompt);

  const tokens: Token[] = [];
  let current = '';

  for (const ch of normalized) {
    if (
      ch === '،' ||
      ch === ',' ||
      ch === '.' ||
      ch === ';' ||
      ch === '؛' ||
      ch === '\n' ||
      ch === '\r'
    ) {
      if (current) {
        pushSplitWord(current, tokens);
        current = '';
      }
      const last = tokens[tokens.length - 1];
      if (!last || last.kind !== 'break') {
        tokens.push({ kind: 'break' });
      }
    } else if (
      /\s/.test(ch) ||
      ':/\\()[]{}"\'«»—–!?؟|+*'.includes(ch)
    ) {
      if (current) {
        pushSplitWord(current, tokens);
        current = '';
      }
    } else if (ch === '-') {
      if (current) current += '_';
    } else {
      current += ch;
    }
  }

  if (current) {
    pushSplitWord(current, tokens);
  }
  return tokens;
}

function dictionaryDomainLookup(stem: string): string | null {
  const dict: Record<string, string> = {
    متجر: 'store',
    محل: 'store',
    دكان: 'store',
    سوق: 'store',
    مخزون: 'inventory',
    مستودع: 'inventory',
    مخزن: 'inventory',
    مكتبه: 'library',
    مدرسه: 'school',
    جامعه: 'school',
    عياده: 'clinic',
    مستشفي: 'clinic',
    شركه: 'company',
    مؤسسه: 'company',
    عقارات: 'real_estate',
    عقار: 'real_estate',
    محاكاه: 'physics_sim',
    فيزياء: 'physics_sim',
    لعبه: 'game',
    العاب: 'game',
    مبيعات: 'sales',
    ماليه: 'finance',
    محاسبه: 'finance',
    حجوزات: 'booking',
    حجز: 'booking',
    مراقبه: 'monitor',
  };
  return dict[stem] ?? null;
}

function dictionaryEntityLookup(stem: string): string | null {
  const dict: Record<string, string> = {
    متجر: 'store',
    محل: 'store',
    دكان: 'store',
    store: 'store',
    shop: 'store',
    مخزون: 'inventory',
    مستودع: 'inventory',
    inventory: 'inventory',
    warehouse: 'inventory',
    منتج: 'product',
    منتجات: 'product',
    سلعه: 'product',
    بضاعه: 'product',
    product: 'product',
    products: 'product',
    مستخدم: 'user',
    مستخدمين: 'user',
    مستخدمون: 'user',
    user: 'user',
    users: 'user',
    طالب: 'student',
    طلاب: 'student',
    تلميذ: 'student',
    student: 'student',
    students: 'student',
    عميل: 'customer',
    عملاء: 'customer',
    زبون: 'customer',
    زبائن: 'customer',
    customer: 'customer',
    customers: 'customer',
    client: 'customer',
    clients: 'customer',
    مورد: 'supplier',
    موردين: 'supplier',
    supplier: 'supplier',
    vendor: 'supplier',
    فاتوره: 'invoice',
    فواتير: 'invoice',
    invoice: 'invoice',
    invoices: 'invoice',
    طلب: 'order',
    طلبات: 'order',
    طلبيه: 'order',
    order: 'order',
    orders: 'order',
    مهمه: 'task',
    مهام: 'task',
    task: 'task',
    tasks: 'task',
    كتاب: 'book',
    كتب: 'book',
    book: 'book',
    books: 'book',
    مقال: 'article',
    مقاله: 'article',
    مقالات: 'article',
    article: 'article',
    post: 'article',
    موظف: 'employee',
    موظفين: 'employee',
    عامل: 'employee',
    employee: 'employee',
    employees: 'employee',
    staff: 'employee',
    قسم: 'department',
    اقسام: 'department',
    department: 'department',
    فئه: 'category',
    تصنيف: 'category',
    تصنيفات: 'category',
    صنف: 'category',
    category: 'category',
    categories: 'category',
    حساب: 'account',
    حسابات: 'account',
    account: 'account',
    accounts: 'account',
    معامله: 'transaction',
    معاملات: 'transaction',
    transaction: 'transaction',
    دفعه: 'payment',
    مدفوعات: 'payment',
    سداد: 'payment',
    payment: 'payment',
    تقرير: 'report',
    تقارير: 'report',
    report: 'report',
    reports: 'report',
    رساله: 'message',
    رسائل: 'message',
    message: 'message',
    messages: 'message',
    اشعار: 'notification',
    تنبيه: 'notification',
    notification: 'notification',
    تذكره: 'ticket',
    تذاكر: 'ticket',
    ticket: 'ticket',
    tickets: 'ticket',
    جلسه: 'session',
    session: 'session',
    ملف: 'file_record',
    ملفات: 'file_record',
    file: 'file_record',
    سجل: 'record_item',
    سجلات: 'record_item',
    record: 'record_item',
    records: 'record_item',
    عنصر: 'item',
    عناصر: 'item',
    item: 'item',
    items: 'item',
    جهاز: 'device',
    اجهزه: 'device',
    device: 'device',
    مستشعر: 'sensor',
    حساس: 'sensor',
    sensor: 'sensor',
    مركبه: 'vehicle',
    سياره: 'vehicle',
    سيارات: 'vehicle',
    vehicle: 'vehicle',
    car: 'vehicle',
    رحله: 'trip',
    رحلات: 'trip',
    trip: 'trip',
    موعد: 'booking',
    مواعيد: 'booking',
    حجز: 'booking',
    حجوزات: 'booking',
    booking: 'booking',
    appointment: 'booking',
    مريض: 'patient',
    مرضي: 'patient',
    patient: 'patient',
    patients: 'patient',
    طبيب: 'doctor',
    دكتور: 'doctor',
    doctor: 'doctor',
    دواء: 'medicine',
    ادويه: 'medicine',
    medicine: 'medicine',
    دوره: 'course',
    ماده: 'course',
    كورس: 'course',
    course: 'course',
    شقه: 'apartment',
    apartment: 'apartment',
    جسيم: 'particle',
    جسم: 'particle',
    particle: 'particle',
    body: 'particle',
  };
  return dict[stem] ?? null;
}

function dictionaryFieldLookup(stem: string): DictFieldEntry | null {
  const nonEmpty: FieldConstraints = { ...defaultConstraints(), non_empty: true };
  const nonNegF64: FieldConstraints = { ...defaultConstraints(), range_min: 0 };

  const mk = (
    name: string,
    fieldType: string,
    constraints: FieldConstraints = defaultConstraints(),
    required = true,
  ): DictFieldEntry => ({ name, fieldType, constraints, required });

  const table: Record<string, DictFieldEntry> = {
    اسم: mk('name', 'String', nonEmpty, true),
    name: mk('name', 'String', nonEmpty, true),
    عنوان: mk('title', 'String', nonEmpty, true),
    title: mk('title', 'String', nonEmpty, true),
    موقع: mk('address', 'String', nonEmpty, true),
    مكان: mk('address', 'String', nonEmpty, true),
    address: mk('address', 'String', nonEmpty, true),
    location: mk('address', 'String', nonEmpty, true),
    وصف: mk('description', 'String', defaultConstraints(), false),
    تفاصيل: mk('description', 'String', defaultConstraints(), false),
    نبذه: mk('description', 'String', defaultConstraints(), false),
    description: mk('description', 'String', defaultConstraints(), false),
    details: mk('description', 'String', defaultConstraints(), false),
    سعر: mk('price', 'f64', nonNegF64, true),
    ثمن: mk('price', 'f64', nonNegF64, true),
    price: mk('price', 'f64', nonNegF64, true),
    تكلفه: mk('cost', 'f64', nonNegF64, true),
    كلفه: mk('cost', 'f64', nonNegF64, true),
    cost: mk('cost', 'f64', nonNegF64, true),
    مبلغ: mk('amount', 'f64', nonNegF64, true),
    قيمه: mk('amount', 'f64', nonNegF64, true),
    اجمالي: mk('amount', 'f64', nonNegF64, true),
    مجموع: mk('amount', 'f64', nonNegF64, true),
    amount: mk('amount', 'f64', nonNegF64, true),
    total: mk('amount', 'f64', nonNegF64, true),
    رصيد: mk('balance', 'f64', defaultConstraints(), true),
    balance: mk('balance', 'f64', defaultConstraints(), true),
    راتب: mk('salary', 'f64', nonNegF64, true),
    ميزانيه: mk('salary', 'f64', nonNegF64, true),
    salary: mk('salary', 'f64', nonNegF64, true),
    budget: mk('salary', 'f64', nonNegF64, true),
    وزن: mk('weight', 'f64', nonNegF64, true),
    كتله: mk('weight', 'f64', nonNegF64, true),
    weight: mk('weight', 'f64', nonNegF64, true),
    mass: mk('weight', 'f64', nonNegF64, true),
    نسبه: mk('rate', 'f64', defaultConstraints(), true),
    معدل: mk('rate', 'f64', defaultConstraints(), true),
    rate: mk('rate', 'f64', defaultConstraints(), true),
    ratio: mk('rate', 'f64', defaultConstraints(), true),
    سرعه: mk('velocity', 'f64', defaultConstraints(), true),
    speed: mk('velocity', 'f64', defaultConstraints(), true),
    velocity: mk('velocity', 'f64', defaultConstraints(), true),
    مساحه: mk('area', 'f64', nonNegF64, true),
    area: mk('area', 'f64', nonNegF64, true),
    طول: mk('length', 'f64', nonNegF64, true),
    length: mk('length', 'f64', nonNegF64, true),
    عرض: mk('width', 'f64', nonNegF64, true),
    width: mk('width', 'f64', nonNegF64, true),
    ارتفاع: mk('height', 'f64', nonNegF64, true),
    height: mk('height', 'f64', nonNegF64, true),
    نقاط: mk('score', 'f64', defaultConstraints(), true),
    درجه: mk('score', 'f64', defaultConstraints(), true),
    علامه: mk('score', 'f64', defaultConstraints(), true),
    score: mk('score', 'f64', defaultConstraints(), true),
    grade: mk('score', 'f64', defaultConstraints(), true),
    كميه: mk('quantity', 'u64', defaultConstraints(), true),
    مقدار: mk('quantity', 'u64', defaultConstraints(), true),
    quantity: mk('quantity', 'u64', defaultConstraints(), true),
    qty: mk('quantity', 'u64', defaultConstraints(), true),
    عدد: mk('count', 'u64', defaultConstraints(), true),
    عداد: mk('count', 'u64', defaultConstraints(), true),
    count: mk('count', 'u64', defaultConstraints(), true),
    عمر: mk('age', 'u64', defaultConstraints(), true),
    سن: mk('age', 'u64', defaultConstraints(), true),
    age: mk('age', 'u64', defaultConstraints(), true),
    رقم: mk('id', 'u64', defaultConstraints(), true),
    معرف: mk('id', 'u64', defaultConstraints(), true),
    id: mk('id', 'u64', defaultConstraints(), true),
    كود: mk('code', 'String', nonEmpty, true),
    رمز: mk('code', 'String', nonEmpty, true),
    code: mk('code', 'String', nonEmpty, true),
    sku: mk('code', 'String', nonEmpty, true),
    حاله: mk('is_active', 'bool', defaultConstraints(), true),
    نشط: mk('is_active', 'bool', defaultConstraints(), true),
    status: mk('is_active', 'bool', defaultConstraints(), true),
    active: mk('is_active', 'bool', defaultConstraints(), true),
    is_active: mk('is_active', 'bool', defaultConstraints(), true),
    مفعل: mk('is_enabled', 'bool', defaultConstraints(), true),
    enabled: mk('is_enabled', 'bool', defaultConstraints(), true),
    is_enabled: mk('is_enabled', 'bool', defaultConstraints(), true),
    مكتمل: mk('is_completed', 'bool', defaultConstraints(), true),
    منجز: mk('is_completed', 'bool', defaultConstraints(), true),
    completed: mk('is_completed', 'bool', defaultConstraints(), true),
    done: mk('is_completed', 'bool', defaultConstraints(), true),
    is_completed: mk('is_completed', 'bool', defaultConstraints(), true),
    متاح: mk('is_available', 'bool', defaultConstraints(), true),
    متوفر: mk('is_available', 'bool', defaultConstraints(), true),
    available: mk('is_available', 'bool', defaultConstraints(), true),
    is_available: mk('is_available', 'bool', defaultConstraints(), true),
    مدفوع: mk('is_paid', 'bool', defaultConstraints(), true),
    paid: mk('is_paid', 'bool', defaultConstraints(), true),
    is_paid: mk('is_paid', 'bool', defaultConstraints(), true),
    هاتف: mk('phone', 'String', nonEmpty, true),
    جوال: mk('phone', 'String', nonEmpty, true),
    موبايل: mk('phone', 'String', nonEmpty, true),
    تلفون: mk('phone', 'String', nonEmpty, true),
    تليفون: mk('phone', 'String', nonEmpty, true),
    phone: mk('phone', 'String', nonEmpty, true),
    mobile: mk('phone', 'String', nonEmpty, true),
    بريد: mk('email', 'String', nonEmpty, true),
    ايميل: mk('email', 'String', nonEmpty, true),
    email: mk('email', 'String', nonEmpty, true),
    تاريخ: mk('created_at', 'String', nonEmpty, true),
    date: mk('created_at', 'String', nonEmpty, true),
    created_at: mk('created_at', 'String', nonEmpty, true),
    وقت: mk('timestamp', 'String', nonEmpty, true),
    time: mk('timestamp', 'String', nonEmpty, true),
    timestamp: mk('timestamp', 'String', nonEmpty, true),
    مؤلف: mk('author', 'String', nonEmpty, true),
    كاتب: mk('author', 'String', nonEmpty, true),
    author: mk('author', 'String', nonEmpty, true),
    مالك: mk('owner', 'String', nonEmpty, true),
    صاحب: mk('owner', 'String', nonEmpty, true),
    owner: mk('owner', 'String', nonEmpty, true),
    لون: mk('color', 'String', nonEmpty, true),
    color: mk('color', 'String', nonEmpty, true),
    نوع: mk('kind', 'String', nonEmpty, true),
    صنف: mk('kind', 'String', nonEmpty, true),
    kind: mk('kind', 'String', nonEmpty, true),
    category: mk('kind', 'String', nonEmpty, true),
    غرف: mk('rooms', 'u64', defaultConstraints(), true),
    rooms: mk('rooms', 'u64', defaultConstraints(), true),
    وسوم: mk('tags', 'Vec<String>', defaultConstraints(), false),
    tags: mk('tags', 'Vec<String>', defaultConstraints(), false),
    قائمه: mk('items', 'Vec<String>', defaultConstraints(), false),
    عناصر: mk('items', 'Vec<String>', defaultConstraints(), false),
    list: mk('items', 'Vec<String>', defaultConstraints(), false),
    items: mk('items', 'Vec<String>', defaultConstraints(), false),
    مرفقات: mk('attachments', 'Vec<String>', defaultConstraints(), false),
    attachments: mk('attachments', 'Vec<String>', defaultConstraints(), false),
    ملاحظات: mk('notes', 'Option<String>', defaultConstraints(), false),
    ملاحظه: mk('notes', 'Option<String>', defaultConstraints(), false),
    تعليق: mk('notes', 'Option<String>', defaultConstraints(), false),
    notes: mk('notes', 'Option<String>', defaultConstraints(), false),
    note: mk('notes', 'Option<String>', defaultConstraints(), false),
    comment: mk('notes', 'Option<String>', defaultConstraints(), false),
  };
  return table[stem] ?? null;
}

function inferTypeFromIdentifier(ident: string): {
  fieldType: string;
  constraints: FieldConstraints;
  required: boolean;
} {
  if (
    ident.startsWith('is_') ||
    ident.startsWith('has_') ||
    new Set(['active', 'enabled', 'completed', 'available', 'paid', 'verified']).has(ident)
  ) {
    return { fieldType: 'bool', constraints: defaultConstraints(), required: true };
  }
  const f64NonNeg = new Set([
    'price',
    'cost',
    'weight',
    'mass',
    'amount',
    'salary',
    'budget',
    'area',
    'width',
    'height',
    'length',
  ]);
  const f64All = new Set([
    ...f64NonNeg,
    'balance',
    'rate',
    'ratio',
    'score',
    'velocity',
    'speed',
    'distance',
    'temperature',
  ]);
  if (f64All.has(ident)) {
    return {
      fieldType: 'f64',
      constraints: {
        ...defaultConstraints(),
        range_min: f64NonNeg.has(ident) ? 0 : null,
      },
      required: true,
    };
  }
  if (new Set(['id', 'quantity', 'count', 'age', 'year', 'priority']).has(ident)) {
    return { fieldType: 'u64', constraints: defaultConstraints(), required: true };
  }
  if (new Set(['tags', 'items', 'categories', 'attachments', 'list']).has(ident)) {
    return { fieldType: 'Vec<String>', constraints: defaultConstraints(), required: false };
  }
  if (new Set(['notes', 'note', 'comment', 'remarks']).has(ident)) {
    return { fieldType: 'Option<String>', constraints: defaultConstraints(), required: false };
  }
  return {
    fieldType: 'String',
    constraints: { ...defaultConstraints(), non_empty: true },
    required: true,
  };
}

function buildFieldFromTokens(tokens: Array<[string, string]>): FieldSpec | null {
  const meaningful: Array<[string, string]> = [];
  for (const [raw, key] of tokens) {
    const stem = stripAlKey(key);
    if (FILLER_WORDS.has(stem) || PREPOSITIONS.has(stem)) continue;
    meaningful.push([raw, stem]);
  }
  if (meaningful.length === 0) return null;

  let explicitType: string | null = null;
  if (meaningful.length >= 2) {
    const lastStem = meaningful[meaningful.length - 1][1];
    try {
      explicitType = toRustType(parseFieldType(lastStem));
      meaningful.pop();
    } catch {
      // Not an explicit Rust field type token
    }
  }

  let isList = false;
  let isOptional = false;
  let keptParts: Array<[string, string]> = [];

  for (const [raw, stem] of meaningful) {
    if (['قائمه', 'مجموعه', 'list', 'array', 'vec'].includes(stem)) {
      isList = true;
      if (meaningful.length > 1) continue;
    }
    if (['اختياري', 'optional', 'nullable'].includes(stem)) {
      isOptional = true;
      if (meaningful.length > 1) continue;
    }
    keptParts.push([raw, stem]);
  }
  if (keptParts.length === 0) keptParts = meaningful;

  const joinedStems = keptParts.map((p) => p[1]).join('_');
  let fieldName: string;
  let inferredType: string;
  let constraints: FieldConstraints;
  let required: boolean;

  if (keptParts.length === 1) {
    const [raw, stem] = keptParts[0];
    const entry = dictionaryFieldLookup(stem);
    if (entry) {
      fieldName = entry.name;
      inferredType = entry.fieldType;
      constraints = { ...entry.constraints };
      required = entry.required;
    } else {
      const entRef = dictionaryEntityLookup(stem);
      if (entRef) {
        fieldName = entRef;
        const inferred = inferTypeFromIdentifier(fieldName);
        inferredType = inferred.fieldType;
        constraints = inferred.constraints;
        required = inferred.required;
      } else {
        fieldName = transliterateToSnakeWithPrefix(stripAlRaw(raw), 'field');
        const inferred = inferTypeFromIdentifier(fieldName);
        inferredType = inferred.fieldType;
        constraints = inferred.constraints;
        required = inferred.required;
      }
    }
  } else {
    const direct = dictionaryFieldLookup(joinedStems);
    if (direct) {
      fieldName = direct.name;
      inferredType = direct.fieldType;
      constraints = { ...direct.constraints };
      required = direct.required;
    } else if (
      ['رقم_هاتف', 'رقم_جوال', 'رقم_موبايل', 'phone_number'].includes(joinedStems)
    ) {
      fieldName = 'phone_number';
      inferredType = 'String';
      constraints = { ...defaultConstraints(), non_empty: true };
      required = true;
    } else if (['بريد_الكتروني', 'email_address'].includes(joinedStems)) {
      fieldName = 'email';
      inferredType = 'String';
      constraints = { ...defaultConstraints(), non_empty: true };
      required = true;
    } else if (['اسم_مستخدم', 'اسم_المستخدم', 'user_name', 'username'].includes(joinedStems)) {
      fieldName = 'username';
      inferredType = 'String';
      constraints = { ...defaultConstraints(), non_empty: true };
      required = true;
    } else if (['active_status', 'حاله_تفعيل', 'حاله_نشاط'].includes(joinedStems)) {
      fieldName = 'is_active';
      inferredType = 'bool';
      constraints = defaultConstraints();
      required = true;
    } else if (['completed_status', 'done_status', 'حاله_اكمال', 'حاله_انجاز'].includes(joinedStems)) {
      fieldName = 'is_completed';
      inferredType = 'bool';
      constraints = defaultConstraints();
      required = true;
    } else if (['enabled_status', 'available_status', 'paid_status'].includes(joinedStems)) {
      fieldName =
        joinedStems === 'enabled_status'
          ? 'is_enabled'
          : joinedStems === 'available_status'
            ? 'is_available'
            : 'is_paid';
      inferredType = 'bool';
      constraints = defaultConstraints();
      required = true;
    } else {
      const translatedParts = keptParts.map(([raw, stem]) => {
        const df = dictionaryFieldLookup(stem);
        if (df) return df.name;
        const de = dictionaryEntityLookup(stem);
        if (de) return de;
        return transliterateToSnake(stripAlRaw(raw));
      });
      fieldName = sanitizeSnakeIdent(translatedParts.join('_'));
      const lastEntry = dictionaryFieldLookup(keptParts[keptParts.length - 1][1]);
      if (lastEntry) {
        inferredType = lastEntry.fieldType;
        constraints = { ...lastEntry.constraints };
        required = lastEntry.required;
      } else {
        const inferred = inferTypeFromIdentifier(fieldName);
        inferredType = inferred.fieldType;
        constraints = inferred.constraints;
        required = inferred.required;
      }
    }
  }

  let finalType = inferredType;
  if (explicitType) {
    finalType = explicitType;
  } else if (isList) {
    finalType = inferredType.startsWith('Vec<') ? inferredType : `Vec<${inferredType}>`;
  } else if (isOptional) {
    finalType = inferredType.startsWith('Option<') ? inferredType : `Option<${inferredType}>`;
  }

  const parsedFinal = parseFieldType(finalType);
  const isNum =
    parsedFinal.kind === 'U64' ||
    parsedFinal.kind === 'I64' ||
    parsedFinal.kind === 'F64' ||
    ((parsedFinal.kind === 'Option' || parsedFinal.kind === 'Vec') &&
      (parsedFinal.inner.kind === 'U64' ||
        parsedFinal.inner.kind === 'I64' ||
        parsedFinal.inner.kind === 'F64'));
  const isStrOrVec =
    parsedFinal.kind === 'String' ||
    parsedFinal.kind === 'Vec' ||
    (parsedFinal.kind === 'Option' && parsedFinal.inner.kind === 'String');

  if (!isNum) {
    constraints.range_min = null;
    constraints.range_max = null;
  }
  if (!isStrOrVec) {
    constraints.non_empty = false;
    constraints.min_len = null;
    constraints.max_len = null;
  }
  const finalRequired = parsedFinal.kind === 'Option' ? false : required;

  return {
    name: sanitizeSnakeIdent(fieldName, 'field'),
    field_type: finalType,
    required: finalRequired,
    constraints,
  };
}

function isUiLayoutNounInContext(tokens: Token[], idx: number, stem: string): boolean {
  if (!['جدول', 'جداول', 'نموذج', 'بيانات', 'table', 'tables', 'form'].includes(stem)) {
    return false;
  }
  if (idx > 0) {
    const prev = tokens[idx - 1];
    if (prev && prev.kind === 'word') {
      const prevStem = stripAlKey(prev.key);
      if (
        [
          'بنظام',
          'شكل',
          'بشكل',
          'عرض',
          'تخطيط',
          'واجهه',
          'شاشه',
          'لوحه',
          'نوع',
          'نمط',
          'preset',
          'mode',
          'style',
          'layout',
        ].includes(prevStem)
      ) {
        return true;
      }
    }
  }
  for (let j = idx + 1; j < Math.min(tokens.length, idx + 4); j += 1) {
    const nt = tokens[j];
    if (nt.kind === 'break') break;
    if (nt.kind === 'conj') continue;
    const ns = stripAlKey(nt.key);
    if (
      ['فيها', 'فيه', 'لها', 'له', 'كيان', 'entity', 'struct', 'عرض', 'نماذج', 'جدول', 'table', 'form'].includes(
        ns,
      ) ||
      UI_KEYWORDS.has(ns)
    ) {
      return true;
    }
    break;
  }
  return false;
}

function detectBehaviorProfile(tokens: Token[], template: SystemTemplate): BehaviorProfile {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['صارم', 'تدقيق', 'strict', 'audit', 'strict_audit'].includes(stem)) {
      return 'strict_audit';
    }
    if (['حمايه', 'مخزون_محمي', 'guard', 'resource_guard'].includes(stem)) {
      return 'resource_guard';
    }
    if (['سريع', 'مباشر', 'fast', 'fast_ops'].includes(stem)) {
      return 'fast_ops';
    }
    if (['متوازن', 'balanced'].includes(stem)) {
      return 'balanced';
    }
  }
  if (template === 'inventory' || template === 'store_pos') return 'resource_guard';
  if (template === 'finance_ledger' || template === 'hr_directory') return 'strict_audit';
  if (template === 'tasks_ops') return 'fast_ops';
  return 'balanced';
}

function detectExplicitUiThemeMode(tokens: Token[]): string | null {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['تباين', 'high_contrast', 'contrast'].includes(stem)) return 'high_contrast';
    if (['فاتح', 'فاتحه', 'نهاري', 'ابيض', 'light'].includes(stem)) return 'light';
    if (['داكن', 'داكنه', 'ليلي', 'ليليه', 'اسود', 'dark'].includes(stem)) return 'dark';
  }
  return null;
}

function detectUiColorTheme(
  tokens: Token[],
  projectName: string,
  template: SystemTemplate,
  explicitThemeMode: string | null,
): string {
  if (explicitThemeMode === 'high_contrast') return 'custom';
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['زمرد', 'زمردي', 'اخضر', 'emerald', 'emerald_forest'].includes(stem)) {
      return 'emerald_forest';
    }
    if (['كهرمان', 'كهرماني', 'ذهبي', 'amber', 'amber_graphite'].includes(stem)) {
      return 'amber_graphite';
    }
    if (['نيلي', 'بنفسجي', 'indigo', 'royal_indigo'].includes(stem)) {
      return 'royal_indigo';
    }
    if (['رملي', 'sand', 'sand_light'].includes(stem)) {
      return 'sand_light';
    }
    if (['قرمزي', 'احمر', 'crimson', 'crimson_noir'].includes(stem)) {
      return 'crimson_noir';
    }
    if (['محيط', 'ازرق', 'ocean', 'ocean_slate'].includes(stem)) {
      return 'ocean_slate';
    }
  }
  if (explicitThemeMode === 'light') return 'sand_light';
  return pickColorThemeForSeed(projectName, template).id;
}

function detectUiPreset(tokens: Token[], projectName: string, templateHint: string): string {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['شريط', 'علوي', 'topbar', 'compact_topbar'].includes(stem)) {
      return 'compact_topbar';
    }
    if (
      ['جدول', 'جداول', 'نموذج', 'نماذج', 'table', 'tables', 'forms', 'form_table', 'form'].includes(
        stem,
      )
    ) {
      return 'form_table';
    }
    if (['بطاقات', 'بطاقه', 'كروت', 'cards', 'card', 'grid', 'card_grid'].includes(stem)) {
      return 'card_grid';
    }
    if (['مقسمه', 'مقسم', 'تقسيم', 'split', 'workspace', 'split_workspace'].includes(stem)) {
      return 'split_workspace';
    }
    if (['جانبيه', 'جانبي', 'sidebar', 'sidebar_dashboard'].includes(stem)) {
      return 'sidebar_dashboard';
    }
  }
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['لوحه', 'احصائيات', 'dashboard'].includes(stem)) return 'sidebar_dashboard';
    if (['قائمه', 'بيانات'].includes(stem)) return 'form_table';
  }
  return pickLayoutPresetForSeed(projectName, templateHint);
}

function detectUiDirection(tokens: Token[], lang: StudioLang, entities: EntitySpec[]): string {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (stem === 'ltr' || stem === 'يسار') return 'ltr';
    if (stem === 'rtl' || stem === 'يمين') return 'rtl';
  }
  if (lang === 'ar' || entities.some((e) => containsArabicText(e.description))) {
    return 'rtl';
  }
  return 'ltr';
}

function formatFriendlyUiTitle(
  projectName: string,
  lang: StudioLang,
  entities: EntitySpec[],
): string {
  const lowerProj = projectName.toLowerCase();
  const firstEntity = entities.find((e) => e.kind === 'struct')?.name ?? '';

  if (lang === 'ar') {
    if (lowerProj.includes('store')) {
      return firstEntity === 'Product' ? 'إدارة المتجر والمنتجات' : 'إدارة المتجر';
    }
    if (lowerProj.includes('inventory') || lowerProj.includes('warehouse')) return 'إدارة المخزون';
    if (lowerProj.includes('library')) return 'إدارة المكتبة';
    if (lowerProj.includes('school')) return 'إدارة المدرسة';
    if (lowerProj.includes('clinic')) return 'إدارة العيادة';
    if (lowerProj.includes('finance')) return 'الإدارة المالية';
    if (lowerProj.includes('booking')) return 'إدارة الحجوزات';
    if (lowerProj.includes('physics')) return 'محاكاة الفيزياء';

    const entityTitles: Record<string, string> = {
      Product: 'إدارة المنتجات',
      Order: 'إدارة الطلبات',
      Task: 'إدارة المهام',
      Item: 'إدارة المخزون',
      WarehouseItem: 'إدارة المخزون',
      Customer: 'إدارة العملاء',
      Invoice: 'إدارة الفواتير',
      Employee: 'إدارة الموظفين',
      Book: 'إدارة الكتب',
      Student: 'إدارة الطلاب',
      Patient: 'إدارة المرضى',
      Ticket: 'إدارة التذاكر',
      Account: 'إدارة الحسابات',
      Transaction: 'إدارة الحسابات',
      Payment: 'إدارة الحسابات',
      Course: 'إدارة الدورات',
      Particle: 'محاكاة الجسيمات',
      Device: 'إدارة الأجهزة',
      Sensor: 'إدارة الأجهزة',
      Booking: 'إدارة المواعيد',
      Appointment: 'إدارة المواعيد',
      Vehicle: 'إدارة المركبات',
      User: 'إدارة المستخدمين',
      Message: 'إدارة الرسائل',
      Report: 'إدارة التقارير',
    };
    if (firstEntity && entityTitles[firstEntity]) {
      return entityTitles[firstEntity];
    }
    return 'تطبيق الإدارة';
  }

  const cleaned = projectName
    .replace(/_management$/, '')
    .replace(/_app$/, '')
    .replace(/_cli$/, '')
    .replace(/_core$/, '');
  if (!cleaned || cleaned === 'generated_offline' || cleaned === 'generated_offline_app') {
    if (firstEntity && firstEntity !== 'RecordItem') {
      return `${firstEntity} Manager`;
    }
    return 'Workspace App';
  }
  const words = cleaned
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  if (words.length === 0) return 'Workspace App';
  return projectName.endsWith('_management') ? `${words.join(' ')} Manager` : words.join(' ');
}

function buildConfiguredUi(
  projectName: string,
  lang: StudioLang,
  enabled: boolean,
  tokens: Token[],
  entities: EntitySpec[],
  template: SystemTemplate,
): UiLayoutSpec {
  const explicitThemeMode = detectExplicitUiThemeMode(tokens);
  const color_theme = detectUiColorTheme(tokens, projectName, template, explicitThemeMode);
  const layout_preset = detectUiPreset(tokens, projectName, template);
  const direction = detectUiDirection(tokens, lang, entities);
  const presetObj = getColorThemePreset(color_theme);
  const theme_mode =
    explicitThemeMode === 'high_contrast'
      ? 'high_contrast'
      : (explicitThemeMode ?? presetObj?.theme_mode ?? 'dark');
  const palette =
    explicitThemeMode === 'high_contrast'
      ? {
          primary: '#FACC15',
          secondary: '#38BDF8',
          background: '#000000',
          surface: '#111827',
          text: '#FFFFFF',
          border: '#FFFFFF',
        }
      : presetObj
        ? {
            primary: presetObj.primary,
            secondary: presetObj.secondary,
            background: presetObj.background,
            surface: presetObj.surface,
            text: presetObj.text,
            border: presetObj.border,
          }
        : {
            primary: '#2563EB',
            secondary: '#0D9488',
            background: '#0F172A',
            surface: '#1E293B',
            text: '#F8FAFC',
            border: '#334155',
          };

  const regions =
    layout_preset === 'form_table'
      ? [
          { id: 'header_bar', role: 'header', x: 0, y: 0, width: 1280, height: 64 },
          { id: 'entry_form', role: 'section', x: 0, y: 64, width: 1280, height: 280 },
          { id: 'records_table', role: 'main', x: 0, y: 344, width: 1280, height: 392 },
          { id: 'footer_status', role: 'footer', x: 0, y: 736, width: 1280, height: 64 },
        ]
      : layout_preset === 'card_grid'
        ? [
            { id: 'header_bar', role: 'header', x: 0, y: 0, width: 1280, height: 64 },
            { id: 'cards_grid', role: 'main', x: 0, y: 64, width: 1280, height: 672 },
            { id: 'footer_status', role: 'footer', x: 0, y: 736, width: 1280, height: 64 },
          ]
        : layout_preset === 'split_workspace'
          ? [
              { id: 'header_bar', role: 'header', x: 0, y: 0, width: 1280, height: 64 },
              { id: 'left_editor', role: 'section', x: 0, y: 64, width: 640, height: 672 },
              { id: 'right_table', role: 'main', x: 640, y: 64, width: 640, height: 672 },
              { id: 'footer_status', role: 'footer', x: 0, y: 736, width: 1280, height: 64 },
            ]
          : [
              { id: 'header_bar', role: 'header', x: 0, y: 0, width: 1280, height: 64 },
              { id: 'sidebar_nav', role: 'sidebar', x: 0, y: 64, width: 260, height: 672 },
              { id: 'main_content', role: 'main', x: 260, y: 64, width: 1020, height: 672 },
              { id: 'footer_status', role: 'footer', x: 0, y: 736, width: 1280, height: 64 },
            ];

  return {
    enabled,
    title: formatFriendlyUiTitle(projectName, lang, entities),
    theme_mode,
    direction,
    layout_preset,
    font_scale: detectUiFontScale(tokens),
    density: detectUiDensity(tokens),
    motion_style: detectUiMotionStyle(tokens),
    confirm_destructive: true,
    color_theme,
    palette,
    canvas_width: 1280,
    canvas_height: 800,
    regions,
  };
}

function detectUiFontScale(tokens: Token[]): 'small' | 'medium' | 'large' {
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    const prev = i > 0 ? tokens[i - 1] : null;
    const prevStem = prev && prev.kind === 'word' ? stripAlKey(prev.key) : '';
    if (['كبير', 'كبيره', 'عريض', 'large'].includes(stem) && ['خط', 'حجم', 'font'].includes(prevStem)) {
      return 'large';
    }
    if (['صغير', 'صغيره', 'دقيق', 'small'].includes(stem) && ['خط', 'حجم', 'font'].includes(prevStem)) {
      return 'small';
    }
  }
  return 'medium';
}

function detectUiDensity(tokens: Token[]): 'compact' | 'comfortable' | 'spacious' {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['مضغوط', 'مكثف', 'compact'].includes(stem)) return 'compact';
    if (['واسع', 'مريح', 'spacious'].includes(stem)) return 'spacious';
  }
  return 'comfortable';
}

function detectUiMotionStyle(tokens: Token[]): 'calm' | 'snappy' | 'none' {
  const words = tokens
    .filter((tok): tok is Extract<Token, { kind: 'word' }> => tok.kind === 'word')
    .map((tok) => stripAlKey(tok.key));
  for (let i = 0; i < words.length; i += 1) {
    const stem = words[i];
    const next = words[i + 1];
    if (
      (stem === 'بدون' || stem === 'بلا' || stem === 'لا') &&
      (next === 'حركه' || next === 'حركات' || next === 'انيميشن' || next === 'motion')
    ) {
      return 'none';
    }
    if (['ساكن', 'ساكنه', 'معطله', 'معطل', 'static', 'reduced'].includes(stem)) return 'none';
    if (['سريعه', 'سريع', 'خفيفه', 'خفيف', 'snappy', 'fast'].includes(stem)) return 'snappy';
  }
  return 'calm';
}

function detectSystemTemplate(
  projectName: string,
  archetype: Archetype,
  entities: EntitySpec[],
): SystemTemplate {
  if (archetype === 'simulation_core') return 'simulation';
  const lower = projectName.toLowerCase();
  if (
    lower.includes('store') ||
    lower.includes('shop') ||
    entities.some((e) => e.name === 'Product' || e.name === 'Order')
  ) {
    return 'store_pos';
  }
  if (
    lower.includes('inventory') ||
    lower.includes('warehouse') ||
    entities.some((e) => e.name === 'WarehouseItem')
  ) {
    return 'inventory';
  }
  if (
    lower.includes('finance') ||
    lower.includes('ledger') ||
    entities.some((e) => e.name === 'LedgerEntry' || e.name === 'Invoice' || e.name === 'Account')
  ) {
    return 'finance_ledger';
  }
  if (lower.includes('hr') || lower.includes('employee') || entities.some((e) => e.name === 'Employee')) {
    return 'hr_directory';
  }
  if (entities.some((e) => e.name === 'Task')) {
    return 'tasks_ops';
  }
  return 'custom';
}

function detectNumberingMode(tokens: Token[]): RecordNumberingMode {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['كود', 'رمز', 'padded', 'code'].includes(stem)) return 'padded_code';
    if (['سنوي', 'سنه', 'year'].includes(stem)) return 'prefixed_year';
  }
  return 'sequential';
}

function detectDefaultUnit(tokens: Token[], lang: StudioLang, template: SystemTemplate): string {
  for (const tok of tokens) {
    if (tok.kind !== 'word') continue;
    const stem = stripAlKey(tok.key);
    if (['ريال', 'sar'].includes(stem)) return lang === 'ar' ? 'ر.س' : 'SAR';
    if (['دولار', 'usd'].includes(stem)) return 'USD';
    if (['يورو', 'eur'].includes(stem)) return 'EUR';
    if (['درهم', 'aed'].includes(stem)) return lang === 'ar' ? 'د.إ' : 'AED';
    if (['دينار', 'kwd'].includes(stem)) return lang === 'ar' ? 'د.ك' : 'KWD';
    if (['جنيه', 'egp'].includes(stem)) return lang === 'ar' ? 'ج.م' : 'EGP';
  }
  if (template === 'store_pos' || template === 'finance_ledger' || template === 'hr_directory') {
    return lang === 'ar' ? 'ر.س' : 'USD';
  }
  if (template === 'inventory') return lang === 'ar' ? 'قطعة' : 'pcs';
  if (template === 'tasks_ops') return lang === 'ar' ? 'ساعة' : 'hrs';
  return '';
}

export interface PromptParseResult {
  spec: BlueprintSpec;
  report: ValidationReport;
  repairReport?: RepairReport;
}

export function parsePromptToBlueprint(prompt: string): PromptParseResult {
  const byteLen = new TextEncoder().encode(prompt).length;
  if (byteLen > MAX_PROMPT_BYTES) {
    throw new Error(
      `prompt length (${byteLen} bytes) exceeds maximum (${MAX_PROMPT_BYTES} bytes)`,
    );
  }

  const isArabic = containsArabicText(prompt);
  const language: StudioLang = isArabic ? 'ar' : 'en';
  const tokens = tokenizePrompt(prompt);

  let archetype: Archetype = 'cli_tool';
  let wantsUi = false;
  tokens.forEach((tok, idx) => {
    if (tok.kind !== 'word') return;
    const stem = stripAlKey(tok.key);
    if (SIMULATION_KEYWORDS.has(tok.key) || SIMULATION_KEYWORDS.has(stem)) {
      archetype = 'simulation_core';
    }
    if (UI_KEYWORDS.has(tok.key) || UI_KEYWORDS.has(stem) || isUiLayoutNounInContext(tokens, idx, stem)) {
      wantsUi = true;
    }
  });

  const entities: EntitySpec[] = [];
  const entityKeys: string[] = [];
  const operations: OperationSpec[] = [];
  const preambleKeys: string[] = [];

  let mode: Mode = { kind: 'preamble' };
  let activeEntityIdx: number | null = null;
  let pendingFieldTokens: Array<[string, string]> = [];
  let currentOpVerb: OpVerb | null = null;
  let currentOpTargetTokens: Array<[string, string]> = [];

  const ensureEntity = (raw: string, key: string): number => {
    const stem = stripAlKey(key);
    const englishBase =
      dictionaryEntityLookup(stem) ?? transliterateToSnake(stripAlRaw(raw));
    const pascal = sanitizePascalIdent(englishBase);
    const existing = entities.findIndex((e) => e.name === pascal);
    if (existing >= 0) return existing;

    entities.push({
      name: pascal,
      kind: 'struct',
      description: isArabic
        ? `كيان ${pascal} مولّد حتمياً بدون إنترنت`
        : `Deterministic offline entity ${pascal}`,
      fields: [],
      variants: [],
    });
    entityKeys.push(stem);
    return entities.length - 1;
  };

  const flushField = (eidx: number): void => {
    if (pendingFieldTokens.length === 0) return;
    const batch = pendingFieldTokens;
    pendingFieldTokens = [];
    const ent = entities[eidx];
    if (!ent) return;
    const field = buildFieldFromTokens(batch);
    if (field && !ent.fields.some((f) => f.name === field.name)) {
      ent.fields.push(field);
    }
  };

  const flushOp = (): void => {
    if (!currentOpVerb) {
      currentOpTargetTokens = [];
      return;
    }
    const verb = currentOpVerb;
    const targets = currentOpTargetTokens;
    currentOpVerb = null;
    currentOpTargetTokens = [];

    let targetIdx: number;
    if (targets.length > 0) {
      const [raw, key] = targets[0];
      const stem = stripAlKey(key);
      const pascal = sanitizePascalIdent(
        dictionaryEntityLookup(stem) ?? transliterateToSnake(stripAlRaw(raw)),
      );
      const posByName = entities.findIndex((e) => e.name === pascal);
      const posByKey = entityKeys.findIndex((k) => k === stem);
      targetIdx =
        posByName >= 0 ? posByName : posByKey >= 0 ? posByKey : ensureEntity(raw, key);
    } else if (activeEntityIdx !== null) {
      targetIdx = activeEntityIdx;
    } else {
      targetIdx = ensureEntity('RecordItem', 'record_item');
    }

    const entityName = entities[targetIdx]?.name ?? 'RecordItem';
    const entitySnake = pascalToSnake(entityName);
    let op: OperationSpec;
    if (verb === 'create') {
      op = {
        name: sanitizeSnakeIdent(`create_${entitySnake}`),
        description: isArabic
          ? `التحقق من ${entityName} وإنشاؤه محلياً بدون إنترنت`
          : `Validate and create ${entityName} offline`,
        input_entity: entityName,
        params: [],
        output_type: entityName,
        error_variant: sanitizePascalIdent(`Create${entityName}`),
        preconditions: [`input ${entityName} passes validation`],
        postconditions: [`returns validated ${entityName}`],
      };
    } else if (verb === 'delete') {
      op = {
        name: sanitizeSnakeIdent(`delete_${entitySnake}`),
        description: isArabic
          ? `حذف سجل ${entityName} بناءً على المعرف الرقمي`
          : `Delete ${entityName} record by numeric identifier`,
        input_entity: null,
        params: [{ name: 'id', param_type: 'u64' } satisfies ParamSpec],
        output_type: 'bool',
        error_variant: sanitizePascalIdent(`Delete${entityName}`),
        preconditions: ['id is non-zero'],
        postconditions: ['returns true if deleted deterministically'],
      };
    } else if (verb === 'update') {
      op = {
        name: sanitizeSnakeIdent(`update_${entitySnake}`),
        description: isArabic
          ? `تحديث بيانات ${entityName} بعد التحقق الصارم من الحقول`
          : `Update ${entityName} after strict field validation`,
        input_entity: entityName,
        params: [],
        output_type: 'bool',
        error_variant: sanitizePascalIdent(`Update${entityName}`),
        preconditions: [`updated ${entityName} passes bounds check`],
        postconditions: ['returns deterministic update status'],
      };
    } else if (verb === 'find') {
      op = {
        name: sanitizeSnakeIdent(`find_${entitySnake}`),
        description: isArabic
          ? `البحث الحتمي في سجلات ${entityName} مع تعقيم نص الاستعلام`
          : `Deterministically search ${entityName} records with sanitized query`,
        input_entity: null,
        params: [{ name: 'query', param_type: 'String' }],
        output_type: 'String',
        error_variant: sanitizePascalIdent(`Find${entityName}`),
        preconditions: ['query passes length and sanitization rules'],
        postconditions: ['returns deterministic match summary'],
      };
    } else if (verb === 'list') {
      op = {
        name: sanitizeSnakeIdent(`list_${entitySnake}`),
        description: isArabic
          ? `عرض قائمة سجلات ${entityName} ضمن حدود الكمية القصوى`
          : `List ${entityName} records within max_depth_or_items`,
        input_entity: null,
        params: [{ name: 'filter', param_type: 'String' }],
        output_type: 'Vec<String>',
        error_variant: sanitizePascalIdent(`List${entityName}`),
        preconditions: ['filter passes sanitization'],
        postconditions: ['returns bounded deterministic records'],
      };
    } else if (verb === 'calculate') {
      op = {
        name: sanitizeSnakeIdent(`calculate_${entitySnake}`),
        description: isArabic
          ? `حساب القيمة الحتمية لبيانات ${entityName}`
          : `Compute deterministic metric for ${entityName}`,
        input_entity: entityName,
        params: [],
        output_type: 'f64',
        error_variant: sanitizePascalIdent(`Calculate${entityName}`),
        preconditions: [`${entityName} numeric bounds are valid`],
        postconditions: ['returns finite deterministic value'],
      };
    } else {
      op = {
        name: sanitizeSnakeIdent(`validate_${entitySnake}`),
        description: isArabic
          ? `فحص والتحقق من سلامة ${entityName}`
          : `Validate integrity of ${entityName}`,
        input_entity: entityName,
        params: [],
        output_type: 'bool',
        error_variant: 'Validation',
        preconditions: [`${entityName} meets red-line bounds`],
        postconditions: ['returns true when valid'],
      };
    }
    if (!operations.some((existing) => existing.name === op.name)) {
      operations.push(op);
    }
  };

  const peekNextWordKey = (start: number): string | null => {
    const tok = tokens[start];
    return tok && tok.kind === 'word' ? tok.key : null;
  };

  const nextMeaningfulWord = (start: number): string | null => {
    for (let j = start; j < tokens.length; j += 1) {
      const tok = tokens[j];
      if (tok.kind !== 'word') return null;
      const stem = stripAlKey(tok.key);
      if (PREPOSITIONS.has(stem) || isSoftEntityCue(stem)) continue;
      return tok.key;
    }
    return null;
  };

  const nextNonConjVerb = (start: number): OpVerb | null => {
    for (let j = start; j < tokens.length; j += 1) {
      const tok = tokens[j];
      if (tok.kind === 'word') return classifyOpVerb(stripAlKey(tok.key));
    }
    return null;
  };

  const isKnownOrExistingEntity = (stem: string): boolean =>
    dictionaryEntityLookup(stem) !== null ||
    entityKeys.some((k) => stripAlKey(k) === stem);

  const peekBreakTransition = (start: number): Mode | null => {
    let j = start;
    while (j < tokens.length) {
      const tok = tokens[j];
      if (tok.kind === 'conj' || tok.kind === 'break') {
        j += 1;
        continue;
      }
      const stem = stripAlKey(tok.key);
      if (['مع', 'ثم', 'plus', 'then', 'also'].includes(stem)) {
        j += 1;
        continue;
      }
      if (isOperationsCue(stem)) return { kind: 'operations' };
      if (isStrictEntityCue(stem)) return { kind: 'expect_entity' };
      if (classifyOpVerb(stem) !== null) {
        const nxt = nextMeaningfulWord(j + 1);
        if (
          isClearOperationVerb(stem) ||
          (nxt !== null && isKnownOrExistingEntity(stripAlKey(nxt)))
        ) {
          return { kind: 'operations' };
        }
      }
      const nwk = peekNextWordKey(j + 1);
      if (nwk !== null && isFieldsIntroducer(stripAlKey(nwk))) {
        return { kind: 'preamble' };
      }
      return null;
    }
    return null;
  };

  const peekConjTransition = (start: number): Mode | null => {
    const tok = tokens[start];
    if (!tok || tok.kind !== 'word') return null;
    const stem = stripAlKey(tok.key);
    if (isOperationsCue(stem)) return { kind: 'operations' };
    if (isStrictEntityCue(stem)) return { kind: 'expect_entity' };
    if (isClearOperationVerb(stem)) {
      const nxt = nextMeaningfulWord(start + 1);
      if (nxt !== null && isKnownOrExistingEntity(stripAlKey(nxt))) {
        return { kind: 'operations' };
      }
    }
    const nwk = peekNextWordKey(start + 1);
    if (nwk !== null && isFieldsIntroducer(stripAlKey(nwk))) {
      return { kind: 'preamble' };
    }
    return null;
  };

  const isDomainTitleContext = (idx: number): boolean => {
    const nextTok = tokens[idx + 1];
    if (nextTok && nextTok.kind === 'word') {
      const nextStem = stripAlKey(nextTok.key);
      if (
        ['manager', 'tracker', 'system', 'app', 'service', 'engine', 'studio', 'tool'].includes(
          nextStem,
        )
      ) {
        return true;
      }
    }
    for (let back = idx - 1; back >= 0; back -= 1) {
      const t = tokens[back];
      if (t.kind !== 'word') return false;
      const s = stripAlKey(t.key);
      if (
        ['نظام', 'تطبيق', 'برنامج', 'اداره', 'منصه', 'system', 'app', 'manager'].includes(s)
      ) {
        return true;
      }
      if (isHasConnector(s) || isStrictEntityCue(s)) return false;
    }
    return false;
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.kind === 'break') {
      if (mode.kind === 'entity_fields') {
        flushField(mode.entityIdx);
        const nextMode = peekBreakTransition(i + 1);
        if (nextMode) mode = nextMode;
      } else if (mode.kind === 'operations') {
        flushOp();
      }
      continue;
    }

    if (tok.kind === 'conj') {
      if (mode.kind === 'entity_fields') {
        flushField(mode.entityIdx);
        const nextMode = peekConjTransition(i + 1);
        if (nextMode) mode = nextMode;
      } else if (mode.kind === 'operations' && nextNonConjVerb(i + 1) !== null) {
        flushOp();
      }
      continue;
    }

    const { raw, key } = tok;
    const stem = stripAlKey(key);

    if (isOperationsCue(stem)) {
      if (mode.kind === 'entity_fields') flushField(mode.entityIdx);
      mode = { kind: 'operations' };
      continue;
    }

    if (
      isStrictEntityCue(stem) &&
      mode.kind !== 'operations' &&
      !isUiLayoutNounInContext(tokens, i, stem)
    ) {
      if (mode.kind === 'entity_fields') flushField(mode.entityIdx);
      mode = { kind: 'expect_entity' };
      continue;
    }

    if (mode.kind === 'preamble') {
      if (isFieldsIntroducer(stem)) {
        while (preambleKeys.length > 0) {
          const prev = preambleKeys.pop();
          if (prev && !FILLER_WORDS.has(stripAlKey(prev))) {
            const idx = ensureEntity(prev, prev);
            activeEntityIdx = idx;
            mode = { kind: 'entity_fields', entityIdx: idx };
            break;
          }
        }
        continue;
      }
      if (isHasConnector(stem)) continue;

      const verb = classifyOpVerb(stem);
      if (verb !== null) {
        const nxt = nextMeaningfulWord(i + 1);
        if (
          isClearOperationVerb(stem) ||
          (nxt !== null && dictionaryEntityLookup(stripAlKey(nxt)) !== null)
        ) {
          mode = { kind: 'operations' };
          currentOpVerb = verb;
          continue;
        }
      }

      const nwk = peekNextWordKey(i + 1);
      if (nwk !== null && isFieldsIntroducer(stripAlKey(nwk))) {
        const idx = ensureEntity(raw, key);
        activeEntityIdx = idx;
        mode = { kind: 'entity_fields', entityIdx: idx };
        continue;
      }

      if (isStandaloneEntityNoun(stem) && !isDomainTitleContext(i)) {
        activeEntityIdx = ensureEntity(raw, key);
      } else if (!FILLER_WORDS.has(stem)) {
        preambleKeys.push(key);
      }
    } else if (mode.kind === 'expect_entity') {
      if (
        FILLER_WORDS.has(stem) ||
        PREPOSITIONS.has(stem) ||
        ['باسم', 'يدعي', 'تسمي', 'called', 'named'].includes(stem)
      ) {
        continue;
      }
      if (isFieldsIntroducer(stem)) {
        const idx = ensureEntity('Item', 'item');
        activeEntityIdx = idx;
        mode = { kind: 'entity_fields', entityIdx: idx };
        continue;
      }
      const idx = ensureEntity(raw, key);
      activeEntityIdx = idx;
      mode = { kind: 'entity_fields', entityIdx: idx };
    } else if (mode.kind === 'entity_fields') {
      if (
        isFieldsIntroducer(stem) ||
        [
          'علي',
          'على',
          'هي',
          'هو',
          'وهي',
          'التاليه',
          'حقول',
          'خصائص',
          'fields',
          'properties',
          'attributes',
          'are',
        ].includes(stem)
      ) {
        continue;
      }
      if (isHasConnector(stem) && pendingFieldTokens.length > 0) {
        flushField(mode.entityIdx);
        continue;
      }
      if (['مع', 'plus', 'then', 'ثم', 'also'].includes(stem)) {
        flushField(mode.entityIdx);
        const nextMode = peekBreakTransition(i + 1);
        if (nextMode) mode = nextMode;
        continue;
      }
      if (isClearOperationVerb(stem) && pendingFieldTokens.length === 0) {
        const nxt = nextMeaningfulWord(i + 1);
        if (nxt !== null && isKnownOrExistingEntity(stripAlKey(nxt))) {
          mode = { kind: 'operations' };
          currentOpVerb = classifyOpVerb(stem);
          continue;
        }
      }
      if (PREPOSITIONS.has(stem)) continue;
      pendingFieldTokens.push([raw, key]);
    } else {
      if (isSoftEntityCue(stem) && currentOpVerb === null) {
        mode = { kind: 'expect_entity' };
        continue;
      }
      const verb = classifyOpVerb(stem);
      if (verb !== null) {
        flushOp();
        currentOpVerb = verb;
        continue;
      }
      if (PREPOSITIONS.has(stem) || FILLER_WORDS.has(stem) || isSoftEntityCue(stem)) {
        continue;
      }
      currentOpTargetTokens.push([raw, key]);
    }
  }

  if (mode.kind === 'entity_fields') flushField(mode.entityIdx);
  if (mode.kind === 'operations' || currentOpVerb !== null) flushOp();

  if (entities.length === 0) {
    entities.push({
      name: 'RecordItem',
      kind: 'struct',
      description: isArabic
        ? 'كيان افتراضي حتمي يعمل أوفلاين بالكامل'
        : 'Deterministic offline default entity',
      fields: [
        {
          name: 'id',
          field_type: 'u64',
          required: true,
          constraints: defaultConstraints(),
        },
        {
          name: 'name',
          field_type: 'String',
          required: true,
          constraints: { ...defaultConstraints(), non_empty: true },
        },
      ],
      variants: [],
    });
  }

  for (const ent of entities) {
    if (ent.kind === 'struct' && ent.fields.length === 0) {
      ent.fields.push(
        {
          name: 'id',
          field_type: 'u64',
          required: true,
          constraints: defaultConstraints(),
        },
        {
          name: 'name',
          field_type: 'String',
          required: true,
          constraints: { ...defaultConstraints(), non_empty: true },
        },
      );
    }
  }

  if (operations.length === 0 && entities.length > 0) {
    const first = entities[0].name;
    const snake = pascalToSnake(first);
    operations.push({
      name: sanitizeSnakeIdent(`process_${snake}`),
      description: isArabic
        ? `معالجة وتنفيذ عملية حتمية على ${first}`
        : `Process ${first} deterministically offline`,
      input_entity: first,
      params: [],
      output_type: 'String',
      error_variant: 'Processing',
      preconditions: [`${first} passes validation`],
      postconditions: ['returns deterministic summary string'],
    });
  }

  const nameParts: string[] = [];
  let hasManagement = false;
  for (const rk of preambleKeys) {
    const stem = stripAlKey(rk);
    if (FILLER_WORDS.has(stem) || PREPOSITIONS.has(stem)) continue;
    if (['اداره', 'management', 'manager'].includes(stem)) {
      hasManagement = true;
      continue;
    }
    const eng =
      dictionaryEntityLookup(stem) ??
      dictionaryDomainLookup(stem) ??
      transliterateToSnake(stem);
    if (eng && !nameParts.includes(eng)) nameParts.push(eng);
    if (nameParts.length >= 2) break;
  }
  if (hasManagement) nameParts.push('management');

  let projectName = 'generated_offline_app';
  if (nameParts.length > 0) {
    projectName = sanitizeSnakeIdent(nameParts.join('_')).slice(0, 64).replace(/_+$/g, '') ||
      'generated_offline_app';
  } else if (entities.length > 0) {
    const firstSnake = pascalToSnake(entities[0].name);
    if (firstSnake !== 'record_item') {
      projectName = sanitizeSnakeIdent(`${firstSnake}_app`);
    }
  }

  const detectedTemplate = detectSystemTemplate(projectName, archetype, entities);
  const detectedUnit = detectDefaultUnit(tokens, language, detectedTemplate);
  const detectedNumbering = detectNumberingMode(tokens);
  const detectedBehavior = detectBehaviorProfile(tokens, detectedTemplate);

  const rawSpec: BlueprintSpec = {
    project: {
      name: projectName,
      version: '0.1.0',
      archetype,
      architecture_style: 'modular',
      offline_only: true,
      language,
      system_template: detectedTemplate,
      initial_seed_count: 3,
      numbering_mode: detectedNumbering,
      default_unit: detectedUnit,
      behavior_profile: detectedBehavior,
    },
    red_line_rules: {
      forbid_unsafe: true,
      forbid_unwrap_in_app_logic: true,
      max_input_bytes: 1_048_576,
      max_depth_or_items: 10_000,
      allowed_dependencies: [],
      forbidden_dependencies: ['reqwest', 'hyper', 'ureq', 'curl'],
      sanitize_inputs: true,
      forbid_hardcoded_secrets: true,
    },
    entities,
    operations,
    relations: [],
    seed_sources: {
      rust_files: [],
      schema_files: [],
      raw_image_files: [],
    },
    ui_layout_spec: buildConfiguredUi(
      projectName,
      language,
      wantsUi,
      tokens,
      entities,
      detectedTemplate,
    ),
    file_protection: {
      preserve_user_blocks: true,
      generated_start_prefix: '// [GENERATED-START:',
      generated_end_prefix: '// [GENERATED-END:',
      user_start_prefix: '// [USER-CODE-START:',
      user_end_prefix: '// [USER-CODE-END:',
    },
  };

  const normalized = normalizeAndRepairBlueprint(rawSpec, language);
  const report = validateBlueprint(normalized.spec, language);
  return { spec: normalized.spec, report, repairReport: normalized.report };
}
