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

/** x가 이름으로 쓰는 셀렉터 항목(그 랜드마크까지)과 글 키. */
function usedBy(f: PackageFiles, x: unknown): { entries: Set<string>; strings: Set<string> } {
  const entries = new Set<string>();
  const strings = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    else if (typeof v === 'string') {
      if (Object.hasOwn(f.selectors.entries, v)) entries.add(v);
      if (Object.hasOwn(f.strings, v)) strings.add(v);
    }
  };
  walk(x);
  for (const k of [...entries]) for (let l = f.selectors.entries[k]?.landmark; l && !entries.has(l); l = f.selectors.entries[l]?.landmark) entries.add(l);
  return { entries, strings };
}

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
  const used = end > 0 ? usedBy(f, login) : { entries: new Set<string>(), strings: new Set<string>() };
  return {
    login: end > 0 ? digest({ ...login, entries: keep(entries, (k) => used.entries.has(k)), strings: keep(f.strings, (k) => used.strings.has(k)) }) : null,
    own: digest({
      manifest: without(f.manifest, ['version', 'createdAt', 'signatures', 'contentDigests', 'lookupsUsed']),
      playbook: end > 0
        ? { ...without(pb, ['version', 'steps', 'closeWindows', 'closeLayers']), steps: steps.slice(end), closeLayersUntil: pb.closeLayers?.until ?? null }
        : without(pb, ['version']),
      selectors: { ...without(f.selectors, ['entries']), entries: keep(entries, (k) => !used.entries.has(k)) },
      strings: keep(f.strings, (k) => !used.strings.has(k)),
    }),
  };
}

/**
 * 커밋(마지막 submit 스텝) 뒤 부분의 다이제스트: 발급 확인, 발급 목록, [출력], 원본 PDF 스텝과 그것들이 쓰는 셀렉터·글, 사후 조건, 쓰는 조회 패키지 id·판.
 * 서류 종류(save_pdf의 docType)는 뺀다. 값이 같은 두 패키지는 커밋 뒤에 같은 동작을 한다(형제 통과, ADR-093). submit이 없으면 null.
 */
export function afterCommitPart(f: PackageFiles): string | null {
  const steps = f.playbook.steps;
  const i = steps.findLastIndex((s) => s.type === 'submit');
  if (i < 0) return null;
  const tail = steps.slice(i + 1).map((s) => (s.type === 'save_pdf' ? without(s, ['docType']) : s));
  const used = usedBy(f, tail);
  return digest({
    steps: tail,
    postconditions: (f.playbook as unknown as { postconditions?: unknown }).postconditions ?? null,
    lookups: (f.manifest.lookupsUsed ?? []).map((l) => [l.id, l.version]),
    entries: keep(f.selectors.entries, (k) => used.entries.has(k)),
    strings: keep(f.strings, (k) => used.strings.has(k)),
  });
}
