import { Fragment, type ReactNode } from 'react';

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'paragraph'; lines: string[] };

function isTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') && !trimmed.includes('-')) return false;
  const normalized = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = normalized.split('|').map((c) => c.trim());
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([A-Za-z0-9_+-]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) {
        i += 1; // skip closing ```
      }
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Heading (# / ## / ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch && headingMatch[1] && headingMatch[2]) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: headingMatch[2].trim() });
      i += 1;
      continue;
    }

    // Pipe table (header row + separator row)
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rowLine = (lines[i] ?? '').trim();
        if (!rowLine || !rowLine.includes('|')) {
          break;
        }
        rows.push(splitTableRow(rowLine));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered or ordered list
    const bulletMatch = /^[-*•]\s+(.+)$/.exec(trimmed);
    const orderedMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (bulletMatch || orderedMatch) {
      const ordered = Boolean(orderedMatch);
      const items: string[] = [];
      while (i < lines.length) {
        const cur = (lines[i] ?? '').trim();
        const m = ordered ? /^\d+[.)]\s+(.+)$/.exec(cur) : /^[-*•]\s+(.+)$/.exec(cur);
        if (!m || !m[1]) {
          break;
        }
        items.push(m[1]);
        i += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    // Plain paragraph (collect consecutive non-block lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      const curTrim = cur.trim();
      if (
        !curTrim ||
        curTrim.startsWith('```') ||
        /^#{1,3}\s+/.test(curTrim) ||
        /^[-*•]\s+/.test(curTrim) ||
        /^\d+[.)]\s+/.test(curTrim) ||
        (curTrim.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? ''))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', lines: paraLines });
    }
  }

  return blocks;
}

function renderInlineMarkdown(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = tokenRegex.exec(text);
  let keyIdx = 0;

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c_${keyIdx++}`}
          dir="ltr"
          className="rounded bg-[var(--surface-base)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--ink-primary)]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`b_${keyIdx++}`} className="font-bold text-[var(--ink-primary)]">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`i_${keyIdx++}`} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    lastIndex = match.index + token.length;
    match = tokenRegex.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Pure-React safe Markdown renderer (zero innerHTML / dangerouslySetInnerHTML)
 * supporting headings, bold/italic, inline code, fenced code blocks, lists, and tables.
 */
export function PilotMarkdown(props: { content: string }): JSX.Element {
  const blocks = parseMarkdownBlocks(props.content);

  return (
    <div className="space-y-2 break-words text-xs leading-relaxed">
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          const sizeClass =
            block.level === 1
              ? 'text-sm font-bold'
              : block.level === 2
                ? 'text-[13px] font-bold'
                : 'text-xs font-bold';
          return (
            <div key={`h_${idx}`} className={`${sizeClass} text-[var(--ink-primary)]`}>
              {renderInlineMarkdown(block.text)}
            </div>
          );
        }

        if (block.type === 'code') {
          return (
            <div
              key={`pre_${idx}`}
              dir="ltr"
              className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)]"
            >
              {block.lang ? (
                <div className="border-b border-[var(--outline-subtle)] px-2.5 py-1 font-mono text-[10px] font-semibold uppercase text-[var(--ink-muted)]">
                  {block.lang}
                </div>
              ) : null}
              <pre className="p-2.5 font-mono text-[11px] leading-5 text-[var(--ink-primary)]">
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'table') {
          return (
            <div
              key={`tbl_${idx}`}
              className="overflow-x-auto rounded-[var(--radius-control)] border border-[var(--outline-subtle)] bg-[var(--surface-base)]"
            >
              <table className="w-full border-collapse text-start text-[11px]">
                <thead>
                  <tr className="border-b border-[var(--outline-subtle)] bg-[var(--surface-subtle)]">
                    {block.headers.map((header, hIdx) => (
                      <th
                        key={`th_${hIdx}`}
                        className="px-2.5 py-1.5 text-start font-bold text-[var(--ink-primary)]"
                      >
                        {renderInlineMarkdown(header)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rIdx) => (
                    <tr
                      key={`tr_${rIdx}`}
                      className="border-b border-[var(--outline-subtle)] last:border-b-0"
                    >
                      {block.headers.map((_h, cIdx) => (
                        <td
                          key={`td_${cIdx}`}
                          className="px-2.5 py-1.5 text-[var(--ink-secondary)] tabular-nums"
                        >
                          {renderInlineMarkdown(row[cIdx] ?? '')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'list') {
          const ListTag = block.ordered ? 'ol' : 'ul';
          return (
            <ListTag
              key={`lst_${idx}`}
              className={`space-y-1 ps-4 ${block.ordered ? 'list-decimal' : 'list-disc'}`}
            >
              {block.items.map((item, itemIdx) => (
                <li key={`li_${itemIdx}`} className="text-[var(--ink-primary)]">
                  {renderInlineMarkdown(item)}
                </li>
              ))}
            </ListTag>
          );
        }

        return (
          <p key={`p_${idx}`} className="whitespace-pre-wrap">
            {block.lines.map((line, lIdx) => (
              <Fragment key={`l_${lIdx}`}>
                {lIdx > 0 ? '\n' : null}
                {renderInlineMarkdown(line)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
