/** 셸 렌더러(static/shell/*.js)를 브라우저 없이 그려 보는 작은 DOM */
export class FakeNode {}
class FakeText extends FakeNode {
  text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  get textContent(): string {
    return this.text;
  }
  set textContent(v: string) {
    this.text = v;
  }
}
export class FakeEl extends FakeNode {
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  hidden = false;
  private cls = new Set<string>();
  classList = {
    add: (...c: string[]) => c.forEach((x) => this.cls.add(x)),
    remove: (...c: string[]) => c.forEach((x) => this.cls.delete(x)),
    contains: (c: string) => this.cls.has(c),
    toggle: (c: string, on?: boolean) => ((on ?? !this.cls.has(c)) ? this.cls.add(c) : this.cls.delete(c)),
  };
  tagName: string;
  constructor(tagName: string) {
    super();
    this.tagName = tagName;
  }
  set className(v: string) {
    this.cls = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get className(): string {
    return [...this.cls].join(' ');
  }
  setAttribute(k: string, v: unknown): void {
    this.attrs[k] = String(v);
  }
  getAttribute(k: string): string | null {
    return this.attrs[k] ?? null;
  }
  removeAttribute(k: string): void {
    delete this.attrs[k];
  }
  on: Record<string, (e: unknown) => void> = {};
  addEventListener(k: string, f: (e: unknown) => void): void {
    this.on[k] = f;
  }
  append(...kids: unknown[]): void {
    for (const c of kids) this.children.push(c instanceof FakeNode ? c : new FakeText(String(c)));
  }
  replaceChildren(...kids: unknown[]): void {
    this.children = [];
    this.append(...kids);
  }
  get lastElementChild(): FakeEl | null {
    return ([...this.children].reverse().find((c) => c instanceof FakeEl) as FakeEl | undefined) ?? null;
  }
  get firstChild(): FakeNode | null {
    return this.children[0] ?? null;
  }
  querySelector(): null {
    return null;
  }
  get textContent(): string {
    return this.children.map((c) => (c as FakeText | FakeEl).textContent).join('');
  }
  set textContent(v: string) {
    this.children = [new FakeText(String(v))];
  }
}
Object.assign(globalThis, { Node: FakeNode, document: { createElement: (t: string) => new FakeEl(t), createElementNS: (_: string, t: string) => new FakeEl(t), createTextNode: (t: string) => new FakeText(t) } });

/** 화면에 보이거나 읽어 주는 글: 글자 마디와 aria-label, title. */
export function shownText(n: FakeNode, out: string[] = []): string[] {
  if (n instanceof FakeText) out.push(n.text);
  else if (n instanceof FakeEl) {
    for (const k of ['aria-label', 'title', 'placeholder']) if (n.attrs[k] !== undefined) out.push(n.attrs[k]!);
    for (const c of n.children) shownText(c, out);
  }
  return out;
}
