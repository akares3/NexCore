import type { LanguageCode } from '@nexcore/ui';

export function formatEgp(piasters: number | null | undefined, lang: LanguageCode = 'ar'): string {
  const val = typeof piasters === 'number' && Number.isFinite(piasters) ? piasters / 100 : 0;
  const suffix = lang === 'en' ? 'EGP' : 'ج.م';
  return `${val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ${suffix}`;
}

export function formatCostMilli(milliPiasters: number | null | undefined): string {
  const val =
    typeof milliPiasters === 'number' && Number.isFinite(milliPiasters) ? milliPiasters / 100000 : 0;
  return `${val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ج.م`;
}

export function formatNumber(val: number | null | undefined): string {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : 0;
  return n.toLocaleString('en-US');
}

/**
 * Converts decimal EGP string into integer piasters without IEEE-754 floating-point drift.
 */
export function parseEgpToPiasters(egpStr: string): number {
  const cleaned = egpStr.trim().replaceAll(',', '');
  if (!cleaned || cleaned.startsWith('-')) return 0;
  const match = /^(\d+)(?:\.(\d*))?$/.exec(cleaned);
  if (!match) return 0;
  const whole = Number.parseInt(match[1] ?? '0', 10);
  const fracRaw = match[2] ?? '';
  if (!Number.isFinite(whole)) return 0;
  const padded = fracRaw.padEnd(3, '0');
  const twoDigits = Number.parseInt(padded.slice(0, 2), 10);
  const roundUp = (padded.codePointAt(2) ?? 48) >= 53 ? 1 : 0;
  return whole * 100 + twoDigits + roundUp;
}

/**
 * Formats integer piasters as exact 2-decimal string for controlled numeric inputs.
 */
export function formatPiastersInput(piasters: number): string {
  const safe = Math.max(0, Math.trunc(Number.isFinite(piasters) ? piasters : 0));
  const whole = Math.trunc(safe / 100);
  const rem = safe % 100;
  return `${whole}.${String(rem).padStart(2, '0')}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDateShort(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export const ORDER_STATUS_AR: Record<string, string> = {
  open: 'مفتوحة',
  on_hold: 'معلقة',
  partially_paid: 'مدفوعة جزئياً',
  split_parent: 'مقسّمة',
  merged: 'مدمجة',
  out_with_courier: 'مع الطيار',
  completed: 'مكتملة',
  voided_before_prep: 'ملغاة قبل التحضير',
  voided_after_prep: 'ملغاة بعد التحضير',
  refunded: 'مرتجعة',
};

export const ORDER_TYPE_AR: Record<string, string> = {
  takeaway: 'استلام مباشر (تيك أواي)',
  dine_in: 'صالة',
  delivery: 'دليفري',
  aggregator: 'منصات التوصيل',
};

export const PAYMENT_METHOD_AR: Record<string, string> = {
  cash: 'نقدي (كاش)',
  card: 'فيزا / ماستر كارد',
  wallet: 'محفظة إلكترونية',
  instapay: 'إنستاباي InstaPay',
  cod: 'تحصيل مع الطيار (COD)',
  aggregator_app: 'تطبيق توصيل',
};

export const TRANSFER_STATUS_AR: Record<string, string> = {
  in_transit: 'قيد الشحن بالطريق',
  received: 'تم الاستلام بالكامل',
  received_with_variance: 'تم الاستلام بوجود عجز',
};

export const PROPOSAL_STATUS_AR: Record<string, string> = {
  pending_approval: 'بانتظار اعتماد المالك',
  pending_owner_approval: 'بانتظار اعتماد المالك',
  executed: 'تم التنفيذ بالنظام',
  rejected: 'مرفوض',
  failed: 'فشل التنفيذ',
};

export const ITEM_TYPE_AR: Record<string, string> = {
  ready_item: 'منتج بيع جاهز',
  recipe_item: 'منتج بوصفة تحضير',
  raw_ingredient: 'خامة / مكون',
};

export const UNIT_AR: Record<string, string> = {
  piece: 'قطعة',
  gram: 'جرام',
  ml: 'مل',
};

export const PREP_STATION_AR: Record<string, string> = {
  none: 'بدون مطبخ (بيع مباشر)',
  bar: 'البار والمشروبات',
  kitchen: 'المطبخ',
};

export const PURCHASE_STATUS_AR: Record<string, string> = {
  posted: 'مرحّلة — مستحقة السداد',
  partially_paid: 'مدفوعة جزئياً',
  paid: 'مدفوعة بالكامل',
  reversed: 'ملغاة / معكوسة',
};

export const ROLE_AR: Record<string, string> = {
  owner: 'مالك المنشأة',
  manager: 'مدير الفرع',
  cashier: 'كاشير نقطة البيع',
  barista: 'باريستا / شيف',
  courier: 'طيار توصيل',
  accountant: 'محاسب مالي',
};

export const ACCOUNT_TYPE_AR: Record<string, string> = {
  asset: 'أصول',
  liability: 'التزامات',
  equity: 'حقوق ملكية',
  revenue: 'إيرادات',
  expense: 'مصروفات',
};

export const ACCOUNT_ROLE_AR: Record<string, string> = {
  cash_drawer: 'درج الكاشير النقدي',
  main_safe: 'الخزنة الرئيسية',
  instapay: 'حساب إنستاباي',
  mobile_wallet: 'محفظة إلكترونية',
  bank_card_pos: 'حساب البنك (فيزا)',
};

export const BACKUP_TYPE_AR: Record<string, string> = {
  quarter_hourly_local: 'نسخة محلية سريعة',
  hourly_encrypted: 'نسخة ساعية مشفّرة',
  daily_encrypted: 'نسخة يومية مشفّرة (AES-256)',
  monthly_encrypted: 'نسخة شهرية مشفّرة',
  pre_migration: 'نسخة ما قبل التحديث',
};

export const KDS_STATUS_AR: Record<string, string> = {
  new: 'جديد',
  preparing: 'قيد التحضير',
  ready: 'جاهز للتسليم',
  served: 'تم التسليم',
  voided: 'ملغي',
  queued: 'في الانتظار',
  firing: 'جاري التحضير',
};

export const SWATCH_PRESETS: readonly { name: string; hex: string }[] = [
  { name: 'أردوازي داكن', hex: '#1E293B' },
  { name: 'نيلي أساسي', hex: '#4F46E5' },
  { name: 'أزرق سماوي', hex: '#0284C7' },
  { name: 'أخضر زمردي', hex: '#059669' },
  { name: 'كهرماني دافئ', hex: '#D97706' },
  { name: 'وردي قرمزي', hex: '#E11D48' },
  { name: 'رمادي معدني', hex: '#64748B' },
];

export function translateError(raw: string, lang: LanguageCode = 'ar'): string {
  if (lang === 'en') {
    if (!raw) return 'Unexpected error';
    if (raw.includes('INVALID_PIN')) return 'Invalid PIN code';
    if (raw.includes('MANAGER_PIN_INVALID')) return 'Invalid manager PIN';
    if (raw.includes('ACCOUNT_LOCKED')) return 'Account temporarily locked due to failed attempts';
    if (raw.includes('PRICE_LOCK_VIOLATION')) return 'Price lock active: manager PIN required';
    if (raw.includes('BELOW_COST_PRICE_BLOCKED') || raw.includes('BELOW_COST_SALE_BLOCKED')) {
      return 'Below-cost sale blocked: manager PIN required';
    }
    if (raw.includes('DISCOUNT_CAP_EXCEEDED') || raw.includes('SHIFT_DISCOUNT_CAP_EXCEEDED')) {
      return 'Discount cap exceeded: manager PIN required';
    }
    if (raw.includes('DRAWER_EXPENSE_CAP_EXCEEDED')) {
      return 'Drawer expense limit exceeded: manager PIN required';
    }
    if (raw.includes('INSUFFICIENT_STOCK_FOR_TRANSFER')) {
      return 'Insufficient stock in source warehouse';
    }
    if (raw.includes('duplicate_invoice')) return 'Duplicate supplier invoice number';
    if (raw.includes('PERIOD_ALREADY_CLOSED')) return 'Accounting period is closed';
    if (raw.includes('DEVICE_SHIFT_ALREADY_OPEN')) return 'A shift is already open on this device';
    if (raw.includes('LAST_ACTIVE_OWNER_PROTECTED')) return 'Cannot deactivate or demote the last active owner';
    if (raw.includes('LAST_ACTIVE_BRANCH_PROTECTED')) return 'Cannot deactivate the last active branch';
    if (raw.includes('LICENSE_EXPIRED')) return 'Commercial license expired past grace period';
    if (raw.includes('LICENSE_MACHINE_MISMATCH')) return 'License key is bound to another machine';
    if (raw.includes('INVALID_LICENSE')) return 'Invalid license key';
    if (raw.includes('PLUGIN_DISABLED')) return 'This module is disabled for the current branch';
    if (raw.includes('BRANCH_NOT_FOUND')) return 'Branch not found';
    if (raw.includes('DB_RESET_LOCKED')) {
      return 'Database reset blocked because the file is temporarily in use. Previous database reopened safely.';
    }
    if (raw.includes('DB_RESTORE_LOCKED')) {
      return 'Database restore blocked because the file is temporarily in use. Previous database reopened safely.';
    }
    if (raw.includes('TIMEOUT:')) return 'Assistant response timed out. Please try again.';
    return raw;
  }
  if (!raw) return 'حدث خطأ غير متوقع';
  if (raw.includes('INVALID_PIN')) return 'رمز PIN غير صحيح';
  if (raw.includes('MANAGER_PIN_INVALID')) return 'رمز PIN المدير غير صحيح';
  if (raw.includes('ACCOUNT_LOCKED')) return 'تم قفل الحساب مؤقتاً بسبب محاولات متكررة خطأ';
  if (raw.includes('PRICE_LOCK_VIOLATION')) {
    return 'قفل الأسعار مفعّل: يلزم موافقة المدير لتعديل السعر.';
  }
  if (raw.includes('BELOW_COST_PRICE_BLOCKED') || raw.includes('BELOW_COST_SALE_BLOCKED')) {
    return 'حماية التكلفة: لا يمكن البيع بأقل من التكلفة بدون موافقة المدير.';
  }
  if (raw.includes('DISCOUNT_CAP_EXCEEDED') || raw.includes('SHIFT_DISCOUNT_CAP_EXCEEDED')) {
    return 'تجاوزت الحد المسموح للخصم؛ يلزم موافقة المدير.';
  }
  if (raw.includes('DRAWER_EXPENSE_CAP_EXCEEDED')) {
    return 'المصروف يتجاوز حد درج الكاشير؛ يلزم موافقة المدير.';
  }
  if (raw.includes('INSUFFICIENT_STOCK_FOR_TRANSFER')) {
    return 'الرصيد المتاح في المخزن المرسل لا يكفي لإتمام التحويل.';
  }
  if (raw.includes('duplicate_invoice')) {
    return 'رقم فاتورة الشراء مسجّل بالفعل لهذا المورد.';
  }
  if (raw.includes('PERIOD_ALREADY_CLOSED')) {
    return 'الفترة المحاسبية لهذا الشهر مقفلة بالفعل.';
  }
  if (raw.includes('DEVICE_SHIFT_ALREADY_OPEN')) {
    return 'توجد وردية مفتوحة بالفعل على هذا الجهاز.';
  }
  if (raw.includes('LAST_ACTIVE_OWNER_PROTECTED')) {
    return 'لا يمكن إيقاف أو تغيير دور آخر مالك نشط في النظام.';
  }
  if (raw.includes('LAST_ACTIVE_BRANCH_PROTECTED')) {
    return 'لا يمكن إيقاف آخر فرع نشط في النظام.';
  }
  if (raw.includes('LICENSE_EXPIRED')) {
    return 'انتهت صلاحية الترخيص التجاري بعد انتهاء فترة السماح.';
  }
  if (raw.includes('LICENSE_MACHINE_MISMATCH')) {
    return 'مفتاح الترخيص مخصص لجهاز آخر.';
  }
  if (raw.includes('INVALID_LICENSE')) {
    return 'مفتاح الترخيص غير صالح.';
  }
  if (raw.includes('PLUGIN_DISABLED')) {
    return 'هذه الوحدة معطّلة حالياً في هذا الفرع.';
  }
  if (raw.includes('BRANCH_NOT_FOUND')) {
    return 'الفرع غير موجود.';
  }
  if (raw.includes('DB_RESET_LOCKED')) {
    return 'تعذّر إعادة تهيئة قاعدة البيانات لأن الملف مستخدم مؤقتاً. تم إعادة فتح القاعدة السابقة بأمان.';
  }
  if (raw.includes('DB_RESTORE_LOCKED')) {
    return 'تعذّر استبدال قاعدة البيانات لأن الملف مستخدم مؤقتاً. تم إعادة فتح القاعدة السابقة بأمان.';
  }
  if (raw.includes('TIMEOUT:')) {
    return 'انتهت مهلة انتظار رد المساعد. يمكنك إعادة المحاولة.';
  }
  return raw;
}

export function translateErrorAr(raw: string): string {
  return translateError(raw, 'ar');
}
