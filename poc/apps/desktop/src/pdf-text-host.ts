export interface PdfTextResult {
  t: 'pdf.text.result';
  id: number;
  text: string | null;
}

export type PdfTextReader = (bytes: Uint8Array) => Promise<string>;

export const isPdfTextMessage = (m: unknown): boolean => (m as { t?: unknown } | null)?.t === 'pdf.text';

export function pdfTextResponder(o: { reader: () => PdfTextReader | null; post: (r: PdfTextResult) => void; failed: (code: string) => void }): (m: unknown) => void {
  return (m) => {
    const req = m as { id?: unknown; bytes?: unknown } | null;
    if (typeof req?.id !== 'number' || !Number.isSafeInteger(req.id)) return;
    const id = req.id;
    const answer = (text: string | null): void => o.post({ t: 'pdf.text.result', id, text });
    const fail = (code: string): void => {
      o.failed(code);
      answer(null);
    };
    const read = o.reader();
    if (!read) return fail('no_reader');
    if (!(req.bytes instanceof Uint8Array)) return fail('bad_request');
    read(req.bytes).then(answer, (e: unknown) => fail(String((e as { code?: unknown } | null)?.code ?? 'error').replace(/[^a-z0-9_]/g, '_').slice(0, 40)));
  };
}
