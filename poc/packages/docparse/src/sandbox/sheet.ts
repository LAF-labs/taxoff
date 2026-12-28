/** 칸 값. 날짜 서식 칸은 'YYYY-MM-DD'(시각이 있으면 'YYYY-MM-DD HH:MM') 문자열로 바꾼다. 수식은 계산하지 않고 파일에 저장된 값만 쓴다. */
export type Cell = string | number | boolean | null;

export interface SheetTable {
  name: string;
  hidden: boolean;
  active?: boolean;
  rows: Cell[][];
  hiddenRows: number;
  /** 쉼표로 나눈 글에만 있다. 줄마다 끝의 빈 칸까지 센 칸 수. 따옴표 없이 쓴 "1,500,000"은 세 칸으로 갈라져 있다 */
  widths?: number[];
  /** 쉼표 뒤를 띄어 쓴 글이라 천 단위 쉼표가 이미 빠졌다 */
  spaced?: boolean;
  /** 빈칸으로 띄운 글이라 칸을 짐작해 나눴다. 이런 표의 줄은 켜지 않고 묻는다 */
  guessed?: boolean;
}

export interface SheetFlags {
  formulas: number;
  externalLinks: boolean;
  macros: boolean;
  connections: boolean;
  embedded: boolean;
  hiddenSheets: number;
  truncated: boolean;
  formulaLikeText: number;
}

export interface SheetOutput {
  format: 'xlsx' | 'csv' | 'xls' | 'html';
  encoding: 'utf-8' | 'euc-kr' | null;
  sheets: SheetTable[];
  flags: SheetFlags;
}

export const emptyFlags = (): SheetFlags => ({ formulas: 0, externalLinks: false, macros: false, connections: false, embedded: false, hiddenSheets: 0, truncated: false, formulaLikeText: 0 });

/** '=HYPERLINK(…)', '+cmd', '@SUM' 같은 글자. 음수·전화번호('-'로 시작)는 세지 않는다. */
export const looksLikeFormula = (s: string) => /^[=+@]/.test(s) && !/^\+?\d[\d\s-]*$/.test(s);

/** 끝의 빈 칸을 지운다. */
export function trimRow(r: Cell[]): Cell[] {
  let e = r.length;
  while (e > 0 && (r[e - 1] === null || r[e - 1] === '')) e--;
  return e === r.length ? r : r.slice(0, e);
}
