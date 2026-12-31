import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { inflateRawSync } from 'node:zlib';
import { emptyReport, REPORT_CLIENT, reportAct, type FakeReportData, type FakeReportKnobs } from './hometax-fake-report.ts';

export interface FakeInvoice {
  etan: string;
  wrtDt: string;
  dmnrTxprDscmNo: string;
  tnmNm: string;
  rprsFnm: string;
  lsatNm: string;
  totaAmtStr: string;
  sumSplCftStr: string;
  sumTxamtStr: string;
  dmnrEmail: string;
  dmnrAdr?: string;
  rmrk?: string;
  visibleAt: number;
  /** 수정분이면 당초 승인번호(목록 종류 칸은 '수정'). */
  amendOf?: string;
  /** 첫 품목의 수량과 단가. */
  lsatQty?: string;
  lsatUtprc?: string;
  /** 발급일(YYYY-MM-DD). 없으면 오늘 발급한 것으로 본다. */
  isnDt?: string;
}

export interface FakeRequest {
  seq: number;
  at: number;
  host: string;
  method: string;
  path: string;
  actionId: string | null;
  screenId: string | null;
}

export interface FakeKnobs extends FakeReportKnobs {
  renderDelayMs: number;
  xhrDelayMs: number;
  /** 공급가액이나 세액 칸을 떠난 뒤 홈택스가 세액과 합계를 다시 셀 때까지 걸리는 시간. 0이면 바로 센다. */
  sumDelayMs: number;
  registry: Record<string, string>;
  /** 등록번호 [확인]이 정상일 때 홈택스가 공급받는자 성명·사업장 칸에 채우는 등록 값(등록번호별). */
  lookup: Record<string, { repName?: string; address?: string }>;
  tamperPreview: boolean;
  hangC05: boolean;
  listLagMs: number;
  /** 목록 화면 자료에 당초 승인번호 열이 없다(홈택스가 화면을 바꾼 것을 흉내 낸다). */
  noAmendLink?: boolean;
  /** 발급목록 조회 요청이 실패한다(500). 화면 표는 비어 보인다. */
  listDown: boolean | number;
  /** 발급목록 조회 요청에 답하기 직전마다 부른다. 조회하는 사이 다른 곳에서 발급한 것을 흉내 낸다. */
  onList: (() => void) | null;
  mail: 'done' | 'sending';
  syncConfirmAlert: boolean;
  fieldLabels: boolean;
  certPassword: string;
  signPassword?: string;
  certPwType: 'password' | 'masked_text';
  certs: Array<{ cn: string; policy: string; expires?: string }>;
  certNoticePopup: boolean;
  mainNotice: boolean;
  realLoginNav: boolean;
  /** 인증서 창 [하드디스크/이동식] 드라이브 메뉴. 첫 항목에 인증서가 있다. 맥은 HardDisk, 한국어 Windows는 "로컬 디스크 (C:)"(1214b 실기기). */
  drives: string[];
  maintenance: boolean;
  /** 건별발급 화면에서 다른 메뉴를 누르면 떠날지 묻는다(취소하면 그대로 있다). 실화면이 묻는지는 모른다. */
  leaveAsk: boolean;
  /** 수정발급 미리보기의 [발급하기]가 이 글로 한 번 더 묻는다(취소하면 아무것도 보내지 않는다). 앱이 모르는 물음을 흉내 낸다. */
  amendAsk?: string;
  /** 일괄발급: 이 줄(1부터)의 공급받는자가 폐업이라 [일괄발급] 때 줄 확인창이 뜬다(취소하면 그 줄이 빠진다). */
  bulkClosedRow: number;
  /** 일괄발급: 변환할 때 이 줄(1부터)의 공급가액을 1원 바꾼다(변환 목록 대조가 잡아야 한다). */
  bulkTamperRow: number;
  /** 화면과 목록과 답의 시각이 쓰는 오늘(KST). null이면 요청이 온 날 */
  today: string | null;
}

export interface HometaxFake {
  origin: string;
  teetOrigin: string;
  knobs: FakeKnobs;
  state: {
    loggedIn: boolean;
    ssoPending: boolean;
    stage: 'idle' | 'cert' | 'signed' | 'issued' | 'cancelled';
    invoices: FakeInvoice[];
    lastScreen: { screen: string; at: number } | null;
    /** 발급 화면이 작성일자 기본값으로 쓴 KST 날짜. */
    issueDay: string | null;
    certAt: number;
    certActedAt: number;
    certUses: Array<{ mode: 'login' | 'sign'; how: 'typed' | 'human'; cn: string }>;
    wrongPw: number;
    noticeOpened: number;
    noticeClosed: number;
    layerShown: number;
    layerClosed: number;
    /** 월 리포트 조회 화면 자료(hometax-fake-report.ts) */
    report: FakeReportData;
  };
  /** 지금 로그인된 사업자. */
  supplier: typeof SUPPLIER;
  login(): void;
  cert(action: 'confirm' | 'cancel'): void;
  requests(): FakeRequest[];
  /** 일괄발급 화면에 올라온 파일마다 줄 수. */
  bulkUploads(): number[];
  close(): Promise<void>;
}

const W2 = '/websquare/websquare.html';
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export function kstToday(now = Date.now()): string {
  const d = new Date(now + 9 * 3600_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

type Screen = 'main' | 'login' | 'issue' | 'list' | 'mail' | 'amend' | 'bulk' | 'cashIn' | 'cashOut' | 'cardSales' | 'bizCard' | 'partners';

function screenOf(q: URLSearchParams, loggedIn: boolean, realLoginNav = false): Screen {
  const menu = q.get('menuCd');
  const m3 = q.get('tm3lIdx');
  let s: Screen = 'main';
  if (menu === 'index3') s = realLoginNav ? 'main' : 'login';
  else if (menu === 'UTEETBAA01' || m3 === '4601010100') s = 'issue';
  else if (menu === 'UTEETBDA01' || m3 === '4609050100') s = 'list';
  else if (menu === 'UTEETBAB16' || m3 === '4601030100') s = 'mail';
  else if (menu === 'UTEETBAA28' || m3 === '4601010400') s = 'amend';
  else if (menu === 'UTEETBAA77' || m3 === '4601010500') s = 'bulk';
  else if (m3 === '4606010100') s = 'cashIn';
  else if (m3 === '4605010100') s = 'cashOut';
  else if (m3 === '4607010000') s = 'cardSales';
  else if (m3 === '4608020100') s = 'bizCard';
  else if (m3 === '4601020100') s = 'partners';
  if (!loggedIn && s !== 'main' && s !== 'login') return realLoginNav ? 'main' : 'login';
  return s;
}

const SUPPLIER = { bizNo: '1234567891', name: '가나다컴퍼니', rep: '김대표', addr: '서울특별시 가짜구 가짜로 1', bizType: '서비스', item: '소프트웨어', emailId: 'tax', emailDomain: 'ganada.example' };

function page(cfg: Record<string, unknown>): string {
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>국세청 홈택스</title>
<style>
body{font-family:sans-serif;margin:0}.w2window{position:absolute;top:40px;left:40px;background:#fff;border:1px solid #333;padding:8px;z-index:1000;min-width:500px}
#dscertContainer{display:none}.proc{display:none;position:fixed;top:45%;left:45%}
</style></head><body>
<div id="mf_wrap"></div>
<div id="mf_mf_wq_uuid_${cfg.uuid}_wq_processMsgComp" class="proc" style="display:block">처리중입니다</div>
<div id="dscertContainer"><iframe id="dscert" src="about:blank" title="" style="width:0;height:0;border:0"></iframe></div>
<div id="csContainer"><iframe id="startCs" src="about:blank" style="width:0;height:0;border:0"></iframe></div>
<iframe id="mf_txppIframe" src="about:blank" style="width:0;height:0;border:0"></iframe>
<script>const C = ${JSON.stringify(cfg)};</script>
<script>${CLIENT}</script></body></html>`;
}

const CLIENT = String.raw`
(() => {
  const P = 'mf_txppWframe_';
  const $ = (id) => document.getElementById(id);
  const wrap = $('mf_wrap');
  // 처리 중 표시: id 가운데 uuid가 로드마다 바뀐다(실화면 #mf_mf_wq_uuid_*_wq_processMsgComp). 첫 화면을 그리는 동안에도 보인다.
  const proc = document.querySelector('[id$="_wq_processMsgComp"]');
  let busy = 0;
  const uuid = () => 'wq_uuid_' + (1000 + Math.floor(Math.random() * 9000));
  function call(path, body) {
    busy++; proc.style.display = 'block';
    return new Promise((res) => {
      const x = new XMLHttpRequest();
      x.open('POST', C.teet + path);
      x.setRequestHeader('content-type', 'application/json; charset=UTF-8');
      x.onload = () => { busy--; if (!busy) proc.style.display = 'none'; try { res(JSON.parse(x.responseText)); } catch { res({}); } };
      x.onerror = () => { busy--; if (!busy) proc.style.display = 'none'; res({ error: true }); };
      x.send(JSON.stringify(body || {}));
    });
  }
  const perm = (screenId) => call('/permission.do?screenId=' + screenId, {});
  const act = (actionId, screenId, body, popup) => call('/wqAction.do?actionId=' + actionId + '&screenId=' + screenId + '&popupYn=' + (popup ? 'true' : 'false') + '&realScreenId=', body);
  const comma = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const later = (f) => { if (C.sumDelayMs) setTimeout(f, C.sumDelayMs); else f(); };
  const digits = (s) => String(s || '').replace(/[^0-9]/g, '');
  const bizFmt = (d) => d.length === 10 ? d.slice(0, 3) + '-' + d.slice(3, 5) + '-' + d.slice(5) : d;
  const menuUrl = (extra) => location.pathname + '?w2xPath=/ui/pp/index_pp.xml' + extra;

  function openCertWin(mode) {
    const box = $('dscertContainer');
    const f = $('dscert');
    box.style.cssText = 'display:block;position:fixed;z-index:100010;top:0;left:0;width:100%;height:100%';
    f.removeAttribute('sandbox'); // 실화면처럼 같은 출처 iframe(금고가 같은 프로세스 하위 프레임으로 닿는다)
    f.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
    f.src = '/MagicLine4XML/ML4Web/Child.html?lgUrl=' + location.host + '&mode=' + mode + '&random=' + Math.random().toString(36).slice(2);
  }
  let checked = null;
  function header() {
    const t = checked === false ? '로그인' : '로그아웃';
    return '<header id="mf_wfHeader_hdGroup000"><a id="mf_wfHeader_hdGroup001" title="국세청 홈택스" href="' + menuUrl('') + '">국세청 홈택스 HomeTax</a> ' +
      '<ul class="top_info"><li id="mf_wfHeader_memUserInfo"' + (checked ? '' : ' style="display:none"') + '><p><span id="mf_wfHeader_memUserTxt">' + (checked ? '<em class="txt_blue" id="tmpUsrNm">가나다컴퍼니</em> ' : '') + '</span></p></li>' +
      '<li id="mf_wfHeader_nonMemUserInfo" style="display:none"><p><span id="mf_wfHeader_nonMemUserTxt"></span><span>:비회원으로 로그인 되었습니다.</span></p></li>' +
      '<li><a id="mf_wfHeader_group1502" href="#"' + (checked ? '' : ' style="display:none"') + '>회원정보조회</a></li> ' +
      '<li><a id="mf_wfHeader_group1503" href="javascript:void(0);" title="' + t + '">' + (checked === null ? '<span class="w2textbox ">로그아웃</span>' : t) + '</a></li></ul>' +
      ' <nav style="display:none"' + (C.leaveAsk && C.screen === 'issue' ? ' onclick="return confirm(this.title)" title="작성 중인 내용이 없어집니다. 이동하시겠습니까?"' : '') + '><a id="menuAtag_4601010100" href="' + menuUrl('&tmIdx=46&tm2lIdx=4601000000&tm3lIdx=4601010100') + '">전자(세금)계산서 건별발급</a>' +
      ' <a id="menuAtag_4601010400" href="' + menuUrl('&tmIdx=46&tm2lIdx=4601000000&tm3lIdx=4601010400') + '">전자(세금)계산서 수정발급</a>' +
      ' <a id="menuAtag_4601010500" href="' + menuUrl('&tmIdx=46&tm2lIdx=4601000000&tm3lIdx=4601010500') + '">전자(세금)계산서 일괄발급</a>' +
      ' <a id="menuAtag_4609050100" href="' + menuUrl('&tmIdx=46&tm2lIdx=4609000000&tm3lIdx=4609050100') + '">발급 목록조회</a>' +
      ' <a id="menuAtag_4606010100" href="' + menuUrl('&tmIdx=46&tm2lIdx=4606000000&tm3lIdx=4606010100') + '">현금영수증 매출내역 조회</a>' +
      ' <a id="menuAtag_4605010100" href="' + menuUrl('&tmIdx=46&tm2lIdx=4605000000&tm3lIdx=4605010100') + '">현금영수증 매입내역(지출증빙) 조회</a>' +
      ' <a id="menuAtag_4607010000" href="' + menuUrl('&tmIdx=46&tm2lIdx=4607000000&tm3lIdx=4607010000') + '">신용카드, 판매(결제)대행 매출자료 조회</a>' +
      ' <a id="menuAtag_4608020100" href="' + menuUrl('&tmIdx=46&tm2lIdx=4608000000&tm3lIdx=4608020100') + '">매입세액 공제 확인/변경</a>' +
      ' <a id="menuAtag_4601020100" href="' + menuUrl('&tmIdx=46&tm2lIdx=4601020000&tm3lIdx=4601020100') + '">전자(세금)계산서 거래처 관리</a></nav></header>';
  }
  const sessionCheck = () => fetch('/_fx/session').then((r) => r.json()).then((s) => {
    checked = s.loggedIn;
    $('mf_wfHeader_hdGroup000').outerHTML = header();
  });
  const show = (name) => { C.screen = name; fetch('/_fx/screen?s=' + name + '&d=' + C.today); screens[name](); };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#mf_wfHeader_group1503')) return;
    e.preventDefault();
    if (!checked) show('login');
  });

${REPORT_CLIENT}
  const screens = {
    main() {
      if (C.loggedIn && !/menuCd=index4/.test(location.search)) history.replaceState(null, '', menuUrl('&menuCd=index4'));
      document.title = '국세청 홈택스 - 메인';
      wrap.innerHTML = header() + '<div id="mf_txppWframe"><p>국세청 홈택스에 오신 것을 환영합니다.</p></div>';
    },
    login() {
      if (!/menuCd=index3/.test(location.search)) history.replaceState(null, '', menuUrl('&menuCd=index3'));
      document.title = '국세청 홈택스 - 로그인';
      const tab = (id, t) => '<a id="' + P + id + '" role="button" href="#">' + t + '</a> ';
      wrap.innerHTML = header() + '<div id="mf_txppWframe"><div>' + tab('anchor13', '공동·금융 인증') + tab('anchor1412', '사업자용 간편인증 (민간인증서)') + tab('anchor14', '개인용 간편인증 (민간인증서)') +
        tab('anchor15', '아이디 로그인') + tab('anchor17', '생체(얼굴·지문) 인증') + tab('anchor19', '비회원 로그인') + '</div>' +
        '<p>공동·금융인증서로 로그인하려면 해당 인증서가 홈택스에 사전등록되어 있어야 합니다</p>' +
        '<a id="' + P + 'anchor22" role="button" href="#" title="공동·금융인증서 새창열림">공동·금융인증서</a> <a id="' + P + 'anchor50" role="button" href="#">사업자용 간편인증(민간인증서)</a>' +
        '<p>개인정보보호를 위하여 홈택스 서비스를 이용하신 후 반드시 [로그아웃]을 하시기 바랍니다.</p></div>';
      // [공동·금융인증서] → 인증서 창(dscert, 로그인 모드). 비밀번호가 맞으면 이 화면에 머무는 동안 로그인이 끝나고 그 자리에서 메인을 그린다.
      // 사람이 다른 길로 로그인을 마쳐도(시험: fx.login()) 메인을 그린다. 공동인증서 로그인 실화면은 캡처 전이라 창 모양은 발급 서명 창과 같다고 둔다(가정).
      $(P + 'anchor22').onclick = (e) => {
        e.preventDefault();
        // 실화면: 새 창(안내 팝업)도 같이 뜬다. 닫히면 서버에 알린다(시험이 닫혔는지 본다).
        if (C.notice) {
          const w = window.open('/pp/certNotice.html', 'certNotice', 'width=520,height=420');
          if (w) { const t = setInterval(() => { if (w.closed) { clearInterval(t); fetch('/_fx/noticeclosed'); } }, 200); }
        }
        openCertWin('login');
      };
      window.addEventListener('message', (e) => {
        if (e.source !== $('dscert').contentWindow || !e.data || e.data.ml4 !== 'login') return;
        $('dscert').style.cssText = 'width:0;height:0;border:0'; $('dscertContainer').style.cssText = 'display:none';
        fetch('/_fx/slow?ms=1500').then(() => fetch('/_fx/sso'));
      });
      let done = false;
      const t = setInterval(() => fetch('/_fx/state').then((r) => r.json()).then((s) => {
        if (!s.loggedIn || done) return;
        done = true; clearInterval(t);
        sessionCheck().then(() => { C.loggedIn = true; show('main'); });
      }), 200);
    },
    issue() { issueScreen(); },
    amend() { amendScreen(); },
    bulk() { bulkScreen(); },
    list() { listScreen(); },
    cashIn() {
      cashScreen({ title: '현금영수증 매출내역 조회', screenId: 'UTECRCB013', action: 'ATECRCBA001R03', menu: '4606010100', tab: 'tabControl1_UTECRCB057', ymTitle: '조회기간 년월',
        cols: ['empty1', 'chk', 'pblClCd', 'trsDtm', 'splCft', 'vaTxamt', 'tip', 'totaTrsAmt', 'aprvNo', 'spstCnfrPartNo', 'trsClNm', 'cshptUsgClNm', 'cshptTrsTypeNm'] });
    },
    cashOut() {
      cashScreen({ title: '현금영수증 매입내역(지출증빙) 조회', screenId: 'UTECRCB005', action: 'ATECRCBA001R02', menu: '4605010100', tab: 'tabControl1_UTECRCB005', ymTitle: '조회년월 선택',
        cols: ['empty1', 'chk', 'trsDtTime', 'cardOwnrNm', 'mrntTxprDscmNoEncCntn', 'mrntTxprNm', 'splCft', 'vaTxamt', 'tip', 'totaTrsAmt', 'aprvNo', 'spstCnfrPartNo', 'trsClNm', 'trsDt', 'prhTxamtDdcClNm'] });
    },
    cardSales() { cardSalesScreen(); },
    bizCard() { bizCardScreen(); },
    partners() { partnerScreen(); },
    mail() { mailScreen(); },
  };

  // ---------------- 건별발급 UTEETBAA01 ----------------
  function issueScreen() {
    if (!C.amend) history.replaceState(null, '', menuUrl('&menuCd=UTEETBAA01'));
    document.title = '국세청 홈택스 - 계산서ㆍ영수증ㆍ카드 > 전자(세금)계산서 발급 > 전자(세금)계산서 건별발급';
    // 실화면 접근성 이름이 빈 칸(reports/raw/poc-3-mac-landmarks.json invoice.issue): title·값 글을 붙이지 않는다.
    const NONAME = new Set(['edtDmnrBsnoTop', 'btnDmnrBsnoCnfrTop', 'edtSplrTnmNmTop', 'edtSplrEmlIdTop', 'edtDmnrTnmNmTop', 'genEtxivLsatTop_0_edtLsatNmTop', 'genEtxivLsatTop_0_edtLsatSplCftTop', 'genEtxivLsatTop_0_edtLsatTxamtTop', 'edtRmrkCntnTop']);
    const ttl = (id, title) => (NONAME.has(id) ? '' : ' title="' + title + '"');
    const ro = (id, title) => '<input type="text" id="' + P + id + '"' + ttl(id, title) + ' readonly>';
    const LBL = { edtDmnrBsnoTop: '등록번호', genEtxivLsatTop_0_edtLsatNmTop: '품목' };
    const tx = (id, title, v) => (C.fieldLabels && LBL[id] ? '<label for="' + P + id + '">' + LBL[id] + '</label>' : '') + '<input type="text" id="' + P + id + '"' + ttl(id, title) + (v ? ' value="' + v + '"' : '') + '>';
    const btn = (id, v) => '<input type="button" id="' + P + id + '" value="' + (NONAME.has(id) ? '' : v) + '">';
    let rows = '';
    for (let n = 0; n < 4; n++) {
      const g = 'genEtxivLsatTop_' + n + '_';
      rows += '<tr>' + '<td>' + ro(g + 'edtLsatSplMmTop', (n + 1) + '행 월') + '</td><td>' + tx(g + 'edtLsatSplDdTop', (n + 1) + '행 일') + '</td><td>' + tx(g + 'edtLsatNmTop', (n + 1) + '행 품목') +
        '</td><td>' + tx(g + 'edtLsatRszeNmTop', (n + 1) + '행 규격') + '</td><td>' + tx(g + 'edtLsatQtyTop', (n + 1) + '행 수량') + '</td><td>' + tx(g + 'edtLsatUtprcTop', (n + 1) + '행 단가') +
        '</td><td>' + tx(g + 'edtLsatSplCftTop', (n + 1) + '행 공급가액') + '</td><td>' + tx(g + 'edtLsatTxamtTop', (n + 1) + '행 세액') + '</td><td>' + tx(g + 'edtLsatRmrkCntnTop', (n + 1) + '행 비고') + '</td></tr>';
    }
    wrap.innerHTML = header() + '<div id="mf_txppWframe"><h2 id="' + P + 'lblTtl">전자세금계산서</h2>' +
      '<div><a id="' + P + 'tabControl1_tab_tabs1_tabHTML">세금계산서(영세율포함)</a> <a id="' + P + 'tabControl1_tab_tabs2_tabHTML">계산서(면세)</a></div>' +
      '<table id="' + P + 'grpSplr1000Top"><caption>전자계산서 공급자 정보</caption><tr><td>등록번호 <span id="' + P + 'edtSplrTxprNoDispTop"></span> 종사업장 <span id="' + P + 'edtSplrMpbNoTop"></span></td></tr>' +
      '<tr><td>' + ro('edtSplrTnmNmTop', '상호입력') + ro('edtSplrRprsFnmTop', '성명') + ro('edtSplrPfbAdrTop', '사업장') + ro('edtSplrBcNmTop', '업태') + ro('edtSplrItmNmTop', '종목') +
      tx('edtSplrEmlIdTop', '이메일 아이디') + '@' + tx('edtSplrEmlDmanTop', '이메일 도메인') + '</td></tr></table>' +
      '<table id="' + P + 'grpDmnr1000Top"><caption>전자세금계산서 공급받는자 정보</caption><tr><td>' + tx('edtDmnrBsnoTop', '사업자등록번호') + btn('btnDmnrBsnoCnfrTop', '확인') + btn('btnDmnrClplcInqrTop', '거래처 조회') +
      '</td></tr><tr><td>' + ro('edtDmnrTnmNmTop', '상호') + ro('edtDmnrRprsFnmTop', '성명') + ro('edtDmnrPfbAdrTop', '사업장') + ro('edtDmnrBcNmTop', '업태') + ro('edtDmnrItmNmTop', '종목') +
      ro('edtDmnrMchrgEmlIdTop', '공급받는자 이메일 주소') + '@' + ro('edtDmnrMchrgEmlDmanTop', '주담당 이메일 도메인') + '<select id="' + P + 'cmbDmnrMchrgEmlDmanCtlTop" title="이메일 도메인 선택"><option>직접입력</option></select>' +
      ro('edtDmnrSchrgEmlIdTop', '부담당 이메일 아이디') + '@' + ro('edtDmnrSchrgEmlDmanTop', '부담당 이메일 도메인') + '</td></tr></table>' +
      '<table id="' + P + 'group2342"><caption>전자세금계산서 날짜, 비고</caption><tr><td><input type="text" id="' + P + 'calWrtDtTop_input" title="날짜 입력" value="' + C.today + '"> ' + tx('edtRmrkCntnTop', '비고') + '</td></tr></table>' +
      '<div>합계금액 <span id="' + P + 'edtTotaAmtTop"></span> 공급가액 <span id="' + P + 'edtSumSplCftTop"></span> 세액 <span id="' + P + 'edtSumTxamtTop"></span></div>' +
      '<table id="' + P + 'grpLsat2002Top"><caption>계산서 품목 리스트</caption>' + rows + '</table>' +
      '<div><input type="radio" name="rec" id="' + P + 'rdoRecApeClCdTop_input_0" checked title="청구"> 청구 <input type="radio" name="rec" id="' + P + 'rdoRecApeClCdTop_input_1" title="영수"> 영수</div>' +
      '<div>' + btn('btnInit', '초기화') + btn('btnIsnPreview', '발급미리보기') + btn('btnIsnRsrv', '발급보류') + btn('btnIsn', '발급하기') + '</div></div>';
    const v = (id) => $(P + id);
    const mm = C.today.slice(5, 7);
    for (let n = 0; n < 4; n++) v('genEtxivLsatTop_' + n + '_edtLsatSplMmTop').value = mm;
    perm('UTEETBAA99'); perm('UTEETBAA01');
    // 폼 초기 조회(공급자 정보). 실화면은 진입 약 4초 뒤.
    setTimeout(async () => {
      const r = await act('ATEETBAA002R03', 'UTEETBAA01', {});
      await act('ATEETBAA005R01', 'UTEETBAA01', {});
      const s = r.supplier;
      v('edtSplrTxprNoDispTop').textContent = bizFmt(s.bizNo);
      v('edtSplrTnmNmTop').value = s.name; v('edtSplrRprsFnmTop').value = s.rep; v('edtSplrPfbAdrTop').value = s.addr; v('edtSplrBcNmTop').value = s.bizType; v('edtSplrItmNmTop').value = s.item;
      v('edtSplrEmlIdTop').value = s.emailId; v('edtSplrEmlDmanTop').value = s.emailDomain;
    }, C.formInitMs);

    // 등록번호 [확인]: 조회 3개 → 네이티브 alert. 정상이면 번호 형식 바꾸고 공급받는자 칸 편집 가능.
    v('btnDmnrBsnoCnfrTop').addEventListener('click', async () => {
      const d = digits(v('edtDmnrBsnoTop').value);
      if (C.syncConfirmAlert) alert('정상적인 사업자번호입니다.');
      await act('ATTABZAA001R05', 'UTEETBAA01', { bsno: d });
      await act('ATTABZAA001R01', 'UTEETBAA01', { bsno: d });
      const r = await act('ATEETBAE001R06', 'UTEETBAA01', { bsno: d });
      if (!C.syncConfirmAlert) alert(r.msg);
      if (r.ok) {
        v('edtDmnrBsnoTop').value = bizFmt(d);
        for (const id of ['edtDmnrTnmNmTop', 'edtDmnrRprsFnmTop', 'edtDmnrPfbAdrTop', 'edtDmnrBcNmTop', 'edtDmnrItmNmTop', 'edtDmnrMchrgEmlIdTop', 'edtDmnrMchrgEmlDmanTop', 'edtDmnrSchrgEmlIdTop', 'edtDmnrSchrgEmlDmanTop']) v(id).readOnly = false;
        if (r.rprsFnm) v('edtDmnrRprsFnmTop').value = r.rprsFnm;
        if (r.pfbAdr) v('edtDmnrPfbAdrTop').value = r.pfbAdr;
      }
    });
    const sums = () => {
      let sp = 0; let tx = 0;
      for (let k = 0; k < 4; k++) { sp += Number(digits(v('genEtxivLsatTop_' + k + '_edtLsatSplCftTop').value) || 0); tx += Number(digits(v('genEtxivLsatTop_' + k + '_edtLsatTxamtTop').value) || 0); }
      v('edtSumSplCftTop').textContent = comma(sp); v('edtSumTxamtTop').textContent = comma(tx); v('edtTotaAmtTop').textContent = comma(sp + tx);
    };
    // 공급가액: 칸을 떠나야(blur) 쉼표·세액·합계를 계산한다. 세액 칸은 고칠 수 있다(아래쪽은 실측 2026-12-23, 위쪽은 녹화 2026-12-22의 칸이 잠겨 있지 않다. 합계가 따라오는 것은 가정).
    for (let n = 0; n < 4; n++) {
      const c = v('genEtxivLsatTop_' + n + '_edtLsatSplCftTop');
      c.addEventListener('blur', () => {
        const a = Number(digits(c.value) || 0);
        if (!digits(c.value)) return;
        c.value = comma(a);
        later(() => { v('genEtxivLsatTop_' + n + '_edtLsatTxamtTop').value = comma(Math.floor(a / 10)); sums(); });
        setTimeout(() => v('genEtxivLsatTop_' + n + '_edtLsatTxamtTop').focus(), 0);
      });
      v('genEtxivLsatTop_' + n + '_edtLsatTxamtTop').addEventListener('change', (e) => { e.target.value = comma(Number(digits(e.target.value) || 0)); later(sums); });
    }
    const form = () => {
      const lines = [];
      for (let n = 0; n < 4; n++) {
        const g = 'genEtxivLsatTop_' + n + '_';
        if (!v(g + 'edtLsatNmTop').value) continue;
        lines.push({ mm: v(g + 'edtLsatSplMmTop').value, dd: v(g + 'edtLsatSplDdTop').value, nm: v(g + 'edtLsatNmTop').value, spl: v(g + 'edtLsatSplCftTop').value, tx: v(g + 'edtLsatTxamtTop').value });
      }
      const em = (a, b) => (v(a).value && v(b).value ? v(a).value + '@' + v(b).value : '');
      return {
        splrNo: v('edtSplrTxprNoDispTop').textContent, splrNm: v('edtSplrTnmNmTop').value, splrRep: v('edtSplrRprsFnmTop').value, splrAdr: v('edtSplrPfbAdrTop').value, splrBc: v('edtSplrBcNmTop').value, splrItm: v('edtSplrItmNmTop').value,
        splrEml: em('edtSplrEmlIdTop', 'edtSplrEmlDmanTop'),
        dmnrNo: v('edtDmnrBsnoTop').value, dmnrNm: v('edtDmnrTnmNmTop').value, dmnrRep: v('edtDmnrRprsFnmTop').value, dmnrAdr: v('edtDmnrPfbAdrTop').value, dmnrBc: v('edtDmnrBcNmTop').value, dmnrItm: v('edtDmnrItmNmTop').value,
        dmnrEml: em('edtDmnrMchrgEmlIdTop', 'edtDmnrMchrgEmlDmanTop'),
        wrtDt: v('calWrtDtTop_input').value, rmrk: v('edtRmrkCntnTop').value, tota: v('edtTotaAmtTop').textContent, spl: v('edtSumSplCftTop').textContent, tx: v('edtSumTxamtTop').textContent,
        rec: v('rdoRecApeClCdTop_input_1').checked ? '영수' : '청구', lines, ...(C.amend ? { amend: C.amend } : {}),
        // 기재사항 착오 정정은 아래 칸(새 계산서)이 발급할 내용이다.
        ...(C.amendSheet ? C.amendSheet() : {}),
      };
    };
    let doc = null;

    // [발급미리보기] → 같은 문서 안 창(값은 span 글). 이 단계까지 커밋 요청 없음.
    v('btnIsnPreview').addEventListener('click', async () => {
      await perm('UTEETBAA09');
      doc = form();
      if (C.amend) return amendPreview(doc);
      const shown = C.tamperPreview ? { ...doc, dmnrNo: bizFmt('9' + digits(doc.dmnrNo).slice(1)) } : doc;
      const Q = P + 'isnPreviewPopup_wframe_';
      const sp = (id, t) => '<span id="' + Q + id + '">' + (t || '') + '</span>';
      let ls = '';
      shown.lines.forEach((l, n) => { const g = 'genLsat2000Top_' + n + '_edtLsat'; ls += '<tr><td>' + sp(g + 'SplMonTop', l.mm) + '</td><td>' + sp(g + 'SplDtTop', l.dd) + '</td><td>' + sp(g + 'NmTop', l.nm) + '</td><td>' + sp(g + 'SplCftTop', l.spl) + '</td><td>' + sp(g + 'TxamtTop', l.tx) + '</td></tr>'; });
      const w = document.createElement('div');
      w.id = P + 'isnPreviewPopup'; w.className = 'w2window w2popup_window';
      w.innerHTML = '<div id="' + P + 'isnPreviewPopup_header"><h3>발급미리보기(팝업)</h3><a id="' + P + 'isnPreviewPopup_close" href="#">창닫기</a></div><div id="' + P + 'isnPreviewPopup_wframe">' +
        '<table><tr><td>공급자 ' + sp('edtSplrTxprNoTop', shown.splrNo) + sp('edtSplrTnmNmTop', shown.splrNm) + sp('edtSplrRprsFnmTop', shown.splrRep) + sp('edtSplrPfbAdrTop', shown.splrAdr) + sp('edtSplrBcNmTop', shown.splrBc) + sp('edtSplrItmNmTop', shown.splrItm) + sp('edtSplrEmlAdrTop', shown.splrEml) + '</td></tr>' +
        '<tr><td>공급받는자 ' + sp('edtDmnrTxprNoTop', shown.dmnrNo) + sp('edtDmnrTnmNmTop', shown.dmnrNm) + sp('edtDmnrRprsFnmTop', shown.dmnrRep) + sp('edtDmnrPfbAdrTop', shown.dmnrAdr) + sp('edtDmnrBcNmTop', shown.dmnrBc) + sp('edtDmnrItmNmTop', shown.dmnrItm) + sp('edtDmnrEmlAdr1Top', shown.dmnrEml) + '</td></tr>' +
        '<tr><td>작성일자 ' + sp('edtWrtDtTop', shown.wrtDt) + ' 합계 ' + sp('edtTotaAmtTop', shown.tota) + ' 공급가액 ' + sp('edtSumSplCftTop', shown.spl) + ' 세액 ' + sp('edtSumTxamtTop', shown.tx) + ' ' + sp('edtRecApeClCdTop', shown.rec) + '</td></tr></table>' +
        '<table>' + ls + '</table>' +
        '<input type="button" id="' + Q + 'btnCancelView" value="취소"> <input type="button" id="' + Q + 'btnProcessView" value="발급하기"> <input type="button" id="' + Q + 'trigger1" value="닫기"></div>';
      document.body.append(w);
      const close = () => w.remove();
      $(Q + 'btnCancelView').onclick = close; $(Q + 'trigger1').onclick = close; $(P + 'isnPreviewPopup_close').onclick = close;
      $(Q + 'btnProcessView').onclick = async () => {
        close();
        await act('ATEETBAA002R04', 'UTEETBAA01', {});
        await act('ATCETBBA001R09', 'UTEETBAA01', {});
        await perm('UTEETZZA89');
        await act('ATEETBAA007R01', 'UTEETZZA89', {}, true);
        confirmWindow();
      };
    });

    // 수정 미리보기 창 mdfIsnPreviewPopup(2026-11-25 실측): 칸 앞머리 wf01~wf06(위), 기재사항 착오 정정은 wf11~wf16(아래, 새 계산서)도.
    function amendPreview(d) {
      const Q = P + 'mdfIsnPreviewPopup_wframe_';
      const sp = (id, t) => '<span id="' + Q + id + '">' + (t || '') + '</span>';
      const sheet = (x, a, b, side) => '<table><tr><td>공급자 ' + sp(a + '1_edtSplrTxprNo' + side, x.splrNo) + sp(a + '1_edtSplrTnmNm' + side, x.splrNm) + '</td></tr>' +
        '<tr><td>공급받는자 ' + sp(a + '2_edtDmnrTxprNo' + side, x.dmnrNo) + sp(a + '2_edtDmnrTnmNm' + side, x.dmnrNm) + sp(a + '2_edtDmnrRprsFnm' + side, x.dmnrRep) + sp(a + '2_edtDmnrPfbAdr' + side, x.dmnrAdr) + sp(a + '2_edtDmnrEmlAdr1' + side, x.dmnrEml) + '</td></tr>' +
        '<tr><td>작성일자 ' + sp(a + '4_edtWrtDt' + side, x.wrtDt) + ' 공급가액 ' + sp(a + '4_edtSumSplCft' + side, x.spl) + ' 세액 ' + sp(a + '4_edtSumTxamt' + side, x.tx) + ' 수정사유 ' + sp(a + '4_edtMdfRsn' + side, x.rsn) + ' 비고 ' + sp(a + '4_edtRmrkCntn' + side, x.rmrk) + '</td></tr>' +
        '<tr><td>' + x.lines.map((l, n) => sp(a + '5_genLsat2000' + side + '_' + n + '_edtLsatNm' + side, l.nm)).join('') + '</td></tr>' +
        '<tr><td>합계 ' + sp(a + '6_edtTotaAmt' + side, x.tota) + ' ' + sp(a + '6_edtRecApeClCd' + side, x.rec) + '</td></tr></table>';
      const top = C.amendTop ? { ...d, ...C.amendTop() } : d;
      const two = C.amend.what === 'wrong_entry';
      const empty = { lines: [] };
      const w = document.createElement('div');
      w.id = P + 'mdfIsnPreviewPopup'; w.className = 'w2window w2popup_window';
      w.innerHTML = '<div id="' + P + 'mdfIsnPreviewPopup_wframe">' + sheet(top, 'wf0', 'Top', 'Top') + sheet(two ? d : empty, 'wf1', 'Bot', 'Bot') +
        '<input type="button" id="' + Q + 'btnCancelView2" value="취소"> <input type="button" id="' + Q + 'btnProcessView" value="발급하기"> <input type="button" id="' + Q + 'btnCancelView" value="닫기"></div>';
      document.body.append(w);
      const close = () => w.remove();
      $(Q + 'btnCancelView2').onclick = close; $(Q + 'btnCancelView').onclick = close;
      $(Q + 'btnProcessView').onclick = async () => {
        /** 실화면(2026-12-30): 줄이는 금액이 당초분 공급가액보다 크면 발급 전에 묻는다. [취소]면 확인 창을 띄우지 않고 아무것도 보내지 않는다. */
        const cut = -Number(String(top.spl).replace(/[^0-9-]/g, ''));
        if (C.amend.what === 'amount_changed' && C.amend.dir === 'decrease' && cut > C.amend.origSpl && !confirm('감소금액이 당초분의 공급가액을 초과합니다.\n발급하시겠습니까?')) return;
        if (C.amendAsk && !confirm(C.amendAsk)) return;
        close();
        await act('ATEETBAA002R04', 'UTEETBAA01', {});
        await perm('UTEETZZA89');
        await act('ATEETBAA007R01', 'UTEETZZA89', {}, true);
        confirmWindow();
      };
    }

    function confirmWindow() {
      const Q = P + 'UTEETZZA89_wframe_';
      const w = document.createElement('div');
      w.id = P + 'UTEETZZA89'; w.className = 'w2window w2popup_window';
      const tb = (id, t) => '<span id="' + Q + id + '">' + t + '</span>';
      w.innerHTML = '<h3>전자세금계산서 발급</h3><div id="' + P + 'UTEETZZA89_wframe"><p>전자세금계산서를 발급하시겠습니까?<br>발급한 전자세금계산서는 삭제가 불가능합니다.</p>' +
        '<table><tr><td>' + tb('textbox1005', doc.dmnrNo) + tb('textbox1006', doc.dmnrNm) + tb('textbox2006', doc.dmnrRep) + tb('textbox1008', doc.wrtDt) + tb('textbox1010', doc.tota) + tb('textbox1012', doc.spl) + tb('textbox1014', doc.tx) + '</td></tr></table>' +
        '<input type="button" id="' + Q + 'btnClose" value="취소"> <input type="button" id="' + Q + 'trigger20" value="확인(인증 화면 이동)"> <input type="button" id="' + Q + 'trigger15" value="닫기"> <input type="button" id="' + Q + 'btnBefMate2" value="내려받기"></div>';
      document.body.append(w);
      $(Q + 'btnClose').onclick = () => w.remove(); $(Q + 'trigger15').onclick = () => w.remove();
      $(Q + 'trigger20').onclick = async () => { w.remove(); await perm('UTEETZZA08'); authWindow(); };
    }

    function authWindow() {
      const Q = P + 'UTEETZZA08_wframe_';
      const w = document.createElement('div');
      w.id = P + 'UTEETZZA08'; w.className = 'w2window w2popup_window';
      const li = (id, t) => '<li id="' + Q + id + '"><button type="button" id="' + uuid() + '">' + t + '</button></li>';
      w.innerHTML = '<h3>전자세금계산서 발급 인증유형 선택</h3><div id="' + P + 'UTEETZZA08_wframe"><p>발급가능 공동인증서 : 사업자범용·전자(세금)계산서용 공동인증서</p><ul>' +
        li('group596123', '공동∙금융 인증') + li('group5321197', '보안카드 인증') + li('group111', '사업자 간편인증') + '</ul><input type="button" id="' + Q + 'btnClose_type02" value="닫기"></div>';
      document.body.append(w);
      $(Q + 'btnClose_type02').onclick = () => w.remove();
      $(Q + 'group596123').querySelector('button').onclick = async () => {
        w.remove();
        await act('ATEETBAA002C04', 'UTEETBAA01', { dmnrNo: digits(doc.dmnrNo) });
        openCert();
      };
      // 보안카드 인증 항목은 실화면에 있지만 앱은 고르지 않는다(대표 결정 2026-11-19 지원 안 함). 가짜는 누를 곳만 둔다.
      // 사업자 간편인증 갈래는 캡처 전이다(가정): C04 뒤 아무 창도 띄우지 않고, 폰에서 승인하면(시험: fx.cert('confirm')) 발급한다.
      $(Q + 'group111').querySelector('button').onclick = async () => {
        w.remove();
        await act('ATEETBAA002C04', 'UTEETBAA01', {});
        const t = setInterval(async () => {
          if ((await fetch('/_fx/cert').then((r) => r.json())).action !== 'confirm') return;
          clearInterval(t);
          await finishSigned('FAKE-SIMPLE');
        }, 150);
      };
    }

    function openCert() {
      const box = $('dscertContainer');
      const f = $('dscert');
      box.style.cssText = 'display:block;position:fixed;z-index:100010;top:0;left:0;width:100%;height:100%';
      f.removeAttribute('sandbox'); // 실화면처럼 같은 출처 iframe(금고가 같은 프로세스 하위 프레임으로 닿는다)
      f.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
      f.src = '/MagicLine4XML/ML4Web/Child.html?lgUrl=' + location.host + '&mode=sign&random=' + Math.random().toString(36).slice(2);
    }
    function foldCert(keepSrc) {
      const f = $('dscert');
      f.style.cssText = 'width:0;height:0;border:0';
      $('dscertContainer').style.cssText = 'display:block;position:fixed;top:0;left:0;width:0;height:0';
      if (!keepSrc) f.src = 'about:blank';
    }
    window.addEventListener('message', async (e) => {
      if (e.source !== $('dscert').contentWindow || !e.data || typeof e.data.ml4 !== 'string') return;
      if (e.data.ml4 === 'cancel') return foldCert(false);
      if (e.data.ml4 !== 'signed') return;
      foldCert(true);
      await finishSigned(e.data.sig);
    });
    async function finishSigned(sig) {
      const r = await act('ATEETBAA002C05', 'UTEETBAA01', { ...doc, dmnrNo: digits(doc.dmnrNo), sig });
      if (!r.etan) return;
      await act('ATEETBAA002C08', 'UTEETBAA01', { etan: r.etan });
      await perm('UTEETZZA87');
      await act('ATEETBAA007R01', 'UTEETZZA87', {}, true);
      const Q = P + 'isnCmplPopup_wframe_';
      const w = document.createElement('div');
      w.id = P + 'isnCmplPopup'; w.className = 'w2window w2popup_window';
      w.innerHTML = '<h3>발급 완료 팝업</h3><div id="' + P + 'isnCmplPopup_wframe"><p id="' + Q + 'txtMsg1">발급된 전자세금계산서 승인번호 : ' + r.etan + '</p>' +
        '<p id="' + Q + 'txtMsg4">발급한 전자세금계산서가 ' + (doc.splrEml || '') + ', ' + (doc.dmnrEml || '') + '로 발송되었습니다.</p>' +
        '<input type="button" id="' + Q + 'trigger201" value="목록조회"> <input type="button" id="' + Q + 'btnClose" value="상세(팝업)"> <input type="button" id="' + Q + 'btnClose1" value="상세(화면)"> <input type="button" id="' + Q + 'trigger20" value="계속발급"> <input type="button" id="' + Q + 'trigger15" value="닫기"></div>';
      document.body.append(w);
    }
  }

  // ---------------- 일괄발급 UTEETBAA77 ----------------
  // id와 문구는 2026-11-24 실측(bulk-probe.md). 엑셀 올리기는 실화면이 숨은 폼 multipart POST(excelToGrid2.wq)이고, 가짜는 같은 주소에 base64 JSON으로 보낸다.
  // 변환 목록은 WebSquare 표 API($p.getComponentById)로 읽힌다. 인증 유형 창과 인증서 창은 건별발급과 같은 공통 팝업이다.
  function bulkScreen() {
    document.title = '국세청 홈택스 - 계산서ㆍ영수증ㆍ카드 > 전자(세금)계산서 발급 > 전자(세금)계산서 일괄발급';
    perm('UTEETBAA77');
    const G = P + 'grdBndlEtxivIsn';
    let rows = [];
    let batch = [];
    const grid = {
      getRowCount: () => rows.length,
      getCellData: (r, c) => (rows[r] ? rows[r][c] : undefined),
      getCheckedIndex: () => rows.map((x, i) => (x.chk === '1' ? i : -1)).filter((i) => i >= 0),
    };
    window.$p = { getComponentById: (id) => (id === G ? grid : null) };
    wrap.innerHTML = header() + '<div id="mf_txppWframe"><h2>전자(세금)계산서 일괄발급</h2>' +
      '<input type="file" id="' + P + 'upload_file" accept=".xlsx,.xls"> <input type="button" id="' + P + 'trigger37" value="엑셀파일 변환하기"> ' +
      '<span id="' + P + 'textboxTot">총 건수 : <span class="txt_red">0</span></span> ' +
      '<input type="button" id="' + P + 'btnBndlEtxivIsnAllTop" value="일괄발급(50건)"> <input type="button" id="' + P + 'btnClearTop" value="초기화">' +
      '<div id="' + G + '" role="grid"><table><thead><tr><th>선택</th><th>작성일자</th><th>공급받는자 등록번호</th><th>상호</th><th>공급가액</th><th>세액</th><th>승인번호</th></tr></thead><tbody></tbody></table></div></div>';
    const render = () => {
      $(P + 'textboxTot').querySelector('.txt_red').textContent = String(rows.length);
      $(G).querySelector('tbody').innerHTML = rows.map((x, i) => '<tr><td><input type="checkbox" id="G_' + G + '___checkbox_chk_' + i + '"' + (x.chk === '1' ? ' checked' : '') + (x.apprvNo ? ' disabled' : '') + '></td>' +
        [x.wrtDt, x.dmnrTxprDscmNo, x.dmnrTnmNm, x.splCft, x.txamt, x.apprvNo].map((v) => '<td>' + v + '</td>').join('') + '</tr>').join('');
      rows.forEach((x, i) => { $('G_' + G + '___checkbox_chk_' + i).onchange = (e) => { x.chk = e.target.checked ? '1' : '0'; }; });
    };
    render();
    $(P + 'btnClearTop').onclick = () => { rows = []; render(); };
    $(P + 'trigger37').onclick = async () => {
      const f = $(P + 'upload_file').files[0];
      if (!f) { alert('변환할 엑셀파일을 선택하세요.'); return; }
      if (!/\.xlsx$/.test(f.name)) { alert('확장자가 xlsx인 파일만 올릴 수 있습니다.'); return; }
      const b64 = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.readAsDataURL(f); });
      const out = await call('/websquare/excelToGrid2.wq', { name: f.name, b64 });
      if (!out || !Array.isArray(out.rows)) { alert('엑셀파일 변환에 실패하였습니다.'); return; }
      await act('ATEETBAA004R01', 'UTEETBAA77', { n: out.rows.length });
      rows = out.rows.map((x) => ({ ...x, chk: '1', apprvNo: '' }));
      render();
    };
    $(P + 'btnBndlEtxivIsnAllTop').onclick = async () => {
      rows.forEach((x, i) => {
        if (x.chk === '1' && !x.apprvNo && C.bulkClosedRow === i + 1 && !confirm('[' + (i + 1) + '번째 줄 공급받는자 등록번호 확인]\n\n 폐업된 사업자입니다. \n\n(취소하시면 제외됩니다.)')) x.chk = '0';
      });
      render();
      batch = rows.filter((x) => x.chk === '1' && !x.apprvNo);
      if (!batch.length) { alert('발급할 자료를 선택하세요.'); return; }
      const sum = batch.reduce((n, x) => n + Number(x.splCft) + Number(x.txamt), 0);
      if (!confirm('전자세금계산서를 일괄발급하시겠습니까?\n\n발급한 전자세금계산서는 삭제가 불가능합니다.\n\n(총 건수: ' + batch.length + ', 총 합계금액: ' + comma(sum) + ')\n\n※부가가치세가 면제되는 거래는 전자계산서를 발급하여야 합니다.')) return;
      await perm('UTEETZZA08');
      const Q = P + 'UTEETZZA08_wframe_';
      const w = document.createElement('div');
      w.id = P + 'UTEETZZA08'; w.className = 'w2window w2popup_window';
      const li = (id, t) => '<li id="' + Q + id + '"><button type="button" id="' + uuid() + '">' + t + '</button></li>';
      w.innerHTML = '<h3>전자세금계산서 발급 인증유형 선택</h3><div id="' + P + 'UTEETZZA08_wframe"><ul>' + li('group596123', '공동∙금융 인증') + li('group5321197', '보안카드 인증') + li('group111', '사업자 간편인증') +
        '</ul><input type="button" id="' + Q + 'btnClose_type02" value="닫기"></div>';
      document.body.append(w);
      $(Q + 'btnClose_type02').onclick = () => w.remove();
      $(Q + 'group596123').querySelector('button').onclick = async () => {
        w.remove();
        await act('ATEETBAA004C15', 'UTEETBAA77', { n: batch.length });
        const box = $('dscertContainer');
        const f = $('dscert');
        box.style.cssText = 'display:block;position:fixed;z-index:100010;top:0;left:0;width:100%;height:100%';
        f.style.cssText = 'width:100%;height:100%;border:0;background:#fff';
        f.src = '/MagicLine4XML/ML4Web/Child.html?lgUrl=' + location.host + '&mode=sign&random=' + Math.random().toString(36).slice(2);
      };
    };
    const fold = () => { $('dscert').style.cssText = 'width:0;height:0;border:0'; $('dscertContainer').style.cssText = 'display:none'; $('dscert').src = 'about:blank'; };
    window.addEventListener('message', async (e) => {
      if (e.source !== $('dscert').contentWindow || !e.data || typeof e.data.ml4 !== 'string') return;
      if (e.data.ml4 === 'cancel') return fold();
      if (e.data.ml4 !== 'signed') return;
      fold();
      const r = await act('ATEETBAA004C16', 'UTEETBAA77', { rows: batch, sig: e.data.sig });
      if (!r || !Array.isArray(r.etans) || r.etans.length !== batch.length) {
        alert('일괄발급에 실패하였습니다.\n잠시 후 다시 시도하세요.');
        rows = []; render(); return;
      }
      batch.forEach((x, i) => { x.apprvNo = r.etans[i]; });
      render();
      alert('정상적으로 발급하였습니다. 잠시 후 메일이 발송됩니다.');
      await act('ATEETBAA004C13', 'UTEETBAA77', { etans: r.etans });
    });
  }

  // ---------------- 수정발급 UTEETBAA28 → 사유 선택 UTEETBAA29 → 작성 → 수정 미리보기 ----------------
  // 1, 2단계는 2026-11-24, 3단계 작성 화면과 미리보기는 2026-11-25 실측(hometax-ref). 작성 화면은 건별발급 양식 id(…Top)를 그대로 쓰고,
  // 위쪽에 당초 승인번호와 공급받는자 번호 글, 기재사항 착오 정정은 아래쪽(…Bot) 새 계산서 칸을 더한다.
  const AMEND_REASONS = [['textbox973', 'wrong_entry', '기재사항 착오 정정 등', '기재사항 착오정정'], ['textbox948', 'duplicate', '착오에 의한 이중발급 등', '착오에 의한 이중발급'], ['textbox964', 'local_lc', '내국신용장 등 사후 개설', '내국신용장 사후개설'],
    ['textbox952', 'amount_changed', '공급가액의 변동', '공급가액 변동'], ['textbox956', 'deal_cancelled', '계약의 해제', '계약의 해제'], ['textbox960', 'returned', '환입', '환입']];
  function amendScreen() {
    document.title = '국세청 홈택스 - 계산서ㆍ영수증ㆍ카드 > 전자(세금)계산서 발급 > 전자(세금)계산서 수정발급';
    perm('UTEETBAA28');
    wrap.innerHTML = header() + '<div id="mf_txppWframe"><h2>수정 전자(세금)계산서 발급</h2><p>1. 수정 발급대상 세금계산서 선택</p>' +
      '<p>당초 전자발급분이 있는 경우</p><input type="text" id="' + P + 'edtAprvNo1" title="승인번호를 입력해 주세요." placeholder="승인번호를 아는 경우 입력하세요"> <a id="' + P + 'grp1030" href="#">확인</a>' +
      '<p>당초 전자발급분이 없는 경우</p><a id="' + P + 'grp1046" href="#">직접 입력 발급하기</a></div>';
    $(P + 'grp1030').onclick = async (e) => {
      e.preventDefault();
      const r = await act('ATEETBAA011R01', 'UTEETBAA28', { etan: $(P + 'edtAprvNo1').value.trim() });
      if (!r.orig) { alert('조회된 자료가 없습니다.'); return; }
      reasonStep(r.orig);
    };
  }
  function reasonStep(orig) {
    history.replaceState(null, '', menuUrl('&menuCd=UTEETBAA29'));
    perm('UTEETBAA29');
    const a = (id, t) => '<a id="' + P + id + '" href="#">' + t + '</a>';
    wrap.innerHTML = header() + '<div id="mf_txppWframe"><h2>수정발급 사유 선택</h2>' +
      '<h3>당초 발급한 세금계산서 작성일자와 같은 날로 발급</h3>' + AMEND_REASONS.slice(0, 3).map((x) => '<div>' + x[2] + ' ' + a(x[0], '발급하기') + '</div>').join('') +
      '<h3>작성일자는 변동 사유발생일, 계약 해제일, 환입된 날로 발급</h3>' + AMEND_REASONS.slice(3).map((x) => '<div>' + x[2] + ' ' + a(x[0], '발급하기') + '</div>').join('') +
      '<input type="button" id="' + P + 'btnBefore" value="이전"></div>';
    for (const [id, what, , shownName] of AMEND_REASONS) {
      $(P + id).onclick = (e) => {
        e.preventDefault();
        if (what === 'amount_changed') return notice('공급가액을 증가시킬 경우는 [증가], 감소시킬 경우는 [감소]를 선택 후 공급가액의 차액을 입력', [['trigger23', '증가', () => amendForm(orig, what, shownName, 'increase')], ['trigger24', '감소', () => amendForm(orig, what, shownName, 'decrease')], ['trigger25', '취소', null]]);
        if (what === 'deal_cancelled') return notice('계약의 해제일을 작성일자로 하여 당초 금액 전액을 음(-)으로 발급합니다.', [['trigger20', '확인', () => amendForm(orig, what, shownName, null)], ['btnClose', '취소', null]]);
        amendForm(orig, what, shownName, null);
      };
    }
  }
  function notice(text, buttons) {
    const id = P + 'mdfRsnMsgPopup';
    const w = document.createElement('div');
    w.id = id; w.className = 'w2window w2popup_window';
    w.innerHTML = '<div id="' + id + '_wframe"><p>' + text + '</p>' + buttons.map((b) => '<input type="button" id="' + id + '_wframe_' + b[0] + '" value="' + b[1] + '">').join(' ') + '</div>';
    document.body.append(w);
    for (const b of buttons) $(id + '_wframe_' + b[0]).onclick = () => { w.remove(); if (b[2]) b[2](); };
  }
  function amendForm(orig, what, rsn, dir) {
    C.amend = { etan: orig.etan, what, dir, origSpl: Number(digits(orig.sumSplCftStr)) };
    C.amendSheet = null; C.amendTop = null;
    issueScreen();
    const v = (id) => $(P + id);
    const neg = (x) => comma(-Number(digits(x)));
    const lock = (id) => { v(id).disabled = true; };
    const sameDate = what === 'wrong_entry' || what === 'duplicate';
    const ymd = orig.wrtDt.replaceAll('-', '');
    const calendar = (id) => {
      const c = v(id);
      c.title = '작성일자';
      const bare = () => { c.value = digits(c.value).slice(0, 8); };
      c.addEventListener('focus', bare);
      c.addEventListener('input', bare);
      c.addEventListener('blur', () => { if (/^\d{8}$/.test(c.value)) c.value = c.value.slice(0, 4) + '-' + c.value.slice(4, 6) + '-' + c.value.slice(6); });
    };
    const rmrk = sameDate ? '당초 승인번호 (' + orig.etan + ')' : '당초 작성일자 (' + ymd + '), 당초 승인번호 (' + orig.etan + ')';
    // 위쪽: 당초 승인번호, 공급받는자 번호(글), 수정사유 라디오(잠김)
    const head = document.createElement('div');
    head.innerHTML = '당초승인번호 <span id="' + P + 'edtTfstAprvNo">' + orig.etan + '</span> ' +
      AMEND_REASONS.map((x, i) => '<input type="radio" disabled id="' + P + 'rdoEtxivMdfRsnCd_input_' + i + '"' + (x[1] === what ? ' checked' : '') + '>').join('');
    v('lblTtl').after(head);
    v('edtDmnrBsnoTop').value = orig.dmnrTxprDscmNo; v('edtDmnrBsnoTop').type = 'hidden';
    v('btnDmnrBsnoCnfrTop').type = 'hidden';
    const disp = document.createElement('span');
    disp.id = P + 'edtDmnrBsnoDispTop'; disp.textContent = orig.dmnrTxprDscmNo;
    v('edtDmnrBsnoTop').after(disp);
    v('edtDmnrTnmNmTop').value = orig.tnmNm; v('edtDmnrRprsFnmTop').value = orig.rprsFnm; v('edtDmnrPfbAdrTop').value = '부산광역시 가짜구 1';
    const at = orig.dmnrEmail.lastIndexOf('@');
    for (const id of ['edtDmnrMchrgEmlIdTop', 'edtDmnrMchrgEmlDmanTop']) v(id).readOnly = false;
    if (at > 0) { v('edtDmnrMchrgEmlIdTop').value = orig.dmnrEmail.slice(0, at); v('edtDmnrMchrgEmlDmanTop').value = orig.dmnrEmail.slice(at + 1); }
    v('calWrtDtTop_input').value = sameDate ? orig.wrtDt : C.today;
    calendar('calWrtDtTop_input');
    if (sameDate) lock('calWrtDtTop_input');
    v('edtRmrkCntnTop').value = rmrk; lock('edtRmrkCntnTop');
    const g = 'genEtxivLsatTop_0_';
    v(g + 'edtLsatNmTop').value = what === 'wrong_entry' || what === 'duplicate' || what === 'deal_cancelled' ? orig.lsatNm : '기타';
    v(g + 'edtLsatSplDdTop').value = v('calWrtDtTop_input').value.slice(8, 10);
    const setTotals = (side, spl, tx) => {
      const q = 'genEtxivLsat' + side + '_0_';
      v(q + 'edtLsatSplCft' + side).value = comma(spl); v(q + 'edtLsatTxamt' + side).value = comma(tx);
      v('edtSumSplCft' + side).textContent = comma(spl); v('edtSumTxamt' + side).textContent = comma(tx); v('edtTotaAmt' + side).textContent = comma(spl + tx);
    };
    const os = Number(digits(orig.sumSplCftStr)); const ot = Number(digits(orig.sumTxamtStr));
    if (what === 'wrong_entry' || what === 'duplicate' || what === 'deal_cancelled') setTotals('Top', -os, -ot);
    if (what === 'wrong_entry' || what === 'duplicate') for (const id of [g + 'edtLsatSplDdTop', g + 'edtLsatNmTop', g + 'edtLsatSplCftTop']) lock(id);
    // 공급가액 칸은 음(-) 부호를 받는다. 칸을 떠나면 부호를 살린 채 세액(10%, 원 미만 버림)과 합계를 계산한다.
    const num = (c) => (c.value.trim().startsWith('-') ? -1 : 1) * Number(digits(c.value));
    const signed = (side) => {
      const c = v('genEtxivLsat' + side + '_0_edtLsatSplCft' + side);
      c.addEventListener('blur', (e) => {
        e.stopImmediatePropagation();
        const d = digits(c.value);
        if (!d) return;
        const a = num(c);
        later(() => setTotals(side, a, Math.trunc(a / 10)));
      }, true);
      const t = v('genEtxivLsat' + side + '_0_edtLsatTxamt' + side);
      t.addEventListener('change', (e) => { e.stopImmediatePropagation(); later(() => setTotals(side, num(c), num(t))); }, true);
    };
    signed('Top');
    C.amendSheet = () => ({ rmrk, rsn });
    if (what !== 'wrong_entry') return;
    // 아래쪽(새로 작성하는 계산서): 당초 값으로 채워져 있고 고칠 수 있다. 화면에 보내는 값은 이 칸들이다.
    const tx = (id, val) => '<input type="text" id="' + P + id + '" value="' + (val ?? '') + '">';
    const bot = document.createElement('table');
    bot.innerHTML = '<caption>수정 세금계산서</caption><tr><td>등록번호 ' + tx('edtDmnrTxprNoBot', orig.dmnrTxprDscmNo) + '<input type="button" id="' + P + 'btnDmnrBsnoCnfrBot" value="확인"> 작성일자 ' + tx('calWrtDtBot_input', orig.wrtDt) +
      ' 비고 ' + tx('edtRmrkCntnBot', rmrk) + ' 이메일 ' + tx('edtDmnrMchrgEmlIdBot', v('edtDmnrMchrgEmlIdTop').value) + '@' + tx('edtDmnrMchrgEmlDmanBot', v('edtDmnrMchrgEmlDmanTop').value) + '</td></tr><tr><td>' + tx('genEtxivLsatBot_0_edtLsatSplDdBot', orig.wrtDt.slice(8, 10)) + tx('genEtxivLsatBot_0_edtLsatNmBot', orig.lsatNm) +
      tx('genEtxivLsatBot_0_edtLsatQtyBot', orig.lsatQty) + tx('genEtxivLsatBot_0_edtLsatUtprcBot', orig.lsatUtprc) + tx('genEtxivLsatBot_0_edtLsatSplCftBot', '') + tx('genEtxivLsatBot_0_edtLsatTxamtBot', '') + '</td></tr><tr><td>합계 <span id="' + P + 'edtTotaAmtBot"></span> 공급가액 <span id="' + P + 'edtSumSplCftBot"></span> 세액 <span id="' + P + 'edtSumTxamtBot"></span></td></tr>';
    v('btnIsnPreview').before(bot);
    calendar('calWrtDtBot_input');
    setTotals('Bot', os, ot);
    signed('Bot');
    // 실측(2026-12-23): 수량이나 단가를 바꾸면 둘의 곱이 공급가액이 되고, 하나라도 비면 금액이 지워진다. 공급가액을 바꿔도 수량과 단가는 그대로다.
    for (const id of ['edtLsatQtyBot', 'edtLsatUtprcBot']) v('genEtxivLsatBot_0_' + id).addEventListener('change', () => {
      const q = Number(digits(v('genEtxivLsatBot_0_edtLsatQtyBot').value)); const u = Number(digits(v('genEtxivLsatBot_0_edtLsatUtprcBot').value));
      setTotals('Bot', q * u, Math.trunc(q * u / 10));
      if (!(q * u)) { v('genEtxivLsatBot_0_edtLsatSplCftBot').value = ''; v('genEtxivLsatBot_0_edtLsatTxamtBot').value = ''; }
    });
    v('btnDmnrBsnoCnfrBot').addEventListener('click', async () => {
      const d = digits(v('edtDmnrTxprNoBot').value);
      const r = await act('ATEETBAE001R06', 'UTEETBAA01', { bsno: d });
      alert(r.msg);
      if (r.ok) v('edtDmnrTxprNoBot').value = bizFmt(d);
    });
    const eml = (side) => { const a = v('edtDmnrMchrgEmlId' + side).value; const b = v('edtDmnrMchrgEmlDman' + side).value; return a || b ? a + '@' + b : ''; };
    const topSheet = { dmnrNo: orig.dmnrTxprDscmNo, wrtDt: orig.wrtDt, spl: neg(orig.sumSplCftStr), tx: neg(orig.sumTxamtStr), tota: neg(orig.totaAmtStr), lines: [{ nm: orig.lsatNm }] };
    C.amendSheet = () => ({
      dmnrEml: eml('Bot'), topEml: eml('Top'), dmnrNo: v('edtDmnrTxprNoBot').value, wrtDt: v('calWrtDtBot_input').value, spl: v('edtSumSplCftBot').textContent, tx: v('edtSumTxamtBot').textContent, tota: v('edtTotaAmtBot').textContent,
      lines: [{ mm: v('calWrtDtBot_input').value.slice(5, 7), dd: v('genEtxivLsatBot_0_edtLsatSplDdBot').value, nm: v('genEtxivLsatBot_0_edtLsatNmBot').value, qty: v('genEtxivLsatBot_0_edtLsatQtyBot').value, utprc: v('genEtxivLsatBot_0_edtLsatUtprcBot').value, spl: v('genEtxivLsatBot_0_edtLsatSplCftBot').value, tx: v('genEtxivLsatBot_0_edtLsatTxamtBot').value }],
      rmrk, rsn,
    });
    C.amendTop = () => ({ ...topSheet, dmnrEml: eml('Top') });
  }

  // ---------------- 그리드(목록·메일) ----------------
  function grid(id, cols) {
    return '<div id="' + P + id + '" class="w2grid"><table id="' + P + id + '_head_table"><thead><tr>' + cols.map((c) => '<th>' + c[1] + '</th>').join('') + '</tr></thead></table>' +
      '<table id="' + P + id + '_body_table"><tbody></tbody></table></div>';
  }
  function fillGrid(id, cols, rows) {
    $(P + id + '_body_table').tBodies[0].innerHTML = rows.map((r, i) => '<tr>' + cols.map((c, j) => '<td id="' + P + id + '_cell_' + i + '_' + j + '" data-col_id="' + c[0] + '">' + (r[c[0]] ?? '') + '</td>').join('') + '</tr>').join('');
  }
  const LIST_COLS = [['chk', '선택'], ['wrtDt', '작성일자'], ['isnDtm', '발급일자'], ['tmsnDt', '전송일자'], ['dmnrTxprDscmNo', '공급받는자등록번호'], ['splrTxprDscmNo', '공급자등록번호'], ['mpbNo', '종사업장 번호'],
    ['tnmNm', '상호'], ['rprsFnm', '대표자명'], ['lsatNm', '품목명'], ['totaAmtStr', '합계금액'], ['sumSplCftStr', '공급가액'], ['sumTxamtStr', '세액'], ['etan', '승인번호'], ['etxivKndCd', '전자세금계산서 종류'], ['recApeClCd', '영수/청구 구분']];
  function listScreen() {
    document.title = '국세청 홈택스 - 계산서ㆍ영수증ㆍ카드 > 전자(세금)계산서 조회 > 발급 목록조회';
    perm('UTEETBDA01');
    const btn = (id, val) => '<input type="button" id="' + P + id + '" value="' + val + '">';
    wrap.innerHTML = header() + '<div id="mf_txppWframe"><h2 id="' + P + 'textbox918">전자세금계산서 목록조회</h2>' +
      '<input type="radio" name="radio7" id="' + P + 'radio7_input_0" checked><label>매출</label> <input type="radio" name="radio7" id="' + P + 'radio7_input_1"><label>매입</label> ' +
      // 기간 기준(list-probe.md): 작성일자(기본)/발급일자/전송일자
      '<select id="' + P + 'selectbox11" title="조회기간 기준">' + ['작성일자', '발급일자', '전송일자'].map((t) => '<option value="' + t + '">' + t + '</option>').join('') + '</select> ' +
      '<input type="text" id="' + P + 'inqrDtStrt_input" title="조회 시작일" value="' + C.today + '"> ~ <input type="text" id="' + P + 'inqrDtEnd_input" title="조회 종료일" value="' + C.today + '"> ' +
      btn('btnChk11', '1주일') + btn('btnChk1', '1개월') + btn('btnChk3', '3개월') +
      // 실측(list-probe.md): 번호 종류가 -전체-면 번호 칸이 꺼져 있다. 키보드 입력은 하이픈을 거른다.
      ' <select id="' + P + 'selectbox5" title="공급받는자 번호 종류">' + ['-전체-', '사업자등록번호', '주민(외국인)등록번호', '미등록외국인'].map((t) => '<option value="' + t + '">' + t + '</option>').join('') + '</select>' +
      ' <input type="text" id="' + P + 'txprDscmNoA" title="공급받는자 등록번호" disabled> ' + btn('trigger50', '조회') +
      ' <select id="' + P + 'selectbox90" title="조회건수 선택"><option value="10">10</option><option value="20">20</option><option value="30">30</option><option value="50">50</option></select>' + btn('btnDownload3', '확인') +
      ' 총 <span id="' + P + 'txtTotal">0</span> 건' + grid('resultGrid', LIST_COLS) + '<table id="' + P + 'group1521"><tr><td>총 합계금액</td><td><span id="' + P + 'textbox1079">0</span></td></tr></table></div>';
    $(P + 'selectbox5').onchange = () => { $(P + 'txprDscmNoA').disabled = $(P + 'selectbox5').value === '-전체-'; };
    $(P + 'txprDscmNoA').oninput = () => { const v = $(P + 'txprDscmNoA'); v.value = digits(v.value); };
    const back = (days) => { const d = new Date(Date.parse(C.today + 'T00:00:00Z') - days * 86400000); return d.toISOString().slice(0, 10); };
    $(P + 'btnChk11').onclick = () => { $(P + 'inqrDtStrt_input').value = back(7); };
    $(P + 'btnChk1').onclick = () => { $(P + 'inqrDtStrt_input').value = back(30); };
    let size = 10;
    let all = [];
    let cur = 1;
    // 매입을 고르면 거르는 칸이 「공급자 등록번호」가 되고 종류가 「사업자등록번호」로 자동 선택된다(report-probe.md e).
    $(P + 'radio7_input_1').onclick = () => { $(P + 'selectbox5').value = '사업자등록번호'; $(P + 'txprDscmNoA').disabled = false; };
    $(P + 'radio7_input_0').onclick = () => { $(P + 'selectbox5').value = '-전체-'; $(P + 'txprDscmNoA').disabled = true; };
    // WebSquare 컴포넌트: 표 API, 번호 종류 코드(-전체-=00, 사업자등록번호=01), 날짜(yyyymmdd)
    comps[P + 'resultGrid'] = { getRowCount: () => Math.min(size, Math.max(0, all.length - (cur - 1) * size)), getCellData: (i, c) => { const x = all[(cur - 1) * size + i]; return x ? x[c] : undefined; } };
    comps[P + 'dlt_resultGrid'] = { getRowJSON: (i) => { const x = all[(cur - 1) * size + i]; if (x && C.noAmendLink) return { ...x }; return x ? { ...x, tfstEtan: x.amendOf ?? '', mdfYn: x.amendOf ? 'Y' : '' } : null; } };
    comps[P + 'selectbox5'] = { setValue: (v) => { $(P + 'selectbox5').value = v === '00' ? '-전체-' : v === '01' ? '사업자등록번호' : $(P + 'selectbox5').value; $(P + 'selectbox5').onchange(); }, getValue: () => ($(P + 'selectbox5').value === '-전체-' ? '00' : '01') };
    for (const k of ['inqrDtStrt', 'inqrDtEnd']) comps[P + k] = { setValue: (v) => { const d = String(v); $(P + k + '_input').value = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8); } };
    const pg = document.createElement('div');
    pg.id = P + 'pglNavi';
    $('mf_txppWframe').append(pg);
    const show = () => {
      $(P + 'txtTotal').textContent = String(all.length);
      const sum = (C.reportSumOff ?? 0) + all.reduce((a, x) => a + Number(String(x.totaAmtStr || '0').replace(/,/g, '')), 0);
      $(P + 'textbox1079').textContent = sum.toLocaleString('en-US');
      fillGrid('resultGrid', LIST_COLS, all.slice((cur - 1) * size, cur * size));
      const pages = all.length ? Math.ceil(all.length / size) : 0;
      const first = Math.floor((cur - 1) / 10) * 10 + 1;
      const lastLink = Math.min(pages, first + 9);
      const links = [];
      for (let i = first; i <= lastLink; i++) links.push('<a href="#" id="' + P + 'pglNavi_page_' + i + '"' + (i === cur ? ' class="active"' : '') + '>' + i + '</a>');
      pg.innerHTML = pages ? '<button type="button" id="' + P + 'pglNavi_prevPage_btn">이전</button> ' + links.join(' ') + ' <button type="button" id="' + P + 'pglNavi_nextPage_btn">다음</button>' : '';
      const go = (i) => async (e) => { e.preventDefault(); if (i < 1 || i > pages) return; const r = await request(); if (!C.reportPagerStuck) { all = r.rows || []; cur = i; } show(); };
      for (let i = first; i <= lastLink; i++) $(P + 'pglNavi_page_' + i).onclick = go(i);
      if (pages) { $(P + 'pglNavi_prevPage_btn').onclick = go(first - 10); $(P + 'pglNavi_nextPage_btn').onclick = go(first + 10); }
    };
    const request = () => {
      const byBuyer = $(P + 'selectbox5').value === '사업자등록번호';
      return act('ATEETBDA001R01', 'UTEETBDA01', { side: $(P + 'radio7_input_1').checked ? 'purchase' : 'sale', term: $(P + 'selectbox11').value, from: $(P + 'inqrDtStrt_input').value, to: $(P + 'inqrDtEnd_input').value, dmnr: byBuyer ? digits($(P + 'txprDscmNoA').value) : '' });
    };
    const search = async () => {
      const r = await request();
      all = r.rows || [];
      cur = 1;
      show();
    };
    // 조회 전에 고른 쪽 크기는 첫 조회부터 쓰인다. 조회 뒤에 바꾸면 [확인]을 눌러야 다시 조회한다(실측).
    $(P + 'trigger50').onclick = () => { if (initPending) return; size = Number($(P + 'selectbox90').value); return search(); };
    $(P + 'btnDownload3').onclick = () => { size = Number($(P + 'selectbox90').value); return search(); };
    // 실측(11/25): 표지 요소는 먼저 다 그려지고, 조금 뒤 초기화 요청이 끝나면 기간 칸과 쪽 크기를 기본값으로 되돌린다.
    // 초기화가 끝나기 전에 누른 [조회]는 요청을 보내지 않았다. 가짜는 요청 사이 빈틈을 300ms로 둔다(금고가 기다리는 잠잠함보다 짧게).
    let initPending = false;
    if (C.reportLateInit) {
      initPending = true;
      setTimeout(() => act('ATEETBAA002R03', 'UTEETBDA01', {}).then(() => {
        $(P + 'inqrDtStrt_input').value = C.today; $(P + 'inqrDtEnd_input').value = C.today; $(P + 'selectbox90').value = '10';
        initPending = false;
      }), 300);
    }
  }
  const MAIL_COLS = [['chk', '전체선택'], ['fmtEmlRgtDt', '최초발송일'], ['rcvnNm', '수신자구분'], ['emlAdrEncCntn', '메일주소'], ['emlTtl', '수신인(메일제목)'], ['rprsNm', '대표자명'], ['fmtEtan', '승인번호'],
    ['etxivEmlFrwStatNm', '발송구분'], ['etxivEmlFrwRsltNm', '발송결과'], ['fmtEtxivEmlArvlDtm', '도착일시'], ['fmtEtxivEmlCnfrDtm', '확인일시'], ['emlSn', '일련번호']];
  function mailScreen() {
    document.title = '국세청 홈택스 - 계산서ㆍ영수증ㆍ카드 > 전자(세금)계산서 발급 > (발송‧수신)내역조회 및 재발송';
    perm('UTEETBAB16');
    const btn = (id, val) => '<input type="button" id="' + P + id + '" value="' + val + '">';
    wrap.innerHTML = header() + '<div id="mf_txppWframe"><h2 id="' + P + 'textbox922">(발송‧수신)내역조회 및 재발송</h2>' +
      '<input type="text" id="' + P + 'edtEtan" title="승인번호 입력"> ' + btn('btnChk11', '1주일') + btn('btnChk1', '1개월') +
      '<select id="' + P + 'selSplrDmnr" title="수신(미수신)자 유형 구분"><option>-전체-</option><option>공급자</option><option>공급받는자</option></select>' +
      btn('trigger45', '조회') + btn('btnReSend', '재발송하기') + ' 총 <span id="' + P + 'txtTotal">0</span> 건' + grid('grdResult', MAIL_COLS) + '</div>';
    $(P + 'trigger45').onclick = async () => {
      const r = await act('ATEETBAF001R01', 'UTEETBAB16', { etan: $(P + 'edtEtan').value.replace(/\D/g, ''), who: $(P + 'selSplrDmnr').value });
      await act('ATEETBAF001R03', 'UTEETBAB16', {});
      $(P + 'txtTotal').textContent = String((r.rows || []).length);
      fillGrid('grdResult', MAIL_COLS, (r.rows || []).slice(0, 10));
    };
  }

  function noticeLayer() {
    if (!C.mainNotice || !['main', 'issue'].includes(C.screen)) return;
    const id = 'mf_txppWframe_A_1000000000008' + (10000 + Math.floor(Math.random() * 89999));
    const box = document.createElement('div');
    box.id = id; box.className = 'w2window w2window_restored w2popup_window dp1 resize pop';
    box.style.cssText = 'position:fixed;top:60px;left:60px;z-index:100001;background:#fff;border:1px solid #333;padding:8px;width:420px';
    box.innerHTML = '<div id="' + id + '_wframe_layerPopupContents" class="w2group txt_box"><p>국세청 홈택스 시스템 점검을 위한 서비스 일시 중단 안내</p></div>' +
      '<input type="button" class="w2trigger" id="' + id + '_wframe_trigger2" value="닫기"> <input type="button" class="w2trigger" id="' + id + '_wframe_btnClose" value="닫기">';
    document.body.append(box);
    fetch('/_fx/layer?ev=shown');
    const close = (e) => { e.preventDefault(); box.remove(); fetch('/_fx/layer?ev=closed'); };
    box.querySelector('#' + id + '_wframe_trigger2').onclick = close;
    box.querySelector('#' + id + '_wframe_btnClose').onclick = close;
  }
  setTimeout(() => { screens[C.screen](); noticeLayer(); sessionCheck(); if (!busy) proc.style.display = 'none'; }, C.renderDelayMs);
})();
`;

const CHILD = (main: string, certs: Array<{ cn: string; policy: string; expires?: string }>, browserFirst = false, pwType: 'password' | 'masked_text' = 'password', drives: string[] = ['HardDisk', 'Macintosh HD (0)']) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>인증서 선택창</title>
<style>td.MLjqui-grid-cell-selected{background:#cde}#outside_alert,#popup_alert{display:none}</style></head><body>
<div id="form1"><div id="selectCertContainer"><div id="ML_window" role="dialog"><div id="ML_container">
<div id="ML_dp_01" class="ML_sub_tit">인증서 저장위치</div>
<div class="MLstrSlide" id="MLstrSlide"><div class="ML_storage_area"><ul>
<li class="ML_storage_browser on"><a href="#" id="stg_web_kftc" class="stg_01" title="브라우저 선택됨"><span>브라우저</span></a></li>
<li class="ML_storage_hdd ins"><a href="#" class="stg_01" title="하드디스크/이동식"><span id="MSG_TS703">하드디스크 이동식</span></a></li>
</ul></div></div>
<div id="driver_div" class="drive_position pos_03" style="display:none"><ul id="sub_drv_list" class="drive_position_menu wdh_150">${drives.map((d, i) => `<li id="hdd_driver_${i}"><a href="#" class="wdh_150">${d}</a></li>`).join('')}</ul></div>
<div id="ML_dp_02" class="ML_sub_tit">사용할 인증서 선택</div>
<div id="ML_certlist_area" class="ML_cert_list_area"><div id="dataTable" role="grid" align="left"><div role="columnheader">소유자</div><div role="columnheader">용도</div><div role="columnheader">발급자</div><div role="columnheader">만료일</div><table><tbody></tbody></table></div></div>
<div id="ML_dp_04" class="ML_sub_tit">인증서 비밀번호 입력</div>
<div id="ML_status_area" class="ML_status_area"><input type="${pwType === 'masked_text' ? 'text' : 'password'}" id="input_cert_pw" name="input_cert_pw" class="passwd_input"${pwType === 'masked_text' ? ' style="-webkit-text-security:disc" data-tk-kbdType="qwerty"' : ''} title="인증서 비밀번호 입력" placeholder="비밀번호를 입력하시오." autocomplete="off" value=""></div>
<button type="button" id="btn_confirm_iframe">확인</button> <button type="button" id="btn_cancel">취소</button> <button type="button" id="btn_viewCert">인증서 보기</button>
</div></div></div></div>
<div id="outside_alert" class="ML_container_dialog"><div id="outside_alert_msg" class="ML_pw_dialog_txt">msg</div><button type="button">확인</button></div>
<div id="popup_alert" class="ML_container_dialog"><div id="alert_msg" class="ML_pw_dialog_txt"></div><button type="button" id="btn_alert_confirm">확인</button></div>
<script>
const MAIN = ${JSON.stringify(main)};
const mode = new URLSearchParams(location.search).get('mode') || 'sign';
const $ = (id) => document.getElementById(id);
let sel = 0;
// jqx DataTable(MLjquidatatable.js): 행 tr[data-key][role=row]#row{N}dataTable, 칸 td[role=gridcell].MLjqui-cell. 고른 행의 칸에 MLjqui-grid-cell-selected(+테마)가 붙는다.
// 저장 위치를 읽은 뒤 행을 그리고 0번 행을 고른다(실화면은 비동기). 행을 누르면(mousedown) 그 행이 골라진다.
const CERTS = ${JSON.stringify(certs)};
const SELC = ['MLjqui-grid-cell-selected', 'MLjqui-grid-cell-selected-DSdatatable', 'MLjqui-tb-fill-state-pressed'];
const pick = (n) => {
  document.querySelectorAll('#dataTable tr[data-key] td').forEach((x) => x.classList.remove(...SELC));
  document.querySelectorAll('#row' + n + 'dataTable td').forEach((x) => x.classList.add(...SELC));
  sel = n;
};
// 실화면(2026-11-13 headless 탐침): 새 프로필은 저장 위치가 [브라우저]라 목록이 비어 있다. [하드디스크/이동식] → 드라이브 메뉴 → [HardDisk]를 눌러야 행이 그려진다.
const BROWSER_FIRST = ${JSON.stringify(browserFirst)} && mode === 'login';
const empty = () => { document.querySelector('#dataTable tbody').innerHTML = '<tr><td>인증서 정보가 없습니다.</td></tr>'; };
document.querySelector('li.ML_storage_hdd a').onclick = (e) => { e.preventDefault(); setTimeout(() => { $('driver_div').style.display = 'block'; }, 300); };
document.querySelectorAll('#sub_drv_list a').forEach((a, n) => (a.onclick = (e) => { e.preventDefault(); $('driver_div').style.display = 'none'; n === 0 ? setTimeout(draw, 300) : empty(); }));
function draw() {
  const tb = document.querySelector('#dataTable tbody');
  tb.innerHTML = CERTS.map((c, n) => '<tr data-key="' + n + '" role="row" id="row' + n + 'dataTable">' + [c.cn, c.policy, '가짜인증', c.expires || '2027-01-01'].map((v) => '<td role="gridcell" class="MLjqui-cell">' + v + '</td>').join('') + '</tr>').join('');
  tb.querySelectorAll('tr[data-key]').forEach((tr) => tr.addEventListener('mousedown', () => pick(Number(tr.dataset.key))));
  pick(0);
}
setTimeout(() => (BROWSER_FIRST ? empty() : draw()), 300);
const finish = (how) => fetch(MAIN + '/_fx/certuse?mode=' + mode + '&how=' + how + '&sel=' + sel).then((r) => r.json()).then((r) => {
  if (mode === 'login') parent.postMessage({ ml4: 'login' }, '*');
  else parent.postMessage({ ml4: 'signed', sig: 'FAKE-SIG' }, '*');
});
$('btn_confirm_iframe').onclick = () => fetch(MAIN + '/_fx/certpw?mode=' + mode + '&pw=' + encodeURIComponent($('input_cert_pw').value)).then((r) => r.json()).then((r) => {
  if (r.ok) return finish('typed');
  $('alert_msg').textContent = '인증서 암호가 올바르지 않습니다.'; $('popup_alert').style.display = 'block'; $('input_cert_pw').value = '';
});
$('btn_alert_confirm').onclick = () => { $('popup_alert').style.display = 'none'; };
$('btn_cancel').onclick = () => parent.postMessage({ ml4: 'cancel' }, '*');
const t = setInterval(() => fetch(MAIN + '/_fx/cert').then((r) => r.json()).then((s) => {
  if (s.action === 'confirm') { clearInterval(t); finish('human'); }
  if (s.action === 'cancel') { clearInterval(t); parent.postMessage({ ml4: 'cancel' }, '*'); }
}).catch(() => {}), 150);
</script></body></html>`;

export async function startHometaxFake(o: Partial<FakeKnobs> & { loggedIn?: boolean; supplier?: Partial<typeof SUPPLIER>; invoices?: FakeInvoice[]; report?: Partial<FakeReportData> } = {}): Promise<HometaxFake> {
  const knobs: FakeKnobs = {
    renderDelayMs: 1500, xhrDelayMs: 120, sumDelayMs: 0, registry: { '2148651233': '정상적인 사업자번호입니다.' }, lookup: { '2148651233': { repName: '이대표', address: '부산광역시 가짜구 1' } }, tamperPreview: false, hangC05: false, listLagMs: 0, listDown: false, onList: null, mail: 'done', fieldLabels: false, syncConfirmAlert: false,
    certPassword: 'fake-cert-pw-0000', certs: [{ cn: '가나다컴퍼니()0001234567891', policy: '사업자범용' }], certNoticePopup: true, mainNotice: false, realLoginNav: false, drives: ['HardDisk', 'Macintosh HD (0)'], maintenance: false, leaveAsk: false, certPwType: 'password', bulkClosedRow: 0, bulkTamperRow: 0,
    today: null, reportEmptyAlert: false, reportAlert: null, reportPagerStuck: false, reportLateInit: false, reportSumOff: 0,
    ...o,
  };
  const supplier = { ...SUPPLIER, ...o.supplier };
  const state: HometaxFake['state'] = { loggedIn: o.loggedIn ?? false, ssoPending: false, stage: 'idle', invoices: [...(o.invoices ?? [])], lastScreen: null, issueDay: null, certAt: 0, certActedAt: 0, certUses: [], wrongPw: 0, noticeOpened: 0, noticeClosed: 0, layerShown: 0, layerClosed: 0, report: { ...emptyReport(), ...o.report } };
  const reqs: FakeRequest[] = [];
  const bulkUploads: number[] = [];
  let certAction: 'confirm' | 'cancel' | null = null;
  let seq = 0;
  const hung = new Set<http.ServerResponse>();
  const servers: http.Server[] = [];

  const listen = async (h: http.RequestListener) => {
    const s = http.createServer(h);
    servers.push(s);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
  };
  const send = (res: http.ServerResponse, code: number, type: string, body: string, extra: Record<string, string> = {}) => {
    const days = knobs.today ? Date.parse(knobs.today) - Date.parse(kstToday()) : 0;
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', date: new Date(Date.now() + days).toUTCString(), ...extra });
    res.end(body);
  };
  const json = (res: http.ServerResponse, v: unknown) => send(res, 200, 'application/json; charset=utf-8', JSON.stringify(v), { 'access-control-allow-origin': '*' });
  const readBody = (req: http.IncomingMessage) => new Promise<Record<string, unknown>>((r) => {
    let b = '';
    req.setEncoding('utf8');
    req.on('data', (c: string) => (b += c));
    req.on('end', () => {
      try {
        r(JSON.parse(b || '{}') as Record<string, unknown>);
      } catch {
        r({});
      }
    });
  });

  let teetOrigin = '';
  const origin = await listen((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (knobs.maintenance && u.pathname === W2) {
      res.writeHead(307, { location: '/info_page.html' });
      return res.end();
    }
    if (u.pathname === '/info_page.html') {
      return send(res, 200, 'text/html; charset=utf-8', '<!doctype html><html lang="ko"><head><meta charset="utf-8"></head><body><div class="info"><h1>홈택스 시스템 점검 안내</h1><p>홈택스 시스템 점검 작업으로 인하여 아래와 같이 서비스가 중지되오니 시스템 이용에 참고하시기 바랍니다.</p><p>중단일시 : 2026.11.14(토) 00:00 ~ 06:00</p><p>이용에 불편을 드려서 죄송합니다.</p></div></body></html>');
    }
    if (u.pathname === W2 && req.method === 'GET') {
      if (u.searchParams.get('tm2lIdx') === '4601010000') state.loggedIn = false;
      const screen = screenOf(u.searchParams, state.loggedIn, knobs.realLoginNav);
      state.ssoPending = false;
      state.lastScreen = { screen, at: Date.now() };
      const today = knobs.today ?? kstToday();
      if (screen === 'issue') state.issueDay = today;
      return send(res, 200, 'text/html; charset=utf-8', page({ screen, teet: teetOrigin, uuid: 100 + Math.floor(Math.random() * 900), notice: knobs.certNoticePopup, mainNotice: knobs.mainNotice, renderDelayMs: knobs.renderDelayMs, formInitMs: Math.min(800, knobs.renderDelayMs), today, sumDelayMs: knobs.sumDelayMs, loggedIn: state.loggedIn, tamperPreview: knobs.tamperPreview, fieldLabels: knobs.fieldLabels, syncConfirmAlert: knobs.syncConfirmAlert, bulkClosedRow: knobs.bulkClosedRow, reportEmptyAlert: knobs.reportEmptyAlert, reportAlert: knobs.reportAlert, reportPagerStuck: knobs.reportPagerStuck, reportLateInit: knobs.reportLateInit, reportSumOff: knobs.reportSumOff, noAmendLink: knobs.noAmendLink, leaveAsk: knobs.leaveAsk, amendAsk: knobs.amendAsk }));
    }
    if (u.pathname === '/MagicLine4XML/ML4Web/Child.html') return send(res, 200, 'text/html; charset=utf-8', CHILD(origin, knobs.certs, knobs.realLoginNav, knobs.certPwType, knobs.drives));
    if (u.pathname === '/_fx/certpw') {
      const ok = u.searchParams.get('pw') === (u.searchParams.get('mode') === 'sign' && knobs.signPassword ? knobs.signPassword : knobs.certPassword);
      if (!ok) state.wrongPw++;
      return json(res, { ok });
    }
    if (u.pathname === '/_fx/certuse') {
      const mode = u.searchParams.get('mode') === 'login' ? 'login' : 'sign';
      const cn = knobs.certs[Number(u.searchParams.get('sel') ?? 0)]?.cn ?? '';
      state.certUses.push({ mode, how: u.searchParams.get('how') === 'typed' ? 'typed' : 'human', cn });
      if (mode === 'login') state.ssoPending = true;
      return json(res, { ok: true });
    }
    if (u.pathname === '/_fx/slow') {
      const ms = Math.min(5000, Number(u.searchParams.get('ms') ?? 0) || 0);
      setTimeout(() => json(res, {}), ms);
      return;
    }
    if (u.pathname === '/_fx/layer') {
      if (u.searchParams.get('ev') === 'shown') state.layerShown++;
      else state.layerClosed++;
      return json(res, {});
    }
    if (u.pathname === '/_fx/state') return json(res, { loggedIn: state.loggedIn });
    if (u.pathname === '/_fx/screen') {
      state.lastScreen = { screen: u.searchParams.get('s') ?? '', at: Date.now() };
      if (state.lastScreen.screen === 'issue') state.issueDay = u.searchParams.get('d');
      return json(res, {});
    }
    if (u.pathname === '/_fx/session') return void setTimeout(() => json(res, { loggedIn: state.loggedIn }), 450);
    if (u.pathname === '/_fx/sso') {
      if (state.ssoPending) state.loggedIn = true;
      state.ssoPending = false;
      return json(res, {});
    }
    if (u.pathname === '/pp/certNotice.html') {
      state.noticeOpened++;
      return send(res, 200, 'text/html; charset=utf-8', '<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>크롬,엣지 이용자에 대한 공동인증서 로그인 시 팝업</title></head><body><p>크롬(구글), 엣지(마이크로소프트) 보안정책 업데이트로 인해 하드디스크(이동식디스크) 공동인증서 이용 시 아래와 같이 사이트 권한 추가 설정이 필요합니다.</p><button type="button" onclick="window.close()">닫기</button></body></html>');
    }
    if (u.pathname === '/_fx/noticeclosed') {
      state.noticeClosed++;
      return json(res, { ok: true });
    }
    if (u.pathname === '/_fx/cert') {
      const a = state.stage === 'cert' ? certAction : null;
      if (a) {
        certAction = null;
        state.certActedAt = Date.now();
      }
      return json(res, { action: a });
    }
    if (u.pathname === '/' || u.pathname === '') {
      res.writeHead(302, { location: `${W2}?w2xPath=/ui/pp/index_pp.xml` });
      return res.end();
    }
    send(res, 404, 'text/plain', 'not found');
  });

  const act = async (actionId: string, body: Record<string, unknown>): Promise<unknown> => {
    const today = knobs.today ?? kstToday();
    switch (actionId) {
      case 'ATEETBAA002R03':
        return { supplier };
      case 'ATEETBAE001R06': {
        const partnerList = body.bsno === undefined;
        if (partnerList) return reportAct(actionId, body, state.report);
        const d = String(body.bsno ?? '');
        const msg = knobs.registry[d] ?? '등록되어 있지 않은 사업자등록번호입니다.';
        return { ok: msg === '정상적인 사업자번호입니다.', msg, rprsFnm: knobs.lookup[d]?.repName ?? '', pfbAdr: knobs.lookup[d]?.address ?? '' };
      }
      case 'ATEETBAA002C04':
        state.stage = 'cert';
        state.certAt = Date.now();
        return { ok: true };
      case 'ATEETBAA011R01': {
        const orig = state.invoices.find((i) => i.etan === String(body.etan ?? ''));
        return { orig: orig ?? null };
      }
      case 'ATEETBAA002C05': {
        state.stage = 'signed';
        if (knobs.hangC05) return HANG;
        const ymd = today.replaceAll('-', '');
        const newEtan = () => `${ymd}-10${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}-${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
        const etan = newEtan();
        const line = (body.lines as Array<{ nm: string; qty?: string; utprc?: string }> | undefined)?.[0];
        const amend = body.amend as { etan: string; what: string } | undefined;
        const orig = amend ? state.invoices.find((i) => i.etan === amend.etan) : undefined;
        const neg = (x: string) => (x.startsWith('-') ? x.slice(1) : `-${x}`);
        // 기재사항 착오 정정: 당초분 취소 1장을 홈택스가 자동으로 같이 발급한다.
        if (amend?.what === 'wrong_entry' && orig) {
          state.invoices.push({ ...orig, dmnrEmail: String(body.topEml ?? ''), etan: newEtan(), totaAmtStr: neg(orig.totaAmtStr), sumSplCftStr: neg(orig.sumSplCftStr), sumTxamtStr: neg(orig.sumTxamtStr), visibleAt: Date.now() + knobs.listLagMs, amendOf: orig.etan, isnDt: today });
        }
        state.invoices.push({
          ...(amend ? { amendOf: amend.etan } : {}),
          etan, wrtDt: String(body.wrtDt ?? today), dmnrTxprDscmNo: fmtBiz(String(body.dmnrNo ?? '')), tnmNm: String(body.dmnrNm ?? ''), rprsFnm: String(body.dmnrRep ?? ''), lsatNm: line?.nm ?? '', lsatQty: line?.qty ?? '', lsatUtprc: line?.utprc ?? '',
          totaAmtStr: String(body.tota ?? ''), sumSplCftStr: String(body.spl ?? ''), sumTxamtStr: String(body.tx ?? ''), dmnrEmail: String(body.dmnrEml ?? ''), dmnrAdr: String(body.dmnrAdr ?? ''), rmrk: String(body.rmrk ?? ''), visibleAt: Date.now() + knobs.listLagMs, isnDt: today,
        });
        state.stage = 'issued';
        return { etan };
      }
      case 'ATEETBAA004C15':
        state.stage = 'cert';
        state.certAt = Date.now();
        return { ok: true };
      case 'ATEETBAA004C16': {
        state.stage = 'signed';
        const ymd = today.replaceAll('-', '');
        const list = Array.isArray(body.rows) ? (body.rows as Array<Record<string, string>>) : [];
        const num = (x: string) => Number(String(x).replace(/[^0-9-]/g, ''));
        const etans = list.map((x) => {
          const etan = `${ymd}-10${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}-${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
          const d = String(x.wrtDt ?? '');
          state.invoices.push({
            etan, wrtDt: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, dmnrTxprDscmNo: fmtBiz(String(x.dmnrTxprDscmNo ?? '')), tnmNm: String(x.dmnrTnmNm ?? ''), rprsFnm: String(x.dmnrRprsFnm ?? ''), lsatNm: String(x.lsatNm1 ?? ''),
            totaAmtStr: (num(x.splCft ?? '0') + num(x.txamt ?? '0')).toLocaleString('en-US'), sumSplCftStr: num(x.splCft ?? '0').toLocaleString('en-US'), sumTxamtStr: num(x.txamt ?? '0').toLocaleString('en-US'),
            dmnrEmail: String(x.dmnrMchrgEmlAdr ?? ''), visibleAt: Date.now() + knobs.listLagMs,
          });
          return etan;
        });
        state.stage = 'issued';
        return { etans };
      }
      case 'ATEETBDA001R01': {
        if (knobs.listDown === true || (typeof knobs.listDown === 'number' && knobs.listDown-- > 0)) return DOWN;
        knobs.onList?.();
        const from = String(body.from ?? today);
        const to = String(body.to ?? today);
        const now = Date.now();
        // 매입(radio7 매입): 공급받는자가 이 사업자인 줄. 거르는 칸은 공급자 번호가 된다(실측).
        if (body.side === 'purchase') {
          const rows = state.report.purchases.filter((i) => i.wrtDt >= from && i.wrtDt <= to && (!body.dmnr || i.splrTxprDscmNo.replaceAll('-', '') === body.dmnr)).reverse()
            .map((i) => ({ ...i, isnDtm: i.wrtDt, tmsnDt: i.wrtDt, dmnrTxprDscmNo: fmtBiz(supplier.bizNo), mpbNo: '', etxivKndCd: '일반', recApeClCd: '청구' }));
          return { rows };
        }
        const day = (i: FakeInvoice) => (body.term === '발급일자' || body.term === '전송일자' ? (i.isnDt ?? today) : i.wrtDt);
        const rows = state.invoices.filter((i) => i.visibleAt <= now && day(i) >= from && day(i) <= to && (!body.dmnr || i.dmnrTxprDscmNo.replaceAll('-', '') === body.dmnr)).reverse()
          .map((i) => ({ ...i, isnDtm: i.isnDt ?? today, tmsnDt: i.isnDt ?? today, splrTxprDscmNo: fmtBiz(supplier.bizNo), mpbNo: '', etxivKndCd: i.amendOf ? '수정' : '일반', recApeClCd: i.recApeClCd ?? '청구' }));
        return { rows };
      }
      case 'ATEETBAF001R01': {
        const rows = state.invoices.filter((i) => i.visibleAt <= Date.now()).reverse().flatMap((i) => (['공급자', '공급받는자'] as const).map((who, k) => ({
          fmtEmlRgtDt: today, rcvnNm: who, emlAdrEncCntn: who === '공급자' ? `${supplier.emailId}@${supplier.emailDomain}` : i.dmnrEmail, emlTtl: `${i.tnmNm} (${supplier.name}->${i.tnmNm})`, rprsNm: i.rprsFnm,
          fmtEtan: i.etan, etxivEmlFrwStatNm: knobs.mail === 'done' ? '발송완료' : '발송중', etxivEmlFrwRsltNm: knobs.mail === 'done' ? '성공' : '', fmtEtxivEmlArvlDtm: knobs.mail === 'done' ? today : '', fmtEtxivEmlCnfrDtm: '', emlSn: String(k + 1),
        })));
        const recv = String(body.who ?? '-전체-');
        return { rows: rows.filter((r) => (!body.etan || r.fmtEtan.replace(/\D/g, '') === body.etan) && (recv === '-전체-' || r.rcvnNm === recv)) };
      }
      default:
        return reportAct(actionId, body, state.report) ?? { ok: true };
    }
  };
  const HANG = Symbol('hang');
  const DOWN = Symbol('down');

  teetOrigin = await listen(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'OPTIONS') return send(res, 204, 'text/plain', '', { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST' });
    const actionId = u.searchParams.get('actionId');
    reqs.push({ seq: ++seq, at: Date.now(), host: req.headers.host ?? '', method: req.method ?? '', path: u.pathname, actionId, screenId: u.searchParams.get('screenId') });
    const body = await readBody(req);
    await new Promise((r) => setTimeout(r, knobs.xhrDelayMs));
    if (u.pathname === '/permission.do') return json(res, { ok: true });
    if (u.pathname === '/websquare/excelToGrid2.wq') {
      const rows = sheetRows(String(body.b64 ?? ''));
      if (!rows) return json(res, { error: 'parse' });
      if (knobs.bulkTamperRow > 0 && rows[knobs.bulkTamperRow - 1]) {
        const r = rows[knobs.bulkTamperRow - 1]!;
        r.splCft = String(Number(r.splCft) + 1);
      }
      bulkUploads.push(rows.length);
      return json(res, { rows });
    }
    if (u.pathname === '/wqAction.do' && actionId) {
      const out = await act(actionId, body);
      if (out === HANG) {
        hung.add(res);
        return;
      }
      if (out === DOWN) return send(res, 500, 'text/plain', 'error', { 'access-control-allow-origin': '*' });
      return json(res, out);
    }
    send(res, 404, 'text/plain', 'not found', { 'access-control-allow-origin': '*' });
  });

  return {
    origin, teetOrigin, knobs, state, supplier,
    login: () => void (state.loggedIn = true),
    cert: (a) => {
      if (state.stage === 'cert' && state.certActedAt < state.certAt) certAction = a;
    },
    requests: () => reqs.map((r) => ({ ...r })),
    bulkUploads: () => [...bulkUploads],
    close: async () => {
      for (const r of hung) r.destroy();
      await Promise.all(servers.map((s) => new Promise<void>((r) => {
        s.closeAllConnections();
        s.close(() => r());
      })));
    },
  };
}

function fmtBiz(d: string): string {
  const x = d.replace(/[^0-9]/g, '');
  return x.length === 10 ? `${x.slice(0, 3)}-${x.slice(3, 5)}-${x.slice(5)}` : x;
}

/** 홈택스 일괄발급 양식 열 id(엑셀 A~BG 순서, bulk-probe.md). */
const SHEET_COLS = ['etxivKndCd', 'wrtDt', 'splrTxprDscmNo', 'splrMpbNo', 'splrTnmNm', 'splrRprsFnm', 'splrPfbAdr', 'splrBcNm', 'splrItmNm', 'splrChrgEmlAdr',
  'dmnrTxprDscmNo', 'dmnrMpbNo', 'dmnrTnmNm', 'dmnrRprsFnm', 'dmnrPfbAdr', 'dmnrBcNm', 'dmnrItmNm', 'dmnrMchrgEmlAdr', 'dmnrSchrgEmlAdr', 'splCft', 'txamt', 'rmrkCntn',
  ...[1, 2, 3, 4].flatMap((n) => ['lsatSplDt', 'lsatNm', 'lsatRszeNm', 'lsatQty', 'lsatUtprc', 'lsatSplCft', 'lsatTxamt', 'lsatRmrkCntn'].map((c) => `${c}${n}`)),
  'csh', 'chck', 'note', 'crit', 'recApeClCd'];

/** 가짜 홈택스의 xlsx 읽기: 「엑셀업로드양식」 시트 7행부터(6행이 머리글). 공유 문자열과 인라인 글자만 읽는다. */
function sheetRows(b64: string): Array<Record<string, string>> | null {
  let buf: Buffer;
  try {
    buf = Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
  const files = new Map<string, string>();
  for (let o = 0; o + 30 <= buf.length && buf.readUInt32LE(o) === 0x04034b50;) {
    const method = buf.readUInt16LE(o + 8);
    const size = buf.readUInt32LE(o + 18);
    const nameLen = buf.readUInt16LE(o + 26);
    const extraLen = buf.readUInt16LE(o + 28);
    const name = buf.subarray(o + 30, o + 30 + nameLen).toString('utf8');
    const data = buf.subarray(o + 30 + nameLen + extraLen, o + 30 + nameLen + extraLen + size);
    try {
      files.set(name, (method === 8 ? inflateRawSync(data) : data).toString('utf8'));
    } catch {
      return null;
    }
    o += 30 + nameLen + extraLen + size;
  }
  const sheet = files.get('xl/worksheets/sheet1.xml');
  if (!sheet || !/<sheet name="엑셀업로드양식"/.test(files.get('xl/workbook.xml') ?? '')) return null;
  const unesc = (x: string) => x.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const shared = [...(files.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>(.*?)<\/si>/gs)].map((m) => unesc([...m[1]!.matchAll(/<t[^>]*>(.*?)<\/t>/gs)].map((t) => t[1]).join('')));
  const colIdx = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const out: Array<Record<string, string>> = [];
  for (const m of sheet.matchAll(/<row r="(\d+)"[^>]*>(.*?)<\/row>/gs)) {
    if (Number(m[1]) < 7) continue;
    const row: Record<string, string> = Object.fromEntries(SHEET_COLS.map((c) => [c, '']));
    for (const c of m[2]!.matchAll(/<c r="([A-Z]+\d+)"([^>]*)>(.*?)<\/c>/gs)) {
      const col = SHEET_COLS[colIdx(c[1]!)];
      if (!col) continue;
      const v = /<v>(.*?)<\/v>/s.exec(c[3]!)?.[1] ?? /<t[^>]*>(.*?)<\/t>/s.exec(c[3]!)?.[1] ?? '';
      row[col] = / t="s"/.test(c[2]!) ? (shared[Number(v)] ?? '') : unesc(v);
    }
    if (Object.values(row).some((v) => v !== '')) out.push(row);
  }
  return out;
}
