const RETRY_CODES = ['EPERM', 'EACCES', 'EBUSY'];
const RETRY_DELAYS_MS = [100, 200, 300, 400];

function retryDelay(e: unknown, attempt: number): number | null {
  const code = (e as NodeJS.ErrnoException).code ?? '';
  return process.platform === 'win32' && RETRY_CODES.includes(code) ? (RETRY_DELAYS_MS[attempt] ?? null) : null;
}

/** Windows는 백신·색인기가 파일을 잠깐 잡고 있으면 이름 바꾸기·지우기가 EPERM·EACCES·EBUSY로 실패한다. 그 경우만 잠시 뒤 다시 한다. */
export async function retryingOnWindows<T>(op: () => Promise<T>): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await op();
    } catch (e) {
      const ms = retryDelay(e, i);
      if (ms === null) throw e;
      await new Promise((r) => setTimeout(r, ms));
    }
  }
}

export function retryingOnWindowsSync<T>(op: () => T): T {
  for (let i = 0; ; i++) {
    try {
      return op();
    } catch (e) {
      const ms = retryDelay(e, i);
      if (ms === null) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }
  }
}
