const KIND: Readonly<Record<string, string>> = { mousePressed: 'mouseDown', mouseReleased: 'mouseUp', mouseMoved: 'mouseMove', mouseWheel: 'mouseWheel' };

interface Pending {
  type: string;
  x: number;
  y: number;
}

/**
 * 금고가 비밀번호를 넣는 동안 앱 안 브라우저는 사람 마우스를 막는다. 금고가 CDP로 누르는 화면 키패드도 같은 before-mouse-event를 지나므로,
 * 지금 보내는 중인 누름과 종류·자리가 같은 것만 통과시킨다(2026-12-22 실사용: 기억한 비밀번호로 받을 때 금고의 누름까지 막혀 키패드가 안 열렸다).
 * CDP 자리는 페이지 CSS 픽셀이고 이벤트 자리는 확대 배율이 곱해져 온다.
 */
export class InjectedMouse {
  private readonly sending = new Set<Pending>();

  /** 보내기 직전에 부르고, CDP 답이 오면 돌려받은 함수를 부른다 */
  sent(p: { type?: unknown; x?: unknown; y?: unknown }): () => void {
    const e = { type: KIND[String(p.type)] ?? '', x: Number(p.x), y: Number(p.y) };
    this.sending.add(e);
    return () => void this.sending.delete(e);
  }

  has(e: { type: string; x: number; y: number }, zoom: number): boolean {
    return [...this.sending].some((p) => p.type === e.type && Math.abs(p.x * zoom - e.x) < 1 && Math.abs(p.y * zoom - e.y) < 1);
  }
}
