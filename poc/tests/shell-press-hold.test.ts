import assert from 'node:assert/strict';
import { it } from 'node:test';
import { pressHold } from '../apps/desktop/static/shell/press-hold.js';

function screen() {
  const win = new EventTarget() as EventTarget & { setTimeout: (f: () => void) => void; timers: Array<() => void> };
  win.timers = [];
  win.setTimeout = (f) => void win.timers.push(f);
  const drawn: string[] = [];
  const hold = pressHold(win, (run: { id: string; label: string }) => void (hold.puts(run.id, `#${run.id}`, run) || drawn.push(run.label)));
  const el = (card: string, button = true) => ({ isConnected: true, closest: (sel: string) => (sel === `#${card}` ? {} : null), matches: () => button });
  const fire = (type: string, target: unknown, key?: string) => {
    const e = new Event(type);
    Object.defineProperty(e, 'target', { value: target });
    Object.defineProperty(e, 'key', { value: key });
    win.dispatchEvent(e);
  };
  const draw = (id: string, label: string) => void (hold.puts(id, `#${id}`, { id, label }) || drawn.push(label));
  const tick = () => win.timers.splice(0).forEach((f) => f());
  return { drawn, el, fire, draw, tick };
}

it('누른 카드의 그리기는 미루고, 손을 떼면 미뤄 둔 마지막 것을 반드시 그린다', () => {
  for (const up of ['pointerup', 'pointercancel', 'dragend', 'blur']) {
    const s = screen();
    s.fire('pointerdown', s.el('r1'));
    s.draw('r1', '110,000원 발급하기');
    s.draw('r1', '3,300,000원 발급하기');
    s.draw('r2', '다른 카드');
    assert.deepEqual(s.drawn, ['다른 카드'], up);
    s.fire(up, null);
    s.tick();
    assert.deepEqual(s.drawn, ['다른 카드', '3,300,000원 발급하기'], up);
  }
});

it('손을 뗀 뒤 누름이 부른 그리기는 바로 한다(터치로 수정 카드의 값을 누를 때)', () => {
  const s = screen();
  s.fire('pointerdown', s.el('r1'));
  s.fire('pointerup', null);
  s.draw('r1', '공급가액 칸 열림');
  assert.deepEqual(s.drawn, ['공급가액 칸 열림']);
  s.tick();
  assert.deepEqual(s.drawn, ['공급가액 칸 열림']);
});

it('단추에서 누른 스페이스만 누름이고, 칸에 치는 글자는 아니다', () => {
  const s = screen();
  s.fire('keydown', s.el('r1', false), ' ');
  s.fire('keydown', s.el('r1'), 'a');
  s.draw('r1', '치는 중');
  s.fire('keydown', s.el('r1'), ' ');
  s.draw('r1', '누르는 중');
  assert.deepEqual(s.drawn, ['치는 중']);
  s.fire('keyup', null, 'a');
  s.tick();
  assert.deepEqual(s.drawn, ['치는 중']);
  s.fire('keyup', null, ' ');
  s.tick();
  assert.deepEqual(s.drawn, ['치는 중', '누르는 중']);
});
