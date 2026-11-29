import fs from 'node:fs';
import zlib from 'node:zlib';

export type DailyExportCellValue = string | number;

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

function escapeCsvCell(value: DailyExportCellValue): string {
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replaceAll('"', '""')}"`;
  }
  return str;
}

/**
 * Formats table rows as an offline UTF-8 RFC 4180 CSV string.
 */
export function buildCsvContent(
  headers: readonly string[],
  rows: readonly (readonly DailyExportCellValue[])[],
): string {
  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => escapeCsvCell(cell)).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Formats table rows as an Excel-friendly UTF-8 BOM CSV buffer.
 */
export function buildUtf8CsvBuffer(
  headers: readonly string[],
  rows: readonly (readonly DailyExportCellValue[])[],
): Buffer {
  return Buffer.from(`\uFEFF${buildCsvContent(headers, rows)}`, 'utf8');
}

function escapeXmlText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function decodeXmlText(text: string): string {
  return text
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&amp;', '&');
}

function columnIndexToLetters(colZeroBased: number): string {
  let n = colZeroBased + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml(
  headers: readonly string[],
  rows: readonly (readonly DailyExportCellValue[])[],
): string {
  const allRows: readonly (readonly DailyExportCellValue[])[] = [headers, ...rows];
  const xmlRows = allRows.map((row, rowIdx) => {
    const rowNumber = rowIdx + 1;
    const cellsXml = row
      .map((val, colIdx) => {
        const ref = `${columnIndexToLetters(colIdx)}${rowNumber}`;
        if (typeof val === 'number' && Number.isFinite(val)) {
          return `<c r="${ref}"><v>${val}</v></c>`;
        }
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(String(val))}</t></is></c>`;
      })
      .join('');
    return `<row r="${rowNumber}">${cellsXml}</row>`;
  });

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<sheetData>',
    ...xmlRows,
    '</sheetData>',
    '</worksheet>',
  ].join('');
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
    localHeader.writeUInt16LE(20, 4); // version needed 2.0
    localHeader.writeUInt16LE(0, 6); // general purpose bit flag
    localHeader.writeUInt16LE(8, 8); // compression method: Deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(entry.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(entry.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Generates a valid offline OpenXML (.xlsx) workbook buffer using node:zlib Deflate + CRC32.
 */
export function buildXlsxBuffer(
  sheetName: string,
  headers: readonly string[],
  rows: readonly (readonly DailyExportCellValue[])[],
): Buffer {
  const safeSheetName = escapeXmlText(sheetName.slice(0, 31));

  const contentTypesXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>',
    '</Types>',
  ].join('');

  const rootRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
    '</Relationships>',
  ].join('');

  const workbookXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets><sheet name="${safeSheetName}" sheetId="1" r:id="rId1"/></sheets>`,
    '</workbook>',
  ].join('');

  const workbookRelsXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
    '</Relationships>',
  ].join('');

  const worksheetXml = buildWorksheetXml(headers, rows);

  return createZipBuffer([
    { name: '[Content_Types].xml', content: Buffer.from(contentTypesXml, 'utf8') },
    { name: '_rels/.rels', content: Buffer.from(rootRelsXml, 'utf8') },
    { name: 'xl/workbook.xml', content: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from(workbookRelsXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', content: Buffer.from(worksheetXml, 'utf8') },
  ]);
}

/**
 * Offline XLSX archive reader: validates PKZIP local headers, CRC32 checksums,
 * and parses sheet1.xml cells back into string rows for verification.
 */
export function readExportedXlsxRows(filePathOrBuffer: string | Buffer): {
  entries: string[];
  rows: string[][];
} {
  const buf =
    typeof filePathOrBuffer === 'string' ? fs.readFileSync(filePathOrBuffer) : filePathOrBuffer;
  const entries: string[] = [];
  let worksheetXml = '';

  let pos = 0;
  while (pos + 4 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const compressionMethod = buf.readUInt16LE(pos + 8);
    const expectedCrc = buf.readUInt32LE(pos + 14);
    const compressedSize = buf.readUInt32LE(pos + 18);
    const uncompressedSize = buf.readUInt32LE(pos + 22);
    const fileNameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);

    const nameStart = pos + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    const dataEnd = dataStart + compressedSize;

    const name = buf.subarray(nameStart, nameStart + fileNameLen).toString('utf8');
    entries.push(name);

    const payload = buf.subarray(dataStart, dataEnd);
    const raw =
      compressionMethod === 0
        ? Buffer.from(payload)
        : compressionMethod === 8
          ? zlib.inflateRawSync(payload)
          : (() => {
              throw new Error(`Unsupported ZIP compression method ${compressionMethod}`);
            })();

    if (raw.length !== uncompressedSize) {
      throw new Error(`ZIP size mismatch on ${name}: ${raw.length} !== ${uncompressedSize}`);
    }
    const actualCrc = computeCrc32(raw);
    if (actualCrc !== expectedCrc) {
      throw new Error(`ZIP CRC32 mismatch on ${name}: ${actualCrc} !== ${expectedCrc}`);
    }

    if (name === 'xl/worksheets/sheet1.xml') {
      worksheetXml = raw.toString('utf8');
    }

    pos = dataEnd;
  }

  if (!worksheetXml) {
    throw new Error('XLSX archive missing xl/worksheets/sheet1.xml');
  }

  const rows: string[][] = [];
  const rowRegex = /<row\b[^>]*>(.*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null = rowRegex.exec(worksheetXml);
  while (rowMatch !== null) {
    const rowBody = rowMatch[1] ?? '';
    const cells: string[] = [];
    const cellRegex =
      /<c\b[^>]*>(?:<is><t[^>]*>(.*?)<\/t><\/is>|<v>(.*?)<\/v>)?<\/c>/g;
    let cellMatch: RegExpExecArray | null = cellRegex.exec(rowBody);
    while (cellMatch !== null) {
      const strVal = cellMatch[1];
      const numVal = cellMatch[2];
      cells.push(decodeXmlText(strVal ?? numVal ?? ''));
      cellMatch = cellRegex.exec(rowBody);
    }
    rows.push(cells);
    rowMatch = rowRegex.exec(worksheetXml);
  }

  return { entries, rows };
}
