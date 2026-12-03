import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type QuickPromptCategory = 'sales' | 'inventory' | 'waste' | 'crm' | 'custom';

export interface PilotQuickPrompt {
  id: string;
  title_ar: string;
  title_en: string;
  prompt_text: string;
  category: QuickPromptCategory;
  is_default: boolean;
  is_hidden: boolean;
  order: number;
  created_at: string;
  updated_at: string;
}

export interface UpsertQuickPromptInput {
  id?: string;
  title_ar: string;
  title_en?: string;
  prompt_text: string;
  category?: QuickPromptCategory;
  is_hidden?: boolean;
  order?: number;
}

export interface PilotQuickPromptStoreOptions {
  nexcoreHome?: string;
}

const VALID_CATEGORIES: ReadonlySet<QuickPromptCategory> = new Set([
  'sales',
  'inventory',
  'waste',
  'crm',
  'custom',
]);

export const DEFAULT_PILOT_QUICK_PROMPTS: readonly PilotQuickPrompt[] = [
  {
    id: 'qp_daily_sales_profit',
    title_ar: 'مبيعات وأرباح اليوم',
    title_en: 'Daily Sales & Profit',
    prompt_text: 'اعرض لي ملخص مبيعات اليوم وصافي الربح مقارنة بالمصروفات في هذا الفرع.',
    category: 'sales',
    is_default: true,
    is_hidden: false,
    order: 10,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'qp_low_stock',
    title_ar: 'نواقص المخزون',
    title_en: 'Low Stock Alerts',
    prompt_text: 'ما هي الأصناف التي وصلت لحد إعادة الطلب أو أوشكت على النفاد في هذا الفرع؟',
    category: 'inventory',
    is_default: true,
    is_hidden: false,
    order: 20,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'qp_waste_variance',
    title_ar: 'الهالك وفروق الجرد',
    title_en: 'Waste & Variance',
    prompt_text: 'لخص لي حركات الهالك وفروق الجرد وتسويات العجز المسجلة خلال الأسبوع الحالي.',
    category: 'waste',
    is_default: true,
    is_hidden: false,
    order: 30,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'qp_dormant_vip',
    title_ar: 'عملاء VIP الغائبون',
    title_en: 'Dormant VIP Customers',
    prompt_text: 'من هم عملاء الـ VIP الذين لم يطلبوا منذ أكثر من 30 يوماً مع مقترح تواصل مناسب؟',
    category: 'crm',
    is_default: true,
    is_hidden: false,
    order: 40,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  },
];

function resolveQuickPromptsFilePath(nexcoreHome?: string): string {
  const home =
    nexcoreHome?.trim() ||
    process.env['NEXCORE_HOME']?.trim() ||
    path.join(os.homedir(), '.nexcore');
  const rootDir = path.resolve(home, 'pilot-chats');
  const filePath = path.resolve(rootDir, 'quick-prompts.json');
  const isWin = process.platform === 'win32';
  const normRoot = isWin ? rootDir.toLowerCase() : rootDir;
  const normFile = isWin ? filePath.toLowerCase() : filePath;
  const rel = path.relative(normRoot, normFile);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`PATH_FORBIDDEN: quick-prompts.json escaped '${rootDir}'`);
  }
  return filePath;
}

function sanitizePromptId(id: string): string {
  const trimmed = id.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(trimmed)
  ) {
    throw new Error(`INVALID_QUICK_PROMPT_ID: '${id}'`);
  }
  return trimmed;
}

/**
 * Pure-TS extensible Quick Prompts store under `<NEXCORE_HOME>/pilot-chats/quick-prompts.json`.
 */
export class PilotQuickPromptStore {
  private readonly fixedNexcoreHome?: string;

  public constructor(options: PilotQuickPromptStoreOptions = {}) {
    this.fixedNexcoreHome = options.nexcoreHome;
  }

  public getFilePath(): string {
    return resolveQuickPromptsFilePath(this.fixedNexcoreHome);
  }

  private ensureSeeded(): PilotQuickPrompt[] {
    const filePath = this.getFilePath();
    if (!fs.existsSync(filePath)) {
      const seeded = DEFAULT_PILOT_QUICK_PROMPTS.map((item) => ({ ...item }));
      this.writeAll(seeded);
      return seeded;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) {
      const seeded = DEFAULT_PILOT_QUICK_PROMPTS.map((item) => ({ ...item }));
      this.writeAll(seeded);
      return seeded;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) {
      return DEFAULT_PILOT_QUICK_PROMPTS.map((item) => ({ ...item }));
    }
    return parsed as PilotQuickPrompt[];
  }

  private writeAll(items: PilotQuickPrompt[]): void {
    const filePath = this.getFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
  }

  public listQuickPrompts(options: { includeHidden?: boolean } = {}): PilotQuickPrompt[] {
    const items = this.ensureSeeded();
    const filtered = options.includeHidden ? items : items.filter((p) => !p.is_hidden);
    return [...filtered].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  }

  public upsertQuickPrompt(input: UpsertQuickPromptInput): PilotQuickPrompt {
    const titleAr = typeof input.title_ar === 'string' ? input.title_ar.trim() : '';
    const promptText = typeof input.prompt_text === 'string' ? input.prompt_text.trim() : '';
    if (!titleAr || !promptText) {
      throw new Error('INVALID_QUICK_PROMPT: title_ar and prompt_text are required');
    }

    const items = this.ensureSeeded();
    const nowIso = new Date().toISOString();
    const promptId = input.id
      ? sanitizePromptId(input.id)
      : `qp_${crypto.randomUUID().slice(0, 12)}`;
    const existingIdx = items.findIndex((p) => p.id === promptId);
    const existing = existingIdx >= 0 ? items[existingIdx] : undefined;

    const category: QuickPromptCategory =
      input.category && VALID_CATEGORIES.has(input.category)
        ? input.category
        : existing?.category ?? 'custom';

    const record: PilotQuickPrompt = {
      id: promptId,
      title_ar: titleAr.slice(0, 80),
      title_en: (input.title_en?.trim() || existing?.title_en || titleAr).slice(0, 80),
      prompt_text: promptText.slice(0, 1000),
      category,
      is_default: existing?.is_default ?? false,
      is_hidden: typeof input.is_hidden === 'boolean' ? input.is_hidden : existing?.is_hidden ?? false,
      order:
        typeof input.order === 'number' && Number.isFinite(input.order)
          ? Math.trunc(input.order)
          : existing?.order ?? (items.length + 1) * 10,
      created_at: existing?.created_at ?? nowIso,
      updated_at: nowIso,
    };

    if (existingIdx >= 0) {
      items[existingIdx] = record;
    } else {
      items.push(record);
    }

    this.writeAll(items);
    return record;
  }

  public deleteQuickPrompt(id: string): boolean {
    const promptId = sanitizePromptId(id);
    const items = this.ensureSeeded();
    const next = items.filter((p) => p.id !== promptId);
    if (next.length === items.length) {
      return false;
    }
    this.writeAll(next);
    return true;
  }
}
