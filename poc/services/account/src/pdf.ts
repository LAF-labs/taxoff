const WS = new Set([0x00, 0x09, 0x0a, 0x0c, 0x0d, 0x20]);
const DELIM = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
const ACTIVE = new Set(['JavaScript', 'JS', 'Launch', 'URI', 'SubmitForm', 'ImportData', 'GoToR', 'GoToE', 'EmbeddedFile', 'EmbeddedFiles', 'RichMedia', 'XFA', 'AcroForm', 'Annots', 'OpenAction', 'AA', 'ObjStm']);
const INT = /^\d{1,9}$/;

/**
 * 앱이 Chromium으로 그린 세금계산서 PDF 모양인지 본다(ADR-060). 스트림 밖에 동작·링크·첨부·양식·객체 스트림 이름이 없고,
 * 모든 스트림 길이가 직접 값이라 스트림을 정확히 건너뛸 수 있어야 한다. 이름의 #xx 표기는 풀어서 본다.
 */
export function plainPdf(b: Buffer): boolean {
  if (b.subarray(0, 5).toString('latin1') !== '%PDF-') return false;
  const n = b.length;
  const regular = (c: number | undefined) => c !== undefined && !WS.has(c) && !DELIM.has(c);
  const skipWs = (at: number) => {
    while (at < n && WS.has(b[at]!)) at++;
    return at;
  };
  const token = (at: number): [string, number] => {
    const s = skipWs(at);
    let e = s;
    while (regular(b[e])) e++;
    return [b.subarray(s, e).toString('latin1'), e];
  };
  let length: number | null = null;
  let i = 0;
  while (i < n) {
    const c = b[i]!;
    if (WS.has(c)) {
      i++;
    } else if (c === 0x25) {
      while (i < n && b[i] !== 0x0a && b[i] !== 0x0d) i++;
    } else if (c === 0x28) {
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        if (b[i] === 0x5c) i++;
        else if (b[i] === 0x28) depth++;
        else if (b[i] === 0x29) depth--;
        i++;
      }
      if (depth > 0) return false;
    } else if (c === 0x3c && b[i + 1] !== 0x3c) {
      const end = b.indexOf(0x3e, i);
      if (end < 0) return false;
      i = end + 1;
    } else if (c === 0x2f) {
      let e = i + 1;
      while (regular(b[e])) e++;
      const raw = b.subarray(i + 1, e).toString('latin1');
      if (/#(?![0-9A-Fa-f]{2})/.test(raw)) return false;
      const name = raw.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
      if (ACTIVE.has(name)) return false;
      if (name === 'Length') {
        const [t1, e1] = token(e);
        const [t2, e2] = token(e1);
        const [t3] = token(e2);
        length = INT.test(t1) && !(INT.test(t2) && t3 === 'R') ? Number(t1) : null;
      }
      i = e;
    } else if (regular(c)) {
      const [t, e] = token(i);
      i = e;
      if (t === 'endobj') length = null;
      if (t !== 'stream') continue;
      if (length === null) return false;
      if (b[i] === 0x0d && b[i + 1] === 0x0a) i += 2;
      else if (b[i] === 0x0a) i++;
      else return false;
      const body = b.subarray(i, i + length);
      if (body.length !== length || body.includes('endstream', 0, 'latin1') || body.includes('endobj', 0, 'latin1')) return false;
      i = skipWs(i + length);
      if (b.subarray(i, i + 9).toString('latin1') !== 'endstream') return false;
      i += 9;
      length = null;
    } else {
      i += c === 0x3c ? 2 : 1;
    }
  }
  return true;
}
