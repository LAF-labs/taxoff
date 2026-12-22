import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { QA_SOCKET, type QaCert, type QaEvent, type QaRequest } from '../apps/desktop/e2e/qa-protocol.ts';

const POC = path.join(import.meta.dirname, '..');
const KEY_FILE = path.join(os.homedir(), '.config/tex-secrets/openrouter.env');
const HELP = `pnpm -s qa <명령>   개발판 앱을 스크립트로 시험한다(ADR-101, macOS·Linux)

  start [--no-gateway]            빌드하고 시험용 개발판을 띄운다(앱을 끄거나 이 명령을 멈출 때까지
                                  돈다). 평소 개발판이 떠 있으면 먼저 꺼 둔다. 이 저장소의
                                  게이트웨이를 이 PC에서 같이 띄워 대화가 이 판과 맞는다. OpenRouter 키는
                                  ${KEY_FILE.replace(os.homedir(), '~')}에서 읽는다.
                                  --no-gateway면 대화 시험은 하지 않는다.
                                  SAX_DEV_APP_VERSION(설치본과 같은 판)이 있어야 하고, SAX_DEV_PACKAGES,
                                  SAX_RECORD 같은 개발 설정은 그대로 넘어간다.
  status                          잠금, 로그인, 도는 일, 발급할 수 있는 증명서 코드
  issue <코드|이름|카드 id>...    증명서를 차례로 발급한다(H-03, "납세증명서", run-1a2b3c4d)
      --timeout <분>              한 건이 이만큼 안 끝나면 멈추고 다음으로(기본 10).
                                  이미 발급 단추를 눌러 못 멈추면 거기서 목록을 그만둔다
      --dry-run                   발급하지 않고 무엇을 발급할지만 보인다
      --check-only                새로 신청하지 않는다. 홈택스 신청 목록에서 앞서 낸 신청만 찾아
                                  받거나, 거절됐으면 거절로 끝난다
  chat "<글>"                     대화창에 보내고 답을 받는다. 답에 나온 증명서 카드는 issue <카드 id>로 발급한다
  stop <카드 id>                  도는 증명서 발급을 멈춘다

PIN은 앱에서 사람이 넣는다(잠겨 있으면 error "locked"). 정부24 인증은 사람이 폰에서 승인한다.
이 판은 Finder, 브라우저, 파일 고르기 창을 띄우지 않는다. 그 창을 볼 때는 평소 개발판을 쓴다.
세금계산서, 은행, 삭제, 설정은 이 길로 시작하지 못한다. 대화가 그 도구를 고르면 refused에 이름이 남고 하지 않는다.

출력: stdout은 한 줄에 JSON 하나(issue는 한 건에 한 줄), 진행과 사람이 할 일은 stderr.
끝 값: 0 다 됨, 1 하나라도 안 됨, 2 잘못된 사용.`;

const STOP_WAIT_MS = 15_000;
const STOP_ALL = new Set(['locked', 'signed_out', 'not_onboarded', 'busy', 'already_issuing', 'still_running', 'app_not_running', 'app_closed']);

function usage(why: string): never {
  console.error(`${why}\n쓰는 법: pnpm -s qa --help`);
  process.exit(2);
}

function ask(req: QaRequest, onRun: (c: QaCert) => void = () => {}): Promise<QaEvent & { event: 'end' }> {
  return new Promise((resolve) => {
    const s = net.connect(QA_SOCKET);
    let buf = '';
    s.setEncoding('utf8');
    s.on('connect', () => s.write(`${JSON.stringify(req)}\n`));
    s.on('data', (d: string) => {
      const lines = (buf + d).split('\n');
      buf = lines.pop()!;
      for (const e of lines.map((l) => JSON.parse(l) as QaEvent)) {
        if (e.event === 'run') onRun(e.cert);
        else resolve(e);
      }
    });
    s.on('error', () => resolve({ event: 'end', ok: false, error: 'app_not_running' }));
    s.on('close', () => resolve({ event: 'end', ok: false, error: 'app_closed' }));
  });
}

async function issue(targets: string[], o: { dryRun: boolean; checkOnly: boolean; timeoutMs: number }): Promise<boolean> {
  let allOk = true;
  for (const target of targets) {
    let run = '';
    const going = ask({ cmd: 'issue', target, dryRun: o.dryRun, checkOnly: o.checkOnly }, (c) => {
      run = c.run;
      console.error(`${c.code} ${c.name} ${c.status}${c.step ? `: ${c.step}` : ''}${c.needsPerson ? ` / 사람이 할 일: ${c.needsPerson}` : ''}`);
    });
    let e = await Promise.race([going, sleep(o.timeoutMs, null, { ref: false })]);
    const timedOut = !e;
    if (!e) {
      const stop = await ask({ cmd: 'stop', run });
      e = (await Promise.race([going, sleep(STOP_WAIT_MS, null, { ref: false })])) ?? { event: 'end', ok: false, error: stop.ok ? 'still_running' : stop.error };
    }
    const ok = e.ok && (o.dryRun || (e.result as QaCert).status === 'done');
    console.log(JSON.stringify({ target, ok, ...(timedOut ? { timedOut, run } : {}), ...(e.ok ? (e.result as object) : { error: e.error }) }));
    allOk &&= ok;
    if (!e.ok && STOP_ALL.has(e.error)) return false;
  }
  return allOk;
}

function openRouterKey(): string | null {
  const text = fs.existsSync(KEY_FILE) ? fs.readFileSync(KEY_FILE, 'utf8') : '';
  return /^\s*(?:export\s+)?OPENROUTER_API_KEY=(["']?)([^\s"']+)\1\s*$/m.exec(text)?.[2] ?? null;
}

async function start(withGateway: boolean): Promise<number> {
  if (!/^\d+\.\d+\.\d+$/.test(process.env.SAX_DEV_APP_VERSION ?? '')) {
    console.error('SAX_DEV_APP_VERSION에 설치본과 같은 판을 줘야 한다(예: SAX_DEV_APP_VERSION=0.1.54). 없으면 발급 패키지가 개발판을 거부한다');
    return 1;
  }
  const apiKey = withGateway ? openRouterKey() : null;
  if (withGateway && !apiKey) {
    console.error(`${KEY_FILE}에 OPENROUTER_API_KEY가 없다. 대화 없이 시험하려면 start --no-gateway`);
    return 1;
  }
  if ((await ask({ cmd: 'status' })).ok) {
    console.error('시험용 개발판이 이미 떠 있다');
    return 1;
  }
  const built = spawnSync('pnpm', ['build'], { cwd: POC, stdio: ['ignore', 2, 2] });
  if (built.status !== 0) return 1;
  const gateway = apiKey ? await (await import('./qa-gateway.ts')).startQaGateway({ apiKey }) : null;
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const app = spawn(electron, [path.join(POC, 'apps/desktop/e2e-dist/qa-shell.js')], { stdio: 'inherit', env: { ...process.env, ...(gateway ? { SAX_DEV_GATEWAY: gateway.url } : {}) } });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void app.kill());
  const code = await new Promise<number>((resolve) => app.once('exit', (c) => resolve(c ?? 1)));
  await gateway?.close();
  return code;
}

const { values, positionals } = (() => {
  try {
    return parseArgs({ allowPositionals: true, options: { help: { type: 'boolean' }, 'no-gateway': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'check-only': { type: 'boolean' }, timeout: { type: 'string', default: '10' } } });
  } catch (e) {
    return usage((e as Error).message);
  }
})();
const [command, ...rest] = positionals;
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (command === 'start') process.exit(await start(!values['no-gateway']));
if (command === 'issue') {
  const minutes = Number(values.timeout);
  if (!rest.length || !(minutes > 0)) usage('issue에는 증명서가 하나 이상, --timeout에는 0보다 큰 분이 필요하다');
  process.exit((await issue(rest, { dryRun: values['dry-run'] === true, checkOnly: values['check-only'] === true, timeoutMs: minutes * 60_000 })) ? 0 : 1);
}
const one = rest.length === 1 ? rest[0]! : '';
const req: QaRequest | null = command === 'status' ? { cmd: 'status' } : command === 'chat' && one ? { cmd: 'chat', text: one } : command === 'stop' && one ? { cmd: 'stop', run: one } : null;
if (!req) usage(command ? `모르는 명령이거나 값이 맞지 않다: ${command}` : '명령이 없다');
const e = await ask(req);
const ok = e.ok && (e.result as { unavailable?: boolean }).unavailable !== true;
console.log(JSON.stringify({ ok, ...(e.ok ? (e.result as object) : { error: e.error }) }));
process.exit(ok ? 0 : 1);
