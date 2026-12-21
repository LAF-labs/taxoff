import fs from 'node:fs';
import path from 'node:path';
import { retryingOnWindowsSync } from '@sax/platform';

export const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

const isTheme = (v: unknown): v is Theme => (THEMES as readonly unknown[]).includes(v);

/** 화면 테마(설정 > 일반). 창을 만들기 전에 읽어야 해서 금고가 아닌 userData 파일에 둔다. 없거나 깨졌으면 시스템을 따른다 */
export function loadTheme(file: string): Theme {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { theme?: unknown };
    return isTheme(raw?.theme) ? raw.theme : 'system';
  } catch {
    return 'system';
  }
}

export function saveTheme(file: string, theme: Theme): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ theme }));
  retryingOnWindowsSync(() => fs.renameSync(tmp, file));
}
