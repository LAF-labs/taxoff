import { canonicalJson, sha256Hex } from './canon.ts';
import type { PackageFiles, Step } from './types.ts';

export const LOGIN_END_STEP = 's10';

export interface PackageParts {
  login: string | null;
  own: string;
}

const digest = (x: unknown): string => sha256Hex(canonicalJson(x)).slice(0, 16);
const keep = <T>(o: Record<string, T>, ok: (k: string) => boolean): Record<string, T> => Object.fromEntries(Object.entries(o).filter(([k]) => ok(k)));
const without = (o: object, ks: readonly string[]): Record<string, unknown> => keep(o as Record<string, unknown>, (k) => !ks.includes(k));

/**
 * 실홈택스 통과 기록의 단위(게시 관문, ADR-093). login: s10 앞 로그인 스텝, closeWindows·closeLayers 대상, 그것들이 쓰는 셀렉터·글.
 * own: 나머지 내용(판 번호·생성 시각·서명·내용 다이제스트·조회 판 제외). 로그인 스텝이 없는 패키지(조회)는 login이 null이다.
 */
export function packageParts(f: PackageFiles): PackageParts {
  const pb = f.playbook as unknown as { steps: Step[]; closeWindows?: unknown; closeLayers?: { targets: unknown; until: string } };
  const steps = pb.steps;
  const entries = f.selectors.entries;
  const end = steps.findIndex((s) => s.id === LOGIN_END_STEP);
  const login = { steps: steps.slice(0, Math.max(end, 0)), closeWindows: pb.closeWindows ?? null, closeLayers: pb.closeLayers?.targets ?? null };
  const usedEntries = new Set<string>();
  const usedStrings = new Set<string>();
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
    else if (typeof x === 'string') {
      if (Object.hasOwn(entries, x)) usedEntries.add(x);
      if (Object.hasOwn(f.strings, x)) usedStrings.add(x);
    }
  };
  if (end > 0) walk(login);
  for (const k of [...usedEntries]) for (let l = entries[k]?.landmark; l && !usedEntries.has(l); l = entries[l]?.landmark) usedEntries.add(l);
  return {
    login: end > 0 ? digest({ ...login, entries: keep(entries, (k) => usedEntries.has(k)), strings: keep(f.strings, (k) => usedStrings.has(k)) }) : null,
    own: digest({
      manifest: without(f.manifest, ['version', 'createdAt', 'signatures', 'contentDigests', 'lookupsUsed']),
      playbook: end > 0
        ? { ...without(pb, ['version', 'steps', 'closeWindows', 'closeLayers']), steps: steps.slice(end), closeLayersUntil: pb.closeLayers?.until ?? null }
        : without(pb, ['version']),
      selectors: { ...without(f.selectors, ['entries']), entries: keep(entries, (k) => !usedEntries.has(k)) },
      strings: keep(f.strings, (k) => !usedStrings.has(k)),
    }),
  };
}
