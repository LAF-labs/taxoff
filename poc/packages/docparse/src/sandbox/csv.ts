import { SandboxError, SHEET_LIMITS } from './limits.ts';
import { emptyFlags, looksLikeFormula, trimRow, type Cell, type SheetOutput } from './sheet.ts';

/** prefer: 문서가 밝힌 인코딩(HTML meta charset). 그 인코딩으로 엄격하게 먼저 풀어 보고, 안 되면 UTF-8 → EUC-KR 순 */
export function decodeText(bytes: Uint8Array, prefer?: 'utf-8' | 'euc-kr'): { text: string; encoding: 'utf-8' | 'euc-kr' } {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'utf-8' };
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) throw new SandboxError('text_decode_failed');
  const order: Array<'utf-8' | 'euc-kr'> = prefer === 'euc-kr' ? ['euc-kr', 'utf-8'] : ['utf-8', 'euc-kr'];
  for (const encoding of order) {
    try {
      return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding };
    } catch {
      // 다음 인코딩
    }
  }
  throw new SandboxError('text_decode_failed');
}

function delimiter(text: string): ',' | '\t' {
  const first = text.slice(0, text.indexOf('\n') < 0 ? text.length : text.indexOf('\n'));
  return (first.match(/\t/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? '\t' : ',';
}

const QUOTE_ALONE = /" *(?=[\t\r\n]|$)/y;
const tabsIn = (s: string) => s.split('\t').length - 1;

function quotedCell(text: string, at: number): string | null {
  let end = text.indexOf('"', at + 1);
  while (end >= 0 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
  return end >= 0 && (end + 1 === text.length || '\t\r\n'.includes(text[end + 1]!)) ? text.slice(at + 1, end) : null;
}

export function parseCsvText(text: string, d: ',' | '\t' = delimiter(text)): { rows: Cell[][]; truncated: boolean; formulaLike: number } {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let truncated = false;
  let cells = 0;
  let formulaLike = 0;
  let width = 0;
  const widest = d === '\t' ? text.split('\n').reduce((n, l) => Math.max(n, tabsIn(l) + 1), 0) : 0;
  const isDitto = (at: number) => {
    QUOTE_ALONE.lastIndex = at;
    if (d === ',' || !QUOTE_ALONE.test(text)) return false;
    const cell = quotedCell(text, at);
    if (cell === null) return true;
    const rest = tabsIn(text.slice(at + cell.length + 2).split('\n', 1)[0]!.replace(/"[^\s"](?:[^"]|"")*"/g, ''));
    const lines = cell.split('\n');
    if (cell.includes('\t')) return row.length + 1 + tabsIn(lines[0]!) + (lines.length > 1 ? 0 : rest) <= width;
    return cell.trim() === '' && width > 1 && row.length + 1 + rest > Math.max(width, widest);
  };
  const pushField = () => {
    if (row.length < SHEET_LIMITS.maxCols) {
      let v = wasQuoted ? field : field.trim();
      if (v.length > SHEET_LIMITS.maxCellChars) {
        v = v.slice(0, SHEET_LIMITS.maxCellChars);
        truncated = true;
      }
      if (looksLikeFormula(v)) formulaLike++;
      row.push(v === '' ? null : v);
      if (++cells > SHEET_LIMITS.maxCells) throw new SandboxError('sheet_too_large');
    } else truncated = true;
    field = '';
    wasQuoted = false;
  };
  const pushRow = () => {
    pushField();
    width = Math.max(width, row.length);
    if (rows.length < SHEET_LIMITS.maxRows) rows.push(trimRow(row));
    else truncated = true;
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
      if (field.length > SHEET_LIMITS.maxCellChars * 4) throw new SandboxError('sheet_too_large');
    } else if (ch === '"' && field.trim() === '' && !isDitto(i)) {
      quoted = true;
      wasQuoted = true;
      field = '';
    } else if (ch === d) pushField();
    else if (ch === '\n') pushRow();
    else if (ch !== '\r') {
      if (field.length <= SHEET_LIMITS.maxCellChars) field += ch;
    }
  }
  if (field !== '' || row.length) pushRow();
  return { rows, truncated, formulaLike };
}

export function readCsv(bytes: Uint8Array): SheetOutput {
  const { text, encoding } = decodeText(bytes);
  const { rows, truncated, formulaLike } = parseCsvText(text);
  const flags = emptyFlags();
  flags.truncated = truncated;
  flags.formulaLikeText = formulaLike;
  return { format: 'csv', encoding, sheets: [{ name: 'csv', hidden: false, rows, hiddenRows: 0 }], flags };
}
