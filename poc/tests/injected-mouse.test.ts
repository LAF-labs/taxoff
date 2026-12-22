import assert from 'node:assert/strict';
import { it } from 'node:test';
import { InjectedMouse } from '../apps/desktop/src/injected-mouse.ts';

it('비밀번호를 넣는 동안 금고가 보내는 중인 누름만 통과하고, 사람 마우스와 답이 온 누름은 막힌다', () => {
  const m = new InjectedMouse();
  const answered = m.sent({ type: 'mousePressed', x: 200.5, y: 141.3 });
  assert.equal(m.has({ type: 'mouseDown', x: 200.5, y: 141.3 }, 1), true);
  assert.equal(m.has({ type: 'mouseDown', x: 57.64, y: 40.62 }, 0.2875), true);
  assert.equal(m.has({ type: 'mouseDown', x: 220, y: 141.3 }, 1), false);
  assert.equal(m.has({ type: 'mouseUp', x: 200.5, y: 141.3 }, 1), false);
  answered();
  assert.equal(m.has({ type: 'mouseDown', x: 200.5, y: 141.3 }, 1), false);
});
