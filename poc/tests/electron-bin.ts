import fs from 'node:fs';

export async function electronBin(): Promise<string | null> {
  try {
    const p = (await import('electron')).default as unknown;
    return typeof p === 'string' && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}
