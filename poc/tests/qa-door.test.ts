import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { FileEventLog } from '@sax/platform';
import { openQaDoor } from '../apps/desktop/e2e/qa-door.ts';
import type { QaEvent } from '../apps/desktop/e2e/qa-protocol.ts';
// @ts-expect-error 설정은 .mjs(타입 없음)
import { EXCLUDE } from '../apps/desktop/build/electron-builder.config.mjs';
// @ts-expect-error 설정은 .mjs(타입 없음)
import { DEV_ONLY_RE, reachable } from '../scripts/packaged-files.mjs';

const POC = path.join(import.meta.dirname, '..');
const DESKTOP = path.join(POC, 'apps/desktop');
const DOOR = /qa-door|openQaDoor|qa-shell|qa-protocol|door\.sock|SovereignAX-dev-qa|qa\.cert_start|qa-gateway|crash-(shell|child|clock)|CRASH_(ROOT|PORT|HOMETAX)|e2e-dist/;

describe('설치본에는 시험용 문(ADR-101)이 없다', () => {
  const entry = (JSON.parse(fs.readFileSync(path.join(DESKTOP, 'build/app-identity.json'), 'utf8')) as { entry: string }).entry;
  const shipped = [...(reachable(path.join(DESKTOP, 'dist'), entry) as Set<string>)];

  it('포장 스크립트가 설치본에 남기는 빌드 결과 어디에도 문의 코드도 주소도 없다', () => {
    assert.ok(shipped.some((f) => path.basename(f) === 'shell-app.js') && shipped.length > 50, String(shipped.length));
    assert.deepEqual(shipped.filter((f) => DEV_ONLY_RE.test(path.basename(f)) || DOOR.test(fs.readFileSync(f, 'utf8'))), []);
    assert.match(fs.readFileSync(path.join(DESKTOP, 'e2e-dist/qa-door.js'), 'utf8'), DOOR);
  });

  it('설치본에 같이 들어가는 우리 패키지에도 없고, 문이 있는 폴더는 포장에서 빠진다', () => {
    const packages = fs.readdirSync(path.join(POC, 'packages')).map((d) => path.join(POC, 'packages', d, 'dist')).filter((d) => fs.existsSync(d));
    assert.ok(packages.length > 10);
    const js = packages.flatMap((d) => fs.readdirSync(d, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => path.join(d, f)));
    assert.deepEqual(js.filter((f) => DOOR.test(fs.readFileSync(f, 'utf8'))), []);
    assert.ok((EXCLUDE as string[]).includes('!e2e-dist/**'));
  });

  it('시험용 게이트웨이 설정은 설치본인지 먼저 보는 곳 하나에서만 읽는다', () => {
    const readers = shipped.filter((f) => fs.readFileSync(f, 'utf8').includes('SAX_DEV_GATEWAY'));
    assert.deepEqual(readers.map((f) => path.basename(f)), ['run-version.js']);
    assert.match(fs.readFileSync(path.join(DESKTOP, 'dist/shell-app.js'), 'utf8'), /devGateway: devGateway\(app\.isPackaged, process\.env\)/);
  });
});

describe('시험용 문이 받는 것(ADR-101)', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sax-qa-door-'));
  const socket = path.join(root, 'qa', 'door.sock');
  const log = new FileEventLog(null, 'qa');
  const view = { locked: false, signedIn: true, onboarded: true };
  const prepared: string[] = [];
  const stopped: string[] = [];
  let modelPicks = 'open_screen';
  let onStep = () => {};
  const list = [
    { id: 'run-inv', status: 'draft', steps: [] },
    { id: 'run-cert', status: 'draft', steps: [], cert: { code: 'H-03', name: '사업자등록증명', inputs: {} } as { code: string; name: string; inputs: object } | undefined },
  ];
  const runs = {
    src: {
      prepare: async (id: string) => {
        prepared.push(id);
        list.find((r) => r.id === id)!.status = 'done';
      },
    },
    list: () => list,
    get: (id: string) => list.find((r) => r.id === id),
    certOffered: () => true,
    createCertDraft: (code: string, inputs: object, o: { checkOnly?: string }) => {
      const run = { id: `run-new-${list.length}`, status: 'draft', steps: [], cert: { code, name: code, inputs }, ...o };
      list.push(run);
      return run;
    },
    anyActive: () => false,
    isActive: () => false,
    stop: async (id: string) => (stopped.push(id), list.find((r) => r.id === id)),
  };
  const host = { rpc: async (_method: string, _params?: unknown): Promise<unknown> => ({ kind: 'tools', calls: [{ callId: 'c1', tool: modelPicks }] }) };
  const page = async (code: string): Promise<unknown> => {
    if (code.includes('lock.view')) return view.locked;
    if (code.includes('account.view')) return view.signedIn;
    if (code.includes('shell.bootstrap')) return view.onboarded;
    return host.rpc('chat.step').then(() => (onStep(), { text: '답', unavailable: false }), (e: Error) => ({ text: e.message, unavailable: true }));
  };
  const shell = { runs, host, win: { webContents: { on: () => {}, executeJavaScript: page } } };
  const opened = openQaDoor(shell as never, { socket, log, localGateway: true });

  const ask = async (req: object): Promise<QaEvent & { event: 'end' }> => {
    await opened;
    return new Promise((resolve, reject) => {
      let buf = '';
      const s = net.connect(socket, () => s.write(`${JSON.stringify(req)}\n`));
      s.on('error', reject);
      s.on('data', (d) => (buf += d));
      s.on('close', () => resolve(JSON.parse(buf.trim().split('\n').at(-1)!) as QaEvent & { event: 'end' }));
    });
  };
  const refusal = async (req: object) => {
    const e = await ask(req);
    return e.ok ? 'ok' : e.error;
  };

  beforeEach(() => {
    Object.assign(view, { locked: false, signedIn: true, onboarded: true });
    prepared.length = stopped.length = 0;
    modelPicks = 'open_screen';
  });
  after(async () => {
    (await opened).close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('소켓과 그 폴더는 나만 연다', async () => {
    await opened;
    assert.equal(fs.statSync(socket).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(socket)).mode & 0o777, 0o700);
  });

  it('PIN, 로그인, 처음 설정은 사람이 해야 하고 그 전에는 아무것도 시작하지 않는다', async () => {
    for (const [patch, code] of [[{ locked: true }, 'locked'], [{ signedIn: false }, 'signed_out'], [{ onboarded: false }, 'not_onboarded']] as const) {
      Object.assign(view, { locked: false, signedIn: true, onboarded: true }, patch);
      assert.equal(await refusal({ cmd: 'issue', target: 'H-03' }), code);
      assert.equal(await refusal({ cmd: 'chat', text: '안녕' }), code);
    }
    assert.deepEqual(prepared, []);
  });

  it('증명서만 시작하고 멈춘다. 세금계산서 카드는 받지 않는다', async () => {
    assert.equal(await refusal({ cmd: 'issue', target: 'run-inv' }), 'not_cert');
    assert.equal(await refusal({ cmd: 'stop', run: 'run-inv' }), 'not_cert');
    assert.equal(await refusal({ cmd: 'approve', run: 'run-inv' }), 'unknown_command');
    assert.deepEqual([prepared, stopped], [[], []]);
    assert.equal(await refusal({ cmd: 'issue', target: 'run-cert', dryRun: true }), 'ok');
    assert.deepEqual(prepared, []);
    assert.equal(await refusal({ cmd: 'issue', target: 'run-cert' }), 'ok');
    assert.deepEqual(prepared, ['run-cert']);
    assert.ok(log.lines.some((l) => l.includes('"qa.cert_start"') && l.includes('run-cert')));
  });

  it('--check-only는 카드를 줘도 새로 신청하지 않는 실행으로 시작하고, 신청 목록을 먼저 읽지 않는 정부24는 받지 않는다', async () => {
    for (const target of ['H-09', 'run-cert']) {
      const e = await ask({ cmd: 'issue', target, checkOnly: true });
      const run = list.at(-1) as { id: string; checkOnly?: string };
      assert.deepEqual([e.ok && (e.result as { checkOnly?: boolean }).checkOnly, run.checkOnly, prepared.at(-1)], [true, 'session', run.id]);
    }
    prepared.length = 0;
    assert.equal(await refusal({ cmd: 'issue', target: 'G-02', checkOnly: true }), 'check_only_hometax');
    assert.deepEqual(prepared, []);
  });

  it('스크립트가 보낸 대화에서 카드 취소, 은행, 설정, 잠금 도구를 고르면 하지 않고, 사람이 보낸 대화는 그대로 둔다', async () => {
    for (const tool of ['draft_discard', 'bank_fetch', 'setting_set', 'counterparty_remark_set', 'expected_date_set', 'report_sync', 'lock_now']) {
      modelPicks = tool;
      const e = await ask({ cmd: 'chat', text: '해 줘' });
      assert.deepEqual(e.ok && e.result, { text: 'chat.unavailable', unavailable: true, cards: [], refused: [tool] });
      assert.deepEqual(await host.rpc('chat.step'), { kind: 'tools', calls: [{ callId: 'c1', tool }] });
    }
    modelPicks = 'cert_draft';
    const e = await ask({ cmd: 'chat', text: '사업자등록증명 떼 줘' });
    assert.deepEqual(e.ok && e.result, { text: '답', unavailable: false, cards: [], refused: [] });
  });

  it('사람이 만든 세금계산서 초안이 있으면 스크립트 대화는 초안을 고치지 못하고, 스크립트가 만든 초안은 고친다', async () => {
    modelPicks = 'draft_edit';
    const edit = async () => {
      const e = await ask({ cmd: 'chat', text: '50만원으로 고쳐' });
      return e.ok && (e.result as { refused: string[] }).refused;
    };
    assert.deepEqual(await edit(), ['draft_edit']);
    const owner = list.shift()!;
    modelPicks = 'invoice_draft';
    onStep = () => void list.push({ id: 'run-script', status: 'draft', steps: [] });
    await ask({ cmd: 'chat', text: '세금계산서 끊어 줘' });
    onStep = () => {};
    modelPicks = 'draft_edit';
    assert.deepEqual(await edit(), []);
    list.pop();
    list.unshift(owner);
  });

  it('다른 일이 도는 동안 스크립트 대화는 멈추기 도구를 쓰지 못한다', async () => {
    modelPicks = 'task_stop';
    runs.isActive = () => true;
    const e = await ask({ cmd: 'chat', text: '멈춰' });
    runs.isActive = () => false;
    assert.deepEqual(e.ok && (e.result as { refused: string[] }).refused, ['task_stop']);
  });
});
