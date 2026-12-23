import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const CERT_MENU = {
  '4315010800': 'H-03',
  '4315010300': 'H-04',
  '4315010500': 'H-08',
  '4315011800': 'H-09',
  '4315011700': 'H-32',
} as const;
type Doc = (typeof CERT_MENU)[keyof typeof CERT_MENU];
export const LOOKUP_MENU = '4315050000';

export const CERT_DOC_NAME: Readonly<Record<Doc, string>> = {
  'H-03': '사업자등록증명',
  'H-04': '납세증명서',
  'H-08': '부가가치세 과세표준증명',
  'H-09': '표준재무제표증명(개인/법인)',
  'H-32': '폐업사실증명',
};
/** 처리결과 조회 목록의 민원 이름(실화면 2026-12-22 녹화): 양식과 다르게 적는 서류가 있다. */
const LIST_NAME: Readonly<Partial<Record<Doc, string>>> = { 'H-04': '납세증명서(국세완납증명)', 'H-09': '표준재무제표증명(개인,법인)' };
const FORM_TITLE: Readonly<Record<Doc, string>> = {
  'H-03': '사업자등록증명 발급 신청',
  'H-04': '납세증명서(국세완납증명) 신청',
  'H-08': '부가가치세 과세표준증명원 접수',
  'H-09': '표준재무제표증명(개인/법인) 신청',
  'H-32': '폐업사실증명 신청서',
};

export interface CertRecord {
  doc: Doc;
  docName: string;
  receiptNo: string;
  /** 접수일시(한국 시각 「YYYY-MM-DD HH:mm:ss」). */
  receivedAt: string;
  values: Record<string, string>;
  /** [출력] → 「예」로 뷰어를 연 횟수(홈택스 발급수량). 두 번째부터는 「이미 발급이 완료되었습니다.」 */
  printed: number;
  /** 홈택스가 발급하지 않은 신청: 행 단추가 [출력] 대신 「처리(발급)불가」(실화면 2026-12-22 표준재무제표증명). */
  refused?: boolean;
  /** 아직 처리 중인 신청: 행 단추가 없다. */
  processing?: boolean;
}

export interface CertKnobs {
  personal: boolean;
  failIssue: boolean;
  lookupDown: boolean;
  /** 다음 신청을 받는 순간부터 처리결과 조회가 안 된다(lookupDown). */
  lookupDownOnApply: boolean;
  listSpaced: boolean;
  /** 접수를 받되 처리(발급)불가로 둔다. */
  refuse: boolean;
  /** 접수를 받되 처리 중으로 둔다. */
  hold: boolean;
  /** 창을 연 쪽이 없는 탭(실행 탭)의 처리결과 조회를 홈택스 스크립트가 곧바로 다른 메뉴(발급 목록조회)로 옮긴다(실화면 2026-12-22 납부내역증명). 조회 팝업은 그대로. */
  moveResult: boolean;
  /** 양식 제목이 앱이 아는 것과 다르다. 앱은 채우지 않고 사장님에게 창을 맡긴다. */
  formChanged: boolean;
  /** 홈택스 시계가 이 PC 시계보다 이만큼 빠르다(접수일시와 응답의 Date 머리글). */
  clockMs: number;
  supplier: { bizNo: string; name: string };
}

export interface CertFixture {
  origin: string;
  records: CertRecord[];
  /** 처리결과 조회 화면을 연 횟수. */
  lists: () => number;
  /** 마지막 신청을 받은 뒤 처리결과 조회 화면을 연 횟수. */
  listsAfterApply: () => number;
  /** 원본 PDF 요청(ClipAndMarkAny.jsp ClipID=R08) 기록. */
  originals: Array<{ receiptNo: string; uid: string; endNum: number }>;
  /** [출력] → 「예」로 뷰어를 연 접수번호(연 차례대로). */
  prints: string[];
  posts: () => number;
  knobs: CertKnobs;
  close(): Promise<void>;
}

const PURPOSES = ['입찰, 계약용', '수금용', '관공서제출용', '대출용', '여권또는비자신청용', '건강보험·국민연금공단제출용', '금융기관제출용', '신용카드발급용', '기타'];
const SUBMIT_TO = ['금융기관', '관공서', '조합/협회', '거래처', '학교', '외교부/재외공관/재외동포청', '기타'];
const H04_PURPOSES = ['대금수령', '관공서 제출', '금융기관 제출', '입찰 참가', '해외이주', '기타'];
const H04_SUBMIT_TO = ['관공서', '금융기관', '공공기관', '기타'];
const YEARS = ['2026', '2025', '2024', '2023'];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtBiz = (b: string) => `${b.slice(0, 3)}-${b.slice(3, 5)}-${b.slice(5)}`;
const select = (id: string | null, label: string, name: string, options: readonly string[], extra = '') =>
  `<label${id ? ` for="${id}"` : ''}>${esc(label)}</label><select ${id ? `id="${id}" ` : ''}name="${name}" aria-label="${esc(label)}" ${extra}><option value="">선택</option>${options.map((o, i) => `<option value="${String(i + 1).padStart(2, '0')}">${esc(o)}</option>`).join('')}</select>`;
const radios = (id: string, label: string, name: string, options: readonly string[], checked: string) =>
  `<label for="${id}_input_0">${esc(label)}</label><div id="${id}" title="${esc(label)}">${options.map((o, i) => `<input type="radio" id="${id}_input_${i}" name="${name}" value="${i}" title="${esc(o)}"${o === checked ? ' checked' : ''}><label for="${id}_input_${i}">${esc(o)}</label>`).join('')}</div>`;
const disp = (id: string, value: string) => `<p id="${id}">${esc(value)}</p>`;
const shown = (label: string, value: string, id?: string) => `<label>${esc(label)} <input type="text" readonly ${id ? `id="${id}" ` : ''}aria-label="${esc(label)}" value="${esc(value)}"></label>`;
const page = (body: string, crumb = '') => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>국세청 홈택스</title></head><body><div id="mf_wrap"><a id="mf_wfHeader_hdGroup001" href="/">국세청 홈택스</a>${crumb ? `<strong id="mf_wfHeader_spn_third">${esc(crumb)}</strong>` : ''}<main aria-label="홈택스"><a href="/">홈</a>${body}</main></div></body></html>`;

const openLayer = (name: string, id?: string) => `<button type="button"${id ? ` id="${id}"` : ''} onclick="document.getElementById('mf_txppWframe_UTECAAA0A016').hidden = false">${name}</button>`;

const REFUSED_MENU = `<div id="mf_txppWframe" class="w2pageFrame"></div>
    <div id="mf_wfHeader_info7" class="w2window w2popup_window" hidden><h2>알림</h2><p id="mf_wfHeader_info7_wframe_tbx_message">해당 화면은 개인사업자는 이용할 수 없습니다.</p>
      <input type="button" id="mf_wfHeader_info7_wframe_btn_close" class="w2trigger btn_close" value="닫기" onclick="location.href = '/'"></div>
    <script>setTimeout(() => { document.getElementById('mf_wfHeader_info7').hidden = false; }, 800);</script>`;

function certForm(doc: Doc, k: CertKnobs): string {
  if (k.personal) return page(REFUSED_MENU);
  const title = k.formChanged ? '민원 신청' : FORM_TITLE[doc];
  const docName = CERT_DOC_NAME[doc];
  const layer = '<div id="mf_txppWframe_UTECAAA0A016" class="w2window w2popup_window" hidden><p>' + esc(CERT_DOC_NAME[doc]) + '작성이 완료되었어요. 신청하시겠습니까?</p>'
    + '<button type="button" id="mf_txppWframe_UTECAAA0A016_wframe_btn_cncl" onclick="this.parentElement.hidden = true">취소</button>'
    + '<button type="submit" id="mf_txppWframe_UTECAAA0A016_wframe_btn_sbms">신청하기</button></div>';
  if (doc === 'H-04') {
    return page(`<div id="mf_txppWframe"><h2>${esc(title)}</h2><form aria-label="${esc(title)}" method="post" action="/cert/issue"><input type="hidden" name="doc" value="H-04">
      ${shown('사업자등록번호', fmtBiz(k.supplier.bizNo))}${shown('민원명', docName)}${shown('상호', k.supplier.name)}
      ${select(null, '사용용도', 'purpose', H04_PURPOSES)}${select(null, '제출처', 'submitTo', H04_SUBMIT_TO)}
      <label>주민등록번호 공개여부 <select name="rrn" aria-label="주민등록번호 공개여부"><option value="N">공개안함</option><option value="Y">공개</option></select></label>
      <label>발급부수 <input type="number" name="copies" aria-label="발급부수" value="1"></label>
      ${openLayer('신청하기')}${layer}</form></div>`);
  }
  const extra: string[] = [];
  if (doc === 'H-08') {
    extra.push(
      select('mf_txppWframe_sbx_txnrmStrtYear', '과세기간 시작년도', 'startYear', YEARS),
      select('mf_txppWframe_sbx_strtHt', '과세기간 시작년도 분기', 'startHalf', ['1기', '2기']),
      select('mf_txppWframe_sbx_txnrmEndYear', '과세기간 종료년도', 'endYear', YEARS),
      select('mf_txppWframe_sbx_endHt', '과세기간 종료년도 분기', 'endHalf', ['1기', '2기']),
      select('mf_txppWframe_sbx_bmanOfbDt', '발급희망개업일자', 'openDate', ['2020-03-02']),
    );
  }
  if (doc === 'H-09') {
    extra.push(
      `<label for="mf_txppWframe_ibx_txyr">과세년도</label><input type="text" id="mf_txppWframe_ibx_txyr" name="fiscalYear" aria-label="과세년도" placeholder="YYYY">`,
      `<select id="mf_txppWframe_selectbox1" name="openDate" title="개업일자" hidden><option value="">-선택-</option></select>`,
    );
  }
  const submit = (doc === 'H-08' ? openLayer('신청하기', 'mf_txppWframe_btn_apln') : openLayer('작성완료', 'mf_txppWframe_btn_wrtCmpl')) + layer;
  return page(`<div id="mf_txppWframe"><h2>${esc(title)}</h2><form aria-label="${esc(title)}" method="post" action="/cert/issue"><input type="hidden" name="doc" value="${doc}">
    ${disp('mf_txppWframe_pfm_UTECAAA0Z001_tbx_cvaAplnBscBsno', fmtBiz(k.supplier.bizNo))}${disp('mf_txppWframe_pfm_UTECAAA0Z001_tbx_cvaAplnBscTnm', k.supplier.name)}
    ${radios('mf_txppWframe_rad_englCvaAplnYn', '발급유형', 'lang', ['한글증명', '영문증명'], '한글증명')}
    ${select('mf_txppWframe_sbx_cvaDcumUseUsgCd', '사용용도', 'purpose', PURPOSES)}
    ${select('mf_txppWframe_sbx_cvaDcumSbmsOrgnClCd', '제출처', 'submitTo', SUBMIT_TO)}
    ${radios('mf_txppWframe_pfm_UTECAAA0Z002_rad_cvaAplnRecptResNoOpYn', '주민등록번호 공개여부', 'rrn', ['공개', '비공개'], '')}
    ${select('mf_txppWframe_pfm_UTECAAA0Z002_sbx_cvaAplnRecptMthd', '수령방법', 'receive', ['인터넷발급(프린터출력)', '우편'], 'onchange="document.getElementById(\'mf_txppWframe_pfm_UTECAAA0Z002_sbx_cvaAplnRecptIsnHopeQty\').disabled = !this.value"')}
    ${select('mf_txppWframe_pfm_UTECAAA0Z002_sbx_cvaAplnRecptIsnHopeQty', '발급희망수량', 'copies', ['1매', '2매'], 'disabled')}
    ${extra.join('')}${submit}</form></div>`, docName);
}

function home(): string {
  return page(`<nav><span role="link" tabindex="0">증명·등록·신청</span> <span role="link" tabindex="0">민원증명(발급)</span>
    <a href="/websquare/websquare.html?w2xPath=/ui/pp/index_pp.xml&tmIdx=43&tm2lIdx=4315010000&tm3lIdx=4315011800">${CERT_DOC_NAME['H-09']}</a></nav>`);
}

const REPORT_KEY = (no: string) => `rk${no.replace(/[^0-9]/g, '').padStart(35, '0')}`;

/** 한국 시각 「YYYY-MM-DD HH:mm:ss」. */
export const kstStamp = (ms = Date.now()): string => new Date(ms + 9 * 3_600_000).toISOString().slice(0, 19).replace('T', ' ');
const PAGE_ROWS = 10;

/**
 * 민원신청 처리결과 조회(실화면 2026-12-22 녹화 5개): 열자마자 최근 1주일 신청을 최근 것부터 10건 그린다. 그리기 전에 「없음」 상자가 aria-hidden 없이 잠깐 보인다.
 * 거절된 신청도 처리상태는 처리완료이고 행 단추만 「처리(발급)불가」다. 원본을 받으면 발급 수량이 0/1에서 1/1이 된다. 처리 중인 행의 모양은 녹화가 없어 단추 없는 「접수」로 둔다.
 */
function lookupPage(records: readonly CertRecord[], spaced: boolean, move: boolean): string {
  const data = JSON.stringify([...records].reverse().map((r) => {
    const name = LIST_NAME[r.doc] ?? r.docName;
    return { n: spaced ? name : name.replace(/\s/g, ''), no: r.receiptNo, at: r.receivedAt, status: r.processing ? '접수' : '처리완료', action: r.processing ? '' : r.refused ? '처리(발급)불가' : '출력', issued: r.processing || r.refused ? '' : `${r.printed ? 1 : 0}/1` };
  })).replace(/</g, '\\u003c');
  return page(`<div id="mf_txppWframe"><h2>민원신청 처리결과 조회</h2>
    <p><span>총</span> <strong id="mf_txppWframe_tbx_totalCnt">0</strong><span>건</span><span>의 검색 결과가 있습니다.</span></p>
    <ul id="mf_txppWframe_gen_cvaInf"></ul>
    <div id="mf_txppWframe_grp_noData"><p>조회된 내역이 없습니다.</p></div>
    <div id="mf_txppWframe_UTECAAP0A024" class="w2window w2popup_window" hidden><p>국세증명 위·변조 방지를 위한 경고 안내문 증명서를 발급하시겠습니까?</p>
      <input type="button" id="mf_txppWframe_UTECAAP0A024_wframe_btn_yes" value="예"><input type="button" id="mf_txppWframe_UTECAAP0A024_wframe_btn_no" value="아니요"></div>
    <div id="msg" role="dialog" aria-label="알림" hidden></div></div>
    <script>
    const DATA = ${data};
    let pending = null;
    const draw = () => {
      const gen = document.getElementById('mf_txppWframe_gen_cvaInf');
      gen.innerHTML = '';
      DATA.slice(0, ${PAGE_ROWS}).forEach((r, i) => {
        const id = (k) => 'mf_txppWframe_gen_cvaInf_' + i + '_' + k;
        const card = document.createElement('li');
        card.id = 'mf_txppWframe_wq_uuid_' + (1576 + i * 33);
        const cell = (tag, k, v) => { const e = document.createElement(tag); e.id = id(k); e.textContent = v; card.append(e); return e; };
        cell('span', 'spa_rowNum', String(i + 1));
        cell('strong', 'tbx_cvaKndNm', r.n);
        Object.assign(cell('a', 'tbx_rcatNo', r.no), { href: 'javascript:', title: '새창열림' });
        cell('span', 'btn_cvaTrtStatCdNm', r.status);
        const m = document.createElement('span'); m.textContent = '접수방법 :'; card.append(m);
        cell('span', 'tbx_rcatMthd', '인터넷');
        cell('span', 'tbx_rcatDtm', r.at);
        cell('span', 'tbx_cerpIsnQty', r.issued);
        const b = document.createElement('input'); b.type = 'button'; b.id = id('btn_cvaDcumGranMthdNm'); b.value = r.action;
        if (r.action === '출력') b.addEventListener('click', () => { pending = r.no; document.getElementById('mf_txppWframe_UTECAAP0A024').hidden = false; });
        card.append(b);
        gen.append(card);
      });
      document.getElementById('mf_txppWframe_tbx_totalCnt').textContent = String(DATA.length);
      const none = document.getElementById('mf_txppWframe_grp_noData');
      none.hidden = DATA.length > 0;
      none.setAttribute('aria-hidden', String(DATA.length > 0));
    };
    document.getElementById('mf_txppWframe_UTECAAP0A024_wframe_btn_yes').addEventListener('click', async () => {
      document.getElementById('mf_txppWframe_UTECAAP0A024').hidden = true;
      const r = await fetch('/cert/print?no=' + encodeURIComponent(pending), { method: 'POST' });
      if (r.status !== 200) { const m = document.getElementById('msg'); m.textContent = '이미 발급이 완료되었습니다.'; m.hidden = false; return; }
      const name = 'reportPopup_0';
      window.open('about:blank', name, 'width=900,height=900');
      const f = document.createElement('form'); f.method = 'post'; f.action = '/serp/clipreport.do'; f.target = name;
      const p = document.createElement('input'); p.type = 'hidden'; p.name = 'no'; p.value = pending; f.append(p);
      document.body.append(f); f.submit(); f.remove();
    });
    if (${move} && !window.opener) {
      setTimeout(() => {
        document.getElementById('mf_wfHeader_spn_third').textContent = '발급 목록조회';
        document.getElementById('mf_txppWframe').innerHTML = '<h2>발급 목록조회</h2><p>전자세금계산서 발급 목록</p>';
      }, 200);
    } else setTimeout(draw, 150);
    </script>`, '민원신청 처리결과 조회');
}

/**
 * ClipReport4 뷰어 흉내. 실제 clipreport.js(1.0.0.596)처럼 m_reportHashMap은 처음부터 함수 객체이고,
 * 리포트를 받은 뒤 m_reportHashMap[uid]에 Report(m_uid, m_pageCount, prototype.getTotalPageCount)를 넣는다. 쪽수는 조금 뒤에 채워진다.
 */
function viewerPage(no: string, pages: number): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>ClipReport4</title></head><body><div id="report">증명서 보기</div><script>
  var m_reportHashMap = function () {};
  function Report() { this.m_uid = null; this.m_pageCount = 0; this.m_reportKey = '{"status":true}'; }
  Report.prototype.getTotalPageCount = function () { return this.m_pageCount; };
  setTimeout(() => {
    const r = new Report();
    r.m_uid = ${JSON.stringify(REPORT_KEY(no))};
    m_reportHashMap[r.m_uid] = r;
    setTimeout(() => { r.m_pageCount = ${pages}; }, 200);
  }, 300);
  </script></body></html>`;
}

/** 원본 서류 PDF 흉내(글자 층에 접수번호). */
export function certOriginalPdf(no: string, pages: number): Buffer {
  return Buffer.from(`%PDF-1.4\n% MarkAny Secure document (2D Barcode)\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count ${pages}>>endobj\n% 발급번호 ${no}\ntrailer<</Root 1 0 R>>\n%%EOF\n`, 'utf8');
}

const optionAt = (options: readonly string[], v: string | undefined) => (v ? (options[Number(v) - 1] ?? v) : '');
/** 원본 서류에 찍히는 글(공식 서식의 칸 이름). 값은 신청 양식 그대로이고 번호는 지어낸 것이다. */
export function certPaperText(r: CertRecord, supplier: { bizNo: string; name: string }): string {
  const shown = r.values.rrn === '0' || r.values.rrn === 'Y';
  const day = (y: string, half: string, end: boolean) => (half === '1기' ? (end ? `${y}년 06월 30일` : `${y}년 01월 01일`) : end ? `${y}년 12월 31일` : `${y}년 07월 01일`);
  const v = r.values;
  if (r.doc === 'H-04') {
    const use = v.purpose ? optionAt(H04_PURPOSES, v.purpose) : '';
    const boxes = ['대금수령', '해외이주', '기타'].map((x) => `[${x === use || (x === '기타' && !['', '대금수령', '해외이주'].includes(use)) ? '√' : ' '}] ${x}`).join(' ');
    return `납세증명서 성명(상호) ${supplier.name} 납세자 주민등록번호(사업자등록번호) ${fmtBiz(supplier.bizNo)} 증명서의 사용목적 ${boxes} 유효기간 접수번호 ${r.receiptNo} 가나세무서장`;
  }
  const body = r.doc === 'H-09' && v.fiscalYear ? `사업연도 ${v.fiscalYear}년 01월 01일 ~ ${v.fiscalYear}년 12월 31일`
    : r.doc === 'H-08' && v.startYear ? `과세기간 ${day(optionAt(YEARS, v.startYear), optionAt(['1기', '2기'], v.startHalf), false)} 부터 ${day(optionAt(YEARS, v.endYear), optionAt(['1기', '2기'], v.endHalf), true)} 까지` : '';
  return `${r.docName} 상호 ${supplier.name} 사업자등록번호 ${fmtBiz(supplier.bizNo)} 주민(법인)등록번호 990101-${shown ? '1234567' : '*******'} ${body} 접수번호 ${r.receiptNo} 국세청장`;
}

export async function startCertFixture(o: { supplier: { bizNo: string; name: string } }): Promise<CertFixture> {
  const records: CertRecord[] = [];
  const originals: CertFixture['originals'] = [];
  const prints: string[] = [];
  let posts = 0;
  let lists = 0;
  let listsAtApply = 0;
  let seq = 0;
  const knobs: CertKnobs = { personal: false, failIssue: false, lookupDown: false, lookupDownOnApply: false, listSpaced: false, refuse: false, hold: false, moveResult: false, formChanged: false, clockMs: 0, supplier: o.supplier };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    res.setHeader('date', new Date(Date.now() + knobs.clockMs).toUTCString());
    const send = (code: number, html: string) => {
      res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
    };
    if (req.method === 'GET' && url.pathname === '/') return send(200, home());
    if (req.method === 'GET' && url.pathname === '/websquare/websquare.html') {
      const code = url.searchParams.get('tm3lIdx') ?? '';
      if (!code) return send(200, home());
      if (code === LOOKUP_MENU) lists++;
      if (code === LOOKUP_MENU) return knobs.lookupDown ? send(503, page('<p>잠시 후 다시 이용해 주세요.</p>')) : send(200, lookupPage(records, knobs.listSpaced, knobs.moveResult));
      const doc = (CERT_MENU as Record<string, Doc | undefined>)[code];
      return doc ? send(200, certForm(doc, knobs)) : send(404, page('<p>없는 화면</p>'));
    }
    if (req.method === 'GET' && url.pathname === '/cert/doc') return send(200, page('<div role="document" aria-label="납세증명서">납세증명서(가상)</div>'));
    const readBody = (fn: (f: URLSearchParams) => void) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => fn(new URLSearchParams(body)));
    };
    const pagesOf = (r: CertRecord) => (r.doc === 'H-09' ? 3 : 1);
    if (req.method === 'POST' && url.pathname === '/cert/print') {
      const rec = records.find((r) => r.receiptNo === url.searchParams.get('no'));
      if (!rec) return send(404, '');
      if (rec.printed > 0) return send(409, '');
      rec.printed++;
      prints.push(rec.receiptNo);
      return send(200, '');
    }
    if (req.method === 'POST' && url.pathname === '/serp/clipreport.do') {
      return readBody((f) => {
        const rec = records.find((r) => r.receiptNo === f.get('no'));
        return rec ? send(200, viewerPage(rec.receiptNo, pagesOf(rec))) : send(404, page('<p>없는 증명</p>'));
      });
    }
    if (req.method === 'POST' && url.pathname === '/serp/ClipReport4/ClipAndMarkAny.jsp') {
      return readBody((f) => {
        const rec = records.find((r) => REPORT_KEY(r.receiptNo) === f.get('uid') && f.get('clipUID') === f.get('uid'));
        const opt = JSON.parse(f.get('optionValue') ?? '{}') as { endNum?: number };
        if (!rec || f.get('ClipID') !== 'R08' || f.get('print') !== 'print' || rec.printed !== 1) {
          res.writeHead(400, { 'content-type': 'text/html' });
          return res.end('<html>오류</html>');
        }
        originals.push({ receiptNo: rec.receiptNo, uid: f.get('uid') ?? '', endNum: opt.endNum ?? 0 });
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(certOriginalPdf(rec.receiptNo, pagesOf(rec)));
      });
    }
    if (req.method === 'POST' && url.pathname === '/cert/issue') {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString('utf8')));
      req.on('end', () => {
        posts++;
        const f = new URLSearchParams(body);
        const doc = f.get('doc') as Doc | null;
        if (!doc || !(doc in CERT_DOC_NAME)) return send(400, page('<p>잘못된 요청</p>'));
        if (knobs.failIssue) return send(200, page('<div id="errorDialog" role="alert">발급에 실패했습니다. 잠시 후 다시 신청해 주세요.</div>'));
        listsAtApply = lists;
        if (knobs.lookupDownOnApply) Object.assign(knobs, { lookupDown: true, lookupDownOnApply: false });
        const receiptNo = `2026-${String(++seq).padStart(6, '0')}`;
        records.push({ doc, docName: CERT_DOC_NAME[doc], receiptNo, receivedAt: kstStamp(Date.now() + knobs.clockMs), values: Object.fromEntries([...f].filter(([k]) => k !== 'doc')), printed: 0, ...(knobs.refuse ? { refused: true } : {}), ...(knobs.hold ? { processing: true } : {}) });
        if (doc === 'H-04') return send(200, page(`<section aria-label="민원신청 결과"><p>신청이 접수되었습니다.</p><button type="button" onclick="location.href='/cert/doc'">출력</button></section>`));
        return send(200, page('<p>신청이 접수되었습니다.</p>'));
      });
      return;
    }
    send(404, page('<p>없는 화면</p>'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    records,
    originals,
    prints,
    posts: () => posts,
    lists: () => lists,
    listsAfterApply: () => lists - listsAtApply,
    knobs,
    close: () => new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    }),
  };
}
