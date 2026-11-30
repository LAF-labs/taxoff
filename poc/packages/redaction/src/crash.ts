export const CRASH_KINDS = [
  'pc.main.uncaught',
  'pc.main.unhandled',
  'pc.renderer.gone',
  'pc.renderer.error',
  'pc.child.gone',
  'pc.engine.exit',
  'pc.run.failed',
  'phone.js.fatal',
  'phone.js.error',
] as const;
export type CrashKind = (typeof CRASH_KINDS)[number];

export const CRASH_PLATFORMS = ['mac', 'win', 'ios'] as const;
export type CrashPlatform = (typeof CRASH_PLATFORMS)[number];

export const CRASH_BUILDS = ['beta', 'stable', 'dev'] as const;
export type CrashBuild = (typeof CRASH_BUILDS)[number];

/**
 * 오류 보고 한 건(게이트웨이 POST /v1/crash-reports 본문). 글은 모두 crashText·crashFrame을 거친 값이라 한글, 숫자, 경로, 메일, 긴 토큰이 없다.
 * install은 설치마다 날마다 새로 뽑는 무작위 값이라 계정, 기기와 잇지 않는다.
 */
export interface CrashReport {
  v: 1;
  platform: CrashPlatform;
  build: CrashBuild;
  app: string;
  os: string;
  kind: CrashKind;
  name: string;
  message: string;
  frames: string[];
  code: string;
  install: string;
}

export const CRASH_LIMITS = { message: 300, frames: 20, frame: 120, bodyBytes: 16 * 1024 } as const;

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const CODE = /^[A-Za-z0-9_.:-]{0,80}$/;
const APP = /^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,6}(?:[-+.][0-9A-Za-z.-]{1,20})?$/;
const OS = /^[A-Za-z][A-Za-z0-9 ._-]{0,39}$/;
const INSTALL = /^[0-9a-f]{16}$/;
const FN = /^[A-Za-z_$<][A-Za-z0-9_$.<>]{0,59}$/;

/** 오류 글을 보낼 수 있는 모양으로 줄인다: 경로, 메일, 숫자, ASCII 밖 글자, 긴 토큰을 표시로 바꾼다. 두 번 거쳐도 같다. */
export function crashText(s: string): string {
  return s
    .slice(0, 4000)
    .replace(/[^\s@]+@[^\s@]+/g, '*')
    .replace(/(?:[A-Za-z]:[\\/]|file:\/\/|[\\/][^\s\\/'"`]+[\\/])[^'"`)\]\n]*/g, '<path>')
    .replace(/[A-Za-z0-9_+=-]{20,}/g, (t) => (/[0-9]/.test(t) || t.length >= 32 ? '*' : t))
    .replace(/[0-9]+/g, '#')
    .replace(/[^A-Za-z#* .,:;()[\]{}'"`_<>=!?+-]+/g, '?')
    .replace(/\s+/g, ' ')
    .slice(0, CRASH_LIMITS.message)
    .trim();
}

/** 스택 한 줄을 `함수 파일:줄:칸`으로 줄인다(파일은 이름만). 알아볼 수 없으면 null */
export function crashFrame(line: string): string | null {
  const t = line.trim();
  const v8 = /^(?:at\s+)?(?:(.+?)\s+\()?(?:.*[\\/])?([^\\/\s()]+?):([0-9]{1,7}):([0-9]{1,7})\)?$/;
  const jsc = /^([^\s@]*)@(?:.*[\\/])?([^\\/\s@]+?):([0-9]{1,7}):([0-9]{1,7})$/;
  const m = t.startsWith('at ') ? v8.exec(t) : (jsc.exec(t) ?? v8.exec(t));
  if (!m) return null;
  const fn = m[1] && FN.test(m[1].replace(/^async\s+/, '')) ? m[1].replace(/^async\s+/, '') : '?';
  const file = /^[A-Za-z0-9_.-]{1,60}$/.test(m[2]!) ? m[2]! : '?';
  return `${fn} ${file}:${m[3]}:${m[4]}`.slice(0, CRASH_LIMITS.frame);
}

export function crashFrames(stack: string | undefined): string[] {
  if (!stack) return [];
  const out: string[] = [];
  for (const line of stack.split('\n')) {
    const f = crashFrame(line);
    if (f) out.push(f);
    if (out.length >= CRASH_LIMITS.frames) break;
  }
  return out;
}

export interface CrashContext {
  platform: CrashPlatform;
  build: CrashBuild;
  app: string;
  os: string;
  install: string;
}

/** 잡은 오류(무엇이든)와 앱 정보로 보고 한 건을 만든다. code는 앱의 오류 코드처럼 안전한 토큰만 넣는다(아니면 빈칸). */
export function crashReport(ctx: CrashContext, kind: CrashKind, err: unknown, code = ''): CrashReport {
  const e = err instanceof Error ? err : null;
  const name = e ? e.name : err === null || err === undefined ? 'None' : typeof err;
  const message = e ? e.message : typeof err === 'string' ? err : '';
  return {
    v: 1,
    platform: ctx.platform,
    build: ctx.build,
    app: APP.test(ctx.app) ? ctx.app : '0.0.0',
    os: OS.test(ctx.os) ? ctx.os : '?',
    kind,
    name: NAME.test(name) ? name : 'Error',
    message: crashText(message),
    frames: crashFrames(e?.stack),
    code: CODE.test(code) ? code : '',
    install: ctx.install,
  };
}

/** 받는 쪽 검사: 모양이 맞고, 글이 이미 걸러진 값(다시 걸러도 같은 값)일 때만 true */
export function isCrashReport(v: unknown): v is CrashReport {
  const r = v as CrashReport | null;
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const keys = Object.keys(r).sort().join(',');
  if (keys !== 'app,build,code,frames,install,kind,message,name,os,platform,v') return false;
  return (
    r.v === 1 &&
    (CRASH_PLATFORMS as readonly unknown[]).includes(r.platform) &&
    (CRASH_BUILDS as readonly unknown[]).includes(r.build) &&
    (CRASH_KINDS as readonly unknown[]).includes(r.kind) &&
    typeof r.app === 'string' &&
    APP.test(r.app) &&
    typeof r.os === 'string' &&
    OS.test(r.os) &&
    typeof r.name === 'string' &&
    NAME.test(r.name) &&
    typeof r.code === 'string' &&
    CODE.test(r.code) &&
    typeof r.install === 'string' &&
    INSTALL.test(r.install) &&
    typeof r.message === 'string' &&
    crashText(r.message) === r.message &&
    Array.isArray(r.frames) &&
    r.frames.length <= CRASH_LIMITS.frames &&
    r.frames.every((f) => typeof f === 'string' && crashFrame(f.replace(/^(\S+) /, 'at $1 (') + ')') === f)
  );
}
