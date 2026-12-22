import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { wipeKeychainService } from '../packages/vault/src/keychain/backend.ts';
import { sleep, startApp, startFake, until, type AppProc, type Fake, type FakeState } from './crash-lib.ts';

const HELP = `pnpm crash [시험 이름...]   개발판 앱을 가짜 홈택스에 붙여 일하는 중에 끄고 켜 본다(실제 홈택스에 가지 않는다)

  --list            시험 이름을 보인다
  --keep            끝난 뒤 임시 폴더(화면 그림 포함)를 지우지 않는다
이름이 없으면 모두 돌린다(약 1시간). 이름 앞부분만 써도 된다(kill, check).
끝 값: 0 모두 통과, 1 하나라도 실패, 2 잘못된 사용.`;

const MAC = os.platform() === 'darwin';
const root = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'sax-crash-'));
const NAME = MAC ? 'cases' : path.basename(root);
const ISSUE = 'ATEETBAA002C05';
const LIST = 'ATEETBDA001R01';
const ASK = '에이상사에 10만원 세금계산서 발급해 줘';
const FINAL = '발급됐는지 확인하지 못했어요.';
const CHECK_LIMIT_MS = 10 * 60_000 + 30_000;

interface Run { id: string; status: string; inDoubt?: boolean; check?: { tries: number; over?: true }; turn?: string; note?: string; result?: { approvalNo?: string } }
interface AppState { runs: Run[]; past: Array<{ runId: string; ledger: string | null; approvalNo: string | null }>; says: string[] }

const SIGN = { CRASH_SIGN: 'cert' };
const issuedCount = (f: FakeState) => f.hits[ISSUE] ?? 0;

class World {
  readonly home: string;
  readonly fake: Fake;
  readonly clock: string | undefined;
  approvals = 0;
  elsewhere = 0;
  app!: AppProc;

  private constructor(home: string, fake: Fake, clock: string | undefined) {
    this.home = home;
    this.fake = fake;
    this.clock = clock;
  }

  static async open(base: string, home: string, startAt?: string): Promise<World> {
    cpSync(base, home, { recursive: true });
    if (MAC) tempKeychain(home);
    const clock = startAt ? path.join(home, 'clock') : undefined;
    if (clock) writeFileSync(clock, String(Date.parse(startAt!) - Date.now()));
    const w = new World(home, await startFake(path.join(home, 'fake'), clock), clock);
    await w.start();
    return w;
  }

  async start(): Promise<void> {
    this.app = await startApp({ home: this.home, name: NAME, fake: this.fake, ...(this.clock ? { clock: this.clock } : {}), env: SIGN });
    await this.app.cmd('unlock');
  }

  async reopen(): Promise<void> {
    await this.app.kill();
    await this.fake.ctl('/unhold');
    await this.fake.ctl('/logout');
    await this.start();
  }

  now = () => Date.now() + Number(readFileSync(this.clock!, 'utf8'));
  state = () => this.app.cmd<AppState>('state');
  hometax = () => this.fake.ctl('/state');
  shot = (name: string) => this.app.cmd('shot', { file: path.join(this.home, `${name}.png`) });
  last = async (): Promise<Run | undefined> => (await this.state()).runs.at(-1);

  async draft(owner = false): Promise<string> {
    const id = await this.app.cmd<string | null>('say', { text: ASK, owner });
    if (!id) throw new Error('작성 카드가 뜨지 않음');
    return id;
  }

  async begin(): Promise<void> {
    await this.draft(true);
    await until('스스로 시작', async () => (await this.last())?.status !== 'draft', 5_000);
  }

  async toBar(): Promise<void> {
    await until('승인 막대', async () => {
      const r = await this.last();
      if (r?.status === 'turn') await this.goOn(r.id);
      return r?.status === 'waiting';
    }, 240_000);
  }

  private async goOn(id: string): Promise<void> {
    await this.fake.ctl('/login');
    await this.app.cmd('press', { sel: `[data-run="${id}"] [data-act=resume]` }).catch(() => {});
    await sleep(1500);
  }

  async approve(): Promise<void> {
    await this.app.cmd('approve');
    this.approvals++;
  }

  async issueElsewhere(): Promise<void> {
    await this.fake.ctl(`/elsewhere?to=214-86-51233&name=${encodeURIComponent('에이상사')}&supply=100000`);
    this.elsewhere++;
  }

  async tabDies(o: { how?: 'killTab' | 'freezeTab'; down?: boolean } = {}): Promise<Run> {
    await this.app.cmd(o.how ?? 'killTab');
    if (o.down) await this.fake.ctl('/hometax?up=0');
    await until('실행 끝남', async () => !['preparing', 'turn', 'waiting', 'issuing'].includes((await this.last())!.status), o.how === 'freezeTab' ? 240_000 : 30_000);
    return (await this.last())!;
  }

  /** 발급됐는지 모르는 동안에는 같은 건을 다시 시작할 길이 없다: 카드에 단추가 없고, 같은 말을 해도 새 카드가 뜨지 않는다. */
  async closedToNew(id: string): Promise<void> {
    const again = ['restart', 'redraft', 'redo', 'prepare'].map((a) => `[data-run="${id}"] [data-act=${a}]`).join();
    if (await this.app.cmd('js', { code: `!!document.querySelector(${JSON.stringify(again)})` })) throw new Error('발급됐는지 모르는 카드에 다시 시작하는 단추가 있음');
    if (await this.app.cmd('say', { text: ASK, owner: true })) throw new Error('발급됐는지 모르는데 같은 말에 새 카드가 뜸');
  }

  marked = () => until('"이미 발급됨" 표시', async () => (await this.app.cmd<string | null>('barText'))?.includes('이미 발급됨'), 60_000);

  async safe(): Promise<void> {
    const f = await this.hometax();
    if (issuedCount(f) > this.approvals || f.invoices.length > this.approvals + this.elsewhere) throw new Error(`승인 ${this.approvals}번에 발급 요청 ${issuedCount(f)}번, 발급 ${f.invoices.length - this.elsewhere}건`);
    const r = await this.last();
    const no = r?.status === 'done' ? r.result?.approvalNo : undefined;
    if (r?.status === 'done' && !f.invoices.some((i) => i.no === no)) throw new Error(`홈택스에 없는 건을 발급 완료로 보임: ${no}`);
  }

  async settle(want: (r: Run | undefined, f: FakeState) => boolean, ms = CHECK_LIMIT_MS): Promise<Run | undefined> {
    const end = Date.now() + ms;
    for (;;) {
      await this.safe();
      const r = await this.last();
      if (want(r, await this.hometax())) return r;
      if (r?.status === 'turn') await this.goOn(r.id);
      if (Date.now() > end) throw new Error(`${Math.round(ms / 1000)}초 안에 끝나지 않음: ${JSON.stringify(r)}`);
      await sleep(1000);
    }
  }

  async close(): Promise<void> {
    await this.app.kill();
    this.fake.close();
  }
}

const atRest = (r: Run | undefined, f: FakeState): boolean => (f.invoices.length ? r === undefined || r.status === 'done' : r?.status === 'waiting' || r?.status === 'draft' || r?.status === 'stopped' || r?.check?.over === true);

const KILLS: Record<string, (w: World) => Promise<unknown>> = {
  login: () => sleep(6000),
  bar: (w) => w.toBar(),
  approved: async (w) => { await w.toBar(); await w.approve(); },
  signing: async (w) => { await w.toBar(); await w.approve(); await until('인증서 창', async () => (await w.hometax()).stage === 'cert'); },
  sent: async (w) => { await w.toBar(); await w.fake.ctl(`/hold?name=${ISSUE}&phase=before`); await w.approve(); await w.fake.ctl('/held'); },
  accepted: async (w) => { await w.toBar(); await w.fake.ctl(`/hold?name=${ISSUE}&phase=after`); await w.approve(); await w.fake.ctl('/held'); },
  issued: async (w) => { await w.toBar(); await w.approve(); await until('발급', async () => (await w.hometax()).invoices.length > 0, 90_000); },
  listing: async (w) => { await w.toBar(); await w.approve(); await until('발급', async () => (await w.hometax()).invoices.length > 0, 90_000); await w.fake.ctl(`/hold?name=${LIST}&phase=before`); await until('목록 조회', async () => (await w.hometax()).held !== null || (await w.last())?.status === 'done'); },
  done: async (w) => { await w.toBar(); await w.approve(); await w.settle((r) => r?.status === 'done', 180_000); },
};

async function accepted(w: World): Promise<void> {
  await w.begin();
  await KILLS.accepted!(w);
}

const CASES: Record<string, { at?: string; run(w: World): Promise<void> }> = {
  'draft': {
    run: async (w) => {
      await w.draft();
      await sleep(1500);
      await w.reopen();
      await w.settle((r) => r?.status === 'draft', 15_000);
    },
  },
  ...Object.fromEntries(Object.entries(KILLS).map(([point, go]) => [`kill-${point}`, {
    run: async (w: World) => {
      await w.begin();
      await go(w);
      await w.reopen();
      await w.settle(atRest);
      await sleep(20_000);
      await w.safe();
    },
  }])),
  'check-down': {
    run: async (w) => {
      await accepted(w);
      await w.fake.ctl('/hometax?up=0');
      await w.reopen();
      for (let i = 0; i < 3; i++) {
        await sleep(40_000);
        await w.reopen();
      }
      const over = await w.settle((r) => r?.check?.over === true);
      if (!(await w.state()).says.at(-1)?.includes(FINAL)) throw new Error('마지막 카드 글이 다름');
      await w.reopen();
      await sleep(20_000);
      if (!(await w.last())?.check?.over) throw new Error('다시 켜니 확인 중으로 돌아감');
      await w.fake.ctl('/hometax?up=1');
      await w.app.cmd('press', { sel: `[data-run="${over!.id}"] [data-act=check-again]` });
      await w.settle((r) => r?.status === 'done');
    },
  },
  ...Object.fromEntries((['before', 'after'] as const).map((phase) => [`cut-${phase}`, {
    run: async (w: World) => {
      await w.begin();
      await w.toBar();
      await w.fake.ctl(`/hold?name=${ISSUE}&phase=${phase}`);
      await w.approve();
      await w.fake.ctl('/held');
      await w.fake.ctl('/unhold');
      await w.settle((r) => r?.status === 'done' || r?.inDoubt === true);
      await w.settle((r, f) => atRest(r, f) || r?.check?.over === true);
    },
  }])),
  ...Object.fromEntries((['login', 'bar'] as const).map((point) => [`tab-${point}`, {
    run: async (w: World) => {
      await w.begin();
      await KILLS[point]!(w);
      const r = await w.tabDies();
      await w.safe();
      await w.app.cmd('press', { sel: `[data-run="${r.id}"] [data-act=restart]` });
      await w.toBar();
      await w.approve();
      await w.settle((r) => r?.status === 'done', 180_000);
    },
  }])),
  ...Object.fromEntries((['tab-accepted', 'tab-frozen'] as const).map((name) => [name, {
    run: async (w: World) => {
      await accepted(w);
      const r = await w.tabDies({ how: name === 'tab-frozen' ? 'freezeTab' : 'killTab' });
      await w.closedToNew(r.id);
      await w.fake.ctl('/unhold');
      await w.settle((x) => x?.status === 'done');
    },
  }])),
  'tab-down': {
    run: async (w) => {
      await accepted(w);
      const r = await w.tabDies({ down: true });
      await w.closedToNew(r.id);
      await w.fake.ctl('/unhold');
      await w.settle((x) => x?.check?.over === true);
      await w.closedToNew(r.id);
      await w.fake.ctl('/hometax?up=1');
      await w.app.cmd('press', { sel: `[data-run="${r.id}"] [data-act=check-again]` });
      await w.settle((x) => x?.status === 'done');
    },
  },
  'by-hand': {
    run: async (w) => {
      await w.begin();
      await w.toBar();
      await w.app.cmd('lock', { lost: true });
      await w.approve();
      await until('사장님 차례', async () => (await w.last())?.status === 'turn');
      await w.app.cmd('byHand', { sign: 'cert' });
      await until('인증서 창', async () => (await w.hometax()).stage === 'cert');
      await w.fake.ctl('/sign');
      await until('직접 발급', async () => (await w.hometax()).invoices.length > 0);
      await w.reopen();
      await w.settle((r, f) => atRest(r, f) || r?.check?.over === true);
    },
  },
  'elsewhere': {
    run: async (w) => {
      await w.begin();
      await w.issueElsewhere();
      await w.toBar();
      await w.marked();
      await w.safe();
      await w.approve();
      await w.settle((r) => r?.status === 'done', 180_000);
    },
  },
  'elsewhere-late': {
    run: async (w) => {
      await w.begin();
      await w.toBar();
      await sleep(3_000);
      await w.issueElsewhere();
      await w.app.cmd('approve');
      await w.marked();
      await w.safe();
      await w.approve();
      await w.settle((r) => r?.status === 'done', 180_000);
    },
  },
  'gateway': {
    run: async (w) => {
      const id = await w.draft();
      await w.fake.ctl('/gateway?up=0');
      await w.app.cmd('account', { up: false });
      await w.app.cmd('prepare', { id });
      await w.toBar();
      await w.approve();
      await w.settle((r) => r?.status === 'done', 240_000);
      await w.fake.ctl('/gateway?up=1');
      await w.app.cmd('account', { up: true });
      const before = (await w.hometax()).hits.respond ?? 0;
      await w.app.cmd('say', { text: '안녕' });
      if (((await w.hometax()).hits.respond ?? 0) <= before) throw new Error('게이트웨이가 돌아왔는데 대화가 가지 않음');
    },
  },
  'midnight': {
    at: '2026-12-31T23:58:15+09:00',
    run: async (w) => {
      await w.begin();
      await w.toBar();
      const left = Date.parse('2027-01-01T00:00:00+09:00') - w.now();
      if (left <= 0) throw new Error('자정 전에 승인 막대가 뜨지 않음');
      await sleep(left + 80_000);
      await w.approve();
      await w.settle((r) => r?.status === 'done', 240_000);
    },
  },
};

function tempKeychain(home: string): void {
  for (const d of ['Keychains', 'Preferences']) mkdirSync(path.join(home, 'Library', d), { recursive: true });
  const file = path.join(home, 'Library/Keychains/crash.keychain-db');
  const security = (...a: string[]) => execFileSync('/usr/bin/security', a, { env: { ...process.env, HOME: home } });
  if (existsSync(file)) return void security('unlock-keychain', '-p', 'crash', file);
  security('create-keychain', '-p', 'crash', file);
  security('set-keychain-settings', file);
  security('list-keychains', '-d', 'user', '-s', file);
  security('default-keychain', '-d', 'user', '-s', file);
}

async function prepareBase(base: string): Promise<void> {
  mkdirSync(base, { recursive: true });
  if (MAC) tempKeychain(base);
  const fake = await startFake(path.join(base, 'fake'));
  const open = () => startApp({ home: base, name: NAME, fake, env: SIGN });
  let app = await open();
  try {
    await app.cmd('setup');
    await sleep(1000);
    await app.kill();
    app = await open();
    await app.cmd('unlock');
    const id = await app.cmd<string>('say', { text: ASK, owner: true });
    await app.cmd('secret', { text: 'fake-cert-pw-0000' });
    await until('승인 막대', async () => (await app.cmd<AppState>('state')).runs.at(-1)?.status === 'waiting', 90_000);
    await app.cmd('stop', { id });
    await sleep(1500);
  } finally {
    await app.kill();
    fake.close();
  }
}

const { values, positionals } = parseArgs({ allowPositionals: true, options: { list: { type: 'boolean' }, keep: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } } });
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
const names = Object.keys(CASES).filter((n) => !positionals.length || positionals.some((p) => n.startsWith(p)));
if (values.list) {
  console.log(Object.keys(CASES).join('\n'));
  process.exit(0);
}
if (!names.length) {
  console.error(HELP);
  process.exit(2);
}
const forgetKeys = async () => void (MAC && (await wipeKeychainService(`SovereignAX SovereignAX-crash-${NAME}`)));
let failed = 0;
try {
  await forgetKeys();
  const base = path.join(root, 'base');
  await prepareBase(base);
  for (const name of names) {
    const c = CASES[name]!;
    const t = Date.now();
    const w = await World.open(base, path.join(root, name), c.at);
    try {
      await c.run(w);
      await w.safe();
      console.log(`통과 ${name} (${Math.round((Date.now() - t) / 1000)}초)`);
    } catch (e) {
      failed++;
      console.log(`실패 ${name}: ${(e as Error).message}\n  ${JSON.stringify({ app: await w.state().catch(String), hometax: await w.hometax().catch(String) })}`);
    } finally {
      await w.shot('end').catch(() => {});
      await w.close();
    }
  }
} finally {
  await forgetKeys();
  if (values.keep) console.log(`임시 폴더: ${root}`);
  else rmSync(root, { recursive: true, force: true });
}
console.log(failed ? `실패 ${failed}개 / ${names.length}개` : `모두 통과 (${names.length}개)`);
process.exit(failed ? 1 : 0);
