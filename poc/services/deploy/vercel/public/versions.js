/* global document, location, window */
(() => {
  const VERSIONS = {
    terms: ['2027-02-04', '2026-12-21'],
    privacy: ['2027-02-04', '2026-12-21'],
  };
  const [page, date] = location.pathname.split('/').filter(Boolean);
  const [newest, ...older] = VERSIONS[page];
  const current = date ?? newest;
  const select = document.querySelector('.ver');
  select.replaceChildren(...[newest, ...older].map((v) => {
    const [y, m, d] = v.split('-').map(Number);
    return new window.Option(`${y}년 ${m}월 ${d}일`, v);
  }));
  window.addEventListener('pageshow', () => { select.value = current; });
  select.addEventListener('change', () => {
    location.assign(select.value === newest ? `/${page}` : `/${page}/${select.value}`);
  });
  select.value = current;
})();
