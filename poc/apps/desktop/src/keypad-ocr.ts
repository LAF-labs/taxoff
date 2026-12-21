import { imageKeys, type KeypadWord } from '@sax/vault';
import { osOcr, type PaperSandbox } from './paper-ocr.ts';

type Log = (name: string, data: Record<string, string | number | boolean | undefined>) => void;

/**
 * 은행 그림 키패드 읽기(ADR-095 결정 5). 금고가 키패드 그림만 찍어 보내면(keypad.read_needed) 종이 계산서와 같은 PC 안 글자 읽기로 낱말을 돌려준다.
 * 먼저 OS 읽기(macOS Vision, Windows OCR), 거기서 0~9를 다 못 찾으면 샌드박스 tesseract. 그림은 PC 밖으로 나가지 않는다.
 * 누를 자리는 금고가 다시 검사해 정한다(imageKeys).
 */
export async function readKeypadImage(png: Uint8Array, o: { sandbox: PaperSandbox; dir: string; platform?: NodeJS.Platform; log?: Log }): Promise<{ engine: string; words: KeypadWord[] }> {
  const raster = await o.sandbox.raster(png, 'image');
  const os = await osOcr(raster, o);
  const whole = { x: 0, y: 0, w: 1, h: 1 };
  if (os && imageKeys(os.boxes, whole).length) return { engine: os.engine, words: os.boxes.map(({ text, x, y, w, h }) => ({ text, x, y, w, h })) };
  const t = await o.sandbox.words(png, 'image');
  const fit = (v: number, max: number) => Math.min(1, Math.max(0, max > 0 ? v / max : 0));
  const words = t.words.map((b) => ({ text: b.text, x: fit(b.x, t.width), y: fit(b.y, t.height), w: fit(b.w, t.width), h: fit(b.h, t.height) }));
  o.log?.('main.keypad_read', { os: os ? os.engine : 'none', osWords: os?.boxes.length ?? 0, words: words.length, found: imageKeys(words, whole).length > 0 });
  return { engine: 'tesseract', words };
}
