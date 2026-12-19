/* global document, location, window, ResizeObserver, requestAnimationFrame, getComputedStyle */
(() => {
  const ua = navigator.userAgent;
  const phone = /iPhone|iPad|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const windows = /Windows/.test(ua);
  const labels = document.querySelectorAll('[data-dl-label]');
  const note = document.querySelector('[data-dl-note]');
  const setLabels = (text) => labels.forEach((l) => { l.textContent = text; });

  if (phone) {
    document.body.classList.add('is-phone');
    setLabels('링크 복사');
    if (note) note.textContent = 'PC에서 열면 바로 받을 수 있어요';
    for (const a of document.querySelectorAll('.dl')) {
      a.removeAttribute('download');
      a.addEventListener('click', async (e) => {
        e.preventDefault();
        try {
          await navigator.clipboard.writeText(location.origin);
          setLabels('복사했어요');
        } catch {
          setLabels(location.host);
        }
      });
    }
  } else {
    if (windows) {
      setLabels('Windows용 내려받기');
      if (note) note.textContent = 'Windows 10 이상';
      for (const a of document.querySelectorAll('[data-dl]')) a.href = '/download/windows';
    }
    for (const a of document.querySelectorAll('[data-dl]')) {
      a.addEventListener('click', () => {
        document.body.classList.add('is-started');
        setLabels('내려받는 중이에요');
      });
    }
  }

  // 장면은 화면 한 칸에 맞춰 줄인다. 같은 칸의 제목과 단추가 쓰고 남은 높이와 폭 중 좁은 쪽을 따른다.
  const px = (el, k) => parseFloat(getComputedStyle(el)[k]) || 0;
  const fits = [...document.querySelectorAll('.stage-wrap, .phone-wrap')].map((wrap) => {
    const box = wrap.firstElementChild;
    const band = wrap.closest('.band');
    return () => {
      const w = box.offsetWidth;
      const h = box.offsetHeight;
      const side = getComputedStyle(band).gridTemplateColumns.split(' ').length > 1;
      const used = side ? 0 : [...band.children].filter((c) => c !== wrap).reduce((n, c) => n + c.offsetHeight + px(c, 'marginTop') + px(band, 'rowGap'), px(wrap, 'marginTop'));
      const roomH = band.clientHeight - px(band, 'paddingTop') - px(band, 'paddingBottom') - used;
      const roomW = band.clientWidth - px(band, 'paddingLeft') - px(band, 'paddingRight');
      wrap.style.setProperty('--sw', `${w}px`);
      wrap.style.setProperty('--sh', `${h}px`);
      wrap.style.setProperty('--s', String(Math.max(0.3, Math.min(1, roomW / w, roomH / h))));
    };
  });
  const fitAll = () => fits.forEach((f) => f());
  new ResizeObserver(fitAll).observe(document.documentElement);
  document.fonts?.ready.then(fitAll);
  fitAll();

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  // 장면은 스크롤 위치로 진행한다. 칸이 화면에 들어오기 시작할 때 0, 마지막 멈춤 자리에서 끝이다.
  // 칸 높이는 멈춤 수(data-steps)만큼 화면 높이를 쌓고, 멈춤마다 스냅 자리를 둔다.
  const TYPE_MS = 360;
  const COUNT_MS = 700;
  const TAIL_MS = 400;
  const digits = /\d[\d,]*/g;
  const ease = (k) => 1 - (1 - k) ** 3;
  const clamp = (k) => Math.min(1, Math.max(0, k));
  const atOf = (el) => Number(el.closest('[data-at]')?.dataset.at ?? 0);

  // 좁은 화면에서 곁 패널이 숨는 칸은 멈춤 수를 data-steps-narrow로 줄인다.
  const narrow = window.matchMedia('(max-width: 640px)');
  const layout = (s) => {
    const steps = Number((narrow.matches && s.pin.dataset.stepsNarrow) || s.pin.dataset.steps) || 1;
    if (steps === s.steps) return;
    s.steps = steps;
    s.pin.style.setProperty('--steps', String(steps));
    s.pin.querySelectorAll('.pin-snap').forEach((m) => m.remove());
    for (let i = 1; i < steps; i += 1) {
      const mark = document.createElement('i');
      mark.className = 'pin-snap';
      mark.style.setProperty('--i', String(i));
      s.pin.append(mark);
    }
  };

  const pins = [...document.querySelectorAll('.pin')].map((pin) => {
    const scene = pin.querySelector('.scene');
    scene.classList.add('armed');
    const at = [...scene.querySelectorAll('[data-at]')].map((el) => ({ el, t: Number(el.dataset.at) }));
    const out = [...scene.querySelectorAll('[data-out]')].map((el) => ({ el, t: Number(el.dataset.out) }));
    const typed = [...scene.querySelectorAll('[data-type]')].map((el) => ({ el, t: atOf(el), chars: [...el.textContent] }));
    const counted = [...scene.querySelectorAll('[data-count]')].map((el) => ({ el, t: atOf(el), text: el.textContent }));
    const end = Math.max(...at.map((x) => x.t), ...out.map((x) => x.t)) + TAIL_MS;
    const s = { pin, steps: 0, at, out, typed, counted, end, last: -1 };
    layout(s);
    return s;
  });

  const render = (s, now) => {
    for (const { el, t } of s.at) el.classList.toggle('on', now >= t);
    for (const { el, t } of s.out) el.classList.toggle('out', now >= t);
    for (const x of s.typed) {
      const k = clamp((now - x.t) / TYPE_MS);
      x.el.textContent = x.chars.slice(0, Math.ceil(k * x.chars.length)).join('');
      x.el.classList.toggle('typing', k > 0 && k < 1);
    }
    for (const x of s.counted) {
      const k = ease(clamp((now - x.t) / COUNT_MS));
      x.el.textContent = x.text.replace(digits, (m) => {
        const n = Math.round(Number(m.replace(/,/g, '')) * k);
        return m.includes(',') ? n.toLocaleString('en-US') : String(n);
      });
    }
  };

  let queued = false;
  const update = () => {
    queued = false;
    const vh = window.innerHeight;
    for (const s of pins) {
      const top = s.pin.getBoundingClientRect().top;
      const now = Math.round(clamp((vh - top) / (s.steps * vh)) * s.end);
      if (now !== s.last) {
        s.last = now;
        render(s, now);
      }
    }
  };
  const queue = () => {
    if (!queued) {
      queued = true;
      requestAnimationFrame(update);
    }
  };
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue);
  narrow.addEventListener('change', () => {
    pins.forEach(layout);
    queue();
  });
  update();
})();
