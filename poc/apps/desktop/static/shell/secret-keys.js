const NOT_TYPABLE = /[^\x20-\x7E]/;
const SVG = 'http://www.w3.org/2000/svg';
let capsOn = null;

function watchCaps() {
  if (capsOn !== null) return;
  capsOn = false;
  for (const type of ['keydown', 'keyup', 'mousedown']) window.addEventListener(type, (e) => (capsOn = e.getModifierState('CapsLock')), true);
}

function capsIcon() {
  const s = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  for (const d of ['M8 2.5 3 7.5h2.75V11h4.5V7.5H13z', 'M5.75 13.5h4.5']) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
}

export function guardSecret(input) {
  watchCaps();
  const caps = document.createElement('span');
  caps.className = 'sx-field-caps';
  caps.setAttribute('role', 'status');
  caps.setAttribute('aria-label', 'Caps Lock 켜짐');
  caps.hidden = true;
  caps.append(capsIcon(), 'Caps Lock');
  const sense = () => (caps.hidden = !capsOn);
  input.addEventListener('beforeinput', (e) => {
    if (e.data && NOT_TYPABLE.test(e.data)) e.preventDefault();
  });
  input.addEventListener('keydown', sense);
  input.addEventListener('keyup', sense);
  input.addEventListener('mousedown', sense);
  input.addEventListener('focus', sense);
  input.addEventListener('blur', () => (caps.hidden = true));
  return caps;
}
