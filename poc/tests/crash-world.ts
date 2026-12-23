import '../apps/desktop/e2e/crash-clock.ts';
import { execFileSync } from 'node:child_process';
import { randomBytes, X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { startQaGateway } from '../scripts/qa-gateway.ts';
import { startCertFixture } from './cert-fixture.ts';
import { kstToday, startHometaxFake } from './hometax-fake.ts';
import type { ModelProvider } from '../services/gateway/src/index.ts';

const SITE = 'https://hometax.go.kr';
const TEET = 'https://teet.hometax.go.kr';
const dir = process.argv[2]!;
const key = path.join(dir, 'tls.key');
const crt = path.join(dir, 'tls.crt');
execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', crt, '-subj', '/CN=hometax.go.kr', '-addext', 'subjectAltName=DNS:hometax.go.kr,DNS:*.hometax.go.kr'], { stdio: 'ignore' });

const thisMonth = kstToday().slice(0, 7);
const lastMonth = new Date(Date.UTC(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5)) - 2, 1)).toISOString().slice(0, 7);
const day = (i: number) => `${lastMonth}-${String((i % 28) + 1).padStart(2, '0')}`;
const no = (i: number, w: number) => String(i + 1).padStart(w, '0');
const report = {
  purchases: Array.from({ length: 60 }, (_, i) => ({ etan: `${lastMonth.replace('-', '')}01-${41000000 + i}-${no(i, 8)}`, wrtDt: day(i), splrTxprDscmNo: '214-86-51233', tnmNm: `공급처${i + 1}`, rprsFnm: '박공급', lsatNm: '원두', totaAmtStr: '110,000', sumSplCftStr: '100,000', sumTxamtStr: '10,000' })),
  cashIn: Array.from({ length: 12 }, (_, i) => ({ pblClCd: '사업자', trsDtm: `${day(i)} 10:11:12`, splCft: '9091', vaTxamt: '909', tip: '0', totaTrsAmt: '10000', aprvNo: `J${no(i, 8)}`, spstCnfrPartNo: '1234', trsClNm: '승인거래', cshptUsgClNm: '소비자소득공제용', cshptTrsTypeNm: '일반거래' })),
  cashOut: Array.from({ length: 23 }, (_, i) => ({ trsDtTime: `${day(i)} 12:00:00`, mrntTxprDscmNoEncCntn: '220-81-62517', mrntTxprNm: `가게${i + 1}`, splCft: '4545', vaTxamt: '455', tip: '0', totaTrsAmt: '5000', aprvNo: `K${no(i, 8)}`, trsClNm: '승인거래', prhTxamtDdcClNm: '공제' })),
  bizCard: Array.from({ length: 45 }, (_, i) => ({ aprvDt: day(i), crcmClNm: '가나카드', busnCrdCardNoEncCntn: '9410-1234-5678-1234', mrntTxprDscmNoEncCntn: '107-81-52174', mrntTxprNm: `식당${i + 1}`, splCft: '20000', vaTxamt: '2000', tip: '0', totaTrsAmt: '22000', bmanClNm: '일반과세자', ddcYnNm: '공제', busnCrdcTrsBrkdSn: `K${no(i, 11)}` })),
  cardSales: { card: [{ stlYm: lastMonth.replace('-', ''), mateKndNm: '신용카드 자료', stlScnt: '12', totaStlAmt: '1320000', etcSls: '0', purcEuCardSls: '0', tip: '0' }], pg: [] },
};
const fx = await startHometaxFake({ renderDelayMs: 300, certNoticePopup: false, report });
const certs = await startCertFixture({ supplier: { bizNo: '1234567891', name: '가나다컴퍼니' } });
const hits: Record<string, number> = {};
let hold: { name: string; phase: 'before' | 'after' } | null = null;
let held: string | null = null;
let heldRes: http.ServerResponse | null = null;
let go: (() => void) | null = null;
let waiters: Array<() => void> = [];
const wake = () => {
  for (const w of waiters) w();
  waiters = [];
};

const front = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(crt) }, (req, res) => {
  const url = new URL(req.url ?? '/', SITE);
  const main = req.headers.host === 'hometax.go.kr';
  const cert = main && (/^\/(cert|serp)\//.test(url.pathname) || (url.pathname === '/websquare/websquare.html' && (url.searchParams.get('tm3lIdx') ?? '').startsWith('4315')));
  const up = new URL(cert ? certs.origin : main ? fx.origin : fx.teetOrigin);
  const name = url.searchParams.get('actionId') ?? url.pathname;
  const real = req.method !== 'OPTIONS';
  if (real) hits[name] = (hits[name] ?? 0) + 1;
  const mine = real && hold?.name === name ? hold.phase : null;
  if (mine) hold = null;
  const body: Buffer[] = [];
  const stop = (next: () => void) => {
    held = name;
    heldRes = res;
    go = next;
    wake();
  };
  req.on('data', (c: Buffer) => body.push(c));
  req.on('end', () => (mine === 'before' ? stop(forward) : forward()));
  const forward = () => {
    const out = http.request({ hostname: up.hostname, port: up.port, path: req.url, method: req.method, agent: false, headers: { ...req.headers, host: up.host } }, (r) => {
      const got: Buffer[] = [];
      r.on('data', (c: Buffer) => got.push(c));
      r.on('end', () => {
        const type = String(r.headers['content-type'] ?? '');
        const raw = Buffer.concat(got);
        const send = /html|javascript/.test(type) ? Buffer.from(raw.toString('utf8').replaceAll(fx.origin, SITE).replaceAll(fx.teetOrigin, TEET)) : raw;
        const headers = { ...r.headers, 'content-length': String(send.length) };
        delete headers['transfer-encoding'];
        const answer = () => res.writeHead(r.statusCode ?? 502, headers).end(send);
        if (mine === 'after') stop(answer);
        else answer();
      });
    });
    out.on('error', () => res.destroy());
    out.end(Buffer.concat(body));
  };
});
let siteUp = true;
const visitors = new Set<net.Socket>();
front.on('connection', (c: net.Socket) => {
  if (!siteUp) return void c.destroy();
  visitors.add(c);
  c.on('close', () => visitors.delete(c));
});
await new Promise<void>((r) => front.listen(0, '127.0.0.1', r));

const call = (name: string, args: object) => [{ type: 'function_call', call_id: `call_${randomBytes(3).toString('hex')}`, name, arguments: JSON.stringify(args) }];
const reply = (o: object) => [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify({ kind: 'answer', text: '확인했어요.', show: [], ask: null, reason: null, ...o }) }] }];
const model: ModelProvider = {
  name: 'scripted',
  decide: async () => {
    throw new Error('decide_not_scripted');
  },
  respond: async (s) => {
    hits.respond = (hits.respond ?? 0) + 1;
    if (cutIn > 0 && --cutIn === 0) closeGate();
    const text = JSON.stringify(s.input);
    const said = text.split('사용자: ').at(-1)!;
    const token = (kind: string) => new RegExp(`\\[${kind}_\\d+\\]`).exec(said)?.[0] ?? null;
    const answered = text.includes('function_call_output');
    const output = answered
      ? reply({ kind: 'did', text: '카드를 만들었어요.' })
      : said.includes('세금계산서')
        ? call('invoice_draft', { counterparty: token('NAME'), amount: token('AMT'), vat: null, item: '경영 컨설팅', date_month_offset: null, date_day: null, quantity: null, unit_price: null, copies: null })
        : said.includes('증명')
          ? call('cert_draft', { doc: '사업자등록증명', purpose: null })
          : reply({ text: '안녕하세요.' });
    return { model: s.model, status: 'completed', output, usage: { inputTokens: 1, outputTokens: 1, cachedTokens: 0 } };
  },
};
const gateway = new URL((await startQaGateway({ apiKey: 'unused', provider: model })).url);
const socks = new Set<net.Socket>();
const gate = net.createServer((c) => {
  const up = net.connect(Number(gateway.port), gateway.hostname);
  for (const [a, b] of [[c, up], [up, c]] as const) {
    a.pipe(b);
    a.on('error', () => b.destroy());
    a.on('close', () => b.destroy());
  }
  socks.add(c);
  c.on('close', () => socks.delete(c));
});
await new Promise<void>((r) => gate.listen(0, '127.0.0.1', r));
const gatePort = (gate.address() as AddressInfo).port;

let cutIn = 0;
function closeGate(): void {
  gate.close();
  for (const c of socks) c.destroy();
}

const state = () => ({
  gateway: gate.listening, loggedIn: fx.state.loggedIn, stage: fx.state.stage, screen: fx.state.lastScreen?.screen ?? null, held, hits,
  invoices: fx.state.invoices.map((i) => ({ no: i.etan, to: i.tnmNm, total: i.totaAmtStr })),
  certs: certs.records.map((c) => ({ doc: c.doc, no: c.receiptNo, printed: c.printed })),
});
const ctl = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const q = url.searchParams;
  const done = () => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(state()));
  };
  if (url.pathname === '/login') fx.login();
  else if (url.pathname === '/logout') fx.state.loggedIn = false;
  else if (url.pathname === '/sign') fx.cert('confirm');
  else if (url.pathname === '/gateway') {
    if (q.get('up') === '1' && !gate.listening) return void gate.listen(gatePort, '127.0.0.1', done);
    if (q.get('up') === '0' && gate.listening) closeGate();
  } else if (url.pathname === '/hometax') {
    siteUp = q.get('up') === '1';
    if (!siteUp) for (const c of visitors) c.destroy();
  } else if (url.pathname === '/cut') cutIn = Number(q.get('in'));
  else if (url.pathname === '/elsewhere') {
    const day = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
    const supply = Number(q.get('supply'));
    fx.state.invoices.push({
      etan: `${day.replaceAll('-', '')}-41000012-77000009`, wrtDt: day, isnDt: day, dmnrTxprDscmNo: q.get('to')!, tnmNm: q.get('name')!, rprsFnm: '', lsatNm: '경영 컨설팅', dmnrEmail: '', visibleAt: 0,
      sumSplCftStr: supply.toLocaleString('en-US'), sumTxamtStr: (supply / 10).toLocaleString('en-US'), totaAmtStr: (supply * 1.1).toLocaleString('en-US'),
    });
  }
  else if (url.pathname === '/lag') fx.knobs.listLagMs = Number(q.get('ms'));
  else if (url.pathname === '/hold') {
    held = null;
    hold = { name: q.get('name')!, phase: q.get('phase') === 'before' ? 'before' : 'after' };
  } else if (url.pathname === '/unhold' || url.pathname === '/release') {
    hold = null;
    held = null;
    if (url.pathname === '/release') go?.();
    else heldRes?.destroy();
    heldRes = go = null;
  } else if (url.pathname === '/held') {
    if (held) return done();
    waiters.push(done);
    return;
  }
  done();
});
await new Promise<void>((r) => ctl.listen(0, '127.0.0.1', r));
console.log(JSON.stringify({ gateway: `http://127.0.0.1:${gatePort}${gateway.pathname}`, tls: (front.address() as AddressInfo).port, ctl: (ctl.address() as AddressInfo).port, fingerprint: new X509Certificate(fs.readFileSync(crt)).fingerprint256 }));
