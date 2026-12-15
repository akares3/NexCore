export type EscPosPaperWidth = '80mm' | '58mm';

export type EscPosArabicCodepage = 'utf8' | 'cp1256' | 'cp864';

export type PrintTransportMode = 'tcp_9100' | 'windows_spooler' | 'browser_preview';

export interface PrinterEndpointProfile {
  enabled?: boolean;
  transport_mode: PrintTransportMode;
  paper_width: EscPosPaperWidth;
  tcp_host: string;
  tcp_port: number;
  windows_printer_name: string;
  arabic_codepage?: EscPosArabicCodepage;
}

export interface PrintHardwareConfig {
  branch_id: string;
  transport_mode: PrintTransportMode;
  paper_width: EscPosPaperWidth;
  tcp_host: string;
  tcp_port: number;
  windows_printer_name: string;
  open_cash_drawer: boolean;
  auto_print_receipt: boolean;
  auto_print_prep_ticket: boolean;
  arabic_codepage?: EscPosArabicCodepage;
  profiles?: {
    receipt?: PrinterEndpointProfile;
    kitchen?: PrinterEndpointProfile;
    bar?: PrinterEndpointProfile;
  };
  updated_at: string;
}

export interface EscPosPrintableJob {
  id: string;
  round_number: number;
  printer_name: string;
  document_type: 'receipt' | 'prep_ticket' | 'reprint' | 'z_report';
  payload_json: string;
  order_id?: string | null;
  ticket_id?: string | null;
  created_at?: string;
}

export interface EscPosFormatOptions {
  paperWidth?: EscPosPaperWidth;
  openCashDrawer?: boolean;
  codepage?: EscPosArabicCodepage;
}

export interface TestPrintPayload {
  kind: 'test_print';
  branch_id: string;
  paper_width: EscPosPaperWidth;
  columns: 32 | 48;
  title: string;
  title_ar: string;
  printed_at: string;
  lines: string[];
  footer: string;
}

const ESC_INIT = Buffer.from([0x1b, 0x40]); // ESC @
const ESC_SELECT_CP1256 = Buffer.from([0x1b, 0x74, 0x16]); // ESC t 22 (Windows-1256 Arabic)
const ESC_SELECT_CP864 = Buffer.from([0x1b, 0x74, 0x1e]); // ESC t 30 (IBM CP864 Arabic)
const ESC_CASH_DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]); // ESC p 0 25 250
const GS_CUT_FULL = Buffer.from([0x0a, 0x0a, 0x1d, 0x56, 0x00]); // LF LF GS V 0

const CP1256_ARABIC_MAP: Record<number, number> = {
  0x060c: 0xa1, // Arabic comma
  0x061b: 0xba, // Arabic semicolon
  0x061f: 0xbf, // Arabic question mark
  0x0621: 0xc1, // Hamza
  0x0622: 0xc2, // Alef Madda
  0x0623: 0xc3, // Alef Hamza above
  0x0624: 0xc4, // Waw Hamza
  0x0625: 0xc5, // Alef Hamza below
  0x0626: 0xc6, // Yeh Hamza
  0x0627: 0xc7, // Alef
  0x0628: 0xc8, // Beh
  0x0629: 0xc9, // Teh Marbuta
  0x062a: 0xca, // Teh
  0x062b: 0xcb, // Theh
  0x062c: 0xcc, // Jeem
  0x062d: 0xcd, // Hah
  0x062e: 0xce, // Khah
  0x062f: 0xcf, // Dal
  0x0630: 0xd0, // Thal
  0x0631: 0xd1, // Reh
  0x0632: 0xd2, // Zain
  0x0633: 0xd3, // Seen
  0x0634: 0xd4, // Sheen
  0x0635: 0xd5, // Sad
  0x0636: 0xd6, // Dad
  0x0637: 0xd8, // Tah
  0x0638: 0xd9, // Zah
  0x0639: 0xda, // Ain
  0x063a: 0xdb, // Ghain
  0x0640: 0xdc, // Tatweel
  0x0641: 0xdd, // Feh
  0x0642: 0xde, // Qaf
  0x0643: 0xdf, // Kaf
  0x0644: 0xe1, // Lam
  0x0645: 0xe3, // Meem
  0x0646: 0xe4, // Noon
  0x0647: 0xe5, // Heh
  0x0648: 0xe6, // Waw
  0x0649: 0xec, // Alef Maksura
  0x064a: 0xed, // Yeh
  0x064b: 0xf0,
  0x064c: 0xf1,
  0x064d: 0xf2,
  0x064e: 0xf3,
  0x064f: 0xf5,
  0x0650: 0xf6,
  0x0651: 0xf8,
  0x0652: 0xfa,
};

const CP864_ARABIC_MAP: Record<number, number> = {
  0x060c: 0xac,
  0x061b: 0xbb,
  0x061f: 0xbf,
  0x0621: 0xc1,
  0x0622: 0xc2,
  0x0623: 0xc3,
  0x0624: 0xc4,
  0x0625: 0xc5,
  0x0626: 0xc6,
  0x0627: 0xc7,
  0x0628: 0xc8,
  0x0629: 0xc9,
  0x062a: 0xca,
  0x062b: 0xcb,
  0x062c: 0xcc,
  0x062d: 0xcd,
  0x062e: 0xce,
  0x062f: 0xcf,
  0x0630: 0xd0,
  0x0631: 0xd1,
  0x0632: 0xd2,
  0x0633: 0xd3,
  0x0634: 0xd4,
  0x0635: 0xd5,
  0x0636: 0xd6,
  0x0637: 0xd7,
  0x0638: 0xd8,
  0x0639: 0xd9,
  0x063a: 0xda,
  0x0640: 0xe0,
  0x0641: 0xe1,
  0x0642: 0xe2,
  0x0643: 0xe3,
  0x0644: 0xe4,
  0x0645: 0xe5,
  0x0646: 0xe6,
  0x0647: 0xe7,
  0x0648: 0xe8,
  0x0649: 0xe9,
  0x064a: 0xea,
  0x0660: 0xb0,
  0x0661: 0xb1,
  0x0662: 0xb2,
  0x0663: 0xb3,
  0x0664: 0xb4,
  0x0665: 0xb5,
  0x0666: 0xb6,
  0x0667: 0xb7,
  0x0668: 0xb8,
  0x0669: 0xb9,
};

export function encodeTextForEscPos(text: string, codepage: EscPosArabicCodepage = 'utf8'): Buffer {
  if (codepage === 'utf8') {
    return Buffer.from(text, 'utf8');
  }
  const map = codepage === 'cp864' ? CP864_ARABIC_MAP : CP1256_ARABIC_MAP;
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
      continue;
    }
    if (code >= 0x0660 && code <= 0x0669 && codepage === 'cp1256') {
      bytes.push(0x30 + (code - 0x0660));
      continue;
    }
    const mapped = map[code];
    if (mapped !== undefined) {
      bytes.push(mapped);
    } else if (code === 0x2014 || code === 0x2013) {
      bytes.push(0x2d);
    } else {
      bytes.push(0x3f); // '?'
    }
  }
  return Buffer.from(bytes);
}

export function getColumnsForPaperWidth(paperWidth: EscPosPaperWidth): 32 | 48 {
  return paperWidth === '58mm' ? 32 : 48;
}

function wrapLine(text: string, cols: number): string[] {
  const normalized = text.replace(/\r?\n/g, ' ').trim();
  if (!normalized) {
    return [];
  }
  if (normalized.length <= cols) {
    return [normalized];
  }
  const out: string[] = [];
  let remaining = normalized;
  while (remaining.length > cols) {
    let breakAt = remaining.lastIndexOf(' ', cols);
    if (breakAt <= 0) {
      breakAt = cols;
    }
    out.push(remaining.slice(0, breakAt).trimEnd());
    remaining = remaining.slice(breakAt).trimStart();
  }
  if (remaining.length > 0) {
    out.push(remaining);
  }
  return out;
}

function formatTwoColumns(left: string, right: string, cols: number): string[] {
  const cleanLeft = left.trim();
  const cleanRight = right.trim();
  if (!cleanRight) {
    return wrapLine(cleanLeft, cols);
  }
  const minGap = 1;
  if (cleanLeft.length + minGap + cleanRight.length <= cols) {
    const spaces = cols - cleanLeft.length - cleanRight.length;
    return [`${cleanLeft}${' '.repeat(spaces)}${cleanRight}`];
  }
  const maxLeft = Math.max(8, cols - cleanRight.length - minGap);
  const leftLines = wrapLine(cleanLeft, maxLeft);
  if (leftLines.length === 0) {
    return [cleanRight];
  }
  const lastIdx = leftLines.length - 1;
  const lastLine = leftLines[lastIdx] ?? '';
  const spaces = Math.max(1, cols - lastLine.length - cleanRight.length);
  leftLines[lastIdx] = `${lastLine}${' '.repeat(spaces)}${cleanRight}`;
  return leftLines;
}

function formatPiasters(piasters: number): string {
  return `${(piasters / 100).toFixed(2)} EGP`;
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function readStringField(obj: Record<string, unknown>, key: string): string | null {
  const val = obj[key];
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : null;
}

function readNumberField(obj: Record<string, unknown>, key: string): number | null {
  const val = obj[key];
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function formatDocumentTypeBanner(docType: EscPosPrintableJob['document_type']): string {
  switch (docType) {
    case 'receipt':
      return 'CUSTOMER RECEIPT';
    case 'prep_ticket':
      return 'KITCHEN / BAR PREP TICKET';
    case 'reprint':
      return 'REPRINT COPY';
    case 'z_report':
      return 'SHIFT Z-REPORT';
  }
}

/**
 * Builds a deterministic bilingual (AR/EN) test print payload sized for 80mm (48 cols) or 58mm (32 cols).
 */
export function buildTestPrintPayload(
  branchId: string,
  paperWidth: EscPosPaperWidth = '80mm',
): TestPrintPayload {
  const columns = getColumnsForPaperWidth(paperWidth);
  return {
    kind: 'test_print',
    branch_id: branchId,
    paper_width: paperWidth,
    columns,
    title: 'NexCore Thermal Printer Test',
    title_ar: 'اختبار الطباعة الحرارية - نكس كور',
    printed_at: new Date().toISOString(),
    lines: [
      `Branch: ${branchId}`,
      `Width: ${paperWidth} (${columns} cols)`,
      'Status: Printer connection OK',
      'الحالة: اتصال الطابعة جاهز ويعمل بنجاح',
    ],
    footer: 'Powered by NexSolutions',
  };
}

/**
 * Formats a `print_jobs` entry into standard ESC/POS command bytes:
 * - Starts with `ESC @` (`[0x1b, 0x40]`)
 * - Adapts column layout to `80mm` (48 cols) or `58mm` (32 cols)
 * - Supports `receipt | prep_ticket | reprint | z_report`
 * - Appends optional cash-drawer pulse (`ESC p 0 25 250`)
 * - Ends with `LF LF GS V 0` (`[0x0a, 0x0a, 0x1d, 0x56, 0x00]`)
 */
export function formatEscPosDocument(
  job: EscPosPrintableJob,
  options?: EscPosFormatOptions,
): Buffer {
  const paperWidth: EscPosPaperWidth = options?.paperWidth === '58mm' ? '58mm' : '80mm';
  const cols = getColumnsForPaperWidth(paperWidth);
  const divider = '-'.repeat(cols);
  const doubleDivider = '='.repeat(cols);

  const lines: string[] = [
    ...wrapLine(`NEXCORE [${job.document_type.toUpperCase()}] #${job.round_number}`, cols),
    ...wrapLine(formatDocumentTypeBanner(job.document_type), cols),
    ...wrapLine(`JOB: ${job.id}`, cols),
    ...wrapLine(`PRINTER: ${job.printer_name}`, cols),
    doubleDivider,
  ];

  let parsedPayload: Record<string, unknown> | null = null;
  try {
    parsedPayload = asRecord(JSON.parse(job.payload_json) as unknown);
  } catch {
    parsedPayload = null;
  }

  if (parsedPayload) {
    let structuredRendered = false;

    const title = readStringField(parsedPayload, 'title');
    if (title) {
      lines.push(...wrapLine(title, cols));
      structuredRendered = true;
    }
    const titleAr = readStringField(parsedPayload, 'title_ar');
    if (titleAr) {
      lines.push(...wrapLine(titleAr, cols));
      structuredRendered = true;
    }

    const orderNum = readStringField(parsedPayload, 'order_number');
    if (orderNum) {
      lines.push(...formatTwoColumns('Order:', orderNum, cols));
      structuredRendered = true;
    }
    const tableCode = readStringField(parsedPayload, 'table_code');
    if (tableCode) {
      lines.push(...formatTwoColumns('Table:', tableCode, cols));
      structuredRendered = true;
    }
    const station = readStringField(parsedPayload, 'station');
    if (station) {
      lines.push(...formatTwoColumns('Station:', station.toUpperCase(), cols));
      structuredRendered = true;
    }

    const customLines = parsedPayload['lines'];
    if (Array.isArray(customLines)) {
      lines.push(divider);
      for (const entry of customLines) {
        if (typeof entry === 'string') {
          lines.push(...wrapLine(entry, cols));
        }
      }
      structuredRendered = true;
    }

    const items = parsedPayload['items'];
    if (Array.isArray(items) && items.length > 0) {
      lines.push(divider);
      for (const itemRaw of items) {
        const item = asRecord(itemRaw);
        if (!item) continue;
        const name =
          readStringField(item, 'item_name') ?? readStringField(item, 'name') ?? 'Item';
        const qty = readNumberField(item, 'quantity') ?? 1;
        const lineTotal =
          readNumberField(item, 'line_total_piasters') ??
          readNumberField(item, 'unit_price_piasters');
        const notes = readStringField(item, 'notes');
        const modsRaw = item['modifiers'];
        const mods = Array.isArray(modsRaw)
          ? modsRaw.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
          : [];
        const left = `${qty}x ${name}`;
        if (job.document_type === 'prep_ticket' || lineTotal === null) {
          lines.push(...wrapLine(left, cols));
          if (mods.length > 0) {
            lines.push(...wrapLine(`  + ${mods.join(', ')}`, cols));
          }
          if (notes) {
            lines.push(...wrapLine(`  * ${notes}`, cols));
          }
        } else {
          lines.push(...formatTwoColumns(left, formatPiasters(lineTotal), cols));
          if (mods.length > 0) {
            lines.push(...wrapLine(`  + ${mods.join(', ')}`, cols));
          }
        }
      }
      structuredRendered = true;
    }

    const stations = parsedPayload['stations'];
    if (Array.isArray(stations) && stations.length > 0 && !Array.isArray(items)) {
      for (const stRaw of stations) {
        const stObj = asRecord(stRaw);
        if (!stObj) continue;
        const stName = readStringField(stObj, 'station') ?? 'kitchen';
        lines.push(divider);
        lines.push(...formatTwoColumns('Station:', stName.toUpperCase(), cols));
        const stItems = stObj['items'];
        if (Array.isArray(stItems)) {
          for (const itemRaw of stItems) {
            const item = asRecord(itemRaw);
            if (!item) continue;
            const name =
              readStringField(item, 'item_name') ?? readStringField(item, 'name') ?? 'Item';
            const qty = readNumberField(item, 'quantity') ?? 1;
            const notes = readStringField(item, 'notes');
            const modsRaw = item['modifiers'];
            const mods = Array.isArray(modsRaw)
              ? modsRaw.filter((m): m is string => typeof m === 'string' && m.trim().length > 0)
              : [];
            lines.push(...wrapLine(`${qty}x ${name}`, cols));
            if (mods.length > 0) {
              lines.push(...wrapLine(`  + ${mods.join(', ')}`, cols));
            }
            if (notes) {
              lines.push(...wrapLine(`  * ${notes}`, cols));
            }
          }
        }
      }
      structuredRendered = true;
    }

    if (job.document_type === 'z_report') {
      const shiftId = readStringField(parsedPayload, 'shift_id');
      if (shiftId) {
        lines.push(...formatTwoColumns('Shift:', shiftId, cols));
        structuredRendered = true;
      }
      const expectedCash = readNumberField(parsedPayload, 'expected_cash_piasters');
      if (expectedCash !== null) {
        lines.push(...formatTwoColumns('Expected Cash:', formatPiasters(expectedCash), cols));
        structuredRendered = true;
      }
      const countedCash = readNumberField(parsedPayload, 'counted_cash_piasters');
      if (countedCash !== null) {
        lines.push(...formatTwoColumns('Counted Cash:', formatPiasters(countedCash), cols));
        structuredRendered = true;
      }
    }

    const subtotal = readNumberField(parsedPayload, 'subtotal_piasters');
    const discount = readNumberField(parsedPayload, 'discount_piasters');
    const tax = readNumberField(parsedPayload, 'tax_piasters');
    const total = readNumberField(parsedPayload, 'total_piasters');
    if (subtotal !== null || discount !== null || tax !== null || total !== null) {
      lines.push(divider);
      if (subtotal !== null) {
        lines.push(...formatTwoColumns('Subtotal:', formatPiasters(subtotal), cols));
      }
      if (discount !== null && discount > 0) {
        lines.push(...formatTwoColumns('Discount:', `-${formatPiasters(discount)}`, cols));
      }
      if (tax !== null) {
        lines.push(...formatTwoColumns('Tax:', formatPiasters(tax), cols));
      }
      if (total !== null) {
        lines.push(...formatTwoColumns('TOTAL:', formatPiasters(total), cols));
      }
      structuredRendered = true;
    }

    const footer = readStringField(parsedPayload, 'footer');
    if (footer) {
      lines.push(divider);
      lines.push(...wrapLine(footer, cols));
      structuredRendered = true;
    }

    if (!structuredRendered) {
      lines.push(...wrapLine(job.payload_json, cols));
    }
  } else {
    lines.push(...wrapLine(job.payload_json, cols));
  }

  lines.push(doubleDivider);
  const codepage: EscPosArabicCodepage = options?.codepage ?? 'utf8';
  const bodyBuf = encodeTextForEscPos(`${lines.join('\n')}\n`, codepage);
  const chunks: Buffer[] = [ESC_INIT];
  if (codepage === 'cp1256') {
    chunks.push(ESC_SELECT_CP1256);
  } else if (codepage === 'cp864') {
    chunks.push(ESC_SELECT_CP864);
  }
  chunks.push(bodyBuf);
  if (options?.openCashDrawer) {
    chunks.push(ESC_CASH_DRAWER_KICK);
  }
  chunks.push(GS_CUT_FULL);

  return Buffer.concat(chunks);
}
