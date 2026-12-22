import { chmodSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { CERT_DOCS, certDocByCode, certDocOf, certInputsFor, kstDate } from '@sax/chat-core';
import type { DomainCall, StepResult } from '@sax/engine';
import { dirGuard, type EventLog } from '@sax/platform';
import type { Shell } from '../dist/shell-app.js';
import type { RunView } from '../dist/shell-model.js';
import type { QaCert, QaEvent, QaRequest } from './qa-protocol.ts';

const CHAT_TOOLS: Readonly<Record<DomainCall['tool'], boolean>> = {
  sales_summary: true,
  purchase_summary: true,
  official_contact: true,
  invoice_history: true,
  receivables: true,
  payables: true,
  cash_flow: true,
  vat_summary: true,
  invoice_draft: true,
  invoice_again: true,
  draft_edit: true,
  open_screen: true,
  open_site: true,
  cert_draft: true,
  invoice_amend: true,
  counterparty_info: true,
  documents: true,
  task_stop: true,
  task_retry: true,
  card: true,
  draft_discard: false,
  bank_fetch: false,
  counterparty_remark_set: false,
  setting_set: false,
  expected_date_set: false,
  report_sync: false,
  lock_now: false,
};

const QUIET_MS = 3_000;
const CHAT_MAX_MS = 180_000;
const REQUEST_MAX = 10_000;
const ENDED: ReadonlySet<string> = new Set(['done', 'stopped', 'attention']);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function certView(r: RunView): QaCert {
  return {
    run: r.id,
    code: r.cert!.code,
    name: r.cert!.name,
    status: r.status,
    step: r.steps.find((s) => s.state === 'now')?.label,
    needsPerson: r.status === 'turn' ? (r.turn?.text ?? r.handoff?.code) : undefined,
    note: r.stoppedNote,
    endCode: r.endCode,
    certEnd: r.certEnd?.kind,
    checkOnly: r.checkOnly && true,
    pdf: r.status === 'done' ? true : undefined,
    inDoubt: r.inDoubt,
  };
}

const sendInPage = (text: string) => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!document.querySelector('#composer')) {
    document.querySelector('button[data-view="chat"]')?.click();
    await wait(500);
  }
  const box = document.querySelector('#composer');
  if (!box) return { error: 'chat_not_open' };
  if (box.value.trim() || document.querySelector('[data-agent-progress], .bk-chip-row:not([hidden])')) return { error: 'chat_busy' };
  const mine = () => [...document.querySelectorAll('.sx-me')].pop();
  const before = mine();
  box.value = ${JSON.stringify(text)};
  box.dispatchEvent(new Event('input'));
  document.querySelector('.sx-send').click();
  const me = mine();
  if (!me || me === before) return { error: 'chat_busy' };
  const after = () => {
    const out = [];
    for (let e = me.nextElementSibling; e; e = e.nextElementSibling) if (!e.matches('.sx-stamp, [data-agent-progress]')) out.push(e);
    return out;
  };
  const end = Date.now() + ${CHAT_MAX_MS};
  do {
    if (Date.now() > end) return { error: 'chat_timeout' };
    await wait(250);
  } while (me.isConnected && (document.querySelector('[data-agent-progress]') || !(after().length || me.dataset.reaction)));
  if (!me.isConnected) return { error: 'chat_not_sent' };
  return {
    text: after().map((e) => e.innerText.trim()).filter(Boolean).join('\\n\\n'),
    reaction: me.dataset.reaction,
    unavailable: after().some((e) => e.matches('[data-intent-unavailable]')),
  };
})()`;

export async function openQaDoor(shell: Shell, o: { socket: string; log: EventLog; localGateway: boolean }): Promise<net.Server> {
  const wc = shell.win.webContents;
  const { runs, host } = shell;
  const prepareCert = (id: string) => (runs['src'] as { prepare(id: string): Promise<unknown> }).prepare(id);
  const call = <T>(method: string, pick = 'v') => wc.executeJavaScript(`window.sax.call('${method}', {}).then((v) => ${pick})`) as Promise<T>;

  let touchedAt = Number.NEGATIVE_INFINITY;
  const touched = () => (touchedAt = performance.now());
  wc.on('before-mouse-event', (_e, m) => void (m.type !== 'mouseMove' && touched()));
  wc.on('before-input-event', touched);

  const scriptedCards = new Set<string>();
  let scripted: { refused: string[]; ownerDraft: boolean } | null = null;
  const allowed = (tool: DomainCall['tool']) =>
    CHAT_TOOLS[tool] && !(tool === 'task_stop' && runs.list().some((r) => !r.cert && runs.isActive(r.id))) && !(tool === 'draft_edit' && scripted?.ownerDraft);
  const rpc = host.rpc.bind(host);
  host.rpc = async (method, params) => {
    const out = await rpc(method, params);
    const step = method === 'chat.step' ? (out as StepResult) : null;
    const refused = scripted && step?.kind === 'tools' ? step.calls.map((c) => c.tool).filter((t) => !allowed(t)) : [];
    if (!refused.length) return out;
    scripted!.refused.push(...refused);
    o.log.event('qa.tool_refused', { tool: refused[0]! });
    throw new Error('chat.unavailable');
  };

  const state = async (): Promise<{ locked: boolean; signedIn?: boolean; onboarded?: boolean }> => {
    if (await call<boolean>('lock.view', 'v.locked')) return { locked: true };
    return {
      locked: false,
      signedIn: await call<boolean>('account.view', "v.step === 'signed_in'"),
      onboarded: await call<boolean>('shell.bootstrap', "!v.onboarding || v.onboarding.step === 'done'"),
    };
  };
  const needOpen = async () => {
    const s = await state();
    if (s.locked) throw new Error('locked');
    if (!s.signedIn) throw new Error('signed_out');
    if (!s.onboarded) throw new Error('not_onboarded');
  };

  const follow = async (id: string, emit: (e: QaEvent) => void): Promise<QaCert> => {
    let at = id;
    let told = '';
    let endedFor = 0;
    for (;;) {
      const r = runs.get(at)!;
      const cert = certView(r);
      const now = JSON.stringify(cert);
      if (now !== told) emit({ event: 'run', cert });
      told = now;
      endedFor = ENDED.has(r.status) && !r.settling ? endedFor + 1 : 0;
      const next = runs.list().find((x) => x.resumedFrom === at);
      if (next) at = next.id;
      else if (endedFor > 3) return cert;
      await sleep(500);
    }
  };

  const issue = async (target: string, { dryRun, checkOnly }: { dryRun: boolean; checkOnly: boolean }, emit: (e: QaEvent) => void): Promise<unknown> => {
    await needOpen();
    const card = runs.get(target);
    const def = card ? (card.cert && certDocByCode(card.cert.code)) : (certDocByCode(target) ?? certDocOf(target));
    if (!def) throw new Error(card ? 'not_cert' : 'unknown_cert');
    if (!runs.certOffered(def.code)) throw new Error('cert.not_offered');
    if (runs.anyActive()) throw new Error('busy');
    const inputs = card?.cert?.inputs ?? certInputsFor(def, '', kstDate(Date.now()), target);
    if (checkOnly && def.portal !== 'hometax') throw new Error('check_only_hometax');
    if (dryRun) return { dryRun: true, code: def.code, name: def.name, portal: def.portal, inputs };
    const run = (!checkOnly && card) || runs.createCertDraft(def.code, inputs, checkOnly ? { checkOnly: 'session' } : {});
    emit({ event: 'run', cert: certView(run) });
    for (;;) {
      o.log.event('qa.cert_start', { runId: run.id, cert: def.code });
      try {
        await prepareCert(run.id);
        break;
      } catch (e) {
        const code = (e as Error).message;
        o.log.event('qa.cert_start_failed', { runId: run.id, why: code });
        const wait = /^throttled\.rate:(\d+)$/.exec(code);
        if (!wait) {
          if (run !== card && runs.get(run.id)?.status === 'draft') await runs.stop(run.id);
          throw e;
        }
        await sleep(Number(wait[1]) * 1000);
        await needOpen();
      }
    }
    const end = await follow(run.id, emit);
    o.log.event('qa.cert_end', { runId: end.run, status: end.status, why: end.endCode });
    return end;
  };

  const chat = async (text: string): Promise<unknown> => {
    if (!o.localGateway) throw new Error('no_local_gateway');
    await needOpen();
    if (scripted) throw new Error('chat_busy');
    const turn = { refused: [] as string[], ownerDraft: true };
    scripted = turn;
    try {
      while (performance.now() - touchedAt < QUIET_MS) await sleep(250);
      const had = new Set(runs.list().map((r) => r.id));
      turn.ownerDraft = runs.list().some((r) => !r.cert && r.status === 'draft' && !scriptedCards.has(r.id));
      o.log.event('qa.chat', { chars: text.length });
      const r = (await wc.executeJavaScript(sendInPage(text))) as { error?: string };
      if (r.error) throw new Error(r.error);
      const made = runs.list().filter((x) => !had.has(x.id));
      for (const x of made) scriptedCards.add(x.id);
      const cards = made.map((x) => (x.cert ? { kind: 'cert', ...certView(x) } : { kind: 'invoice', run: x.id, status: x.status }));
      return { ...r, cards, refused: turn.refused };
    } finally {
      scripted = null;
    }
  };

  const answer = async (req: QaRequest, emit: (e: QaEvent) => void): Promise<unknown> => {
    if (req.cmd === 'status') {
      const s = await state();
      if (s.locked) return s;
      return { ...s, busy: runs.anyActive(), certs: runs.list().filter((r) => r.cert).map(certView), offered: CERT_DOCS.filter((d) => runs.certOffered(d.code)).map((d) => ({ code: d.code, name: d.name, portal: d.portal })) };
    }
    if (req.cmd === 'issue') return issue(String(req.target), { dryRun: req.dryRun === true, checkOnly: req.checkOnly === true }, emit);
    if (req.cmd === 'chat') return chat(String(req.text));
    if (req.cmd === 'stop') {
      const r = runs.get(String(req.run));
      if (!r?.cert) throw new Error(r ? 'not_cert' : 'no_run');
      o.log.event('qa.cert_stop', { runId: r.id });
      return certView(await runs.stop(r.id));
    }
    throw new Error('unknown_command');
  };

  const dir = path.dirname(o.socket);
  const guarded = await dirGuard().ensurePrivate(dir);
  if (!guarded.ok) throw new Error(`qa_dir_not_private:${guarded.problems.join(',')}`);
  rmSync(o.socket, { force: true });
  const server = net.createServer((s) => {
    let buf = '';
    const emit = (e: QaEvent) => void (s.writable && s.write(`${JSON.stringify(e)}\n`));
    s.setEncoding('utf8');
    s.on('error', () => s.destroy());
    s.on('data', (d: string) => {
      buf += d;
      const at = buf.indexOf('\n');
      if (at < 0 && buf.length <= REQUEST_MAX) return;
      s.removeAllListeners('data');
      void (async () => answer(JSON.parse(buf.slice(0, at)) as QaRequest, emit))().then(
        (result) => emit({ event: 'end', ok: true, result }),
        (e: Error) => emit({ event: 'end', ok: false, error: e.message }),
      ).finally(() => s.end());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.socket, resolve);
  });
  chmodSync(o.socket, 0o600);
  return server;
}
