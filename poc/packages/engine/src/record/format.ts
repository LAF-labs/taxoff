import { createHash } from 'node:crypto';

/** 녹화 파일 판(줄마다 JSON 하나). 실홈택스 실행을 화면 상태·동작·요청의 시간순으로 남긴다(ADR-099). */
export const RECORDING_VERSION = 1;

/** 요소 [태그, 속성|0, 표시 플래그('n' display:none, 'h'/'v' 부모와 다른 visibility), ...자식]. 자식은 글, 노드 참조, iframe 문서. */
export type DomNode = [string, Record<string, string> | 0, string, ...DomChild[]];
export type DomChild = string | DomNode | { d: DomNode };
export type PooledChild = string | { '#': string } | { d: { '#': string } };
export type PooledNode = [string, Record<string, string> | 0, string, ...PooledChild[]];

export interface Anchor {
  id: string;
  path: string;
  tag: string;
  type: string;
  role: string;
  label: string;
}

export type RecEvent =
  | { k: 'head'; v: number; runId: string; flow: string; version: string; parts: { login: string | null; own: string }; started: string; app: string | null; inputs: unknown }
  | { k: 'page'; t: number; p: string; opener: string | null }
  | { k: 'node'; h: string; n: PooledNode }
  | { k: 'snap'; t: number; p: string; url: string; title: string; root: string }
  | ({ k: 'act'; t: number; p: string; a: string; trusted: boolean } & Anchor)
  | { k: 'net'; t: number; p: string; m: string; url: string; rt: string; s: number | null; ct: string; action: string | null; keys: string[] }
  | { k: 'nav'; t: number; p: string; url: string }
  | { k: 'dialog'; t: number; p: string; type: string; msg: string }
  | { k: 'step'; t: number; name: string; stepId: string; type: string; code: string | null }
  | { k: 'journal'; t: number; type: string }
  | { k: 'close'; t: number; p: string }
  | { k: 'end'; t: number; status: string; code: string | null };

const hashOf = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** 같은 하위 트리는 한 번만 적는다. 새로 본 노드는 emit으로 먼저 내보내고 뿌리 해시를 돌려준다. */
export class NodePool {
  private readonly seen = new Set<string>();

  intern(n: DomNode, emit: (h: string, n: PooledNode) => void): string {
    const [tag, attrs, flags, ...kids] = n;
    const pooled: PooledNode = [tag, attrs, flags, ...kids.map((c): PooledChild => (typeof c === 'string' ? c : Array.isArray(c) ? { '#': this.intern(c, emit) } : { d: { '#': this.intern(c.d, emit) } }))];
    const text = JSON.stringify(pooled);
    const h = hashOf(text);
    if (!this.seen.has(h)) {
      this.seen.add(h);
      emit(h, pooled);
    }
    return h;
  }
}

/** 해시로 노드를 다시 펼친다. */
export function expand(pool: ReadonlyMap<string, PooledNode>, h: string): DomNode {
  const n = pool.get(h);
  if (!n) throw new Error(`recording.node_missing ${h}`);
  const [tag, attrs, flags, ...kids] = n;
  return [tag, attrs, flags, ...kids.map((c): DomChild => (typeof c === 'string' ? c : '#' in c ? expand(pool, c['#']) : { d: expand(pool, c.d['#']) }))];
}

export interface Recording {
  head: Extract<RecEvent, { k: 'head' }>;
  pool: Map<string, PooledNode>;
  events: Exclude<RecEvent, { k: 'head' } | { k: 'node' }>[];
}

export function parseRecording(text: string): Recording {
  let head: Recording['head'] | null = null;
  const pool = new Map<string, PooledNode>();
  const events: Recording['events'] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const e = JSON.parse(line) as RecEvent;
    if (e.k === 'head') head = e;
    else if (e.k === 'node') pool.set(e.h, e.n);
    else events.push(e);
  }
  if (!head || head.v !== RECORDING_VERSION) throw new Error('recording.head_missing');
  return { head, pool, events };
}

export const recordingText = (r: Recording): string => {
  const lines: string[] = [JSON.stringify(r.head)];
  const written = new Set<string>();
  const put = (h: string) => {
    if (written.has(h)) return;
    const n = r.pool.get(h);
    if (!n) throw new Error(`recording.node_missing ${h}`);
    for (const c of n.slice(3) as PooledChild[]) if (typeof c !== 'string') put('#' in c ? c['#'] : c.d['#']);
    written.add(h);
    lines.push(JSON.stringify({ k: 'node', h, n }));
  };
  for (const e of r.events) {
    if (e.k === 'snap') put(e.root);
    lines.push(JSON.stringify(e));
  }
  return `${lines.join('\n')}\n`;
};
