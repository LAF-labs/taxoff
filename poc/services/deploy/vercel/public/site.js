/* global document, navigator, location, window, IntersectionObserver, ResizeObserver, requestAnimationFrame */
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
    if (note) note.textContent = 'Mac에서 열면 바로 받을 수 있어요';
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
    if (windows && note) note.textContent = 'Windows용은 곧 나와요';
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

  const digits = /\d[\d,]*/g;
  const count = (el, ms) => {
    const end = el.textContent;
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - (1 - k) ** 3;
      el.textContent = end.replace(digits, (m) => {
        const n = Math.round(Number(m.replace(/,/g, '')) * e);
        return m.includes(',') ? n.toLocaleString('en-US') : String(n);
      });
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  const type = (el, ms) => {
    const end = el.dataset.text ?? (el.dataset.text = el.textContent);
    const chars = [...end];
    el.textContent = '';
    el.classList.add('typing');
    chars.forEach((_, i) => {
      el._timers.push(setTimeout(() => {
        el.textContent = chars.slice(0, i + 1).join('');
        if (i === chars.length - 1) el.classList.remove('typing');
      }, (ms / chars.length) * (i + 1)));
    });
  };

  const play = (scene) => {
    const timers = [];
    scene._timers = timers;
    for (const el of scene.querySelectorAll('[data-at]')) {
      el._timers = timers;
      timers.push(setTimeout(() => {
        el.classList.add('on');
        if (el.hasAttribute('data-type')) type(el, 420);
        for (const c of el.matches('[data-count]') ? [el] : el.querySelectorAll('[data-count]')) count(c, 1100);
      }, Number(el.dataset.at)));
    }
    for (const el of scene.querySelectorAll('[data-out]')) {
      timers.push(setTimeout(() => el.classList.add('out'), Number(el.dataset.out)));
    }
    const loop = Number(scene.dataset.loop);
    if (loop) {
      timers.push(setTimeout(() => scene.classList.add('fading'), loop - 450));
      timers.push(setTimeout(() => {
        reset(scene);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          scene.classList.remove('resetting', 'fading');
          play(scene);
        }));
      }, loop));
    }
  };
  const reset = (scene) => {
    (scene._timers ?? []).forEach(clearTimeout);
    scene.classList.add('resetting');
    for (const el of scene.querySelectorAll('.on, .out')) el.classList.remove('on', 'out');
    for (const el of scene.querySelectorAll('[data-type]')) if (el.dataset.text) el.textContent = el.dataset.text;
  };

  const scenes = document.querySelectorAll('.scene');
  scenes.forEach((s) => s.classList.add('armed'));
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const s = e.target;
      if (e.isIntersecting && !s._playing) {
        s._playing = true;
        play(s);
      } else if (!e.isIntersecting && s._playing && s.dataset.loop) {
        s._playing = false;
        reset(s);
        s.classList.remove('resetting', 'fading');
      }
    }
  }, { threshold: 0.35 });
  scenes.forEach((s) => io.observe(s));
})();
