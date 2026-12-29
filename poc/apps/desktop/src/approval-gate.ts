import { createHmac, timingSafeEqual } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { APPROVAL_NO_RE } from '@sax/db';
import { AMEND_FULL_CANCEL, AMEND_LABEL, isAmendWhat, type AmendWhat } from '@sax/chat-core';
import { cbor, LOCAL_APPROVAL_TTL_MS, LOCAL_ATTEST_CONTEXT, LOCAL_ATTEST_TTL_MS, type AttestRequest, type GateRequest, type LocalApproval, type LocalAttestation, type Presence } from '@sax/engine/gate';


export type { AttestRequest, GateRequest, LocalApproval, LocalAttestation };

interface Piece {
  text: string;
  shrink?: boolean;
}
export interface SummaryLine {
  label: string;
  pieces: Piece[];
  flag?: string;
  tone?: 'normal' | 'attention';
  note?: boolean;
  amount?: boolean;
}

const won = (v: string) => `${v.replace(/^-/, '−').replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;
const bizNo = (v: string) => `${v.slice(0, 3)}-${v.slice(3, 5)}-${v.slice(5)}`;
const dayText = (day: string, todayKst: string) => `${day.slice(0, 4) === todayKst.slice(0, 4) ? '' : `${day.slice(0, 4)}년 `}${Number(day.slice(5, 7))}월 ${Number(day.slice(8, 10))}일`;
const amounts = (total: string, supply: string, tax: string): Piece[] => [{ text: won(total) }, { text: `공급가액 ${won(supply)} + 부가세 ${won(tax)}` }];
const amountParts = (f: Map<string, string>): Piece[] => amounts(f.get('totalAmount')!, f.get('supplyAmount')!, f.get('taxAmount')!);

export const UNSAFE_CHARS = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/u;

type ArmRefusal = { reason: 'missing' | 'unsafe' | 'overflow'; label: string } | { reason: 'hash' | 'duplicate' };

export const REFUSAL_TEXT = {
  missing: (l: string) => `${l} 값이 없어 승인할 수 없어요`,
  unsafe: (l: string) => `${l} 칸에 쓸 수 없는 문자가 있어요. 그 칸을 고쳐 주세요`,
  overflow: (l: string) => `창을 넓혀 주세요. ${l}`,
  tall: () => '창을 높여 주세요. 승인 카드가 다 보이지 않아요',
  hash: () => '값 대조가 맞지 않아 승인할 수 없어요',
  duplicate: () => '같은 항목이 두 번 들어 있어 승인할 수 없어요',
};

export function refusalText(r: ArmRefusal): string {
  return 'label' in r ? REFUSAL_TEXT[r.reason](r.label) : REFUSAL_TEXT[r.reason]();
}

export const attestRefusalText = (text: string) => text.replace('승인할 수 없어요', '확인 결과를 받을 수 없어요');

export const ISSUED_OR_UNKNOWN = ['committed', 'in_doubt', 'armed', 'dispatched', 'observed_manual'];

function dupMayBeIssued(f: Map<string, string>): boolean {
  return (f.get('$dup.businessKey') ?? '').split(',').some((s) => ISSUED_OR_UNKNOWN.includes(s));
}

type DupState = { flag: string; tone: 'normal' | 'attention'; action: string };

function dupState(f: Map<string, string>): DupState | undefined {
  const states = (f.get('$dup.businessKey') ?? '').split(',');
  if (states.includes('committed')) return { flag: '이미 발급됨(승인번호 있음)', tone: 'attention', action: ACTION_TEXT };
  if (dupMayBeIssued(f)) return { flag: '발급 여부 확인 안 됨', tone: 'attention', action: ACTION_TEXT_DUP };
  if (f.get('$dup.priorNotCommitted') === 'true') return { flag: '이전 시도는 발급되지 않았어요', tone: 'normal', action: ACTION_TEXT_DUP };
  if (f.get('$dup.businessKey')) return { flag: '같은 건 기록 있음', tone: 'normal', action: ACTION_TEXT_DUP };
  if (f.get('$dup.otherDevice')) return { flag: '다른 PC 기록 확인 불가', tone: 'normal', action: ACTION_TEXT_DUP };
  return undefined;
}

export function actionText(req: Pick<GateRequest, 'fields'>): string {
  const d = dupState(new Map(req.fields.map((x) => [x.fieldKey, x.value])));
  if (d) return d.action;
  return req.fields.some((x) => x.fieldKey.startsWith('$dup.')) ? ACTION_TEXT_DUP : ACTION_TEXT;
}

export interface BatchLine {
  name: string;
  supply: number;
  tax: number;
  total: number;
  /** 취소할 당초분의 승인번호. 새 발급이면 없다 */
  cancels?: string;
}

/** 이 승인 요청과 나머지 줄을 한 번에 승인할 수 있는가. 취소는 취소끼리만이다(ADR-059). */
export const batchAllowed = (req: Pick<GateRequest, 'fields'>, rest: readonly BatchLine[]): boolean => {
  const amend = amendOf(req);
  return (!amend || AMEND_FULL_CANCEL.has(amend.what)) && rest.every((x) => !!x.cancels === !!amend) && !req.fields.some((x) => x.fieldKey.startsWith('$dup.'));
};

export function batchSummary(first: SummaryLine[], req: Pick<GateRequest, 'fields'>, rest: readonly BatchLine[]): SummaryLine[] {
  const f = new Map<string, string>(req.fields.map((x) => [x.fieldKey, x.value]));
  const sum = (field: string, k: 'supply' | 'tax' | 'total') => String(rest.reduce((n, x) => n + x[k], Number(f.get(field))));
  const own = first.filter((l) => l.label === '원래 계산서');
  return [
    ...[...first.filter((l) => !own.includes(l)), ...own].map((l) =>
      l.amount
        ? { ...l, pieces: amounts(sum('totalAmount', 'total'), sum('supplyAmount', 'supply'), sum('taxAmount', 'tax')) }
        : l.label === '원래 계산서'
          ? { ...l, label: '1번째', pieces: [...l.pieces, { text: `, ${won(f.get('totalAmount')!)}` }] }
        : l.label === '거래처' && !f.has('$amend.what')
          ? { ...l, label: '1번째', pieces: [...l.pieces, { text: `, ${won(f.get('totalAmount')!)}` }] }
          : l,
    ),
    ...rest.map((x, i) => ({ label: `${i + 2}번째`, pieces: [x.cancels ? { text: x.cancels } : { text: x.name, shrink: true }, { text: `, ${won(String(x.total))}` }] })),
  ];
}

export function kstToday(nowMs: number): string {
  return new Date(nowMs + 9 * 3_600_000).toISOString().slice(0, 10);
}

const AMOUNT = /^(0|[1-9]\d{0,14})$/;
const SIGNED = /^(0|-?[1-9]\d{0,14})$/;

export const CARD_ROWS = { 'H-01': 4 } as const;

/** 수정세금계산서 승인(ADR-058): 예약 칸 $amend.what이 있으면 사장님이 고른 사유다. 금액은 부호가 있다. */
export function amendOf(req: Pick<GateRequest, 'fields'>): { what: AmendWhat; original: string } | null {
  const what = req.fields.find((x) => x.fieldKey === '$amend.what')?.value;
  const original = req.fields.find((x) => x.fieldKey === '$amend.original')?.value ?? '';
  return isAmendWhat(what) ? { what, original } : null;
}

export function summarize(req: Pick<GateRequest, 'fields'>, todayKst: string = kstToday(Date.now())): SummaryLine[] | ArmRefusal {
  const f = new Map(req.fields.map((x) => [x.fieldKey, x.value]));
  if (f.size !== req.fields.length) return { reason: 'duplicate' };
  const amend = amendOf(req);
  const need = [
    ['totalAmount', '합계'],
    ['supplyAmount', '합계'],
    ['taxAmount', '합계'],
    ['counterpartName', '거래처'],
    ['counterpartBizNo', '거래처'],
    ['itemName', '품목'],
    ['issueDate', '작성일'],
  ] as const;
  for (const [k, label] of need) if (!f.get(k)) return { reason: 'missing', label };
  for (const [k, label] of need) if (UNSAFE_CHARS.test(f.get(k)!)) return { reason: 'unsafe', label };
  for (const k of ['totalAmount', 'supplyAmount', 'taxAmount'] as const) if (!(amend ? SIGNED : AMOUNT).test(f.get(k)!)) return { reason: 'unsafe', label: '합계' };
  if (!/^\d{10}$/.test(f.get('counterpartBizNo')!)) return { reason: 'unsafe', label: '거래처' };
  const issueDate = f.get('issueDate')!;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) return { reason: 'unsafe', label: '작성일' };
  const count = f.get('itemCount');
  if (count !== undefined && !/^[1-9]\d{0,3}$/.test(count)) return { reason: 'unsafe', label: '품목' };
  const dup = dupState(f);
  if (amend) {
    if (!APPROVAL_NO_RE.test(amend.original)) return { reason: 'unsafe', label: '원래 계산서' };
    return [
      { label: '합계', amount: true, pieces: [...amountParts(f)], flag: dup?.flag, tone: dup?.tone },
      { label: '사유', pieces: [{ text: AMEND_LABEL[amend.what] }] },
      { label: '원래 계산서', pieces: [{ text: amend.original }] },
      { label: '거래처', pieces: [{ text: f.get('counterpartName')!, shrink: true }, { text: `, ${bizNo(f.get('counterpartBizNo')!)}` }] },
      { label: '작성일', pieces: [{ text: dayText(issueDate, todayKst) }], flag: issueDate !== todayKst ? '오늘 아님' : undefined },
    ];
  }
  const rows: SummaryLine[] = [
    { label: '합계', amount: true, pieces: [...amountParts(f)], flag: dup?.flag, tone: dup?.tone },
    { label: '거래처', pieces: [{ text: f.get('counterpartName')!, shrink: true }, { text: `, ${bizNo(f.get('counterpartBizNo')!)}` }] },
    { label: '품목', pieces: [{ text: f.get('itemName')!, shrink: true }, ...(count && count !== '1' ? [{ text: `, ${count}개 품목` }] : [])] },
    { label: '작성일', pieces: [{ text: dayText(issueDate, todayKst) }], flag: issueDate !== todayKst ? '오늘 아님' : undefined },
  ];
  const email = f.get('counterpartEmail') ?? '';
  if (!email) return [...rows, { label: '받는 이메일', pieces: [{ text: '없음, 메일을 보내지 않아요' }] }];
  if (UNSAFE_CHARS.test(email)) return { reason: 'unsafe', label: '받는 이메일' };
  const at = email.lastIndexOf('@');
  if (at <= 0) return { reason: 'unsafe', label: '받는 이메일' };
  const domain = domainToASCII(email.slice(at + 1));
  if (!domain) return { reason: 'unsafe', label: '받는 이메일' };
  return [...rows, { label: '받는 이메일', pieces: [{ text: email.slice(0, at), shrink: true }, { text: `@${domain}` }] }];
}

export const ATTEST_ACTION_TEXT = '홈택스 발급목록에 없음을 확인했어요';
export const ATTEST_FIXED = '발급목록 반영이 늦을 수 있습니다';
const PORTAL_NAME: Record<string, string> = { hometax: '홈택스', gov24: '정부24', sminfo: '중소기업현황정보시스템', insure4: '4대보험 정보연계센터' };
export const attestManualText = (portal: string) => `${PORTAL_NAME[portal] ?? '홈택스'} 발급목록을 직접 확인한 뒤 답해 주세요`;

export const attestRows = (manualCheck?: boolean) => (manualCheck === true ? 3 : 2);

export function summarizeAttest(req: Pick<AttestRequest, 'fields' | 'manualCheck' | 'portal'>): SummaryLine[] | ArmRefusal {
  const f = new Map(req.fields.map((x) => [x.fieldKey, x.value]));
  if (f.size !== req.fields.length) return { reason: 'duplicate' };
  const need = [
    ['counterpartName', '거래처'],
    ['counterpartBizNo', '거래처'],
    ['totalAmount', '합계'],
  ] as const;
  for (const [k, label] of need) if (!f.get(k)) return { reason: 'missing', label };
  for (const [k, label] of need) if (UNSAFE_CHARS.test(f.get(k)!)) return { reason: 'unsafe', label };
  if (!/^\d{10}$/.test(f.get('counterpartBizNo')!)) return { reason: 'unsafe', label: '거래처' };
  if (!AMOUNT.test(f.get('totalAmount')!)) return { reason: 'unsafe', label: '합계' };
  const lines: SummaryLine[] = [
    { label: '합계', amount: true, pieces: [{ text: won(f.get('totalAmount')!) }], tone: 'attention' },
    { label: '거래처', pieces: [{ text: f.get('counterpartName')!, shrink: true }, { text: `, ${bizNo(f.get('counterpartBizNo')!)}` }], tone: 'attention' },
    { label: '', pieces: [{ text: ATTEST_FIXED }], tone: 'attention', note: true },
  ];
  if (req.manualCheck === true) lines.push({ label: '', pieces: [{ text: attestManualText(req.portal) }], tone: 'attention', note: true });
  return lines;
}

export const CARD = {
  padX: 24,
  padY: 16,
  head: 24,
  headGap: 8,
  total: 28,
  sub: 24,
  amountGap: 8,
  row: 24,
  label: 88,
  gap: 12,
  flagPad: 16,
  unit: 8.5,
  textUnit: 7.5,
  irrGap: 12,
  irr: 20,
  btnGap: 12,
  btn: 48,
  stop: 112,
  apart: 48,
  btnUnit: 10,
  btnPadX: 20,
} as const;

const unitAt = (size: 'title' | 'body' | 'sub') => (CARD.unit * { title: 20, body: 16, sub: 14 }[size]) / 14;

const wide = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/u;
export const cells = (s: string) => [...s].reduce((n, c) => n + (wide.test(c) ? 2 : 1), 0);

/** 카드 높이. 금액 줄(합계와 공급가/세액)이 없는 카드(증명서)는 그 칸을 비워 두지 않는다(인수 시험 11-28 #10, 위쪽 빈 띠) */
export const cardHeight = (rows: number, amount = true) =>
  CARD.padY * 2 + CARD.head + CARD.headGap + (amount ? CARD.total + CARD.sub + CARD.amountGap : 0) + rows * CARD.row + CARD.irrGap + CARD.irr + CARD.btnGap + CARD.btn;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface CardTargets {
  approve: Box;
  stop: Box;
}

const approveWidth = (action: string) => Math.ceil(cells(action) * CARD.btnUnit) + CARD.btnPadX * 2;

export function cardTargets(width: number, height: number): CardTargets {
  const y = height - CARD.padY - CARD.btn;
  const ax = CARD.padX + CARD.stop + CARD.apart;
  return { approve: { x: ax, y, width: Math.max(0, width - CARD.padX - ax), height: CARD.btn }, stop: { x: CARD.padX, y, width: CARD.stop, height: CARD.btn } };
}

export const inBox = (b: Box, x: number, y: number) => x >= b.x && y >= b.y && x < b.x + b.width && y < b.y + b.height;

export function overflowLine(lines: SummaryLine[], cardWidth: number, text: CardText = GATE_TEXT): string | null {
  const inner = cardWidth - CARD.padX * 2;
  const valueWidth = inner - CARD.label - CARD.gap * 2;
  for (const l of lines) {
    const flag = l.flag ? cells(l.flag) * unitAt('sub') + CARD.flagPad : 0;
    if (l.amount) {
      const [total, ...rest] = l.pieces;
      if (cells(total?.text ?? '') * unitAt('title') + flag + CARD.gap > inner) return l.label;
      if (rest.reduce((n, p) => n + cells(p.text), 0) * unitAt('body') > inner) return l.label;
      continue;
    }
    const keep = l.pieces.filter((p) => !p.shrink).reduce((n, p) => n + cells(p.text), 0) * unitAt('body');
    const shrinkMin = l.pieces.some((p) => p.shrink) ? 2 * unitAt('body') : 0;
    if (keep + flag + shrinkMin > valueWidth) return l.label || '안내';
  }
  if (cells(text.irreversible) * CARD.textUnit > inner) return '안내';
  if (approveWidth(text.action) > cardTargets(cardWidth, 0).approve.width) return '버튼';
  return null;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export const BAR_CSP = "default-src 'none'; style-src 'self'";

export type BarMode = 'unarmed' | 'armed' | 'refused';
export const BAR_MESSAGES = {
  cursor: '마우스 커서가 보이게 한 뒤 눌러 주세요',
} as const;
export const ACTION_TEXT = '승인하고 발급';
export const batchActionText = (n: number, cancel = false) => `${n}건 차례로 승인하고 ${cancel ? '취소' : '발급'}`;
export const ACTION_TEXT_DUP = '같은 건 기록을 확인했고 발급';
export const IRREVERSIBLE_TEXT = '승인하면 바로 발급되고 메일로 가요. 되돌릴 수 없어요.';
export const IRREVERSIBLE_TEXT_NO_MAIL = '승인하면 바로 발급돼요. 메일은 보내지 않아요. 되돌릴 수 없어요.';
const ATTEST_IRREVERSIBLE_TEXT = '확인하면 이 건을 발급 안 됨으로 기록해요. 되돌릴 수 없어요.';
const STOP_TEXT = '중지';
export const ATTEST_STOP_TEXT = '닫기';
const DOC_TITLE = '세금계산서';

export type CardIcon = 'doc' | 'amend' | 'cancel';
export interface CardText {
  icon?: CardIcon;
  title: string;
  chip: string;
  action: string;
  irreversible: string;
  stop: string;
  /** 금액 줄이 없는 카드(증명서). 금액 칸을 그리지 않고 높이도 그만큼 줄인다(cardHeight 두 번째 인자) */
  noAmount?: true;
}
const title = (name?: string) => (name ? `${DOC_TITLE} ${name}` : DOC_TITLE);
export const GATE_TEXT: CardText = { title: DOC_TITLE, chip: '승인 대기', action: ACTION_TEXT, irreversible: IRREVERSIBLE_TEXT, stop: STOP_TEXT };
export const ATTEST_TEXT: CardText = { title: DOC_TITLE, chip: '확인 필요', action: ATTEST_ACTION_TEXT, irreversible: ATTEST_IRREVERSIBLE_TEXT, stop: ATTEST_STOP_TEXT };
export const SIGN_AFTER: Readonly<Record<string, string>> = {
  '공동/금융인증서': '승인 뒤 인증서 비밀번호를 넣으면',
  '사업자 간편인증': '승인 뒤 휴대폰 간편인증을 마치면',
};
const SIGN_AFTER_DEFAULT = '승인 뒤 홈택스 인증을 마치면';
export const irreversibleText = (auth: string | undefined, mail: boolean): string =>
  `${(auth && Object.hasOwn(SIGN_AFTER, auth) ? SIGN_AFTER[auth] : null) ?? SIGN_AFTER_DEFAULT} ${mail ? '발급/메일 전송' : '발급'}돼요. 되돌릴 수 없어요.`;
export const gateText = (action: string, name?: string, mail = true, auth?: string): CardText => ({ ...GATE_TEXT, title: title(name), action, irreversible: auth === undefined ? (mail ? IRREVERSIBLE_TEXT : IRREVERSIBLE_TEXT_NO_MAIL) : irreversibleText(auth, mail) });
export const attestText = (name?: string): CardText => ({ ...ATTEST_TEXT, title: title(name) });

const ICON_PATHS: Record<CardIcon, string> = {
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  amend: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
  cancel: '<circle cx="12" cy="12" r="9"/><path d="M9 9l6 6M15 9l-6 6"/>',
};
const cardIcon = (icon: CardIcon) => `<svg class="ic${icon === 'cancel' ? ' is-danger' : ''}" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[icon]}</svg>`;

export function buildCardHtml(lines: SummaryLine[], mode: BarMode, msg?: string, text: CardText = GATE_TEXT): string {
  const flag = (l: SummaryLine) => (l.flag ? `<span class="fl">${esc(l.flag)}</span>` : '');
  const amount = lines.find((l) => l.amount);
  const am = amount
    ? `<div class="am"><span class="tot">${esc(amount.pieces[0]?.text ?? '')}</span>${flag(amount)}</div><div class="sub">${amount.pieces
        .slice(1)
        .map((p) => esc(p.text))
        .join('')}</div>`
    : text.noAmount
      ? ''
      : '<div class="am"></div><div class="sub"></div>';
  const rows = lines
    .filter((l) => !l.amount)
    .map((l) => {
      const v = l.pieces.map((p) => `<span class="${p.shrink ? 'sh' : 'kp'}">${esc(p.text)}</span>`).join('');
      return `<div class="ln${l.note ? ' nt' : ''}">${l.note ? '' : `<span class="lb">${esc(l.label)}</span>`}<span class="v">${v}</span>${flag(l)}</div>`;
    })
    .join('');
  const act =
    mode === 'refused'
      ? `<div class="btn ap rf" role="button" aria-disabled="true">${esc(msg ?? '')}</div>`
      : `<div class="btn ap" role="button"><span>${esc(text.action)}</span>${msg ? `<small>${esc(msg)}</small>` : ''}</div>`;
  const attn = lines.some((l) => l.tone === 'attention') ? ' attn' : '';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${BAR_CSP}">
<link rel="stylesheet" href="bar.css"></head>
<body class="${mode}${attn}"><div class="hd">${cardIcon(text.icon ?? 'doc')}<span class="tt">${esc(text.title)}</span><span class="cp">${esc(text.chip)}</span></div>${am}<div class="rows">${rows}</div><div class="irr">${esc(text.irreversible)}</div><div class="btn st" role="button">${esc(text.stop)}</div>${act}</body></html>`;
}

const BAR_COLOR_KEYS = ['accent', 'on-accent', 'accent-soft', 'ink', 'ink-2', 'ink-3', 'surface', 'surface-tint', 'canvas', 'line-strong', 'attention', 'attention-soft', 'danger', 'focus-ring'] as const;
export type BarColors = Record<(typeof BAR_COLOR_KEYS)[number], string>;
export type BarPalette = { light: BarColors; dark: BarColors };

export const BAR_PALETTE_DEFAULT: BarPalette = {
  light: { accent: '#0064D4', 'on-accent': '#FFFFFF', 'accent-soft': '#EBF3FD', ink: '#111112', 'ink-2': '#4B4D4F', 'ink-3': '#686A6E', surface: '#FCFCFC', 'surface-tint': '#F3F4F5', canvas: '#FCFCFC', 'line-strong': '#8F9296', attention: '#8A5A0B', 'attention-soft': '#FBF3E4', danger: '#D92D20', 'focus-ring': '#111112' },
  dark: { accent: '#4B93FF', 'on-accent': '#0B1226', 'accent-soft': '#17263D', ink: '#F3F4F5', 'ink-2': '#C4C6C9', 'ink-3': '#989B9E', surface: '#181819', 'surface-tint': '#232425', canvas: '#181819', 'line-strong': '#76797D', attention: '#E0AE55', 'attention-soft': '#2E2410', danger: '#FF6B5E', 'focus-ring': '#F3F4F5' },
};

const CONTRAST_PAIRS = [
  ['on-accent', 'accent'],
  ['accent', 'accent-soft'],
  ['ink', 'surface'],
  ['ink', 'surface-tint'],
  ['on-accent', 'attention'],
  ['attention', 'attention-soft'],
] as const;

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function barPalette(t: { light: Record<string, string>; dark: Record<string, string> }): { palette: BarPalette; rejected: string | null } {
  const out = { light: {}, dark: {} } as BarPalette;
  for (const theme of ['light', 'dark'] as const) {
    for (const k of BAR_COLOR_KEYS) {
      const v = t[theme]?.[k];
      if (typeof v !== 'string' || !/^#[0-9A-Fa-f]{6}$/.test(v)) return { palette: BAR_PALETTE_DEFAULT, rejected: `format:${theme}.${k}` };
      out[theme][k] = v;
    }
    for (const [fg, bg] of CONTRAST_PAIRS) if (contrast(out[theme][fg], out[theme][bg]) < 4.5) return { palette: BAR_PALETTE_DEFAULT, rejected: `contrast:${theme}.${fg}/${bg}` };
  }
  return { palette: out, rejected: null };
}

export function barCss(t: BarPalette): string {
  const theme = (c: BarColors) => `
html{background:${c.canvas}}
body{background:${c['surface-tint']};color:${c.ink}}
.lb,.sub{color:${c['ink-3']}}
.ic{color:${c.accent}}
.cp{color:${c.accent}}
body.attn .ic,body.attn .cp{color:${c.attention}}
body.refused .ic{color:${c['ink-2']}}
.ic.is-danger,body.attn .ic.is-danger{color:${c.danger}}
.fl{color:${c.accent}}
body.attn .fl{color:${c.attention}}
.st{background:${c.canvas};color:${c.ink};outline:2px solid ${c['line-strong']};outline-offset:2px}
body.armed .ap{background:${c.accent};color:${c['on-accent']}}
body.unarmed .ap{background:${c['accent-soft']};color:${c.accent}}
body.armed.attn .ap{background:${c.attention};color:${c['on-accent']}}
body.unarmed.attn .ap{background:${c['attention-soft']};color:${c.attention}}
body .ap.rf{background:${c.canvas};color:${c['ink-2']}}`;
  const bottomIrr = CARD.padY + CARD.btn + CARD.btnGap;
  return `html,body{margin:0;height:100%;overflow:hidden}
body{position:relative;box-sizing:border-box;padding:${CARD.padY}px ${CARD.padX}px;border-radius:16px;
font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",system-ui,sans-serif;font-size:16px;line-height:${CARD.row}px;font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;user-select:none;cursor:default}
.hd{display:flex;align-items:center;column-gap:${CARD.gap}px;height:${CARD.head}px;margin-bottom:${CARD.headGap}px}
.ic{flex:none;width:20px;height:20px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.tt{flex:1;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp{flex:none;display:inline-flex;align-items:center;gap:8px;height:${CARD.head}px;font-size:14px;line-height:20px;font-weight:600}
.cp::before{content:"";width:6px;height:6px;border-radius:50%;background:currentColor}
.am{display:flex;align-items:center;column-gap:${CARD.gap}px;height:${CARD.total}px}
.tot{font-size:20px;line-height:${CARD.total}px;font-weight:700;letter-spacing:-0.01em;white-space:pre}
.am .fl{margin-left:auto}
.sub{height:${CARD.sub}px;margin-bottom:${CARD.amountGap}px;white-space:pre;overflow:hidden}
.ln{display:flex;column-gap:${CARD.gap}px;align-items:center;white-space:nowrap;height:${CARD.row}px}
.lb{flex:none;width:${CARD.label}px;line-height:${CARD.row}px}
.v{flex:1;display:flex;justify-content:flex-end;min-width:0}
.sh{overflow:hidden;text-overflow:ellipsis;min-width:2ch}
.kp{flex:none;white-space:pre}
.fl{font-size:14px;line-height:20px;font-weight:600}
.nt .v{justify-content:flex-start}
.irr{position:absolute;left:${CARD.padX}px;right:${CARD.padX}px;bottom:${bottomIrr}px;height:${CARD.irr}px;font-size:14px;line-height:${CARD.irr}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.btn{position:absolute;bottom:${CARD.padY}px;height:${CARD.btn}px;box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;border-radius:999px;font-size:16px;line-height:24px;font-weight:600;white-space:nowrap;overflow:hidden}
.btn small{font-size:14px;line-height:20px;font-weight:400}
.st{left:${CARD.padX}px;width:${CARD.stop}px}
.ap{left:${CARD.padX + CARD.stop + CARD.apart}px;right:${CARD.padX}px}
.ap.rf{font-size:14px}
${theme(t.light)}
@media (prefers-color-scheme: dark){${theme(t.dark)}}`;
}

interface MouseIn {
  type: string;
  x: number;
  y: number;
  button?: string;
}

interface KeyIn {
  type: string;
  key: string;
  alt?: boolean;
  control?: boolean;
  meta?: boolean;
}

export const KEYBOARD_APPROVAL = false;

type GateResult = { kind: 'approve' } | { kind: 'refused'; reason: keyof typeof BAR_MESSAGES } | null;

export const STOP_KEYS: readonly string[] = ['Enter', ' ', 'Escape'];

export class BarGate {
  private pressed = false;
  private blocked = false;
  private target: Box = { x: 0, y: 0, width: 0, height: 0 };
  private stopTarget: Box = { x: 0, y: 0, width: 0, height: 0 };
  private stopPressed = false;

  setTargets(t: CardTargets): void {
    this.target = { ...t.approve };
    this.stopTarget = { ...t.stop };
  }

  reset(): void {
    this.pressed = false;
  }

  setCursorBlocked(blocked: boolean): void {
    this.blocked = blocked;
    if (blocked) this.pressed = false;
  }

  get cursorBlocked(): boolean {
    return this.blocked;
  }

  armed(): boolean {
    return !this.blocked;
  }

  private within(x: number, y: number): boolean {
    return inBox(this.target, x, y);
  }

  stop(ev: MouseIn): boolean {
    if (ev.button !== 'left' || (ev.type !== 'mouseDown' && ev.type !== 'mouseUp')) return false;
    const inside = inBox(this.stopTarget, ev.x, ev.y);
    if (ev.type === 'mouseDown') {
      this.stopPressed = inside;
      return false;
    }
    const ok = this.stopPressed && inside;
    this.stopPressed = false;
    return ok;
  }

  track(ev: MouseIn): void {
    if (ev.type === 'mouseLeave' || ((ev.type === 'mouseMove' || ev.type === 'mouseEnter') && !this.within(ev.x, ev.y))) this.pressed = false;
  }

  mouse(ev: MouseIn): GateResult {
    if (ev.type !== 'mouseDown' && ev.type !== 'mouseUp') {
      this.track(ev);
      return null;
    }
    if (ev.button !== 'left') return null;
    if (ev.type === 'mouseDown') {
      this.pressed = false;
      if (!this.within(ev.x, ev.y)) return null;
      if (this.blocked) return { kind: 'refused', reason: 'cursor' };
      this.pressed = true;
      return null;
    }
    const ok = this.pressed && !this.blocked && this.within(ev.x, ev.y);
    this.pressed = false;
    return ok ? { kind: 'approve' } : null;
  }

  key(ev: KeyIn): GateResult {
    if (!KEYBOARD_APPROVAL || this.blocked || ev.type !== 'keyDown') return null;
    return ev.alt && !ev.control && !ev.meta && (ev.key.toLowerCase() === 'y' || ev.key === 'ㅛ') ? { kind: 'approve' } : null;
  }
}

const APPROVAL_CONTEXT = 'SAX-local-approval-v2';
const canon = (a: Omit<LocalApproval, 'mac'>) => cbor([a.v, a.runId, a.gateStepId, a.reqId, a.approvalNonce, a.actionHash, a.exp, a.presence]);

export function issueLocalApproval(key: Uint8Array, req: Pick<GateRequest, 'runId' | 'gateStepId' | 'reqId' | 'approvalNonce' | 'actionHash'>, presence: Presence = 'click', ttlMs = LOCAL_APPROVAL_TTL_MS, now = Date.now()): LocalApproval {
  const body = { v: 2 as const, runId: req.runId, gateStepId: req.gateStepId, reqId: req.reqId, approvalNonce: req.approvalNonce, actionHash: req.actionHash, exp: now + ttlMs, presence };
  return { ...body, mac: createHmac('sha256', key).update(APPROVAL_CONTEXT).update(canon(body)).digest('base64url') };
}

export function verifyLocalApproval(key: Uint8Array, a: LocalApproval, now = Date.now()): boolean {
  if (a?.v !== 2 || !(a.exp >= now)) return false;
  let expected: Buffer;
  try {
    expected = createHmac('sha256', key).update(APPROVAL_CONTEXT).update(canon(a)).digest();
  } catch {
    return false;
  }
  const got = Buffer.from(String(a.mac), 'base64url');
  return got.length === expected.length && timingSafeEqual(got, expected);
}

const canonAttest = (a: Omit<LocalAttestation, 'mac'>) => cbor([a.v, a.intentId, a.stepId, a.attestReqId, a.attestNonce, a.summaryHash, a.kind, a.exp]);

export function issueLocalAttestation(key: Uint8Array, req: Pick<AttestRequest, 'intentId' | 'stepId' | 'attestReqId' | 'attestNonce' | 'summaryHash'>, ttlMs = LOCAL_ATTEST_TTL_MS, now = Date.now()): LocalAttestation {
  const body = { v: 1 as const, intentId: req.intentId, stepId: req.stepId, attestReqId: req.attestReqId, attestNonce: req.attestNonce, summaryHash: req.summaryHash, kind: 'not_committed' as const, exp: now + ttlMs };
  return { ...body, mac: createHmac('sha256', key).update(LOCAL_ATTEST_CONTEXT).update(canonAttest(body)).digest('base64url') };
}

export function verifyLocalAttestation(key: Uint8Array, a: LocalAttestation, now = Date.now()): boolean {
  if (a?.v !== 1 || a.kind !== 'not_committed' || !(a.exp >= now)) return false;
  let expected: Buffer;
  try {
    expected = createHmac('sha256', key).update(LOCAL_ATTEST_CONTEXT).update(canonAttest(a)).digest();
  } catch {
    return false;
  }
  const got = Buffer.from(String(a.mac), 'base64url');
  return got.length === expected.length && timingSafeEqual(got, expected);
}
