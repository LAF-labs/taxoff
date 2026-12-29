// 여러 건 발급 묶음(ADR-059 결정 3, 4, 5)의 값과 확인할 이유. 화면 없이 셈만 한다.

import { bizNoOk } from './fields.js';

/** 확인할 이유는 사람 말로 짧게(결정 4). 화면에는 첫 이유 하나만 보인다. */
export const REASON = {
  party_missing: '거래처가 비어 있어요',
  cp_ambiguous: '같은 이름 거래처가 여럿이에요',
  bizno_missing: '사업자번호가 없어요',
  bizno_invalid: '사업자번호가 틀려요',
  bizno_not_business: '사업자번호가 아니에요',
  amount_missing: '금액이 비어 있어요',
  amount_zero: '금액이 0원이에요',
  amount_negative: '금액이 마이너스예요',
  amount_mismatch: '합계가 맞지 않아요',
  vat_unusual: '부가세가 달라요',
  date_invalid: '날짜를 읽지 못했어요',
  date_future: '앞날 날짜예요',
  date_past: '지난 날짜예요',
  zero_rate: '영세율이에요',
  duplicate_in_file: '같은 금액이 또 있어요',
  party_filled_down: '거래처를 윗줄에서 가져왔어요',
  item_missing: '품목이 비어 있어요',
  biz_closed: '폐업한 곳이에요',
  biz_unregistered: '국세청에 없는 번호예요',
  biz_suspended: '휴업한 곳이에요',
};
/** 국세청 사업자 상태(main이 조회) → 확인할 이유 */
const STATUS_ISSUE = { '02': 'biz_suspended', '03': 'biz_closed', '': 'biz_unregistered' };
/** 사장님이 맞다고 보면 체크만 켜면 되는 이유. 나머지는 고쳐야 넣을 수 있다. */
export const SOFT = new Set(['duplicate_in_file', 'party_filled_down', 'amount_mismatch', 'biz_suspended']);
/** 그 칸을 고치면 파일에서 온 이유가 풀린다 */
const CLEARS = {
  name: ['party_missing', 'party_filled_down'],
  item: ['item_missing'],
  supply: ['amount_mismatch'],
  vat: ['amount_mismatch'],
};
const ORDER = Object.keys(REASON);
const FILE_KEEP = new Set(['bizno_invalid', 'bizno_not_business', 'duplicate_in_file', 'party_filled_down', 'amount_mismatch', 'item_missing']);

/** 화면은 패키지를 불러오지 못해 chat-core의 이름과 부가세 규칙(names.ts partiesNamed, fill.ts splitOf)을 옮겨 적는다. bulk-rows 시험이 둘을 대조한다. */
const LEGAL_FORMS = /주식회사|유한책임회사|유한회사|합자회사|합명회사|영농조합법인|농업회사법인|영어조합법인|어업회사법인|사회적협동조합|협동조합|사회복지법인|의료법인|사단법인|재단법인|\((?:주|유|합|사|재)\)/gu;
const FORM_SHORT = { 주식회사: '(주)', 유한회사: '(유)', 합자회사: '(합)', 사단법인: '(사)', 재단법인: '(재)' };
const plain = (s) => String(s ?? '').normalize('NFKC').replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu, '').replace(/[‐-―−﹘﹣－]/g, '-');
const perName = (read) => {
  const known = new Map();
  return (s) => {
    const name = String(s ?? '');
    if (!known.has(name)) {
      if (known.size >= 20000) known.clear();
      known.set(name, read(plain(name)));
    }
    return known.get(name);
  };
};
const nameKey = perName((s) => s.replace(LEGAL_FORMS, ' ').replace(/\s+/g, '').toLowerCase());
const formsOf = perName((s) => (s.replace(/\s/g, '').match(LEGAL_FORMS) ?? []).map((f) => FORM_SHORT[f] ?? f).sort().join());
const sameName = (a, b) => nameKey(a) === nameKey(b) && (!formsOf(a) || !formsOf(b) || formsOf(a) === formsOf(b));
export function partiesNamed(said, cps) {
  const hits = nameKey(said) ? cps.filter((c) => sameName(c.name, said)) : [];
  const exact = hits.filter((c) => formsOf(c.name) === formsOf(said));
  return exact.length ? exact : hits;
}
export const vatOf = (supply) => (supply == null ? null : Math.floor(supply / 10));
/** 공급가액의 10%(원 아래 버림)이거나, 부가세 포함 금액(100,000원 = 90,909 + 9,091)을 나눈 값이다 */
export const vatFits = (supply, vat) => vat === vatOf(supply) || (supply % 10 === 9 && vat === vatOf(supply) + 1);
const lineKey = (r) => `${r.date}|${r.supply}|${nameKey(r.item)}`;

/** 거래처 칸에 친 글에서 사업자번호와 나머지 이름을 나눈다. 번호가 없으면 null, 검증 숫자가 틀리면 no가 null */
function typedBizNo(text) {
  const s = plain(text);
  const m = /(?<!\d)(?:\d{3}[- ]\d{2}[- ]\d+|\d{10})(?!\d)/.exec(s);
  if (!m) return null;
  const no = m[0].replace(/\D/g, '');
  return { no: bizNoOk(no) ? no : null, name: `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`.replace(/\(\s*\)/, '').trim() };
}
const ownBizNo = (row) => row.saidBizNo ?? row.fileBizNo;

/** 거래처 목록과 맞춘다: 거래처 칸에 친 번호, 파일 번호(이름을 다른 거래처로 고치지 않았으면) → 같은 이름 한 곳 → 여럿이면 확인. 번호와 이름이 목록의 다른 거래처를 가리켜도 확인 */
export function matchParty(row, cps) {
  if (row.nameBeforeWrongNo != null) return { bizNo: null, cpId: null, issue: 'bizno_invalid' };
  const own = ownBizNo(row);
  const hits = partiesNamed(row.name, cps);
  if (own && !row.renamed) {
    const cp = cps.find((c) => c.bizNo === own);
    if (cp && hits.length && !hits.some((c) => c.bizNo === own)) return { bizNo: null, cpId: null, issue: 'bizno_invalid' };
    return { bizNo: own, cpId: cp?.id ?? null, issue: null };
  }
  if (!nameKey(row.name)) return { bizNo: null, cpId: null, issue: 'party_missing' };
  if (hits.length === 1) return { bizNo: hits[0].bizNo || null, cpId: hits[0].id, issue: hits[0].bizNo ? null : 'bizno_missing' };
  if (hits.length > 1) return { bizNo: null, cpId: null, issue: 'cp_ambiguous' };
  return { bizNo: null, cpId: null, issue: 'bizno_missing' };
}

export function rowIssues(row, cps, today, status = {}) {
  const out = new Set(row.fileIssues.filter((c) => FILE_KEEP.has(c)));
  const party = matchParty(row, cps);
  row.bizNo = party.bizNo;
  row.cpId = party.cpId;
  if (!row.name) row.name = cps.find((c) => c.id === row.cpId)?.name ?? '';
  if (!row.name) out.add('party_missing');
  if (party.bizNo) {
    out.delete('bizno_invalid');
    out.delete('bizno_not_business');
  } else if (party.issue && !((party.issue === 'bizno_missing' || party.issue === 'cp_ambiguous') && (out.has('bizno_invalid') || out.has('bizno_not_business')))) out.add(party.issue);
  if (party.bizNo && party.bizNo in status) out.add(STATUS_ISSUE[status[party.bizNo]]);
  if (row.itemOfCp && row.itemOfCp !== row.cpId) row.item = '';
  if (!String(row.item ?? '').trim() && !out.has('item_missing')) {
    row.item = cps.find((c) => c.id === row.cpId)?.item ?? '';
    row.itemOfCp = row.item ? row.cpId : null;
  }
  if (!/[가-힣A-Za-z]/.test(row.item ?? '')) out.add('item_missing');
  row.fileKey ??= lineKey(row);
  if ((row.fileBizNo ? party.bizNo !== row.fileBizNo : !sameName(row.name, row.fileName)) || lineKey(row) !== row.fileKey) out.delete('duplicate_in_file');
  if (row.supply == null) out.add('amount_missing');
  else if (row.supply === 0) out.add('amount_zero');
  else if (row.supply < 0) out.add('amount_negative');
  else if (row.taxable && !vatFits(row.supply, row.vat)) out.add('vat_unusual');
  if (!row.taxable) out.add('zero_rate');
  if (!row.date) out.add('date_invalid');
  else if (row.date > today) out.add('date_future');
  else if (row.date < today) out.add('date_past');
  return ORDER.filter((c) => out.has(c));
}
export const isHard = (issues) => issues.some((c) => !SOFT.has(c));
export const totalOf = (r) => (r.supply == null ? null : r.supply + (r.vat ?? 0));

/** main이 읽은 행(BulkRow) → 화면 행. 확인할 건은 체크가 꺼진 채 맨 위로 모은다(결정 4). */
export function makeBatch(rows, cps, today, id = `bulk-${Date.now()}`, status = {}) {
  const list = rows.map((r) => {
    const numbered = cps.filter((c) => r.bizNo && c.bizNo === r.bizNo);
    const [name, item] = partiesNamed(r.item, numbered).length && !partiesNamed(r.name, cps).length ? [r.item, r.name] : [r.name, r.item];
    const row = { key: r.key, line: r.line, name, fileName: name, fileBizNo: r.bizNo, bizNo: r.bizNo, cpId: null, date: r.date, item, supply: r.supply, vat: r.vat, taxable: r.taxable, fileIssues: [...r.fileIssues], vatTouched: false, itemOfCp: null, issues: [], on: true, flagged: false };
    row.issues = rowIssues(row, cps, today, status);
    row.on = row.issues.length === 0;
    row.flagged = !row.on;
    return row;
  });
  const flagged = list.filter((r) => r.flagged);
  return { id, today, status: { ...status }, rows: [...flagged, ...list.filter((r) => !r.flagged)], rev: 0 };
}

/** 앱을 끄기 전에 두고 간 묶음을 고친 값 그대로 되살린다. 거래처와 날짜는 오늘 기준으로 다시 보고, 새로 걸리는 건은 체크를 끄고 다 풀린 건은 켠다. */
export function reviveBatch(saved, cps, today) {
  for (const r of saved.rows) {
    const had = r.issues;
    r.issues = rowIssues(r, cps, today, saved.status);
    if (r.issues.length === 0 && had.length) r.on = true;
    if (isHard(r.issues) || r.issues.some((c) => !had.includes(c))) r.on = false;
    r.flagged ||= r.issues.length > 0;
  }
  return { ...saved, today, rows: [...saved.rows.filter((r) => r.flagged), ...saved.rows.filter((r) => !r.flagged)], rev: 0 };
}

/** 칸 하나를 고친다. 거래처 칸에 사업자번호를 치면 그 번호의 거래처로 바꾼다. 이름을 거래처 목록에 있는 이름으로 고치면 그 거래처로 바꾸고, 그 이름이 여럿인데 줄의 번호가 그중에 없으면 묻는다. 목록에 없는 이름으로 고치면, 줄의 번호가 목록에 있는 거래처의 것일 때는 묻고 아니면 번호를 그대로 둔다. 공급가액을 고치면 부가세가 따라 바뀐다(따로 고친 뒤에는 그대로). 확인할 것이 다 풀리면 체크가 저절로 켜진다. */
export function editRow(batch, row, field, value, cps) {
  if ((typeof value === 'string' ? value.trim() : value) === row[field]) return;
  for (const c of CLEARS[field] ?? []) row.fileIssues = row.fileIssues.filter((x) => x !== c);
  if (field === 'name') {
    const typed = typedBizNo(value);
    const name = row.nameBeforeWrongNo ?? row.name;
    row.nameBeforeWrongNo = typed && !typed.no ? name : null;
    if (typed?.no) {
      row.name = cps.find((c) => c.bizNo === typed.no)?.name ?? (typed.name || name);
      Object.assign(row, { saidBizNo: typed.no, saidName: row.name, renamed: false });
    } else {
      row.name = String(value).trim();
      const named = partiesNamed(row.name, cps);
      const first = row.saidName ?? row.fileName;
      const asFirst = nameKey(row.name) === nameKey(first) && formsOf(row.name) === formsOf(first);
      const isOwn = (c) => c.bizNo === ownBizNo(row);
      row.renamed = !asFirst && (named.length ? !named.some(isOwn) : row.renamed || cps.some(isOwn));
    }
  } else if (field === 'item') {
    row.item = String(value).trim();
    row.itemOfCp = null;
  } else if (field === 'date') row.date = value;
  else if (field === 'supply') {
    row.supply = value;
    if (!row.vatTouched) row.vat = row.taxable ? vatOf(value) : 0;
  } else if (field === 'vat') {
    row.vat = value;
    row.vatTouched = true;
  }
  const had = row.issues;
  row.issues = rowIssues(row, cps, batch.today, batch.status);
  if (row.issues.length === 0 && had.length) row.on = true;
  if (isHard(row.issues) || row.issues.some((c) => !had.includes(c))) row.on = false;
  row.flagged = row.flagged || row.issues.length > 0;
  batch.rev++;
}

/** 맨 앞 체크. 고쳐야 하는 이유가 남은 건은 켜지지 않는다. */
export function setOn(batch, row, on) {
  if (on && isHard(row.issues)) return false;
  row.on = on;
  batch.rev++;
  return true;
}

export function summary(batch) {
  const on = batch.rows.filter((r) => r.on);
  const off = batch.rows.filter((r) => !r.on);
  const dates = on.map((r) => r.date).filter(Boolean).sort();
  const largest = on.reduce((m, r) => (m && (totalOf(m) ?? 0) >= (totalOf(r) ?? 0) ? m : r), null);
  return {
    ready: on.length,
    parties: new Set(on.map((r) => r.bizNo ?? nameKey(r.name))).size,
    supply: on.reduce((s, r) => s + (r.supply ?? 0), 0),
    vat: on.reduce((s, r) => s + (r.vat ?? 0), 0),
    total: on.reduce((s, r) => s + (totalOf(r) ?? 0), 0),
    from: dates[0] ?? null,
    to: dates[dates.length - 1] ?? null,
    largest,
    attention: batch.rows.filter((r) => r.issues.length && !r.on).length,
    excluded: off.length,
    excludedAttention: off.length > 0 && off.every((r) => r.issues.length > 0),
  };
}

/** 발급 직전 main이 다시 조회한 상태를 묶음에 더한다. 폐업이나 없는 번호가 된 건은 체크가 꺼지고 확인할 건으로 올라간다. 바뀐 건 수를 돌려준다. */
export function applyStatus(batch, status, cps) {
  batch.status = { ...batch.status, ...status };
  let n = 0;
  for (const r of batch.rows) {
    const before = r.issues.join(',');
    r.issues = rowIssues(r, cps, batch.today, batch.status);
    if (r.issues.join(',') === before) continue;
    n++;
    if (isHard(r.issues)) r.on = false;
    r.flagged = r.flagged || r.issues.length > 0;
  }
  if (n) {
    batch.rows = [...batch.rows.filter((r) => r.flagged), ...batch.rows.filter((r) => !r.flagged)];
    batch.rev++;
  }
  return n;
}

/** 발급할 건만 main에 보낼 값으로(bulk.issue). 확인할 이유가 남은 건은 사장님이 체크를 켠 것이다. */
export function issuePayload(batch) {
  return batch.rows.filter((r) => r.on).map((r) => ({ key: r.key, name: r.name, bizNo: r.bizNo ?? '', cpId: r.cpId, date: r.date ?? '', item: r.item, supply: r.supply ?? 0, vat: r.vat ?? 0, taxable: r.taxable }));
}

/** 묶음 전체를 묶은 대조 값(결정 5): 행마다 번호, 작성일, 공급가액, 부가세. 승인 뒤 한 행이라도 바뀌면 달라진다. */
export function batchDigest(batch) {
  return batch.rows.filter((r) => r.on).map((r) => `${r.bizNo ?? ''}|${r.date ?? ''}|${r.supply ?? ''}|${r.vat ?? ''}`).join('\n');
}

export function dateLabel(iso, today) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${String(y) === today.slice(0, 4) ? '' : `${y}년 `}${m}월 ${d}일`;
}
export function periodLabel(from, to, today) {
  if (!from) return '';
  if (from === to) return dateLabel(from, today);
  const a = dateLabel(from, today);
  const b = from.slice(0, 7) === to.slice(0, 7) ? `${Number(to.slice(8))}일` : dateLabel(to, today);
  return `${a}부터 ${b}`;
}

const valid = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
};
const nearestYear = (today, m, d) => {
  const y = Number(today.slice(0, 4));
  const away = (iso) => Math.abs(Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`));
  return [y - 1, y, y + 1].flatMap((x) => valid(x, m, d) ?? []).sort((a, b) => away(a) - away(b))[0] ?? null;
};
/** 표 칸에 친 날짜: "11월 24일", "11/24", "11.24"(오늘에 가장 가까운 해), "2026-11-24", "2026.11.24", "24일"(이번 달) */
export function parseDateInput(text, today) {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const ty = Number(today.slice(0, 4));
  let m = /^(\d{4})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?$/.exec(s);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})\s*[-./월]\s*(\d{1,2})\s*일?$/.exec(s);
  if (m) return nearestYear(today, Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})\s*일$/.exec(s);
  if (m) return valid(ty, Number(today.slice(5, 7)), Number(m[1]));
  return null;
}
const EOK_MAN = /^(?!.*\..*[억만].)(?:(\d{1,4}(?:\.\d{1,2})?)억)?(?:(\d{1,4}(?:\.\d{1,2})?|\d{1,2}(?:\.\d)?[천백])만(?:(\d)천|(\d{4}))?)?$/u;
const SMALL = { 천: 1000, 백: 100 };
const LOOSE = /(?<!\d),|,(?!\d{3}(?!\d))|\d\s+\d/;
/** 표 칸에 친 금액: 숫자와 쉼표, "30만원", "1억 2천만"처럼 억과 만으로 쓴 금액. 비우면 null, 못 읽으면 undefined. bulk-rows 시험이 chat-core의 parseKrw와 대조한다 */
export function parseAmountInput(text) {
  const s = String(text ?? '').replace(/[,\s원₩]/g, '');
  if (!s) return null;
  if (/^-?\d{1,13}$/.test(s)) return Number(s);
  const m = LOOSE.test(text) ? null : EOK_MAN.exec(s);
  if (!m) return undefined;
  const [, eok = '0', man = '0', cheon = '0', rest = '0'] = m;
  return Math.round(parseFloat(eok) * 1e8 + parseFloat(man) * (SMALL[man.at(-1)] ?? 1) * 1e4 + Number(cheon) * 1e3 + Number(rest));
}
