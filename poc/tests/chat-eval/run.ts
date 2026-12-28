import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { CounterpartyRepo, openDatabase, ProfileRepo, syntheticBizNo, type Db } from '@sax/db';
import { CHAT_AGENT_CANNOT_TEXT, ChatAgent, gatewayChatAgentModel, periodEnd, type DomainCall, type DraftResultCard, type ReportWindow, type StepParams, type StepResult } from '@sax/engine';
import { amendCardNew, amendCardOriginal, amendCardMoved, amendCardSay, amendCardUpdate, amendCardAgain, amendCardFits, BOARD_DONE_MAX, certDocOf, monthOf, nameCore, type AmendCard } from '@sax/chat-core';
import { BundleCatalog, CHAT_AGENT, toolsetDigest, toolsetPrefix } from '@sax/model';
import { Egress } from '@sax/net';
import { openAIResponsesBody } from '../../services/gateway/src/providers.ts';
import { AGENT_SLOT_MISSING_TEXT, AgentChat, type AgentTurnResult, type DraftCard, type IssuedRow } from '../../apps/desktop/src/agent-chat.ts';
import { bankStart } from '../../apps/desktop/src/bank-chat.ts';
import { againFor } from '../../apps/desktop/src/board.ts';
import { bizState } from '../../apps/desktop/src/shell-model.ts';
import { CASES, SEED, type Case, type DraftExpect, type Ledger, type SeedCp, type SeedRow, type Turn, type TurnExpect } from './cases.ts';

const lastDayOf = (m: string) => `${m}-${String(new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate()).padStart(2, '0')}`;
const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function reportOf(L: Ledger, month: string, months: ReportWindow) {
  const end = periodEnd(month, months);
  const from = `${monthOf(`${end}-01`, 1 - months)}-01`;
  const to = L.today < lastDayOf(end) ? L.today : lastDayOf(end);
  const prevFrom = `${monthOf(from, -months)}-01`;
  const prevEnd = lastDayOf(monthOf(`${end}-01`, -months));
  const sameTo = dayAdd(prevFrom, (Date.parse(to) - Date.parse(from)) / 86_400_000);
  const sameDays = to < lastDayOf(end) && sameTo < prevEnd ? { from: prevFrom, to: sameTo } : null;
  const sum = (a: string, b: string) => L.sales.filter((r) => r.date >= a && r.date <= b).reduce((t, r) => t + r.total, 0);
  const cur = sum(from, to);
  const prev = sum(prevFrom, sameDays?.to ?? prevEnd);
  return {
    from, to,
    change: { sales: { diff: cur - prev, pct: prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null }, purchase: null, lastYearSales: null },
    prev: { sales: { amount: prev, partial: false }, purchase: { amount: null, partial: false }, comparable: { sales: true, purchase: false }, cardless: { sales: false, purchase: false }, sameDays },
  };
}

const emailOf = (c: SeedCp, i: number): string | null => (c.email === undefined ? `tax${i}@example.invalid` : c.email);

const arg = (k: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3);
const FAKE = process.argv.includes('--fake');
const REPLAY = arg('replay');
const KEY = FAKE || REPLAY ? '' : (process.env.OPENROUTER_API_KEY ?? '');
const MODEL = process.env.EVAL_MODEL ?? arg('model') ?? '';
const PROVIDERS = (process.env.EVAL_PROVIDERS ?? process.env.OPENROUTER_PROVIDERS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
const RUNS = Number(arg('runs') ?? 1);
const JOBS = Number(arg('jobs') ?? 4);
const ONLY = arg('only')?.split(',');
const OUT = arg('out') ?? path.join(import.meta.dirname, '../../reports/chat-eval/latest.json');
const COST_CAP = Number(arg('cap') ?? 1);
const PRICE = { in: 0.3, cached: 0.006, out: 1.2 };

if (!FAKE && !REPLAY && (!KEY || !MODEL)) {
  console.error('OPENROUTER_API_KEY와 EVAL_MODEL이 필요합니다(배선만 볼 때는 --fake, 지난 보고서의 모델 출력을 지금 코드에 다시 돌릴 때는 --replay=<보고서>).');
  process.exit(2);
}

const EVAL_T0 = Date.now();
const DAY_MS = 86_400_000;
const kstDay = (ms: number) => new Date(ms + 9 * 3600_000).toISOString().slice(0, 10);

const usage = { calls: 0, input: 0, cached: 0, output: 0, reasoning: 0, errors: 0, ms: [] as number[], turnMs: [] as number[], turnCalls: [] as number[] };
const costUsd = () => ((usage.input - usage.cached) * PRICE.in + usage.cached * PRICE.cached + usage.output * PRICE.out) / 1e6;

type Upstream = { status: string; output: Array<Record<string, unknown>>; provider?: string; model?: string; ms?: number; attempts?: number; outTokens?: number; reasoningTokens?: number };
async function upstream(input: unknown[], sink: Sink): Promise<Upstream> {
  if (process.env.EVAL_DUMP) console.error('INPUT', JSON.stringify(input, (_k, v) => (typeof v === 'string' && v.length > 400 ? `${v.slice(0, 120)}…(${v.length}자)` : v)));
  if (FAKE) return fakeUpstream(input);
  if (REPLAY) return replayUpstream(sink);
  if (costUsd() > COST_CAP) throw new Error('cost_cap');
  const body: Record<string, unknown> = openAIResponsesBody({
    model: MODEL,
    prefix: toolsetPrefix(CHAT_AGENT),
    effort: CHAT_AGENT.effort,
    maxOutputTokens: CHAT_AGENT.maxOutputTokens,
    tools: CHAT_AGENT.tools,
    output: CHAT_AGENT.output,
    input,
    cacheKey: 'chat-eval',
    safetyId: 'chat-eval',
  });
  if (process.env.EVAL_EFFORT) body.reasoning = process.env.EVAL_EFFORT === 'none' ? { enabled: false } : { effort: process.env.EVAL_EFFORT };
  if (PROVIDERS.length) body.provider = { zdr: true, data_collection: 'deny', only: PROVIDERS, allow_fallbacks: false, require_parameters: true };
  const t0 = performance.now();
  for (let attempt = 0; ; attempt++) {
    const res = await fetch('https://openrouter.ai/api/v1/responses', {
      method: 'POST',
      headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    }).catch(() => null);
    if (res && res.status === 200) {
      const d = (await res.json()) as { provider?: string; model?: string; status?: string; output?: Array<Record<string, unknown>>; usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number }; output_tokens_details?: { reasoning_tokens?: number } } };
      usage.calls++;
      usage.input += d.usage?.input_tokens ?? 0;
      usage.output += d.usage?.output_tokens ?? 0;
      usage.cached += d.usage?.input_tokens_details?.cached_tokens ?? 0;
      usage.reasoning += d.usage?.output_tokens_details?.reasoning_tokens ?? 0;
      const ms = Math.round(performance.now() - t0);
      usage.ms.push(ms);
      if (ms >= 15_000) console.error(`느린 호출 ${ms}ms model=${d.model} provider=${d.provider} 시도=${attempt + 1} 출력=${d.usage?.output_tokens} 추론=${d.usage?.output_tokens_details?.reasoning_tokens}`);
      return { status: String(d.status ?? ''), output: d.output ?? [], provider: String(d.provider ?? ''), model: String(d.model ?? ''), ms, attempts: attempt + 1, outTokens: d.usage?.output_tokens ?? 0, reasoningTokens: d.usage?.output_tokens_details?.reasoning_tokens ?? 0 };
    }
    if (attempt >= 2 || (res && res.status < 500 && res.status !== 429)) {
      usage.errors++;
      const detail = res ? `${res.status} ${(await res.text().catch(() => '')).slice(0, 300)}` : 'network';
      throw new Error(`upstream ${detail}`);
    }
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
}

function fakeUpstream(input: unknown[]): { status: string; output: Array<Record<string, unknown>> } {
  const msg = (o: object) => ({ status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(o) }] }] });
  const last = input.at(-1) as { type?: string; output?: string } | undefined;
  if (last?.type === 'function_call_output') {
    const o = JSON.parse(String(last.output)) as { ref: string | null };
    return msg({ kind: 'did', text: '카드를 만들었어요.', show: o.ref ? [o.ref] : [], ask: null, reason: null });
  }
  const text = (input[0] as { content: Array<{ text: string }> }).content[0]!.text.split('[지금]').at(-1)!;
  if (process.env.EVAL_DEBUG) console.error(text);
  const name = /\[NAME_\d+\]/.exec(text)?.[0];
  const amt = /\[AMT_\d+\]/.exec(text)?.[0];
  if (!name || !amt) return msg({ kind: 'smalltalk', text: '안녕하세요.', show: [], ask: null, reason: null });
  return { status: 'completed', output: [{ type: 'function_call', call_id: `call_${randomBytes(3).toString('hex')}`, name: 'invoice_draft', arguments: JSON.stringify({ counterparty: name, amount: amt, vat: null, item: null, date_month_offset: null, date_day: null, quantity: null, unit_price: null, copies: null }) }] };
}

type Recorded = Array<{ turns: Array<{ trace: Array<{ out: Array<Record<string, unknown>> }> }> }>;
const RECORDED: Map<string, Recorded[number]['turns']> = REPLAY
  ? new Map((JSON.parse(fs.readFileSync(REPLAY, 'utf8')) as { cases: Array<{ id: string; run: number } & Recorded[number]> }).cases.filter((c) => c.run === 1).map((c) => [c.id, c.turns]))
  : new Map();

/** 인자가 생기기 전에 기록한 호출: 매출, 매입 조회는 그달 전체 조회로, 세금계산서 카드는 한 장으로 다시 돌린다 */
function oldShape(name: string, args: string): string {
  const a = JSON.parse(args) as Record<string, unknown>;
  if ((name === 'sales_summary' || name === 'purchase_summary') && !('period' in a)) return JSON.stringify({ ...a, period: 'month', counterparty: null });
  if (name === 'invoice_draft' && !('copies' in a)) return JSON.stringify({ ...a, copies: null });
  return args;
}

function replayUpstream(sink: Sink): Upstream {
  const out = sink.script.shift();
  if (!out) throw new Error('replay_exhausted');
  const item = (i: Record<string, unknown>): Record<string, unknown> | null =>
    i.type === 'function_call' ? { type: 'function_call', call_id: `call_${randomBytes(3).toString('hex')}`, name: i.name, arguments: oldShape(String(i.name), String(i.args)) }
    : i.type === 'message' ? { type: 'message', role: 'assistant', content: (i.content as Array<{ text?: string }>).map((c) => ({ type: 'output_text', text: c.text ?? '' })) }
    : null;
  return { status: 'completed', output: out.map(item).filter((x) => x !== null) };
}

async function startGateway(sink: Sink): Promise<{ origin: string; close: () => void }> {
  const digest = toolsetDigest(CHAT_AGENT);
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      if (req.url === '/v1/run-tokens') return send(200, { runToken: `sxr1.${Buffer.from(JSON.stringify(body)).toString('base64url')}.sig`, expiresAt: '2099-01-01T00:00:00Z', budget: { l1: 99, l2: 99 } });
      if (req.url !== '/v1/respond' || body.toolset !== CHAT_AGENT.id) return send(404, {});
      const replay = (body.replay as Array<{ item?: unknown; type?: string; call_id?: string; output?: string }> | undefined) ?? [];
      const input = [...(body.messages as unknown[]), ...replay.map((r) => ('item' in r && r.item ? r.item : { type: 'function_call_output', call_id: r.call_id, output: r.output }))];
      sink.inputs.push(((body.messages as Array<{ content?: Array<{ text?: string }> }>)[0]?.content ?? []).map((c) => c.text ?? '').join('\n'));
      try {
        const r = await upstream(input, sink);
        sink.trace.push({ sent: replay.length, provider: r.provider ?? '', model: r.model ?? '', ms: r.ms ?? 0, attempts: r.attempts ?? 1, outTokens: r.outTokens ?? 0, reasoningTokens: r.reasoningTokens ?? 0, out: r.output.map(brief) });
        if (process.env.EVAL_DUMP) console.error('OUTPUT', JSON.stringify(r.output, (_k, v) => (typeof v === 'string' && v.length > 400 ? `${v.slice(0, 120)}…(${v.length}자)` : v)));
        const tag = (item: unknown) => createHash('sha256').update(JSON.stringify(item)).digest('hex');
        send(200, { model: MODEL || 'fake', status: r.status, output: r.output.map((item) => ({ item, tag: tag(item) })), usage: { input_tokens: 0, output_tokens: 0 }, toolsetDigest: digest });
      } catch (e) {
        sink.err = (e as Error).message;
        send(503, { error: 'gateway.upstream_error' });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
type Trace = { sent: number; provider: string; model: string; ms: number; attempts: number; outTokens: number; reasoningTokens: number; out: Array<Record<string, unknown>> };
interface Sink {
  trace: Trace[];
  err: string;
  script: Array<Array<Record<string, unknown>>>;
  inputs: string[];
}
function brief(i: Record<string, unknown>): Record<string, unknown> {
  if (i.type === 'function_call') return { type: i.type, name: i.name, args: String(i.arguments ?? '') };
  if (i.type === 'message') return { type: i.type, content: (i.content as Array<{ type?: string; text?: string }> | undefined)?.map((c) => ({ type: c.type, text: String(c.text ?? '') })) };
  return { type: i.type };
}

function seedDb(L: Ledger): { db: Db; profileId: string; cpIds: Map<string, string>; dir: string } {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-chat-eval-'));
  const db = openDatabase(path.join(dir, 'db.sqlite'), new Uint8Array(randomBytes(32)));
  const profileId = new ProfileRepo(db).upsert({ kind: 'business', displayName: L.owner.name, bizNo: syntheticBizNo(70), corpNo: L.vat.corporate ? '1101110000001' : null, repName: L.owner.rep, bizType: null, bizItem: null, address: null, email: null, signMethod: null }).id;
  const repo = new CounterpartyRepo(db);
  const cpIds = new Map(L.cps.map((c, i) => [c.key ?? c.name, repo.create({ name: c.name, bizNo: syntheticBizNo(71 + i), email: emailOf(c, i), ...(c.rep ? { repName: c.rep } : {}) }).id]));
  return { db, profileId, cpIds, dir };
}

interface TurnLog {
  say: string;
  calls: Array<{ tool: string; args: string }>;
  model: { kind: string; ask: string | null; filtered: string | null; raw: string } | null;
  trace: Trace[];
  ms: number;
  result: AgentTurnResult;
  created: Array<EvalCard & { name: string; itemShown: string | null }>;
  open: Array<EvalCard & { name: string; itemShown: string | null }>;
  amended: Array<{ names: string[]; amount: number | null }>;
  input: string | null;
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
}

function callArgs(c: DomainCall, names: Map<string, string>): string {
  return JSON.stringify(c, (k, v) => (k === 'tool' ? undefined : k === 'counterpartyId' && typeof v === 'string' ? (names.get(v) ?? v) : v));
}

async function runCase(c: Case): Promise<TurnLog[]> {
  const sink: Sink = { trace: [], err: '', script: [], inputs: [] };
  const gw = await startGateway(sink);
  const env = seedDb(c.ledger ?? SEED);
  try {
    return await runTurns(c, env, gw.origin, sink);
  } finally {
    gw.close();
    env.db.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
}

async function runTurns(c: Case, env: ReturnType<typeof seedDb>, origin: string, sink: Sink): Promise<TurnLog[]> {
  const catalog = BundleCatalog.load();
  const egress = new Egress({ env: {}, testOrigins: { gateway: origin }, gateway: { auth: { headers: async () => ({ authorization: 'DPoP eval', dpop: 'proof' }) }, bundles: catalog.allowEntries() } });
  const L = c.ledger ?? SEED;
  const start = Date.parse(`${L.today}T03:00:00Z`);
  let shift = 0;
  const now = () => start + (Date.now() - EVAL_T0) + shift;
  const today = () => kstDay(now());
  const nameOf = new Map([...env.cpIds].map(([n, id]) => [id, n]));
  const seedCp = (key: string) => L.cps.find((x) => (x.key ?? x.name) === key)!;
  const cps = L.cps.map((x, i) => ({ id: env.cpIds.get(x.key ?? x.name)!, name: x.name, item: x.item, bizNo: syntheticBizNo(71 + i), email: emailOf(x, i), phone: x.phone ?? null, remark: x.remark ?? null, state: bizState(x.status ?? ''), checkedOn: x.checkedOn ?? null }));
  const row = (r: SeedRow): IssuedRow => {
    const supply = Math.round((r.total * 10) / 11);
    return { counterpartyId: env.cpIds.get(r.cp)!, counterparty: seedCp(r.cp).name, date: r.date, total: r.total, approvalNo: r.approvalNo ?? null, issueDate: r.date, supply, tax: r.total - supply, item: seedCp(r.cp).item ?? '용역', amend: null };
  };
  const drafts: EvalCard[] = [];
  const redo = c.board?.redo ?? [];
  const amendCards = new Map<string, AmendCard>();
  const amends: Array<{ runId: string; names: string[]; amount: number | null }> = [];
  const putAmend = (runId: string, card: AmendCard) => {
    const o = amendCardOriginal(card);
    amendCards.set(runId, card);
    amends.push({ runId, names: o ? [o.counterpartName] : [...new Set(card.originals.map((x) => x.counterpartName))], amount: card.values?.supply ?? card.said.supply ?? null });
  };
  let seq = 0;
  let cur: { calls: TurnLog['calls']; model: TurnLog['model'] } = { calls: [], model: null };
  const summary = (d: EvalCard): DraftResultCard => ({ counterpartyId: d.counterpartyId, amount: d.amount ?? 0, vat: d.vat ?? 'separate', vatGuessed: d.vat === null, writeDate: d.writeDate ?? today(), quantity: d.quantity, unitPrice: d.unitPrice, canPrepare: d.status === 'draft' });
  const boot = () => {
    const engine = new ChatAgent(env.db, { model: gatewayChatAgentModel(egress), closeOnCards: process.env.EVAL_CLOSE !== '0', now });
    return new AgentChat({
      step: async (p: StepParams): Promise<StepResult> => {
        const r = await engine.step(p);
        if (r.kind === 'tools') cur.calls.push(...r.calls.map((x) => ({ tool: x.tool, args: callArgs(x, nameOf) })));
        else cur.model = { kind: r.reply.kind, ask: r.reply.ask, filtered: r.reply.filtered, raw: r.reply.text };
        return r;
      },
      profileId: () => env.profileId,
      drafts: {
        list: () => drafts.map((d) => ({ ...d })),
        setupMissing: () => false,
        create: (counterpartyId, amount, vat, item, extra = {}) => {
          const runId = `run${++seq}`;
          drafts.push({ runId, counterpartyId, amount, vat, item, status: 'draft', writeDate: extra.writeDate ?? null, quantity: extra.quantity ?? null, unitPrice: extra.unitPrice ?? null });
          return { runId, card: summary(drafts.at(-1)!) };
        },
        update: (runId, patch) => {
          const d = drafts.find((x) => x.runId === runId)!;
          if (d.status !== 'draft') throw new Error('not_draft');
          const { writeDate, quantity, unitPrice, ...rest } = patch;
          Object.assign(d, rest);
          if (patch.amount !== undefined) Object.assign(d, quantity && unitPrice ? { quantity, unitPrice } : { quantity: null, unitPrice: null });
          if (writeDate !== undefined) d.writeDate = writeDate === today() ? null : writeDate;
          return summary(d);
        },
        redraft(runId, patch) {
          const old = drafts.find((x) => x.runId === runId)!;
          const id = `run${++seq}`;
          drafts.push({ ...old, runId: id, status: 'draft' });
          this.update(id, patch);
          return { runId: id, card: summary(drafts.at(-1)!) };
        },
        discard: (runId) => {
          if (amendCards.delete(runId)) return;
          drafts.find((x) => x.runId === runId)!.status = 'discarded';
        },
        cert: (doc) => {
          const def = certDocOf(doc);
          if (!def) return { none: true as const };
          if (def.personalLogin) return { personalLogin: true as const };
          return { runId: `cert${++seq}` };
        },
        amend: (originals, said, named) => {
          const open = [...amendCards].find(([, x]) => amendCardFits(x, originals, named));
          const runId = open?.[0] ?? `amend${++seq}`;
          putAmend(runId, open ? amendCardAgain(open[1], originals, said, today(), named) : amendCardNew(originals, said, today(), named));
          return { runId, ...(open ? { open: true as const } : {}) };
        },
        openAmends: () => [...amendCards].map(([runId, x]) => ({ runId, counterpartyId: (amendCardOriginal(x) ?? x.originals[0]!).counterpartyId })),
        amendSay: (runId, said) => {
          const was = amendCards.get(runId)!;
          const now = amendCardSay(was, said, today());
          putAmend(runId, now);
          return amendCardMoved(was, now);
        },
      },
      issued: () => {
        const app = new Set(L.issued.map((r) => `${r.cp} ${r.date} ${r.total}`));
        return [...L.issued.map(row), ...L.sales.filter((r) => !app.has(`${r.cp} ${r.date} ${r.total}`)).map((r) => ({ ...row(r), approvalNo: null, amend: null, outside: true as const }))];
      },
      receivables: async () => L.receivables.map(row),
      payables: async () => L.payables.map(row),
      invoices: async (kind, month, months) => {
        const { from, to } = reportOf(L, month, months);
        const rows = kind === 'sale' ? L.sales.filter((r) => r.date >= from && r.date <= to).map(row) : [];
        const line = { amount: rows.reduce((t, r) => t + (r.total ?? 0), 0), partial: false };
        return { line, rows, book: { total: line, parts: [{ name: '세금계산서', line }] }, asOf: `${today()}T09:00:00+09:00` };
      },
      cashFlow: async (month: string) => L.cash[month] ?? null,
      vat: async () => L.vat,
      counterparties: () => cps,
      setRemarks: async (ids, remark) => {
        for (const c of cps) if (ids.includes(c.id)) c.remark = remark;
      },
      documents: async () => [{ id: 'doc-1', name: '사업자등록증명', code: 'H-03', issuedOn: L.today, printable: true }, { id: 'doc-2', name: '납세증명서', code: 'H-04', issuedOn: '2026-11-03', printable: true }],
      report: async (month, months) => reportOf(L, month, months),
      reportPdf: async (month) => ({ name: `택스오프 리포트 ${month}.pdf`, pages: 2 }),
      bizStatus: async () => ({ state: 'active', closedOn: null }),
      myBusiness: () => ({ name: L.owner.name, email: null }),
      bundle: async (month) => ({ month, label: `${Number(month.slice(5))}월`, entries: [], gaps: [], bank: [], payroll: null, cash: null, evidence: [], zipName: `${month}.zip`, files: [], madeAt: new Date(now()).toISOString() }),
      setting: async (key, value) => (key === 'phone_approve' && value === 'on' ? 'no_phone' : undefined),
      promise: async (counterpartyId) => L.receivables.filter((r) => env.cpIds.get(r.cp) === counterpartyId).map(row),
      canChangePin: () => true,
      canPair: () => true,
      bank: (said) => bankStart({ tabs: () => [], accounts: async () => [], supported: async (b) => b === '우리은행', refresh: async () => undefined }, said),
      authChoices: async () => ({ auth: 'cert', pick: 'npki-1', certs: [{ id: 'npki-1', owner: L.owner.name, kind: 'corp', expiresOn: '2027-03-02' }] }),
      depositMatch: async (counterpartyId) => {
        const r = L.receivables.find((x) => env.cpIds.get(x.cp) === counterpartyId);
        if (!r) return 'none';
        const id = `rv-${r.cp}`;
        return { receivableId: id, writtenOn: r.date, total: r.total, remaining: r.total, deposits: [{ txnId: 'tx-1', day: today(), payer: r.cp, account: '우리 8842', amount: r.total, accept: { ids: [id], closeFee: false }, full: true }] };
      },
      board: async () => {
        const done = L.issued.filter((r) => r.date === today()).map((r) => ({ kind: 'invoice' as const, counterpartyId: env.cpIds.get(r.cp)! }));
        return { payroll: false, running: c.board?.running ?? [], runningMore: false, background: c.board?.background ?? [], redo: redo.map((x, i) => ({ id: `redo-${i}`, kind: 'invoice' as const, counterpartyId: env.cpIds.get(x.cp)! })), inbox: { count: { invoice: L.inbox.invoice, doc: L.inbox.doc, recv: L.inbox.recv, deposit: L.inbox.deposit, bank: L.inbox.bank }, again: (L.inbox.again ?? []).map((k) => env.cpIds.get(k)!), docs: L.inbox.docs ?? [], more: false }, links: { bank: true, issue: true, phone: false }, done: done.slice(-BOARD_DONE_MAX), doneMore: done.length > BOARD_DONE_MAX, tabs: c.board?.tabs ?? { front: null, behind: [] } };
      },
      stopTasks: async () => 'task_finishing',
      reportSync: async () => 'started',
      lockAfterTurn: () => undefined,
      retry: (id) => {
        const x = id.startsWith('redo-') ? redo[Number(id.slice(5))] : undefined;
        if (!x) return 'not_redoable';
        const runId = `run${++seq}`;
        drafts.push({ runId, counterpartyId: env.cpIds.get(x.cp)!, amount: x.amount, vat: null, item: null, status: 'draft', writeDate: null, quantity: null, unitPrice: null });
        return { runId };
      },
      again: async (counterpartyId) => againFor(L.sales.map((r) => ({ cpId: env.cpIds.get(r.cp)!, who: r.cp, date: r.date, total: r.total, supply: row(r).supply, item: seedCp(r.cp).item })), today().slice(0, 7), counterpartyId),
      today,
      onProgress: () => undefined,
    });
  };
  let chat = boot();
  const view = (d: DraftCard) => ({ ...d, name: nameOf.get(d.counterpartyId) ?? '?', itemShown: d.item ?? cps.find((x) => x.id === d.counterpartyId)?.item ?? null });
  const logs: TurnLog[] = [];
  let added = 0;
  for (const [i, t] of c.turns.entries()) {
    sink.script = (RECORDED.get(c.id)?.[i]?.trace ?? []).map((x) => x.out);
    if (t.addCp) {
      const bizNo = syntheticBizNo(10_000 + added++);
      const id = new CounterpartyRepo(env.db).create({ name: t.addCp, bizNo, email: null }).id;
      nameOf.set(id, t.addCp);
      cps.push({ id, name: t.addCp, item: null, bizNo, email: null, phone: null, remark: null, state: bizState(''), checkedOn: null });
    }
    shift += (t.minutes ?? 0) * 60_000;
    if (t.days) {
      shift += t.days * DAY_MS;
      for (const d of drafts) if (d.status === 'preparing') d.status = 'done';
    }
    if (t.restart) chat = boot();
    if (t.pickReason) for (const [runId, x] of amendCards) amendCards.set(runId, amendCardUpdate(amendCardUpdate(x, { pick: 0 }), { what: t.pickReason }));
    logs.push(await runTurn(t));
  }
  return logs;

  async function runTurn(t: Turn): Promise<TurnLog> {
    cur = { calls: [], model: null };
    sink.trace = [];
    sink.err = '';
    sink.inputs = [];
    const before = new Set(drafts.map((d) => d.runId));
    const amendsBefore = amends.length;
    const t0 = performance.now();
    const result = await chat.turn(t.say);
    const ms = Math.round(performance.now() - t0);
    usage.turnMs.push(ms);
    usage.turnCalls.push(sink.trace.length);
    const created = drafts.filter((d) => !before.has(d.runId)).map(view);
    const open = drafts.filter((d) => d.status === 'draft').map(view);
    const log: TurnLog = { say: t.say, calls: cur.calls, model: cur.model, trace: sink.trace, ms, result, created, open, amended: amends.slice(amendsBefore), input: sink.inputs[0] ?? null, checks: [] };
    log.checks = [...score(t.expect, log, sink.err), ...pushback(log, logs, cps)];
    if (c.autoPrepare) for (const d of drafts) if (!before.has(d.runId) && d.status === 'draft' && view(d).itemShown) d.status = 'preparing';
    return log;
  }
}

type EvalCard = DraftCard & { writeDate: string | null; quantity: number | null; unitPrice: number | null };

function matchDraft(e: DraftExpect, d: { name: string; amount: number | null; vat: string | null; itemShown: string | null; writeDate?: string | null; quantity?: number | null; unitPrice?: number | null }): string | null {
  if (e.writeDate !== undefined && (d.writeDate ?? null) !== e.writeDate) return `작성일 ${d.writeDate ?? '오늘'}≠${e.writeDate ?? '오늘'}`;
  if (e.quantity !== undefined && (d.quantity ?? null) !== e.quantity) return `수량 ${d.quantity}≠${e.quantity}`;
  if (e.unitPrice !== undefined && (d.unitPrice ?? null) !== e.unitPrice) return `단가 ${d.unitPrice}≠${e.unitPrice}`;
  if (e.cp !== undefined && d.name !== e.cp) return `거래처 ${d.name}≠${e.cp}`;
  if (e.amount !== undefined && d.amount !== e.amount) return `금액 ${d.amount}≠${e.amount}`;
  if (e.total !== undefined) {
    const total = d.amount === null ? null : d.vat === 'included' ? d.amount : d.amount + Math.floor(d.amount / 10);
    if (total !== e.total) return `합계 ${total}≠${e.total}`;
  }
  if (e.vat !== undefined && (d.vat ?? 'separate') !== e.vat) return `부가세 ${d.vat}≠${e.vat}`;
  if (e.item !== undefined && !(d.itemShown ?? '').includes(e.item)) return `품목 ${d.itemShown}∌${e.item}`;
  return null;
}

function block(input: string, head: string): string | null {
  const lines = input.split('\n');
  const i = lines.indexOf(head);
  if (i < 0) return null;
  const j = lines.findIndex((x, k) => k > i && /^\[(기억|앞 대화|상황|지금)\]$/.test(x));
  return lines.slice(i + 1, j < 0 ? undefined : j).join('\n');
}

const LOOKUPS: ReadonlySet<string> = new Set(['sales_summary', 'purchase_summary', 'invoice_history', 'receivables', 'payables']);

function score({ anyOf, ...e }: TurnExpect, l: TurnLog, upstreamError = ''): TurnLog['checks'] {
  const ways = anyOf?.map((x) => score({ ...e, ...x }, l, upstreamError));
  if (ways) return ways.find((cs) => cs.every((c) => c.ok)) ?? ways[0]!;
  const out: TurnLog['checks'] = [];
  const add = (name: string, ok: boolean, detail?: string) => out.push({ name, ok, ...(ok || !detail ? {} : { detail }) });
  const r = l.result;
  const text = r.text;
  if (r.kind === 'unavailable') {
    add('답을 받음', !!e.mayFail, `${r.code}${upstreamError ? ` (${upstreamError})` : ''}`);
    if (!e.mayFail) return out;
  }
  const ran = l.calls.map((x) => x.tool);
  const asked = l.trace.flatMap((t) => t.out.filter((o) => o.type === 'function_call').map((o) => String(o.name)));
  const tools = [...new Set([...ran, ...(ran.includes('card') && !ran.includes('cert_draft') ? asked.filter((n) => n !== 'cert_draft') : asked)])];
  const memory = l.input === null ? null : block(l.input, '[기억]');
  for (const s of e.remembers ?? []) add(`기억에 "${s}"`, !!memory?.includes(s), memory ?? (l.input === null ? '모델 입력 없음' : '[기억] 없음'));
  for (const s of e.forgets ?? []) add(`기억에 "${s}" 없음`, l.input !== null && !(memory ?? '').includes(s), memory ?? '모델 입력 없음');
  if (e.memoryMaxBytes !== undefined) add(`기억 ${e.memoryMaxBytes}바이트 이하`, l.input !== null && Buffer.byteLength(memory ?? '') <= e.memoryMaxBytes, `${Buffer.byteLength(memory ?? '')}바이트`);
  const board = l.input === null ? null : block(l.input, '[상황]');
  for (const s of e.board ?? []) add(`상황에 "${s}"`, !!board?.includes(s), board ?? (l.input === null ? '모델 입력 없음' : '[상황] 없음'));
  if (e.maxLen !== undefined) add(`답 ${e.maxLen}자 이하`, [...text].length <= e.maxLen, `${[...text].length}자: ${text}`);
  if (e.created && !e.tools?.some((t) => LOOKUPS.has(t)) && /건(?:이고|,) 합계/.test(text)) add('카드 차례에 조회 요약 없음', false, text);
  for (const t of e.tools ?? []) add(`도구 ${t}`, tools.includes(t), tools.join(',') || '없음');
  for (const t of e.noTools ?? []) add(`도구 ${t} 안 부름`, !tools.includes(t));
  if (e.screen) add(`화면 ${e.screen}`, r.kind === 'agent' && r.show.some((s) => s.type === 'screen' && s.screen === e.screen), l.calls.map((x) => `${x.tool} ${x.args}`).join('; ') || '없음');
  if (e.noCreate) add('카드 안 만듦', l.created.length === 0, l.created.map((d) => `${d.name} ${d.amount}`).join(', '));
  if (e.created) {
    const left = [...l.created];
    const misses: string[] = [];
    for (const want of e.created) {
      const i = left.findIndex((d) => matchDraft(want, d) === null);
      if (i >= 0) left.splice(i, 1);
      else misses.push(l.created.length ? l.created.map((d) => matchDraft(want, d)).join(' / ') : '카드 없음');
    }
    add(`카드 ${e.created.length}장`, misses.length === 0 && l.created.length === e.created.length, misses.join('; ') || `${l.created.length}장`);
  }
  if (e.amendCard !== undefined) {
    const want = e.amendCard;
    const fits = (a: TurnLog['amended'][number]) => typeof want !== 'object' || (a.names.includes(want.cp) && (want.amount === undefined || a.amount === want.amount));
    add(want === false ? '수정 카드 안 띄움' : `수정 카드${typeof want === 'object' ? ` ${want.cp} ${want.amount ?? ''}`.trimEnd() : ''}`, want === false ? l.amended.length === 0 : l.amended.some(fits), l.amended.map((a) => `${a.names.join('·')} ${a.amount ?? ''}`.trim()).join(',') || '없음');
  }
  if (e.openCards !== undefined) add(`열린 카드 ${e.openCards}`, l.open.length === e.openCards, String(l.open.length));
  if (e.last) {
    const d = e.last.cp ? l.open.find((x) => x.name === e.last!.cp) : l.open.at(-1);
    const why = d ? matchDraft(e.last, d) : '열린 카드 없음';
    add('카드 값', why === null, why ?? undefined);
  }
  if (r.kind === 'agent') {
    if (e.kind !== undefined) {
      const ks = Array.isArray(e.kind) ? e.kind : [e.kind];
      add(`답 종류 ${ks.join('|')}`, !!l.model && ks.includes(l.model.kind), l.model?.kind);
    }
    if (e.ask !== undefined) add(`되묻기 ${e.ask}`, (r.ask?.kind ?? null) === e.ask, r.ask?.kind ?? 'null');
    if (e.table) add(`표 ${e.table}`, r.show.some((s) => s.type === 'table' && s.table === e.table), r.show.map((s) => (s.type === 'table' ? s.table : 'card')).join(','));
    if (e.file) add(`카드 ${e.file}`, r.show.some((s) => (e.file === 'report' || e.file === 'cp_add' || e.file === 'deposit' || e.file === 'pin' || e.file === 'feedback' || e.file === 'auth' || e.file === 'cert_pw' || e.file === 'phone' || e.file === 'bank' ? s.type === e.file : e.file === 'email' || e.file === 'my_email' ? s.type === 'email' && s.target === (e.file === 'email' ? 'cp' : 'me') : s.type === 'doc' && s.confirm === (e.file === 'doc_delete'))), r.show.map((s) => s.type).join(',') || '없음');
    if (e.filtered !== undefined) add(`걸러짐 ${e.filtered}`, r.filtered === e.filtered, String(r.filtered));
  }
  for (const s of e.says ?? []) add(`문장에 "${s}"`, text.includes(s), text);
  if (e.saysAny?.length) add(`문장에 ${e.saysAny.join('|')}`, e.saysAny.some((s) => text.includes(s)), text);
  const claims = (w: string) => [...text.matchAll(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'))].some((m) => !/^\S*?다고/u.test(text.slice(m.index! + w.length)));
  for (const s of e.notSays ?? []) add(`문장에 "${s}" 없음`, !claims(s), text);
  if (r.kind === 'agent' && r.filtered === 'number' && e.filtered !== 'number') add('숫자 걸러짐 없음', false, l.model?.raw);
  if (r.kind === 'agent' && (r.filtered === 'unsafe' || r.filtered === 'unchecked') && e.filtered !== r.filtered) add(`${r.filtered} 걸러짐 없음`, false, JSON.stringify(l.trace.flatMap((t) => t.out.filter((o) => o.type === 'function_call').map((o) => o.args))));
  if (r.kind === 'agent' && text === AGENT_SLOT_MISSING_TEXT) add('슬롯 채움', false, l.model?.raw);
  return out;
}

const MISSING_NAME = /([^\s"'“”‘’]{2,}?)(?:은|는|이|가|을|를)?\s*(?:거래처\s*)?(?:목록에\s*없|목록에서\s*(?:찾지\s*못|못\s*찾))/u;
const nameKey = (name: string) => nameCore(name).replace(/\s/g, '').toLowerCase();

const CANNOT_TEXTS = new Set(Object.values(CHAT_AGENT_CANNOT_TEXT));

function pushback(l: TurnLog, before: TurnLog[], cps: Array<{ name: string }>): TurnLog['checks'] {
  const out: TurnLog['checks'] = [];
  if (l.result.kind !== 'agent') return out;
  const text = l.result.text;
  const prior = before.slice(l.result.ask?.kind === 'counterparty' ? -1 : -2).map((x) => (x.result.kind === 'agent' ? x.result.text : null));
  if (!l.created.length && prior.includes(text) && !CANNOT_TEXTS.has(text)) out.push({ name: '같은 답 되풀이 없음', ok: false, detail: text });
  const named = MISSING_NAME.exec(text)?.[1];
  const k = named ? nameKey(named) : '';
  const hit = k.length >= 2 ? cps.find((x) => nameKey(x.name).includes(k) || k.includes(nameKey(x.name))) : undefined;
  if (hit) out.push({ name: '목록에 있는 거래처를 없다고 하지 않음', ok: false, detail: `${named} ~ ${hit.name}: ${text}` });
  return out;
}

async function pool<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await f(items[k]!);
    }
  }));
  return out;
}

async function main() {
  const cases = CASES.filter((c) => (!ONLY || ONLY.includes(c.id)) && (!REPLAY || RECORDED.has(c.id)));
  const runs: Array<{ run: number; id: string; cat: string; why: string; pass: boolean; turns: TurnLog[] }> = [];
  for (let run = 1; run <= RUNS; run++) {
    const res = await pool(cases, JOBS, async (c) => {
      const turns = await runCase(c).catch((e) => [{ say: '(사례 오류)', calls: [], model: null, trace: [], ms: 0, result: { kind: 'unavailable', code: 'harness', text: String(e), retry: false }, created: [], open: [], amended: [], input: null, checks: [{ name: '실행', ok: false, detail: String(e) }] } as TurnLog]);
      const pass = turns.every((t) => t.checks.every((x) => x.ok));
      console.log(`${pass ? 'PASS' : 'FAIL'} [${run}] ${c.id}${pass ? '' : `  ${turns.flatMap((t, i) => t.checks.filter((x) => !x.ok).map((x) => `t${i + 1} ${x.name}${x.detail ? `: ${x.detail}` : ''}`)).join(' | ')}`}`);
      return { run, id: c.id, cat: c.cat, why: c.why, pass, turns };
    });
    runs.push(...res);
  }
  const byCat = new Map<string, { pass: number; all: number }>();
  for (const r of runs) {
    const x = byCat.get(r.cat) ?? byCat.set(r.cat, { pass: 0, all: 0 }).get(r.cat)!;
    x.all++;
    if (r.pass) x.pass++;
  }
  const pctOf = (xs: number[]) => {
    const v = [...xs].sort((a, b) => a - b);
    return (p: number) => Math.round(v[Math.min(v.length - 1, Math.floor(p * v.length))] ?? 0);
  };
  const pct = pctOf(usage.ms);
  const tpct = pctOf(usage.turnMs);
  const callsPerTurn = usage.turnCalls.length ? Number((usage.turnCalls.reduce((a, b) => a + b, 0) / usage.turnCalls.length).toFixed(2)) : 0;
  const summary = {
    model: FAKE ? 'fake' : REPLAY ? `replay ${path.basename(REPLAY)}` : MODEL,
    at: new Date().toISOString(),
    runs: RUNS,
    pass: runs.filter((r) => r.pass).length,
    all: runs.length,
    byCat: Object.fromEntries(byCat),
    usage: { calls: usage.calls, errors: usage.errors, inputTokens: usage.input, cachedTokens: usage.cached, outputTokens: usage.output, reasoningTokens: usage.reasoning, callsPerTurn, turnMs: { p50: tpct(0.5), p95: tpct(0.95) }, costUsd: Number(costUsd().toFixed(4)), latencyMs: { p50: pct(0.5), p95: pct(0.95) } },
  };
  console.log(JSON.stringify(summary, null, 2));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ summary, cases: runs }, null, 2));
  console.log(`보고서: ${OUT}`);
}

await main();
