import React from 'react';

interface MarkdownMessageProps {
  content: string;
  className?: string;
}

/**
 * Renders inline Markdown tokens safely into React nodes:
 * - Inline code: `code`
 * - Bold + italic: ***text***
 * - Bold: **text** (including nested `code` or *italic*)
 * - Italic: *text* or _text_
 * - Links: [label](https://...)
 */
function renderInline(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let remaining = text;
  let idx = 0;

  // Ordered token patterns: inline code, link, bold-italic, bold, italic
  const tokenRe =
    /(`[^`]+`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(\*\*\*([^*]+)\*\*\*)|(\*\*([\s\S]+?)\*\*)|(\*([^*\n]+)\*)/;

  while (remaining.length > 0) {
    const match = tokenRe.exec(remaining);
    if (!match) {
      nodes.push(remaining);
      break;
    }

    if (match.index > 0) {
      nodes.push(remaining.slice(0, match.index));
    }

    const key = `${keyPrefix}-${idx++}`;
    if (match[1]) {
      const codeText = match[1].slice(1, -1);
      nodes.push(
        <code
          key={key}
          className="px-1.5 py-0.5 rounded-md bg-slate-200/80 dark:bg-slate-700/80 text-indigo-700 dark:text-indigo-300 font-mono text-[0.85em] break-all"
        >
          {codeText}
        </code>
      );
    } else if (match[2]) {
      const label = match[3];
      const href = match[4];
      nodes.push(
        <a
          key={key}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-indigo-600 dark:text-indigo-400 underline underline-offset-2 hover:text-indigo-800 dark:hover:text-indigo-300"
        >
          {renderInline(label, `${key}-a`)}
        </a>
      );
    } else if (match[5]) {
      nodes.push(
        <strong key={key} className="font-semibold italic">
          {renderInline(match[6], `${key}-bi`)}
        </strong>
      );
    } else if (match[7]) {
      nodes.push(
        <strong key={key} className="font-semibold text-slate-900 dark:text-white">
          {renderInline(match[8], `${key}-b`)}
        </strong>
      );
    } else if (match[9]) {
      nodes.push(
        <em key={key} className="italic">
          {renderInline(match[10], `${key}-i`)}
        </em>
      );
    }

    remaining = remaining.slice(match.index + match[0].length);
  }

  return nodes;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function renderBlocks(markdown: string, keyPrefix: string): React.ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockIdx = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    const key = `${keyPrefix}-blk-${blockIdx++}`;

    // 1. Fenced code block ```lang ... ```
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // consume closing ```
      blocks.push(
        <div
          key={key}
          dir="ltr"
          className="my-2 rounded-xl overflow-hidden border border-slate-200 dark:border-slate-700 bg-slate-900 text-slate-100"
        >
          {lang && (
            <div className="px-3 py-1 text-[10px] font-mono uppercase tracking-wider bg-slate-800 text-slate-400 border-b border-slate-700">
              {lang}
            </div>
          )}
          <pre className="p-3 text-xs font-mono overflow-x-auto leading-relaxed">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // 2. Horizontal rule (---, ***, ___)
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(
        <hr key={key} className="my-3 border-slate-200 dark:border-slate-700/80" />
      );
      i++;
      continue;
    }

    // 3. Headings (# to ####)
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2];
      const headingClasses: Record<number, string> = {
        1: 'text-base font-bold text-slate-900 dark:text-white mt-3 mb-1.5',
        2: 'text-[15px] font-bold text-slate-900 dark:text-white mt-3 mb-1.5',
        3: 'text-sm font-bold text-slate-900 dark:text-white mt-2.5 mb-1',
        4: 'text-[13px] font-bold text-slate-800 dark:text-slate-100 mt-2 mb-1',
      };
      blocks.push(
        <div key={key} dir="auto" className={headingClasses[level]}>
          {renderInline(text, key)}
        </div>
      );
      i++;
      continue;
    }

    // 4. Blockquote (> ...) — supports nested headings, bold, multiple paragraphs
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={key}
          dir="auto"
          className="my-2.5 pl-3.5 pr-3 py-2 border-l-[3px] border-indigo-400 dark:border-indigo-500 bg-white/75 dark:bg-slate-900/60 rounded-r-xl text-slate-700 dark:text-slate-200 space-y-1.5"
        >
          {renderBlocks(quoteLines.join('\n'), `${key}-q`)}
        </blockquote>
      );
      continue;
    }

    // 5. Markdown Table
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headerCells = parseTableRow(lines[i]);
      i += 2; // skip header & separator
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        bodyRows.push(parseTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div
          key={key}
          className="my-2.5 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-700"
        >
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700">
                {headerCells.map((cell, ci) => (
                  <th
                    key={`${key}-th-${ci}`}
                    className="px-3 py-1.5 text-left font-bold text-slate-700 dark:text-slate-200"
                  >
                    {renderInline(cell, `${key}-th-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {bodyRows.map((row, ri) => (
                <tr
                  key={`${key}-tr-${ri}`}
                  className="border-b last:border-b-0 border-slate-200/70 dark:border-slate-700/60"
                >
                  {row.map((cell, ci) => (
                    <td
                      key={`${key}-td-${ri}-${ci}`}
                      className="px-3 py-1.5 text-slate-700 dark:text-slate-300"
                    >
                      {renderInline(cell, `${key}-td-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // 6. Unordered list (- item or * item)
    if (/^[-*•]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul
          key={key}
          dir="auto"
          className="my-1.5 list-disc list-outside pl-5 space-y-1 text-slate-800 dark:text-slate-100"
        >
          {items.map((item, idx) => (
            <li key={`${key}-ul-${idx}`} dir="auto" className="leading-relaxed">
              {renderInline(item, `${key}-ul-${idx}`)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // 7. Ordered list (1. item)
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol
          key={key}
          dir="auto"
          className="my-1.5 list-decimal list-outside pl-5 space-y-1 text-slate-800 dark:text-slate-100"
        >
          {items.map((item, idx) => (
            <li key={`${key}-ol-${idx}`} dir="auto" className="leading-relaxed">
              {renderInline(item, `${key}-ol-${idx}`)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // 8. Standard paragraph (group consecutive plain lines until blank line or block syntax)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        cur.startsWith('>') ||
        /^(#{1,4})\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(lines[i].trimEnd());
      i++;
    }

    blocks.push(
      <p key={key} dir="auto" className="leading-relaxed">
        {paraLines.map((pLine, pIdx) => (
          <React.Fragment key={`${key}-pl-${pIdx}`}>
            {pIdx > 0 && <br />}
            {renderInline(pLine, `${key}-pl-${pIdx}`)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return blocks;
}

export const MarkdownMessage: React.FC<MarkdownMessageProps> = ({ content, className = '' }) => {
  return <div className={`space-y-2 text-sm ${className}`}>{renderBlocks(content, 'md')}</div>;
};
