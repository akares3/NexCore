export type EscPosPaperWidth = '80mm' | '58mm';

export type PrintTransportMode = 'tcp_9100' | 'windows_spooler' | 'browser_preview';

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
const ESC_CASH_DRAWER_KICK = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]); // ESC p 0 25 250
const GS_CUT_FULL = Buffer.from([0x0a, 0x0a, 0x1d, 0x56, 0x00]); // LF LF GS V 0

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
        const left = `${qty}x ${name}`;
        if (job.document_type === 'prep_ticket' || lineTotal === null) {
          lines.push(...wrapLine(left, cols));
        } else {
          lines.push(...formatTwoColumns(left, formatPiasters(lineTotal), cols));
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
  const bodyBuf = Buffer.from(`${lines.join('\n')}\n`, 'utf8');
  const chunks: Buffer[] = [ESC_INIT, bodyBuf];
  if (options?.openCashDrawer) {
    chunks.push(ESC_CASH_DRAWER_KICK);
  }
  chunks.push(GS_CUT_FULL);

  return Buffer.concat(chunks);
}
