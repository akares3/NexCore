import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { executeRegisteredAction } from '../define-action.js';
import { verifyDbUserPinWithLockout } from '../security.js';

export type OnboardingCellValue = string | number;

export interface OnboardingCategoryRow {
  name: string;
  sort_order: number;
}

export interface OnboardingRawIngredientRow {
  name: string;
  sku: string;
  category: string;
  base_unit: 'gram' | 'ml' | 'piece';
  cost_egp: number;
  reorder_level: number;
}

export interface OnboardingItemRow {
  name: string;
  sku: string;
  category: string;
  item_type: 'ready_item' | 'recipe_item';
  sale_price_egp: number;
  cost_egp: number;
  prep_station: 'none' | 'kitchen' | 'bar';
  vat_applicable: boolean;
  barcode?: string;
  reorder_level: number;
}

export interface OnboardingModifierRow {
  group_name: string;
  modifier_name: string;
  behavior: 'add' | 'free_note' | 'exclude';
  price_egp: number;
  item_name: string;
  min_select: number;
  max_select: number;
}

export interface OnboardingRecipeRow {
  item_name: string;
  ingredient_name: string;
  quantity_base_units: number;
  yield_factor_bps: number;
}

export interface OnboardingTableRow {
  table_code: string;
  section_name: string;
  capacity: number;
}

export interface OnboardingCustomerRow {
  name: string;
  phone: string;
  address?: string;
  tax_id?: string;
  email?: string;
}

export interface OnboardingSupplierRow {
  name: string;
  phone?: string;
  tax_id?: string;
  payment_terms?: string;
}

export interface OnboardingOpeningStockRow {
  item_name: string;
  sku?: string;
  quantity: number;
  unit_cost_egp: number;
}

export interface OnboardingOpeningCashRow {
  account_code: string;
  amount_egp: number;
  description?: string;
}

export interface OnboardingAccountRow {
  code: string;
  name: string;
  parent_code: string;
  account_type?: 'asset' | 'liability' | 'equity' | 'revenue' | 'expense';
}

export interface OnboardingCustodyWalletRow {
  code?: string;
  name: string;
  wallet_kind: 'main_safe' | 'sub_safe' | 'personal_custody';
  holder_name?: string;
  allow_negative: boolean;
  opening_balance_egp: number;
}

export interface OnboardingRevenueSourceRow {
  code?: string;
  name: string;
  source_kind: 'tickets' | 'tenant_rent' | 'utility_recovery' | 'sub_activity' | 'other';
  default_sub_category?: string;
}

export interface OnboardingFixedAssetRow {
  name: string;
  account_code: string;
  acquisition_date?: string;
  cost_egp: number;
  notes?: string;
}

export interface OnboardingSupplierOpeningRow {
  supplier_name: string;
  invoice_no?: string;
  bill_date?: string;
  amount_egp: number;
  account_code?: string;
  description?: string;
}

export interface OnboardingDataset {
  categories: OnboardingCategoryRow[];
  raw_ingredients: OnboardingRawIngredientRow[];
  items: OnboardingItemRow[];
  modifiers: OnboardingModifierRow[];
  recipes: OnboardingRecipeRow[];
  tables: OnboardingTableRow[];
  customers: OnboardingCustomerRow[];
  suppliers: OnboardingSupplierRow[];
  opening_stock: OnboardingOpeningStockRow[];
  opening_cash: OnboardingOpeningCashRow[];
  accounts?: OnboardingAccountRow[];
  custody_wallets?: OnboardingCustodyWalletRow[];
  revenue_sources?: OnboardingRevenueSourceRow[];
  fixed_assets?: OnboardingFixedAssetRow[];
  supplier_opening_balances?: OnboardingSupplierOpeningRow[];
}

export interface OnboardingSectionCount {
  total: number;
  to_create: number;
  to_skip: number;
}

export interface OnboardingPreviewResult {
  branch_id: string;
  warehouse_id: string;
  counts: {
    categories: OnboardingSectionCount;
    raw_ingredients: OnboardingSectionCount;
    items: OnboardingSectionCount;
    modifier_groups: OnboardingSectionCount;
    recipes: OnboardingSectionCount;
    tables: OnboardingSectionCount;
    customers: OnboardingSectionCount;
    suppliers: OnboardingSectionCount;
    opening_stock: OnboardingSectionCount;
    opening_cash: OnboardingSectionCount;
    accounts: OnboardingSectionCount;
    custody_wallets: OnboardingSectionCount;
    revenue_sources: OnboardingSectionCount;
    fixed_assets: OnboardingSectionCount;
    supplier_opening_balances: OnboardingSectionCount;
  };
  opening_summary: {
    total_stock_value_piasters: number;
    total_cash_value_piasters: number;
    requires_owner_pin: boolean;
    balanced: boolean;
  };
  warnings: string[];
  dataset: OnboardingDataset;
}

export interface OnboardingImportResult {
  branch_id: string;
  warehouse_id: string;
  created: {
    categories: number;
    raw_ingredients: number;
    items: number;
    modifier_groups: number;
    recipes: number;
    tables: number;
    customers: number;
    suppliers: number;
    opening_stock: number;
    opening_cash: number;
    accounts: number;
    custody_wallets: number;
    revenue_sources: number;
    fixed_assets: number;
    supplier_opening_balances: number;
  };
  skipped: {
    categories: number;
    raw_ingredients: number;
    items: number;
    modifier_groups: number;
    recipes: number;
    tables: number;
    customers: number;
    suppliers: number;
    opening_stock: number;
    opening_cash: number;
    accounts: number;
    custody_wallets: number;
    revenue_sources: number;
    fixed_assets: number;
    supplier_opening_balances: number;
  };
  warnings: string[];
  trial_balance_variance_piasters: number;
  stock_vs_gl_variance_piasters: number;
}

// ============================================================
// Pure-Node Zero-Dependency OOXML (.xlsx / .xlsm) Zip Helpers
// ============================================================

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let crc = i;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    table[i] = crc >>> 0;
  }
  return table;
})();

function computeCrc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    const idx = (crc ^ byte) & 0xff;
    crc = (CRC32_TABLE[idx] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function decodeXml(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

function colIndexToLetters(colZeroBased: number): string {
  let n = colZeroBased + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

interface ZipEntrySpec {
  name: string;
  content: Buffer;
}

function createZipBuffer(entries: readonly ZipEntrySpec[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = computeCrc32(entry.content);
    const compressed = zlib.deflateRawSync(entry.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function readZipEntries(buf: Buffer): Map<string, Buffer> {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('INVALID_WORKBOOK: الملف ليس ملف Excel (.xlsx / .xlsm) صالحاً');
  }
  const cdCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const out = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let i = 0; i < cdCount; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('INVALID_WORKBOOK: بنية ملف Excel تالفة');
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    if (localHeaderOffset + 30 > buf.length) continue;
    const lhNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      out.set(name, raw);
    } else if (method === 8) {
      out.set(name, zlib.inflateRawSync(raw));
    }
  }
  return out;
}

export interface MultiSheetSpec {
  name: string;
  headers: readonly string[];
  rows: readonly (readonly OnboardingCellValue[])[];
}

export function buildMultiSheetXlsxBuffer(sheets: readonly MultiSheetSpec[]): Buffer {
  const entries: ZipEntrySpec[] = [];
  const sheetOverrides: string[] = [];
  const wbSheetsXml: string[] = [];
  const wbRelsXml: string[] = [];

  sheets.forEach((sheet, idx) => {
    const num = idx + 1;
    const allRows: readonly (readonly OnboardingCellValue[])[] = [sheet.headers, ...sheet.rows];
    const xmlRows = allRows.map((row, rIdx) => {
      const rNum = rIdx + 1;
      const cellsXml = row
        .map((val, cIdx) => {
          const ref = `${colIndexToLetters(cIdx)}${rNum}`;
          if (typeof val === 'number' && Number.isFinite(val)) {
            return `<c r="${ref}"><v>${val}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(String(val))}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cellsXml}</row>`;
    });

    const sheetXml = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '<sheetData>',
      ...xmlRows,
      '</sheetData>',
      '</worksheet>',
    ].join('');

    entries.push({
      name: `xl/worksheets/sheet${num}.xml`,
      content: Buffer.from(sheetXml, 'utf8'),
    });
    sheetOverrides.push(
      `<Override PartName="/xl/worksheets/sheet${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    );
    wbSheetsXml.push(`<sheet name="${escapeXml(sheet.name)}" sheetId="${num}" r:id="rId${num}"/>`);
    wbRelsXml.push(
      `<Relationship Id="rId${num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${num}.xml"/>`,
    );
  });

  const contentTypes = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ...sheetOverrides,
    '</Types>',
  ].join('');

  const rootRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<sheets>',
    ...wbSheetsXml,
    '</sheets>',
    '</workbook>',
  ].join('');

  const workbookRels = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    ...wbRelsXml,
    '</Relationships>',
  ].join('');

  return createZipBuffer([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(workbookRels, 'utf8') },
    ...entries,
  ]);
}

export function generateOnboardingTemplateXlsx(): Buffer {
  return buildMultiSheetXlsxBuffer([
    {
      name: 'الفئات',
      headers: ['الاسم', 'الترتيب'],
      rows: [
        ['مشروبات ساخنة', 1],
        ['مشروبات باردة', 2],
        ['مأكولات', 3],
        ['خامات', 4],
      ],
    },
    {
      name: 'الخامات',
      headers: ['الاسم', 'الكود', 'الفئة', 'وحدة_الأساس', 'التكلفة_جنيه', 'حد_الطلب'],
      rows: [
        ['بن تركي مطحون', 'RAW-COFFEE-01', 'خامات', 'gram', 0.65, 500],
        ['حليب كامل الدسم', 'RAW-MILK-01', 'خامات', 'ml', 0.05, 2000],
        ['خبز برجر', 'RAW-BUN-01', 'خامات', 'piece', 6, 30],
      ],
    },
    {
      name: 'الأصناف',
      headers: [
        'الاسم',
        'الكود',
        'الفئة',
        'النوع',
        'سعر_البيع',
        'التكلفة',
        'محطة_التحضير',
        'خاضع_للضريبة',
        'الباركود',
        'حد_الطلب',
      ],
      rows: [
        ['قهوة تركي - سنجل', 'MENU-TC-S', 'مشروبات ساخنة', 'recipe_item', 45, 0, 'bar', 1, '', 0],
        ['قهوة تركي - دابل', 'MENU-TC-D', 'مشروبات ساخنة', 'recipe_item', 65, 0, 'bar', 1, '', 0],
        ['مياه معدنية', 'MENU-WATER', 'مشروبات باردة', 'ready_item', 15, 7, 'none', 1, '6221000001', 12],
      ],
    },
    {
      name: 'التعديلات',
      headers: ['المجموعة', 'التعديل', 'النوع', 'فرق_السعر', 'الصنف', 'أقل_اختيار', 'أقصى_اختيار'],
      rows: [
        ['ضبط السكر', 'بدون سكر', 'free_note', 0, 'قهوة تركي - سنجل', 0, 1],
        ['ضبط السكر', 'سكر زيادة', 'free_note', 0, 'قهوة تركي - سنجل', 0, 1],
        ['إضافات', 'شوت إسبريسو إضافي', 'add', 20, 'قهوة تركي - دابل', 0, 2],
      ],
    },
    {
      name: 'الوصفات',
      headers: ['الصنف', 'الخامة', 'الكمية', 'نسبة_الصافي'],
      rows: [
        ['قهوة تركي - سنجل', 'بن تركي مطحون', 10, 100],
        ['قهوة تركي - دابل', 'بن تركي مطحون', 20, 100],
      ],
    },
    {
      name: 'الطاولات',
      headers: ['كود_الطاولة', 'الصالة', 'السعة'],
      rows: [
        ['T1', 'الصالة الرئيسية', 4],
        ['T2', 'الصالة الرئيسية', 4],
        ['T3', 'التراس', 6],
      ],
    },
    {
      name: 'العملاء',
      headers: ['الاسم', 'الهاتف', 'العنوان', 'الرقم_الضريبي', 'البريد'],
      rows: [['أحمد محمود', '01012345678', 'دمياط - شارع الجلاء', '', '']],
    },
    {
      name: 'الموردين',
      headers: ['الاسم', 'الهاتف', 'الرقم_الضريبي', 'شروط_الدفع'],
      rows: [['شركة النيل لتوريدات البن', '01122334455', '', 'نقدي / آجل 15 يوم']],
    },
    {
      name: 'الأرصدة_الافتتاحية',
      headers: ['النوع', 'الصنف_أو_الحساب', 'الكمية', 'التكلفة_أو_المبلغ', 'الوصف'],
      rows: [
        ['مخزون', 'بن تركي مطحون', 2000, 0.65, 'رصيد افتتاحي'],
        ['مخزون', 'مياه معدنية', 48, 7, 'رصيد افتتاحي'],
        ['خزينة', '1020', 1, 10000, 'رصيد افتتاحي للخزينة الرئيسية'],
      ],
    },
    {
      name: 'الحسابات',
      headers: ['الكود', 'الاسم', 'كود_الأب', 'النوع'],
      rows: [['6080', 'مصروفات ضيافة وبوفيه', '6000', 'expense']],
    },
    {
      name: 'الخزائن_والعهد',
      headers: ['الكود', 'الاسم', 'النوع', 'المسؤول', 'سماح_بالسالب', 'الرصيد_الافتتاحي_جنيه'],
      rows: [
        ['WAL-001', 'الخزنة الرئيسية', 'خزنة رئيسية', 'المدير المالي', 0, 0],
        ['WAL-002', 'عهدة التشغيل', 'عهدة شخصية', 'أمين العهدة', 1, 0],
      ],
    },
    {
      name: 'مصادر_الإيراد',
      headers: ['الكود', 'الاسم', 'النوع', 'التصنيف_الفرعي'],
      rows: [
        ['REV-001', 'تذاكر البوابة', 'tickets', 'إيراد تذاكر'],
        ['REV-002', 'إيجارات المستأجرين', 'tenant_rent', 'إيجارات'],
      ],
    },
    {
      name: 'الأصول_الثابتة',
      headers: ['الاسم', 'كود_الحساب', 'تاريخ_الشراء', 'القيمة_جنيه', 'ملاحظات'],
      rows: [['تجهيزات وإنشاءات رئيسية', '1510', '2026-10-01', 0, 'أصل ثابت']],
    },
    {
      name: 'أرصدة_الموردين',
      headers: ['اسم_المورد', 'رقم_الفاتورة', 'التاريخ', 'المبلغ_جنيه', 'كود_الحساب', 'البيان'],
      rows: [['شركة النيل لتوريدات البن', 'OP-SUP-001', '2026-10-01', 0, '6010', 'رصيد افتتاحي']],
    },
  ]);
}

// ============================================================
// Pure-Node Workbook Parser (.xlsx / .xlsm)
// ============================================================

function normKey(s: string): string {
  return s
    .replace(/\u00a0/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\s_-]+/g, '');
}

function cleanText(s: unknown): string {
  if (typeof s === 'number') return String(s);
  if (typeof s !== 'string') return '';
  return s.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function parseNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.trim().replaceAll(',', '');
    if (!cleaned) return fallback;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : fallback;
  }
  return fallback;
}

function parseBoolFlag(val: unknown, fallback = true): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const s = cleanText(val).toLowerCase();
  if (!s) return fallback;
  if (s === '0' || s === 'no' || s === 'false' || s === 'لا') return false;
  if (s === '1' || s === 'yes' || s === 'true' || s === 'نعم') return true;
  return fallback;
}

function normalizeBaseUnit(raw: string): 'gram' | 'ml' | 'piece' {
  const n = normKey(raw);
  if (n.includes('gram') || n === 'g' || n === 'gr' || n.includes('جرام') || n === 'جم' || n.includes('كيلو') || n === 'kg') {
    return 'gram';
  }
  if (n.includes('ml') || n.includes('مللي') || n.includes('ملي') || n.includes('لتر') || n === 'l' || n === 'liter') {
    return 'ml';
  }
  return 'piece';
}

function makeDeterministicSku(prefix: string, name: string, index: number): string {
  const hash = crypto.createHash('sha1').update(`${prefix}:${name}:${index}`).digest('hex').slice(0, 6).toUpperCase();
  return `${prefix}-${hash}`;
}

function parseWorkbookSheetsRaw(buffer: Buffer): Map<string, Array<Record<string, string>>> {
  const entries = readZipEntries(buffer);
  const wbBuf = entries.get('xl/workbook.xml');
  const relsBuf = entries.get('xl/_rels/workbook.xml.rels');
  if (!wbBuf || !relsBuf) {
    throw new Error('INVALID_WORKBOOK: ملف Excel لا يحتوي على هيكل workbook.xml');
  }

  const sharedStrings: string[] = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf8');
    for (const m of ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      const inner = m[1] ?? '';
      const parts: string[] = [];
      for (const tm of inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)) {
        parts.push(decodeXml(tm[1] ?? ''));
      }
      sharedStrings.push(parts.join(''));
    }
  }

  const relMap = new Map<string, string>();
  const relsXml = relsBuf.toString('utf8');
  for (const m of relsXml.matchAll(/<Relationship\b([^>]+?)\/?>/g)) {
    const attrs = m[1] ?? '';
    const id = attrs.match(/\bId="([^"]+)"/)?.[1];
    const target = attrs.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) relMap.set(id, target);
  }

  const result = new Map<string, Array<Record<string, string>>>();
  const wbXml = wbBuf.toString('utf8');
  for (const m of wbXml.matchAll(/<sheet\b([^>]+?)\/?>/g)) {
    const attrs = m[1] ?? '';
    const sheetName = decodeXml(attrs.match(/\bname="([^"]+)"/)?.[1] ?? '');
    const rId = attrs.match(/\br:id="([^"]+)"/)?.[1] ?? '';
    const target = relMap.get(rId);
    if (!sheetName || !target) continue;

    const normalizedTarget = target.startsWith('/')
      ? target.slice(1)
      : target.startsWith('xl/')
        ? target
        : `xl/${target}`;
    const sheetBuf = entries.get(normalizedTarget);
    if (!sheetBuf) continue;

    const sheetXml = sheetBuf.toString('utf8');
    const matrix: string[][] = [];

    for (const rm of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const rowXml = rm[1] ?? '';
      const rowValues: string[] = [];
      let fallbackCol = 0;
      for (const cm of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const cAttrs = cm[1] ?? '';
        const cBody = cm[2] ?? '';
        const ref = cAttrs.match(/\br="([A-Z]+)\d+"/)?.[1];
        const colIdx = ref ? colLettersToIndex(ref) : fallbackCol;
        fallbackCol = colIdx + 1;
        const type = cAttrs.match(/\bt="([^"]+)"/)?.[1] ?? '';
        const v = cBody.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const isT = cBody.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/)?.[1];
        let val = '';
        if (type === 's' && v !== undefined) {
          val = sharedStrings[Number(v)] ?? '';
        } else if (type === 'inlineStr' && isT !== undefined) {
          val = decodeXml(isT);
        } else if (type === 'str' && v !== undefined) {
          val = decodeXml(v);
        } else if (v !== undefined) {
          val = v;
        }
        rowValues[colIdx] = cleanText(val);
      }
      if (rowValues.some((cell) => cell !== undefined && cell !== '')) {
        matrix.push(rowValues);
      }
    }

    if (matrix.length < 2) {
      result.set(sheetName, []);
      continue;
    }

    const headers = (matrix[0] ?? []).map((h) => cleanText(h));
    const records: Array<Record<string, string>> = [];
    for (let i = 1; i < matrix.length; i += 1) {
      const row = matrix[i] ?? [];
      const rec: Record<string, string> = {};
      let hasAny = false;
      for (let c = 0; c < headers.length; c += 1) {
        const key = headers[c];
        if (!key) continue;
        const val = cleanText(row[c] ?? '');
        if (val) hasAny = true;
        rec[key] = val;
      }
      if (hasAny) records.push(rec);
    }
    result.set(sheetName, records);
  }

  return result;
}

function pickField(row: Record<string, string>, aliases: readonly string[]): string {
  for (const [k, v] of Object.entries(row)) {
    const nk = normKey(k);
    for (const alias of aliases) {
      if (nk === normKey(alias)) return cleanText(v);
    }
  }
  return '';
}

function findSheetRows(
  sheets: Map<string, Array<Record<string, string>>>,
  aliases: readonly string[],
): Array<Record<string, string>> {
  for (const [name, rows] of sheets.entries()) {
    const nn = normKey(name);
    for (const alias of aliases) {
      if (nn === normKey(alias)) return rows;
    }
  }
  return [];
}

export function parseOnboardingWorkbook(buffer: Buffer): OnboardingDataset {
  const sheets = parseWorkbookSheetsRaw(buffer);

  // 1. Categories
  const categoryRows = findSheetRows(sheets, ['الفئات', 'التصنيفات', 'categories', 'category']);
  const categoryIdToName = new Map<string, string>();
  const categories: OnboardingCategoryRow[] = [];
  categoryRows.forEach((row, idx) => {
    const name = pickField(row, ['الاسم', 'اسم_الفئة', 'name', 'categoryname', 'category']);
    if (!name) return;
    const id = pickField(row, ['id', 'الكود', 'الرقم']);
    if (id) categoryIdToName.set(id, name);
    const sortOrder = Math.max(0, Math.round(parseNumber(pickField(row, ['الترتيب', 'sort_order', 'sortorder']), idx + 1)));
    categories.push({ name, sort_order: sortOrder });
  });

  // 2. Raw Ingredients
  const rawRows = findSheetRows(sheets, ['الخامات', 'أصناف_المخزن', 'اصناف_المخزن', 'rawingredients', 'raw_ingredients', 'stockitems']);
  const rawItemIdToName = new Map<string, string>();
  const raw_ingredients: OnboardingRawIngredientRow[] = [];
  rawRows.forEach((row, idx) => {
    const activeVal = pickField(row, ['active', 'isactive', 'نشط']);
    if (activeVal && !parseBoolFlag(activeVal, true)) return;
    const name = pickField(row, ['الاسم', 'itemname', 'name', 'الخامة']);
    if (!name) return;
    const rawId = pickField(row, ['itemid', 'id']);
    if (rawId) rawItemIdToName.set(rawId, name);
    const sku = pickField(row, ['الكود', 'sku']) || makeDeterministicSku('RAW', name, idx + 1);
    const cat = pickField(row, ['الفئة', 'category']) || 'خامات';
    const unit = normalizeBaseUnit(pickField(row, ['وحدة_الأساس', 'وحدة_الاساس', 'الوحدة', 'unit', 'base_unit']));
    const costEgp = Math.max(0, parseNumber(pickField(row, ['التكلفة_جنيه', 'التكلفة', 'cost_egp', 'cost']), 0));
    const reorder = Math.max(0, Math.round(parseNumber(pickField(row, ['حد_الطلب', 'reorder_level', 'reorder']), 0)));
    raw_ingredients.push({
      name,
      sku,
      category: cat,
      base_unit: unit,
      cost_egp: costEgp,
      reorder_level: reorder,
    });
  });

  // 3. Optional Sizes sheet (expanded cleanly as independent items per SKU-per-Variant decision)
  const sizesRows = findSheetRows(sheets, ['الأحجام', 'الاحجام', 'sizes']);
  const sizesByProductId = new Map<string, Array<{ size: string; price: number }>>();
  for (const row of sizesRows) {
    const pid = pickField(row, ['productid', 'item_id', 'رقم_الصنف']);
    const size = pickField(row, ['الحجم', 'size', 'name']);
    const price = parseNumber(pickField(row, ['السعر', 'price']), 0);
    if (pid && size) {
      const list = sizesByProductId.get(pid) ?? [];
      list.push({ size, price });
      sizesByProductId.set(pid, list);
    }
  }

  // 4. Recipes (pre-scanned to know which sellable items are recipe_item vs ready_item)
  const recipeRows = findSheetRows(sheets, ['الوصفات', 'recipes', 'recipe']);
  const recipes: OnboardingRecipeRow[] = [];
  const recipeItemNamesSet = new Set<string>();
  for (const row of recipeRows) {
    const itemName = pickField(row, ['الصنف', 'اسم_الصنف', 'productname', 'item_name', 'parent_item']);
    const ingName = pickField(row, ['الخامة', 'اسم_الخامة', 'stockitem', 'ingredient_name', 'ingredient']);
    const qty = Math.round(
      parseNumber(pickField(row, ['الكمية', 'الكمية_بالوحدة_الأساسية', 'qty', 'quantity_base_units', 'quantity']), 0),
    );
    const yieldBpsRaw = parseNumber(pickField(row, ['نسبة_الهالك_نقطة_أساس', 'yield_factor_bps']), 0);
    const yieldPct = Math.min(100, Math.max(1, parseNumber(pickField(row, ['نسبة_الصافي', 'yield_percent', 'yield']), 100)));
    if (!itemName || !ingName || qty <= 0) continue;
    recipes.push({
      item_name: itemName,
      ingredient_name: ingName,
      quantity_base_units: qty,
      yield_factor_bps: yieldBpsRaw >= 100 && yieldBpsRaw <= 10000 ? Math.round(yieldBpsRaw) : Math.round(yieldPct * 100),
    });
    recipeItemNamesSet.add(normKey(itemName));
  }

  // 5. Sellable Items (expanding legacy Sizes cleanly into independent items)
  const itemRows = findSheetRows(sheets, ['الأصناف', 'الاصناف', 'المنتجات', 'items', 'products']);
  const productIdToNames = new Map<string, string[]>();
  const items: OnboardingItemRow[] = [];
  itemRows.forEach((row, idx) => {
    const activeVal = pickField(row, ['active', 'isactive', 'نشط']);
    if (activeVal && !parseBoolFlag(activeVal, true)) return;
    const baseName = pickField(row, ['الاسم', 'productname', 'itemname', 'name']);
    if (!baseName) return;
    const prodId = pickField(row, ['id', 'productid']);
    const rawCat = pickField(row, ['الفئة', 'category', 'categoryid']);
    const category = categoryIdToName.get(rawCat) ?? (rawCat || 'عام');
    const explicitType = pickField(row, ['النوع', 'item_type', 'stockmode']).toLowerCase();
    const salePrice = Math.max(
      0,
      parseNumber(pickField(row, ['سعر_البيع', 'سعر_البيع_جنيه', 'السعر', 'price', 'sale_price_egp']), 0),
    );
    const costEgp = Math.max(
      0,
      parseNumber(pickField(row, ['التكلفة', 'التكلفة_جنيه', 'cost_egp', 'cost']), 0),
    );
    const stationRaw = pickField(row, ['محطة_التحضير', 'prep_station', 'station']).toLowerCase();
    const prepStation: 'none' | 'kitchen' | 'bar' =
      stationRaw === 'bar' || stationRaw === 'بار'
        ? 'bar'
        : stationRaw === 'kitchen' || stationRaw === 'مطبخ'
          ? 'kitchen'
          : 'none';
    const vatApplicable = parseBoolFlag(pickField(row, ['خاضع_للضريبة', 'vat_applicable', 'vat']), true);
    const barcode = pickField(row, ['الباركود', 'barcode']) || undefined;
    const reorder = Math.max(0, Math.round(parseNumber(pickField(row, ['حد_الطلب', 'reorder_level']), 0)));

    const inlineSizesRaw = pickField(row, ['الأحجام', 'الاحجام', 'sizes']);
    const inlineSizes: Array<{ size: string; price: number }> = [];
    if (inlineSizesRaw) {
      for (const token of inlineSizesRaw.split(/[|،,;]+/)) {
        const trimmed = token.trim();
        if (!trimmed) continue;
        const [szLabel, szPriceRaw] = trimmed.split(':');
        const label = (szLabel ?? '').trim();
        if (!label) continue;
        inlineSizes.push({ size: label, price: parseNumber(szPriceRaw, salePrice) });
      }
    }

    const productSizes =
      inlineSizes.length > 0 ? inlineSizes : prodId ? sizesByProductId.get(prodId) : undefined;
    if (productSizes && productSizes.length > 0) {
      const expandedNames: string[] = [];
      productSizes.forEach((sz, sIdx) => {
        const fullName = inlineSizes.length > 0 ? `${baseName} - ${sz.size}` : `${baseName} (${sz.size})`;
        const hasRecipe = recipeItemNamesSet.has(normKey(fullName)) || explicitType === 'recipe_item';
        const itemType: 'ready_item' | 'recipe_item' = hasRecipe ? 'recipe_item' : 'ready_item';
        items.push({
          name: fullName,
          sku: makeDeterministicSku('SKU', fullName, idx * 10 + sIdx + 1),
          category,
          item_type: itemType,
          sale_price_egp: sz.price > 0 ? sz.price : salePrice,
          cost_egp: costEgp,
          prep_station: prepStation === 'none' && itemType === 'recipe_item' ? 'kitchen' : prepStation,
          vat_applicable: vatApplicable,
          reorder_level: reorder,
        });
        expandedNames.push(fullName);
      });
      if (prodId) productIdToNames.set(prodId, expandedNames);
    } else {
      const sku = pickField(row, ['الكود', 'sku']) || makeDeterministicSku('SKU', baseName, idx + 1);
      const itemType: 'ready_item' | 'recipe_item' =
        explicitType === 'recipe_item' || explicitType === 'recipe' || recipeItemNamesSet.has(normKey(baseName))
          ? 'recipe_item'
          : 'ready_item';
      items.push({
        name: baseName,
        sku,
        category,
        item_type: itemType,
        sale_price_egp: salePrice,
        cost_egp: costEgp,
        prep_station: prepStation === 'none' && itemType === 'recipe_item' ? 'kitchen' : prepStation,
        vat_applicable: vatApplicable,
        barcode,
        reorder_level: reorder,
      });
      if (prodId) productIdToNames.set(prodId, [baseName]);
    }
  });

  // 6. Modifiers
  const modRows = findSheetRows(sheets, ['التعديلات', 'الإضافات', 'modifiers', 'modifier']);
  const modifiers: OnboardingModifierRow[] = [];
  for (const row of modRows) {
    const modName = pickField(row, ['التعديل', 'اسم_التعديل', 'الإضافة', 'modifier_name', 'modifier', 'name']);
    if (!modName) continue;
    const groupName = pickField(row, ['المجموعة', 'اسم_المجموعة', 'group_name', 'group']) || 'تعديلات سريعة';
    const behRaw = pickField(row, ['النوع', 'السلوك', 'behavior', 'modifier_behavior']).toLowerCase();
    const priceEgp = Math.max(
      0,
      parseNumber(pickField(row, ['فرق_السعر', 'السعر_جنيه', 'السعر', 'price_egp', 'price']), 0),
    );
    const behavior: 'add' | 'free_note' | 'exclude' =
      behRaw === 'exclude' || behRaw === 'بدون'
        ? 'exclude'
        : behRaw === 'add' || behRaw === 'إضافة' || priceEgp > 0
          ? 'add'
          : 'free_note';
    const minSelect = Math.max(0, Math.round(parseNumber(pickField(row, ['أقل_اختيار', 'الحد_الأدنى', 'min_select']), 0)));
    const maxSelect = Math.max(1, Math.round(parseNumber(pickField(row, ['أقصى_اختيار', 'الحد_الأقصى', 'max_select']), 3)));
    const explicitItemName = pickField(row, ['الصنف', 'اسم_الصنف', 'item_name', 'productname']);
    const pid = pickField(row, ['productid', 'رقم_الصنف']);
    const targetItems = explicitItemName
      ? [explicitItemName]
      : pid && productIdToNames.has(pid)
        ? (productIdToNames.get(pid) ?? [])
        : [''];
    for (const targetName of targetItems) {
      modifiers.push({
        group_name: groupName,
        modifier_name: modName,
        behavior,
        price_egp: priceEgp,
        item_name: targetName,
        min_select: minSelect,
        max_select: Math.max(minSelect, maxSelect),
      });
    }
  }

  // 7. Halls & Tables
  const hallRows = findSheetRows(sheets, ['الصالات', 'halls', 'sections']);
  const hallIdToName = new Map<string, string>();
  for (const row of hallRows) {
    const id = pickField(row, ['hallid', 'id']);
    const name = pickField(row, ['hallname', 'name', 'الصالة']);
    if (id && name) hallIdToName.set(id, name);
  }
  const tableRows = findSheetRows(sheets, ['الطاولات', 'tables']);
  const tables: OnboardingTableRow[] = [];
  for (const row of tableRows) {
    const activeVal = pickField(row, ['isactive', 'active', 'نشط']);
    if (activeVal && !parseBoolFlag(activeVal, true)) continue;
    const code = pickField(row, ['كود_الطاولة', 'table_code', 'tablename', 'name']);
    if (!code) continue;
    const rawHall = pickField(row, ['الصالة', 'القسم', 'section_name', 'hallname', 'hallid']);
    const section = hallIdToName.get(rawHall) ?? (rawHall || 'الصالة الرئيسية');
    const capacity = Math.max(
      1,
      Math.round(parseNumber(pickField(row, ['السعة', 'عدد_المقاعد', 'capacity']), 4)),
    );
    tables.push({ table_code: code, section_name: section, capacity });
  }

  // 8. Customers
  const custRows = findSheetRows(sheets, ['العملاء', 'customers', 'customer']);
  const customers: OnboardingCustomerRow[] = [];
  for (const row of custRows) {
    const name = pickField(row, ['الاسم', 'customername', 'name']);
    const phone = pickField(row, ['الهاتف', 'الموبايل', 'phone', 'mobile']);
    if (!name || !phone) continue;
    customers.push({
      name,
      phone,
      address: pickField(row, ['العنوان', 'address']) || undefined,
      tax_id: pickField(row, ['الرقم_الضريبي', 'tax_id']) || undefined,
      email: pickField(row, ['البريد', 'email']) || undefined,
    });
  }

  // 9. Suppliers
  const supRows = findSheetRows(sheets, ['الموردين', 'الموردون', 'suppliers', 'supplier']);
  const suppliers: OnboardingSupplierRow[] = [];
  for (const row of supRows) {
    const name = pickField(row, ['الاسم', 'suppliername', 'name']);
    if (!name) continue;
    suppliers.push({
      name,
      phone: pickField(row, ['الهاتف', 'phone']) || undefined,
      tax_id: pickField(row, ['الرقم_الضريبي', 'tax_id']) || undefined,
      payment_terms: pickField(row, ['شروط_الدفع', 'payment_terms']) || undefined,
    });
  }

  // 10. Opening Balances (unified sheet + optional legacy stock balance sheet)
  const opening_stock: OnboardingOpeningStockRow[] = [];
  const opening_cash: OnboardingOpeningCashRow[] = [];

  const obRows = findSheetRows(sheets, ['الأرصدة_الافتتاحية', 'الارصدة_الافتتاحية', 'openingbalances', 'opening_balances']);
  for (const row of obRows) {
    const kind = normKey(pickField(row, ['النوع', 'kind', 'type']));
    const target = pickField(row, [
      'الصنف_أو_الحساب',
      'الصنف_او_الحساب',
      'الاسم_أو_كود_الحساب',
      'الاسم_او_كود_الحساب',
      'target',
      'item_or_account',
      'name',
    ]);
    const qty = Math.round(parseNumber(pickField(row, ['الكمية', 'qty', 'quantity']), 0));
    const amtOrCost = parseNumber(
      pickField(row, [
        'التكلفة_أو_المبلغ',
        'التكلفة_او_المبلغ',
        'التكلفة_أو_المبلغ_جنيه',
        'التكلفة_او_المبلغ_جنيه',
        'amount_or_cost',
        'amount',
        'cost',
      ]),
      0,
    );
    const desc = pickField(row, ['الوصف', 'ملاحظات', 'description', 'notes']) || undefined;
    if (!target) continue;

    if (kind.includes('مخزون') || kind.includes('stock') || kind.includes('inventory')) {
      if (qty > 0) {
        opening_stock.push({
          item_name: target,
          quantity: qty,
          unit_cost_egp: Math.max(0, amtOrCost),
        });
      }
    } else if (kind.includes('خزين') || kind.includes('نقد') || kind.includes('بنك') || kind.includes('cash') || kind.includes('safe') || kind.includes('bank')) {
      if (amtOrCost > 0) {
        opening_cash.push({
          account_code: target,
          amount_egp: amtOrCost,
          description: desc,
        });
      }
    }
  }

  // Also accept stock balance sheet format if present
  const stockBalRows = findSheetRows(sheets, ['رصيد_المخزن', 'stockbalance', 'opening_stock']);
  for (const row of stockBalRows) {
    const rawId = pickField(row, ['itemid', 'id']);
    const name = pickField(row, ['itemname', 'name', 'الصنف']) || (rawId ? rawItemIdToName.get(rawId) ?? '' : '');
    const qty = Math.round(parseNumber(pickField(row, ['opening', 'balance', 'الكمية', 'qty']), 0));
    const unitCost = Math.max(0, parseNumber(pickField(row, ['unit_cost', 'cost', 'التكلفة']), 0));
    if (name && qty > 0) {
      opening_stock.push({ item_name: name, quantity: qty, unit_cost_egp: unitCost });
    }
  }

  // 11. Optional General Accounting / Custody / Assets / Supplier Opening Sheets
  const accountRows = findSheetRows(sheets, ['الحسابات', 'accounts', 'coa']);
  const accounts: OnboardingAccountRow[] = [];
  for (const row of accountRows) {
    const code = pickField(row, ['الكود', 'code']);
    const name = pickField(row, ['الاسم', 'name']);
    const parentCode = pickField(row, ['كود_الاب', 'كود_الأب', 'parent_code', 'parent']);
    const rawType = normKey(pickField(row, ['النوع', 'account_type', 'type']));
    if (!code || !name || !parentCode) continue;
    let accountType: OnboardingAccountRow['account_type'] | undefined;
    if (rawType.includes('asset') || rawType.includes('اصل') || rawType.includes('اصول')) accountType = 'asset';
    else if (rawType.includes('liab') || rawType.includes('التزام') || rawType.includes('خصوم')) accountType = 'liability';
    else if (rawType.includes('equit') || rawType.includes('ملكي')) accountType = 'equity';
    else if (rawType.includes('rev') || rawType.includes('ايراد')) accountType = 'revenue';
    else if (rawType.includes('exp') || rawType.includes('مصروف')) accountType = 'expense';
    accounts.push({ code, name, parent_code: parentCode, account_type: accountType });
  }

  const walletRows = findSheetRows(sheets, ['الخزائن_والعهد', 'الخزائن', 'العهد', 'custody_wallets', 'wallets']);
  const custody_wallets: OnboardingCustodyWalletRow[] = [];
  for (const row of walletRows) {
    const name = pickField(row, ['الاسم', 'name']);
    if (!name) continue;
    const rawKind = normKey(pickField(row, ['النوع', 'wallet_kind', 'kind', 'type']));
    let walletKind: OnboardingCustodyWalletRow['wallet_kind'] = 'personal_custody';
    if (rawKind.includes('رئيس') || rawKind === 'mainsafe') walletKind = 'main_safe';
    else if (rawKind.includes('فرع') || rawKind === 'subsafe') walletKind = 'sub_safe';
    const allowNeg = parseBoolFlag(
      pickField(row, ['سماح_بالسالب', 'allow_negative']),
      walletKind !== 'main_safe',
    );
    const openingBal = parseNumber(
      pickField(row, ['الرصيد_الافتتاحي_جنيه', 'الرصيد_الافتتاحي', 'opening_balance_egp', 'opening_balance']),
      0,
    );
    custody_wallets.push({
      code: pickField(row, ['الكود', 'code']) || undefined,
      name,
      wallet_kind: walletKind,
      holder_name: pickField(row, ['المسؤول', 'holder_name', 'holder']) || undefined,
      allow_negative: allowNeg,
      opening_balance_egp: openingBal,
    });
  }

  const revSrcRows = findSheetRows(sheets, ['مصادر_الإيراد', 'مصادر_الايراد', 'revenue_sources', 'revenuesources']);
  const revenue_sources: OnboardingRevenueSourceRow[] = [];
  for (const row of revSrcRows) {
    const name = pickField(row, ['الاسم', 'name']);
    if (!name) continue;
    const rawKind = normKey(pickField(row, ['النوع', 'source_kind', 'kind', 'type']));
    let sourceKind: OnboardingRevenueSourceRow['source_kind'] = 'other';
    if (rawKind.includes('تذاكر') || rawKind.includes('بواب') || rawKind.includes('ticket')) sourceKind = 'tickets';
    else if (rawKind.includes('ايجار') || rawKind.includes('مستاجر') || rawKind.includes('rent')) sourceKind = 'tenant_rent';
    else if (rawKind.includes('مرافق') || rawKind.includes('كهرباء') || rawKind.includes('utilit')) sourceKind = 'utility_recovery';
    else if (rawKind.includes('نشاط') || rawKind.includes('كافيه') || rawKind.includes('sub')) sourceKind = 'sub_activity';
    revenue_sources.push({
      code: pickField(row, ['الكود', 'code']) || undefined,
      name,
      source_kind: sourceKind,
      default_sub_category: pickField(row, ['التصنيف_الفرعي', 'default_sub_category', 'sub_category']) || undefined,
    });
  }

  const faRows = findSheetRows(sheets, ['الأصول_الثابتة', 'الاصول_الثابته', 'fixed_assets', 'fixedassets']);
  const fixed_assets: OnboardingFixedAssetRow[] = [];
  for (const row of faRows) {
    const name = pickField(row, ['الاسم', 'name']);
    const accountCode = pickField(row, ['كود_الحساب', 'account_code']) || '1510';
    const costEgp = parseNumber(pickField(row, ['القيمة_جنيه', 'القيمة', 'cost_egp', 'cost']), 0);
    if (!name || costEgp <= 0) continue;
    fixed_assets.push({
      name,
      account_code: accountCode,
      acquisition_date: pickField(row, ['تاريخ_الشراء', 'acquisition_date', 'date']) || undefined,
      cost_egp: costEgp,
      notes: pickField(row, ['ملاحظات', 'notes']) || undefined,
    });
  }

  const supOpenRows = findSheetRows(sheets, ['أرصدة_الموردين', 'ارصده_الموردين', 'supplier_opening_balances', 'supplieropeningbalances']);
  const supplier_opening_balances: OnboardingSupplierOpeningRow[] = [];
  for (const row of supOpenRows) {
    const supplierName = pickField(row, ['اسم_المورد', 'المورد', 'supplier_name', 'supplier']);
    const amountEgp = parseNumber(pickField(row, ['المبلغ_جنيه', 'المبلغ', 'amount_egp', 'amount']), 0);
    if (!supplierName || amountEgp <= 0) continue;
    supplier_opening_balances.push({
      supplier_name: supplierName,
      invoice_no: pickField(row, ['رقم_الفاتورة', 'invoice_no']) || undefined,
      bill_date: pickField(row, ['التاريخ', 'bill_date', 'date']) || undefined,
      amount_egp: amountEgp,
      account_code: pickField(row, ['كود_الحساب', 'account_code']) || undefined,
      description: pickField(row, ['البيان', 'الوصف', 'description']) || undefined,
    });
  }

  return {
    categories,
    raw_ingredients,
    items,
    modifiers,
    recipes,
    tables,
    customers,
    suppliers,
    opening_stock,
    opening_cash,
    accounts,
    custody_wallets,
    revenue_sources,
    fixed_assets,
    supplier_opening_balances,
  };
}

// ============================================================
// Preview (Dry-Run) & Idempotent Execution via defineAction
// ============================================================

function resolveDefaultWarehouseId(db: DatabaseSync, branchId: string, warehouseId?: string): string {
  if (warehouseId) {
    const row = db
      .prepare('SELECT id, branch_id FROM warehouses WHERE id = ? AND is_active = 1')
      .get(warehouseId) as { id: string; branch_id: string } | undefined;
    if (!row || row.branch_id !== branchId) {
      throw new Error(`WAREHOUSE_NOT_IN_BRANCH: '${warehouseId}' does not belong to '${branchId}'`);
    }
    return row.id;
  }
  const def = db
    .prepare(
      `SELECT id FROM warehouses
       WHERE branch_id = ? AND is_active = 1
       ORDER BY is_default_prep_warehouse DESC, created_at ASC
       LIMIT 1`,
    )
    .get(branchId) as { id: string } | undefined;
  if (!def) {
    throw new Error(`NO_WAREHOUSE_FOR_BRANCH: لا يوجد مخزن نشط للفرع '${branchId}'`);
  }
  return def.id;
}

function resolveAccountIdByCodeOrRole(db: DatabaseSync, codeOrRole: string): { id: string; code: string; name: string } | null {
  const cleaned = cleanText(codeOrRole);
  const byCode = db
    .prepare('SELECT id, code, name FROM accounts WHERE code = ? OR id = ? OR system_role = ? LIMIT 1')
    .get(cleaned, cleaned, cleaned) as { id: string; code: string; name: string } | undefined;
  if (byCode) return byCode;

  const n = normKey(cleaned);
  let role = 'main_safe';
  if (n.includes('درج') || n.includes('drawer') || n === '1010') role = 'cash_drawer';
  else if (n.includes('بنك') || n.includes('فيزا') || n.includes('bank') || n === '1030') role = 'bank_card_pos';
  else if (n.includes('محفظ') || n.includes('wallet') || n === '1040') role = 'mobile_wallet';
  else if (n.includes('انست') || n.includes('instapay') || n === '1050') role = 'instapay';

  const byRole = db
    .prepare('SELECT id, code, name FROM accounts WHERE system_role = ? LIMIT 1')
    .get(role) as { id: string; code: string; name: string } | undefined;
  return byRole ?? null;
}

function makeCashOpeningKey(branchId: string, accountId: string, amountPiasters: number): string {
  const hash = crypto
    .createHash('sha256')
    .update(`onboarding_ob:${branchId}:${accountId}:${amountPiasters}`)
    .digest('hex')
    .slice(0, 16);
  return `onboarding_ob_${hash}`;
}

function groupModifiersByGroup(rows: readonly OnboardingModifierRow[]): Map<string, OnboardingModifierRow[]> {
  const map = new Map<string, OnboardingModifierRow[]>();
  for (const r of rows) {
    const key = normKey(r.group_name);
    const list = map.get(key) ?? [];
    list.push(r);
    map.set(key, list);
  }
  return map;
}

function groupRecipesByItem(rows: readonly OnboardingRecipeRow[]): Map<string, OnboardingRecipeRow[]> {
  const map = new Map<string, OnboardingRecipeRow[]>();
  for (const r of rows) {
    const key = normKey(r.item_name);
    const list = map.get(key) ?? [];
    list.push(r);
    map.set(key, list);
  }
  return map;
}

export function previewOnboardingImport(
  db: DatabaseSync,
  branchId: string,
  dataset: OnboardingDataset,
  warehouseId?: string,
): OnboardingPreviewResult {
  const resolvedWh = resolveDefaultWarehouseId(db, branchId, warehouseId);
  const warnings: string[] = [];

  const existingCats = new Set(
    (db.prepare('SELECT name FROM categories').all() as Array<{ name: string }>).map((r) => normKey(r.name)),
  );
  const existingItems = db
    .prepare('SELECT id, sku, name, avg_cost_milli_piasters FROM items')
    .all() as Array<{ id: string; sku: string; name: string; avg_cost_milli_piasters: number }>;
  const existingItemsByName = new Map(existingItems.map((r) => [normKey(r.name), r]));
  const existingItemsBySku = new Map(existingItems.map((r) => [r.sku.toLowerCase(), r]));

  const existingModGroups = new Set(
    (db.prepare('SELECT name FROM modifier_groups').all() as Array<{ name: string }>).map((r) => normKey(r.name)),
  );
  const existingRecipes = new Set(
    (
      db
        .prepare(
          `SELECT i.name AS item_name FROM recipes r
           JOIN items i ON i.id = r.parent_item_id
           WHERE r.variant_key = 'BASE'`,
        )
        .all() as Array<{ item_name: string }>
    ).map((r) => normKey(r.item_name)),
  );
  const existingTables = new Set(
    (
      db.prepare('SELECT table_code FROM dining_tables WHERE branch_id = ?').all(branchId) as Array<{
        table_code: string;
      }>
    ).map((r) => normKey(r.table_code)),
  );
  const existingCustomerPhones = new Set(
    (db.prepare('SELECT phone_display FROM customers').all() as Array<{ phone_display: string }>).map((r) =>
      r.phone_display.replace(/\D+/g, ''),
    ),
  );
  const existingSuppliers = new Set(
    (db.prepare('SELECT name FROM suppliers').all() as Array<{ name: string }>).map((r) => normKey(r.name)),
  );
  const existingOpeningMovements = new Set(
    (
      db
        .prepare(
          `SELECT item_id FROM stock_movements
           WHERE warehouse_id = ? AND movement_type = 'opening'`,
        )
        .all(resolvedWh) as Array<{ item_id: string }>
    ).map((r) => r.item_id),
  );

  const countSection = <T>(list: readonly T[], existsFn: (entry: T) => boolean): OnboardingSectionCount => {
    let toSkip = 0;
    for (const entry of list) {
      if (existsFn(entry)) toSkip += 1;
    }
    return { total: list.length, to_create: list.length - toSkip, to_skip: toSkip };
  };

  // Deduplicate categories inside dataset
  const uniqueCategories: OnboardingCategoryRow[] = [];
  const seenCat = new Set<string>();
  for (const c of dataset.categories) {
    const k = normKey(c.name);
    if (!seenCat.has(k)) {
      seenCat.add(k);
      uniqueCategories.push(c);
    }
  }
  // Ensure categories referenced by items/ingredients are also counted
  for (const r of [...dataset.raw_ingredients, ...dataset.items]) {
    if (r.category && !seenCat.has(normKey(r.category))) {
      seenCat.add(normKey(r.category));
      uniqueCategories.push({ name: r.category, sort_order: uniqueCategories.length + 1 });
    }
  }

  const catCounts = countSection(uniqueCategories, (c) => existingCats.has(normKey(c.name)));
  const rawCounts = countSection(
    dataset.raw_ingredients,
    (r) => existingItemsByName.has(normKey(r.name)) || existingItemsBySku.has(r.sku.toLowerCase()),
  );
  const itemCounts = countSection(
    dataset.items,
    (it) => existingItemsByName.has(normKey(it.name)) || existingItemsBySku.has(it.sku.toLowerCase()),
  );

  const modGroups = groupModifiersByGroup(dataset.modifiers);
  const modGroupKeys = Array.from(modGroups.keys());
  const modGroupCounts = countSection(modGroupKeys, (k) => existingModGroups.has(k));

  const recipeGroups = groupRecipesByItem(dataset.recipes);
  const recipeKeys = Array.from(recipeGroups.keys());
  const recipeCounts = countSection(recipeKeys, (k) => existingRecipes.has(k));

  const tableCounts = countSection(dataset.tables, (t) => existingTables.has(normKey(t.table_code)));
  const custCounts = countSection(dataset.customers, (c) =>
    existingCustomerPhones.has(c.phone.replace(/\D+/g, '')),
  );
  const supCounts = countSection(dataset.suppliers, (s) => existingSuppliers.has(normKey(s.name)));

  // Opening Stock Preview
  let totalStockValuePiasters = 0;
  let stockCreate = 0;
  let stockSkip = 0;
  const datasetCostLookup = new Map<string, number>();
  for (const r of dataset.raw_ingredients) datasetCostLookup.set(normKey(r.name), r.cost_egp);
  for (const it of dataset.items) datasetCostLookup.set(normKey(it.name), it.cost_egp);

  for (const ob of dataset.opening_stock) {
    const existing = existingItemsByName.get(normKey(ob.item_name));
    if (existing && existingOpeningMovements.has(existing.id)) {
      stockSkip += 1;
      continue;
    }
    const effectiveCostEgp =
      ob.unit_cost_egp > 0
        ? ob.unit_cost_egp
        : (datasetCostLookup.get(normKey(ob.item_name)) ??
          (existing ? existing.avg_cost_milli_piasters / 100000 : 0));
    if (effectiveCostEgp <= 0) {
      warnings.push(
        `الرصيد الافتتاحي للصنف "${ob.item_name}" تكلفته 0 ج.م — يُنصح بإدخال تكلفة الوحدة لضبط تقييم المخزون.`,
      );
    }
    const unitMilli = Math.round(effectiveCostEgp * 100000);
    totalStockValuePiasters += Math.round((ob.quantity * unitMilli) / 1000);
    stockCreate += 1;
  }

  // Opening Cash Preview
  let totalCashValuePiasters = 0;
  let cashCreate = 0;
  let cashSkip = 0;
  for (const oc of dataset.opening_cash) {
    const acc = resolveAccountIdByCodeOrRole(db, oc.account_code);
    if (!acc) {
      warnings.push(`تعذر التعرف على حساب النقدية/الخزينة "${oc.account_code}" في الأرصدة الافتتاحية.`);
      cashSkip += 1;
      continue;
    }
    const amtPiasters = Math.round(oc.amount_egp * 100);
    const idemKey = makeCashOpeningKey(branchId, acc.id, amtPiasters);
    const alreadyExists =
      (db
        .prepare(
          "SELECT id FROM audit_logs WHERE action_name = 'accounting.openingBalance.set' AND idempotency_key = ? LIMIT 1",
        )
        .get(idemKey) as { id: string } | undefined) ??
      (db
        .prepare('SELECT id FROM journal_entries WHERE idempotency_key = ? LIMIT 1')
        .get(idemKey) as { id: string } | undefined);
    if (alreadyExists) {
      cashSkip += 1;
    } else {
      cashCreate += 1;
      totalCashValuePiasters += amtPiasters;
    }
  }

  const accountsInput = dataset.accounts ?? [];
  const custodyWalletsInput = dataset.custody_wallets ?? [];
  const revenueSourcesInput = dataset.revenue_sources ?? [];
  const fixedAssetsInput = dataset.fixed_assets ?? [];
  const supplierOpeningInput = dataset.supplier_opening_balances ?? [];

  const existingAccountCodes = new Set(
    (db.prepare('SELECT code FROM accounts').all() as Array<{ code: string }>).map((r) => r.code),
  );
  const accountsCount = countSection(accountsInput, (a) => existingAccountCodes.has(a.code));

  const hasCustodyWalletsTable = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='custody_wallets'").get(),
  );
  const existingWallets = hasCustodyWalletsTable
    ? new Set(
        (
          db.prepare('SELECT code, name FROM custody_wallets').all() as Array<{
            code: string;
            name: string;
          }>
        ).flatMap((r) => [normKey(r.code), normKey(r.name)]),
      )
    : new Set<string>();
  const walletCounts = countSection(
    custodyWalletsInput,
    (w) => existingWallets.has(normKey(w.name)) || (Boolean(w.code) && existingWallets.has(normKey(w.code!))),
  );

  const hasRevSourcesTable = Boolean(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='custody_revenue_sources'")
      .get(),
  );
  const existingRevSources = hasRevSourcesTable
    ? new Set(
        (
          db.prepare('SELECT code, name FROM custody_revenue_sources').all() as Array<{
            code: string;
            name: string;
          }>
        ).flatMap((r) => [normKey(r.code), normKey(r.name)]),
      )
    : new Set<string>();
  const revSourceCounts = countSection(
    revenueSourcesInput,
    (rs) =>
      existingRevSources.has(normKey(rs.name)) ||
      (Boolean(rs.code) && existingRevSources.has(normKey(rs.code!))),
  );

  const hasFixedAssetsTable = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='fixed_assets'").get(),
  );
  const existingAssets = hasFixedAssetsTable
    ? new Set(
        (
          db
            .prepare("SELECT name FROM fixed_assets WHERE branch_id = ? AND status <> 'cancelled'")
            .all(branchId) as Array<{ name: string }>
        ).map((r) => normKey(r.name)),
      )
    : new Set<string>();
  const fixedAssetCounts = countSection(fixedAssetsInput, (fa) => existingAssets.has(normKey(fa.name)));

  const hasSupplierBillsTable = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='supplier_bills'").get(),
  );
  const existingSupplierBills = hasSupplierBillsTable
    ? new Set(
        (
          db
            .prepare(
              'SELECT supplier_invoice_no FROM supplier_bills WHERE supplier_invoice_no IS NOT NULL AND docstatus <> 2',
            )
            .all() as Array<{ supplier_invoice_no: string }>
        ).map((r) => normKey(r.supplier_invoice_no)),
      )
    : new Set<string>();
  const supplierOpenCounts = countSection(
    supplierOpeningInput,
    (so) => Boolean(so.invoice_no) && existingSupplierBills.has(normKey(so.invoice_no!)),
  );

  let walletOpeningCashCount = 0;
  for (const w of custodyWalletsInput) {
    if (
      w.opening_balance_egp !== 0 &&
      !existingWallets.has(normKey(w.name)) &&
      (!w.code || !existingWallets.has(normKey(w.code)))
    ) {
      walletOpeningCashCount += 1;
      totalCashValuePiasters += Math.round(w.opening_balance_egp * 100);
    }
  }

  return {
    branch_id: branchId,
    warehouse_id: resolvedWh,
    counts: {
      categories: catCounts,
      raw_ingredients: rawCounts,
      items: itemCounts,
      modifier_groups: modGroupCounts,
      recipes: recipeCounts,
      tables: tableCounts,
      customers: custCounts,
      suppliers: supCounts,
      opening_stock: { total: dataset.opening_stock.length, to_create: stockCreate, to_skip: stockSkip },
      opening_cash: { total: dataset.opening_cash.length, to_create: cashCreate, to_skip: cashSkip },
      accounts: accountsCount,
      custody_wallets: walletCounts,
      revenue_sources: revSourceCounts,
      fixed_assets: fixedAssetCounts,
      supplier_opening_balances: supplierOpenCounts,
    },
    opening_summary: {
      total_stock_value_piasters: totalStockValuePiasters,
      total_cash_value_piasters: totalCashValuePiasters,
      requires_owner_pin: cashCreate > 0 || walletOpeningCashCount > 0 || fixedAssetCounts.to_create > 0,
      balanced: true,
    },
    warnings,
    dataset: {
      ...dataset,
      categories: uniqueCategories,
    },
  };
}

export interface ExecuteOnboardingOptions {
  db: DatabaseSync;
  branchId: string;
  warehouseId?: string;
  dataset: OnboardingDataset;
  actorId: string;
  deviceId: string;
  ownerPin?: string;
  asOfDate?: string;
}

export function executeOnboardingImport(opts: ExecuteOnboardingOptions): OnboardingImportResult {
  const { db, branchId, actorId, deviceId } = opts;

  // Owner-only enforcement
  const actorRow = db
    .prepare(
      `SELECT u.id, u.is_active, r.code AS role_code
       FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE u.id = ?`,
    )
    .get(actorId) as { id: string; is_active: number; role_code: string } | undefined;
  if (!actorRow || actorRow.is_active !== 1 || actorRow.role_code !== 'owner') {
    throw new Error('OWNER_ONLY_IMPORT: استيراد البيانات متاح لحساب المالك فقط');
  }

  const preview = previewOnboardingImport(db, branchId, opts.dataset, opts.warehouseId);
  const warehouseId = preview.warehouse_id;
  const asOfDate = opts.asOfDate ?? new Date().toISOString().slice(0, 10);

  if (preview.opening_summary.requires_owner_pin) {
    if (!opts.ownerPin || !opts.ownerPin.trim()) {
      throw new Error('OWNER_PIN_REQUIRED: يلزم إدخال الرقم السري للمالك لاعتماد الأرصدة الافتتاحية النقدية');
    }
    verifyDbUserPinWithLockout(db, {
      userId: actorId,
      rawPin: opts.ownerPin.trim(),
    });
  }

  const created = {
    categories: 0,
    raw_ingredients: 0,
    items: 0,
    modifier_groups: 0,
    recipes: 0,
    tables: 0,
    customers: 0,
    suppliers: 0,
    opening_stock: 0,
    opening_cash: 0,
    accounts: 0,
    custody_wallets: 0,
    revenue_sources: 0,
    fixed_assets: 0,
    supplier_opening_balances: 0,
  };
  const skipped = {
    categories: 0,
    raw_ingredients: 0,
    items: 0,
    modifier_groups: 0,
    recipes: 0,
    tables: 0,
    customers: 0,
    suppliers: 0,
    opening_stock: 0,
    opening_cash: 0,
    accounts: 0,
    custody_wallets: 0,
    revenue_sources: 0,
    fixed_assets: 0,
    supplier_opening_balances: 0,
  };
  const warnings = [...preview.warnings];

  const runAction = <T>(
    actionName: string,
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ): T => {
    const res = executeRegisteredAction(actionName, payload, {
      db,
      actorType: 'user',
      actorId,
      deviceId,
      idempotencyKey,
    });
    return res.data as T;
  };

  // 1. Categories
  const categoryMap = new Map<string, string>();
  for (const row of db.prepare('SELECT id, name FROM categories').all() as Array<{ id: string; name: string }>) {
    categoryMap.set(normKey(row.name), row.id);
  }
  for (const cat of preview.dataset.categories) {
    const key = normKey(cat.name);
    if (categoryMap.has(key)) {
      skipped.categories += 1;
      continue;
    }
    const out = runAction<{ id: string }>('inventory.category.create', {
      name: cat.name,
      sort_order: cat.sort_order,
    });
    categoryMap.set(key, out.id);
    created.categories += 1;
  }

  // 2. Raw Ingredients
  const itemByName = new Map<string, { id: string; sku: string; avg_cost_milli_piasters: number }>();
  const itemBySku = new Map<string, string>();
  for (const row of db.prepare('SELECT id, sku, name, avg_cost_milli_piasters FROM items').all() as Array<{
    id: string;
    sku: string;
    name: string;
    avg_cost_milli_piasters: number;
  }>) {
    itemByName.set(normKey(row.name), {
      id: row.id,
      sku: row.sku,
      avg_cost_milli_piasters: Number(row.avg_cost_milli_piasters),
    });
    itemBySku.set(row.sku.toLowerCase(), row.id);
  }

  for (const raw of preview.dataset.raw_ingredients) {
    const key = normKey(raw.name);
    if (itemByName.has(key) || itemBySku.has(raw.sku.toLowerCase())) {
      skipped.raw_ingredients += 1;
      continue;
    }
    const catId = categoryMap.get(normKey(raw.category)) ?? 'cat_default';
    const avgCostMilli = Math.round(raw.cost_egp * 100000);
    const out = runAction<{ id: string }>('inventory.item.create', {
      sku: raw.sku,
      name: raw.name,
      category_id: catId,
      item_type: 'raw_ingredient',
      base_unit: raw.base_unit,
      purchase_unit_name: raw.base_unit,
      conversion_to_base: 1,
      avg_cost_milli_piasters: avgCostMilli,
      sale_price_piasters: 0,
      reorder_level_base_units: raw.reorder_level,
      prep_station: 'none',
      vat_applicable: 1,
    });
    itemByName.set(key, { id: out.id, sku: raw.sku, avg_cost_milli_piasters: avgCostMilli });
    itemBySku.set(raw.sku.toLowerCase(), out.id);
    created.raw_ingredients += 1;
  }

  // 3. Sellable Items
  for (const it of preview.dataset.items) {
    const key = normKey(it.name);
    if (itemByName.has(key) || itemBySku.has(it.sku.toLowerCase())) {
      skipped.items += 1;
      continue;
    }
    const catId = categoryMap.get(normKey(it.category)) ?? 'cat_default';
    const avgCostMilli = Math.round(it.cost_egp * 100000);
    const out = runAction<{ id: string }>('inventory.item.create', {
      sku: it.sku,
      barcode: it.barcode,
      name: it.name,
      category_id: catId,
      item_type: it.item_type,
      base_unit: 'piece',
      purchase_unit_name: 'piece',
      conversion_to_base: 1,
      avg_cost_milli_piasters: avgCostMilli,
      sale_price_piasters: Math.round(it.sale_price_egp * 100),
      reorder_level_base_units: it.reorder_level,
      prep_station: it.prep_station,
      vat_applicable: it.vat_applicable ? 1 : 0,
    });
    itemByName.set(key, { id: out.id, sku: it.sku, avg_cost_milli_piasters: avgCostMilli });
    itemBySku.set(it.sku.toLowerCase(), out.id);
    created.items += 1;
  }

  // 4. Modifier Groups & Item Attachments
  const modGroupByName = new Map<string, string>();
  for (const row of db.prepare('SELECT id, name FROM modifier_groups').all() as Array<{ id: string; name: string }>) {
    modGroupByName.set(normKey(row.name), row.id);
  }
  const groupedMods = groupModifiersByGroup(preview.dataset.modifiers);
  for (const [gKey, rows] of groupedMods.entries()) {
    let groupId = modGroupByName.get(gKey);
    const first = rows[0];
    if (!first) continue;
    if (!groupId) {
      const seenOptionNames = new Set<string>();
      const uniqueOptions: Array<{
        name: string;
        modifier_behavior: 'add' | 'free_note' | 'exclude';
        price_piasters: number;
      }> = [];
      for (const r of rows) {
        const ok = normKey(r.modifier_name);
        if (seenOptionNames.has(ok)) continue;
        seenOptionNames.add(ok);
        uniqueOptions.push({
          name: r.modifier_name,
          modifier_behavior: r.behavior,
          price_piasters: Math.round(r.price_egp * 100),
        });
      }
      const out = runAction<{ group_id: string }>('inventory.modifierGroup.create', {
        name: first.group_name,
        min_select: first.min_select,
        max_select: Math.max(first.min_select, first.max_select),
        modifiers: uniqueOptions,
      });
      groupId = out.group_id;
      modGroupByName.set(gKey, groupId);
      created.modifier_groups += 1;
    } else {
      skipped.modifier_groups += 1;
    }

    // Attach to referenced items idempotently
    const attachedTargets = new Set<string>();
    for (const r of rows) {
      if (!r.item_name) continue;
      const itemRef = itemByName.get(normKey(r.item_name));
      if (!itemRef || attachedTargets.has(itemRef.id)) continue;
      attachedTargets.add(itemRef.id);
      const alreadyAttached = db
        .prepare('SELECT 1 AS ok FROM item_modifier_groups WHERE item_id = ? AND group_id = ?')
        .get(itemRef.id, groupId) as { ok: number } | undefined;
      if (!alreadyAttached) {
        runAction('inventory.modifier.attachToItem', {
          item_id: itemRef.id,
          group_id: groupId,
        });
      }
    }
  }

  // 5. Recipes
  const groupedRecipes = groupRecipesByItem(preview.dataset.recipes);
  for (const [itemKey, rows] of groupedRecipes.entries()) {
    const parentRef = itemByName.get(itemKey);
    if (!parentRef) {
      warnings.push(`تخطّي وصفة الصنف "${rows[0]?.item_name ?? itemKey}" لعدم وجود الصنف في قائمة الأصناف.`);
      skipped.recipes += 1;
      continue;
    }
    const existingRecipe = db
      .prepare("SELECT id FROM recipes WHERE parent_item_id = ? AND variant_key = 'BASE'")
      .get(parentRef.id) as { id: string } | undefined;
    if (existingRecipe) {
      skipped.recipes += 1;
      continue;
    }
    const lines: Array<{
      ingredient_item_id: string;
      quantity_base_units: number;
      yield_factor_bps: number;
    }> = [];
    for (const r of rows) {
      const ingRef = itemByName.get(normKey(r.ingredient_name));
      if (!ingRef) {
        warnings.push(
          `تخطّي مكوّن "${r.ingredient_name}" داخل وصفة "${r.item_name}" لعدم وجوده في الخامات.`,
        );
        continue;
      }
      lines.push({
        ingredient_item_id: ingRef.id,
        quantity_base_units: r.quantity_base_units,
        yield_factor_bps: r.yield_factor_bps,
      });
    }
    if (lines.length === 0) {
      skipped.recipes += 1;
      continue;
    }
    runAction('inventory.recipe.set', {
      parent_item_id: parentRef.id,
      variant_key: 'BASE',
      lines,
    });
    created.recipes += 1;
  }

  // 6. Tables (only when NexKitchen plugin allows pos.table.upsert)
  const existingTableSet = new Set(
    (
      db.prepare('SELECT table_code FROM dining_tables WHERE branch_id = ?').all(branchId) as Array<{
        table_code: string;
      }>
    ).map((r) => normKey(r.table_code)),
  );
  for (const tbl of preview.dataset.tables) {
    if (existingTableSet.has(normKey(tbl.table_code))) {
      skipped.tables += 1;
      continue;
    }
    try {
      runAction('pos.table.upsert', {
        branch_id: branchId,
        table_code: tbl.table_code,
        section_name: tbl.section_name,
        capacity: tbl.capacity,
      });
      existingTableSet.add(normKey(tbl.table_code));
      created.tables += 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PLUGIN_DISABLED')) {
        warnings.push('تم تخطّي استيراد الطاولات لأن إضافة المطبخ والصالة غير مفعّلة لهذا الفرع.');
        skipped.tables += preview.dataset.tables.length - created.tables - skipped.tables;
        break;
      }
      throw err;
    }
  }

  // 7. Customers (only when NexCRM plugin is enabled)
  const existingPhones = new Set(
    (db.prepare('SELECT phone_display FROM customers').all() as Array<{ phone_display: string }>).map((r) =>
      r.phone_display.replace(/\D+/g, ''),
    ),
  );
  for (const cust of preview.dataset.customers) {
    const digits = cust.phone.replace(/\D+/g, '');
    if (existingPhones.has(digits)) {
      skipped.customers += 1;
      continue;
    }
    try {
      runAction('crm.customer.upsert', {
        name: cust.name,
        phone: cust.phone,
        address: cust.address,
        tax_id: cust.tax_id,
        email: cust.email,
      });
      existingPhones.add(digits);
      created.customers += 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PLUGIN_DISABLED')) {
        warnings.push('تم تخطّي استيراد العملاء لأن إضافة NexCRM غير مفعّلة لهذا الفرع.');
        skipped.customers += preview.dataset.customers.length - created.customers - skipped.customers;
        break;
      }
      throw err;
    }
  }

  // 8. Suppliers
  const existingSup = new Set(
    (db.prepare('SELECT name FROM suppliers').all() as Array<{ name: string }>).map((r) => normKey(r.name)),
  );
  for (const sup of preview.dataset.suppliers) {
    if (existingSup.has(normKey(sup.name))) {
      skipped.suppliers += 1;
      continue;
    }
    runAction('inventory.supplier.create', {
      name: sup.name,
      phone: sup.phone,
      tax_id: sup.tax_id,
      payment_terms: sup.payment_terms,
    });
    existingSup.add(normKey(sup.name));
    created.suppliers += 1;
  }

  // 9. Opening Stock Balances (idempotent per warehouse+item)
  for (const ob of preview.dataset.opening_stock) {
    const itemRef = itemByName.get(normKey(ob.item_name));
    if (!itemRef) {
      warnings.push(`تخطّي رصيد افتتاحي للصنف "${ob.item_name}" لعدم وجوده.`);
      skipped.opening_stock += 1;
      continue;
    }
    const alreadyOpened = db
      .prepare("SELECT id FROM stock_movements WHERE warehouse_id = ? AND item_id = ? AND movement_type = 'opening' LIMIT 1")
      .get(warehouseId, itemRef.id) as { id: string } | undefined;
    if (alreadyOpened) {
      skipped.opening_stock += 1;
      continue;
    }
    const unitCostMilli =
      ob.unit_cost_egp > 0
        ? Math.round(ob.unit_cost_egp * 100000)
        : Math.max(0, itemRef.avg_cost_milli_piasters);
    runAction(
      'inventory.stock.opening',
      {
        warehouse_id: warehouseId,
        item_id: itemRef.id,
        qty_base_units: ob.quantity,
        unit_cost_milli_piasters: unitCostMilli,
        entry_date: asOfDate,
      },
      `onboarding_stock_${warehouseId}_${itemRef.id}`,
    );
    created.opening_stock += 1;
  }

  // 10. Opening Cash / Safe Balances (idempotent per deterministic key)
  for (const oc of preview.dataset.opening_cash) {
    const acc = resolveAccountIdByCodeOrRole(db, oc.account_code);
    if (!acc) {
      skipped.opening_cash += 1;
      continue;
    }
    const amtPiasters = Math.round(oc.amount_egp * 100);
    if (amtPiasters <= 0) {
      skipped.opening_cash += 1;
      continue;
    }
    const idemKey = makeCashOpeningKey(branchId, acc.id, amtPiasters);
    const alreadyPosted =
      (db
        .prepare(
          "SELECT id FROM audit_logs WHERE action_name = 'accounting.openingBalance.set' AND idempotency_key = ? LIMIT 1",
        )
        .get(idemKey) as { id: string } | undefined) ??
      (db
        .prepare('SELECT id FROM journal_entries WHERE idempotency_key = ? LIMIT 1')
        .get(idemKey) as { id: string } | undefined);
    if (alreadyPosted) {
      skipped.opening_cash += 1;
      continue;
    }
    runAction(
      'accounting.openingBalance.set',
      {
        branch_id: branchId,
        account_id: acc.id,
        amount_piasters: amtPiasters,
        as_of_date: asOfDate,
        description: oc.description ?? `رصيد افتتاحي (${acc.name})`,
      },
      idemKey,
    );
    created.opening_cash += 1;
  }

  // 11. Custom COA Accounts
  for (const acc of preview.dataset.accounts ?? []) {
    const existingAcc = db.prepare('SELECT id FROM accounts WHERE code = ?').get(acc.code) as
      | { id: string }
      | undefined;
    if (existingAcc) {
      skipped.accounts += 1;
      continue;
    }
    const parent = db
      .prepare('SELECT id, account_type FROM accounts WHERE code = ? OR id = ? LIMIT 1')
      .get(acc.parent_code, acc.parent_code) as { id: string; account_type: string } | undefined;
    if (!parent) {
      warnings.push(`تخطّي الحساب "${acc.code} - ${acc.name}" لعدم وجود الحساب الأب "${acc.parent_code}".`);
      skipped.accounts += 1;
      continue;
    }
    runAction('accounting.account.create', {
      code: acc.code,
      name: acc.name,
      parent_account_id: parent.id,
      account_type: acc.account_type ?? parent.account_type,
      is_group: false,
    });
    created.accounts += 1;
  }

  // 12. Custody Wallets & Safes (optional opening balance)
  for (const w of preview.dataset.custody_wallets ?? []) {
    const existingW = db
      .prepare('SELECT id FROM custody_wallets WHERE name = ? OR (code = ? AND ? IS NOT NULL) LIMIT 1')
      .get(w.name, w.code ?? null, w.code ?? null) as { id: string } | undefined;
    if (existingW) {
      skipped.custody_wallets += 1;
      continue;
    }
    try {
      const createdW = runAction<{ wallet_id: string; account_id: string }>('custody.wallet.create', {
        branch_id: branchId,
        code: w.code,
        name: w.name,
        wallet_kind: w.wallet_kind,
        holder_name: w.holder_name,
        allow_negative: w.allow_negative,
      });
      created.custody_wallets += 1;
      if (w.opening_balance_egp !== 0) {
        const amtPiasters = Math.round(w.opening_balance_egp * 100);
        const idemKey = makeCashOpeningKey(branchId, createdW.account_id, amtPiasters);
        runAction(
          'accounting.openingBalance.set',
          {
            branch_id: branchId,
            account_id: createdW.account_id,
            amount_piasters: amtPiasters,
            as_of_date: asOfDate,
            description: `رصيد افتتاحي (${w.name})`,
          },
          idemKey,
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PLUGIN_DISABLED')) {
        warnings.push('تم تخطّي استيراد الخزائن والعهد لأن إضافة NexCustody غير مفعّلة لهذا الفرع.');
        skipped.custody_wallets += (preview.dataset.custody_wallets?.length ?? 0) - created.custody_wallets - skipped.custody_wallets;
        break;
      }
      throw err;
    }
  }

  // 13. Non-POS Revenue Sources
  for (const rs of preview.dataset.revenue_sources ?? []) {
    const existingRs = db
      .prepare('SELECT id FROM custody_revenue_sources WHERE name = ? OR (code = ? AND ? IS NOT NULL) LIMIT 1')
      .get(rs.name, rs.code ?? null, rs.code ?? null) as { id: string } | undefined;
    if (existingRs) {
      skipped.revenue_sources += 1;
      continue;
    }
    try {
      runAction('custody.revenueSource.create', {
        branch_id: branchId,
        code: rs.code,
        name: rs.name,
        source_kind: rs.source_kind,
        default_sub_category: rs.default_sub_category,
      });
      created.revenue_sources += 1;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('PLUGIN_DISABLED')) {
        warnings.push('تم تخطّي استيراد مصادر الإيراد لأن إضافة NexCustody غير مفعّلة لهذا الفرع.');
        skipped.revenue_sources += (preview.dataset.revenue_sources?.length ?? 0) - created.revenue_sources - skipped.revenue_sources;
        break;
      }
      throw err;
    }
  }

  // 14. Opening Fixed Assets
  for (const fa of preview.dataset.fixed_assets ?? []) {
    const existingFa = db
      .prepare("SELECT id FROM fixed_assets WHERE branch_id = ? AND name = ? AND status <> 'cancelled' LIMIT 1")
      .get(branchId, fa.name) as { id: string } | undefined;
    if (existingFa) {
      skipped.fixed_assets += 1;
      continue;
    }
    const assetAcc = db
      .prepare('SELECT id FROM accounts WHERE code = ? OR id = ? LIMIT 1')
      .get(fa.account_code, fa.account_code) as { id: string } | undefined;
    if (!assetAcc) {
      warnings.push(`تخطّي الأصل الثابت "${fa.name}" لعدم وجود الحساب "${fa.account_code}".`);
      skipped.fixed_assets += 1;
      continue;
    }
    const costPiasters = Math.round(fa.cost_egp * 100);
    if (costPiasters <= 0) {
      skipped.fixed_assets += 1;
      continue;
    }
    runAction(
      'accounting.fixedAsset.register',
      {
        branch_id: branchId,
        name: fa.name,
        asset_account_id: assetAcc.id,
        acquisition_date: fa.acquisition_date ?? asOfDate,
        acquisition_cost_piasters: costPiasters,
        source_type: 'opening_import',
        notes: fa.notes,
      },
      `onboarding_fa_${branchId}_${normKey(fa.name)}`,
    );
    created.fixed_assets += 1;
  }

  // 15. Supplier Opening Balances (as non-stock Supplier Bills)
  for (const so of preview.dataset.supplier_opening_balances ?? []) {
    const supRow = db
      .prepare('SELECT id FROM suppliers WHERE name = ? LIMIT 1')
      .get(so.supplier_name) as { id: string } | undefined;
    if (!supRow) {
      warnings.push(`تخطّي رصيد المورد "${so.supplier_name}" لعدم وجوده في شيت الموردين.`);
      skipped.supplier_opening_balances += 1;
      continue;
    }
    if (so.invoice_no) {
      const dupBill = db
        .prepare('SELECT id FROM supplier_bills WHERE supplier_id = ? AND supplier_invoice_no = ? AND docstatus <> 2 LIMIT 1')
        .get(supRow.id, so.invoice_no) as { id: string } | undefined;
      if (dupBill) {
        skipped.supplier_opening_balances += 1;
        continue;
      }
    }
    const targetAccCode = so.account_code ?? '6010';
    const targetAcc = db
      .prepare('SELECT id, account_type FROM accounts WHERE code = ? OR id = ? LIMIT 1')
      .get(targetAccCode, targetAccCode) as { id: string; account_type: string } | undefined;
    const fallbackExp = db
      .prepare("SELECT id FROM accounts WHERE system_role = 'operating_expense' LIMIT 1")
      .get() as { id: string };
    const lineAccId = targetAcc?.id ?? fallbackExp.id;
    const lineKind = targetAcc?.account_type === 'asset' ? 'fixed_asset' : 'service_expense';
    const amtPiasters = Math.round(so.amount_egp * 100);
    if (amtPiasters <= 0) {
      skipped.supplier_opening_balances += 1;
      continue;
    }
    runAction('accounting.supplierBill.create', {
      branch_id: branchId,
      supplier_id: supRow.id,
      supplier_invoice_no: so.invoice_no,
      bill_date: so.bill_date ?? asOfDate,
      notes: so.description ?? 'رصيد افتتاحي للمورد',
      lines: [
        {
          line_kind: lineKind,
          target_account_id: lineAccId,
          description: so.description ?? `استحقاق مورد (${so.supplier_name})`,
          quantity: 1,
          unit_price_piasters: amtPiasters,
          line_vat_piasters: 0,
        },
      ],
    });
    created.supplier_opening_balances += 1;
  }

  // Verify post-import financial & inventory parity (0 piaster variance!)
  const tbRow = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters), 0) AS dr,
              COALESCE(SUM(jl.credit_piasters), 0) AS cr
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       WHERE je.branch_id = ?`,
    )
    .get(branchId) as { dr: number; cr: number } | undefined;
  const trialBalanceVariance = Number(tbRow?.dr ?? 0) - Number(tbRow?.cr ?? 0);

  const stockSumRow = db
    .prepare(
      `SELECT COALESCE(SUM(sm.cost_piasters_total), 0) AS stock_val
       FROM stock_movements sm
       JOIN warehouses w ON w.id = sm.warehouse_id
       WHERE w.branch_id = ?`,
    )
    .get(branchId) as { stock_val: number } | undefined;
  const glInvRow = db
    .prepare(
      `SELECT COALESCE(SUM(jl.debit_piasters - jl.credit_piasters), 0) AS gl_val
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.journal_entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.branch_id = ? AND a.system_role = 'inventory_asset'`,
    )
    .get(branchId) as { gl_val: number } | undefined;
  const stockVsGlVariance = Number(stockSumRow?.stock_val ?? 0) - Number(glInvRow?.gl_val ?? 0);

  return {
    branch_id: branchId,
    warehouse_id: warehouseId,
    created,
    skipped,
    warnings,
    trial_balance_variance_piasters: trialBalanceVariance,
    stock_vs_gl_variance_piasters: stockVsGlVariance,
  };
}
