/* global document, navigator, location */
(() => {
  const ua = navigator.userAgent;
  const phone = /iPhone|iPad|iPod|Android/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const windows = /Windows/.test(ua);
  const label = document.querySelector('[data-dl-label]');
  const note = document.querySelector('[data-dl-note]');
  const main = document.querySelector('.dl');

  if (phone && main) {
    document.body.classList.add('is-phone');
    label.textContent = '링크 복사';
    note.textContent = 'Mac에서 열면 바로 받을 수 있어요';
    main.removeAttribute('download');
    main.addEventListener('click', async (e) => {
      e.preventDefault();
      try {
        await navigator.clipboard.writeText(location.origin);
        label.textContent = '복사했어요';
      } catch {
        label.textContent = location.host;
      }
    });
    return;
  }

  if (windows && note) note.textContent = 'Windows용은 곧 나와요';

  for (const a of document.querySelectorAll('[data-dl]')) {
    a.addEventListener('click', () => {
      document.body.classList.add('is-started');
      if (label) label.textContent = '내려받는 중이에요';
    });
  }
})();
