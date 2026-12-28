const PRESS_KEYS = 'button, a, summary, [role="button"]';

/**
 * 누르고 있는 카드는 다시 그리지 않는다(누른 단추가 바뀌면 뗄 때 다른 것이 눌린다). 미뤄 둔 그리기는 손을 떼면 반드시 한다.
 * 눌림은 브라우저의 :active가 아니라 누름과 뗌 사건으로 안다. 터치는 손을 뗀 뒤에도 :active가 잠깐 남아, 누른 것 자체가 부른 그리기까지 미뤄졌다.
 */
export function pressHold(win, redraw) {
  let held = null;
  const later = new Map();
  const release = () => {
    held = null;
    win.setTimeout(() => {
      const items = [...later.values()];
      later.clear();
      items.forEach(redraw);
    });
  };
  win.addEventListener('pointerdown', (e) => (held = e.target), true);
  win.addEventListener('keydown', (e) => e.key === ' ' && e.target?.matches?.(PRESS_KEYS) && (held = e.target), true);
  for (const t of ['pointerup', 'pointercancel', 'dragend']) win.addEventListener(t, release, true);
  win.addEventListener('keyup', (e) => e.key === ' ' && release(), true);
  win.addEventListener('blur', release);
  return {
    /** 이 카드가 눌려 있으면 item을 미뤄 두고 true */
    puts(key, card, item) {
      if (held?.isConnected && held.closest?.(card)) return (later.set(key, item), true);
      later.delete(key);
      return false;
    },
  };
}
