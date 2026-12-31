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

/** 첫 줄이 제목이면 탭이 없으니 글 전체도 센다. 따옴표 안, 금액의 천 단위 쉼표, 쉼표 파일의 값 앞뒤에 붙은 탭은 빼고 센다. */
function delimiter(text: string): ',' | '\t' {
  const tabs = (t: string) => t.split('\t').length > t.split(',').length;
  const bare = text.replace(/"[^"\n]*"|\d,(?=\d{3}(?!\d))|(?<=,)\t|\t(?=,)/g, '');
  return tabs(text.split('\n', 1)[0]!) || (/[^\t\n]\t+[^\t\r\n]/.test(bare) && tabs(bare)) ? '\t' : ',';
}

const QUOTE_ALONE = /" *(?=[\t\r\n]|$)/y;

function quotedCell(text: string, at: number): string | null {
  let end = text.indexOf('"', at + 1);
  while (end >= 0 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
  return end >= 0 && (end + 1 === text.length || '\t\r\n'.includes(text[end + 1]!)) ? text.slice(at + 1, end) : null;
}

export function parseCsvText(text: string, d: ',' | '\t' = delimiter(text)): { rows: Cell[][]; widths?: number[]; truncated: boolean; formulaLike: number } {
  const rows: Cell[][] = [];
  const widths: number[] = [];
  let row: Cell[] = [];
  let field = '';
  let quoted = false;
  let wasQuoted = false;
  let truncated = false;
  let cells = 0;
  let formulaLike = 0;
  let width = 0;
  /** 붙여 넣은 표에서 칸을 여는 따옴표가 아니라 적힌 글자다: 윗줄과 같다는 표시, "대" 접시 */
  const isMark = (at: number) => {
    if (d === ',') return false;
    const cell = quotedCell(text, at);
    if (cell === null) return true;
    QUOTE_ALONE.lastIndex = at;
    if (!QUOTE_ALONE.test(text)) {
      if (!cell.includes('\t') || !cell.includes('\n') || !width) return false;
      const inside = cell.split('\n').map((line) => line.split('\t').length);
      const after = text.slice(at + cell.length + 2).split('\n', 1)[0]!.split('\t').length - 1;
      return row.length + 1 + after !== width || inside.every((n, i) => n + (i === 0 ? row.length : 0) + (i === inside.length - 1 ? after : 0) === width);
    }
    if (cell.includes('\t')) return cell !== cell.trimEnd() || cell.trim().includes('\t');
    if (cell.trim() !== '' || width < 2) return false;
    return row.length + text.slice(at + cell.length + 2).split('\n', 1)[0]!.split('\t').length > width;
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
    if (rows.length < SHEET_LIMITS.maxRows) {
      rows.push(trimRow(row));
      widths.push(row.length);
    } else truncated = true;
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
    } else if (ch === '"' && field.trim() === '' && !isMark(i)) {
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
  return { rows, ...(d === ',' ? { widths } : {}), truncated, formulaLike };
}

export function readCsv(bytes: Uint8Array): SheetOutput {
  const { text, encoding } = decodeText(bytes);
  const { rows, widths, truncated, formulaLike } = parseCsvText(text.includes('\n') ? text : text.replace(/\r/g, '\n'));
  const flags = emptyFlags();
  flags.truncated = truncated;
  flags.formulaLikeText = formulaLike;
  return { format: 'csv', encoding, sheets: [{ name: 'csv', hidden: false, rows, hiddenRows: 0, ...(widths ? { widths } : {}) }], flags };
}
