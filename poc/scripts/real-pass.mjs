#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const REAL_PASS_DIR = path.join(os.homedir(), 'sax-publish', 'real-pass');
const REAL_DOMAIN = /(^|\.)hometax\.go\.kr$/;
const LOGIN_ENDS = new Set(['rehearsal.gate_reached', 'warm.ready']);
const OWN_ENDS = new Set(['rehearsal.gate_reached']);

const HELP = `node scripts/real-pass.mjs <명령> [옵션]

홈택스 패키지를 게시하기 전에, 맥 설치본이 실홈택스에서 그 내용을 끝까지 돌렸다는 기록을 남긴다(ADR-093).
게시 CLI(prepare·dry-run)는 바뀐 로그인 부분·패키지 부분마다 이 기록이 없으면 publish.real_pass_missing으로 멈춘다.

명령:
  list                최근 실행: runId, 패키지, 판, 끝난 상태, 로그인·자기 부분 다이제스트(JSON 한 줄씩)
  record --run <id>   그 실행이 통과한 부분을 기록한다(${REAL_PASS_DIR}/<id>.json)

옵션:
  --logs <폴더>   engine.log가 있는 폴더(기본: 앱 데이터의 logs)
  --out <폴더>    기록 폴더(기본: ${REAL_PASS_DIR})
  --dry-run       기록을 쓰지 않고 출력만

통과로 치는 끝:
  success                       로그인 + 패키지 + 조회 패키지
  rehearsal.gate_reached(예행)  로그인 + 패키지(승인 카드 앞까지)
  warm.ready, completed_with_issues  로그인만
도메인이 hometax.go.kr이 아닌 실행(가짜 홈택스)은 기록하지 않는다.`;

function defaultLogs() {
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? '', 'SovereignAX', 'logs');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'SovereignAX', 'logs');
  return path.join(os.homedir(), '.local', 'share', 'SovereignAX', 'logs');
}

function parseArgs(argv) {
  const o = { cmd: argv[0], run: null, logs: defaultLogs(), out: REAL_PASS_DIR, dryRun: false };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') o.dryRun = true;
    else if (a === '--run' || a === '--logs' || a === '--out') {
      const v = argv[++i];
      if (!v || v.startsWith('--')) throw new Error(`real_pass.usage ${a} 값이 없다. --help를 본다`);
      o[a.slice(2)] = v;
    } else throw new Error(`real_pass.usage 모르는 인자 ${a}. --help를 본다`);
  }
  return o;
}

export function readRuns(logsDir) {
  const files = ['engine.log.1', 'engine.log'].map((f) => path.join(logsDir, f)).filter((f) => fs.existsSync(f));
  if (!files.length) throw new Error(`real_pass.no_log ${logsDir}에 engine.log가 없다. --logs로 앱 로그 폴더를 준다`);
  const runs = new Map();
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.includes('"run.package"') && !line.includes('"run.timing"')) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof e.runId !== 'string') continue;
      const r = runs.get(e.runId) ?? { runId: e.runId, packages: [], end: null };
      if (e.code === 'run.package') r.packages.push({ role: e.role, playbook: e.playbook, version: e.version, login: e.login || null, own: e.own, domain: e.domain, local: e.local === true, at: e.at });
      if (e.code === 'run.timing') r.end = { at: e.at, status: e.status, end: e.end ?? '' };
      runs.set(e.runId, r);
    }
  }
  return [...runs.values()].filter((r) => r.packages.some((p) => p.role === 'main'));
}

export function passedOf(run) {
  const main = run.packages.find((p) => p.role === 'main');
  if (!main) return { ok: false, why: 'run.package(main) 줄이 없다(이 기록 기능이 없는 옛 앱이거나 다른 실행)' };
  if (!REAL_DOMAIN.test(main.domain ?? '')) return { ok: false, why: `실홈택스가 아니다(domain ${main.domain})` };
  if (!run.end) return { ok: false, why: '끝난 줄(run.timing)이 없다: 실행이 아직 안 끝났거나 로그가 잘렸다' };
  const { status, end } = run.end;
  const login = status === 'success' || status === 'completed_with_issues' || LOGIN_ENDS.has(end);
  const own = status === 'success' || OWN_ENDS.has(end);
  if (!login) return { ok: false, why: `통과로 치지 않는 끝(${status} ${end})` };
  const lookups = status === 'success' ? run.packages.filter((p) => p.role === 'lookup') : [];
  return {
    ok: true,
    passed: {
      login: main.login ? [main.login] : [],
      own: [...(own ? [main.own] : []), ...lookups.map((p) => p.own)],
    },
  };
}

export function main(argv) {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const o = parseArgs(argv);
  if (o.cmd === 'list') {
    for (const r of readRuns(o.logs)) {
      const m = r.packages.find((p) => p.role === 'main');
      const p = passedOf(r);
      process.stdout.write(`${JSON.stringify({ runId: r.runId, at: m.at, playbook: m.playbook, version: m.version, local: m.local, domain: m.domain, status: r.end?.status ?? null, end: r.end?.end ?? null, login: m.login, own: m.own, passes: p.ok ? p.passed : null, why: p.ok ? undefined : p.why })}\n`);
    }
    return 0;
  }
  if (o.cmd !== 'record') throw new Error(`real_pass.usage 모르는 명령 ${o.cmd}. list 또는 record`);
  if (!o.run) throw new Error('real_pass.usage record에는 --run <실행 id>가 있어야 한다. list로 찾는다');
  const run = readRuns(o.logs).find((r) => r.runId === o.run);
  if (!run) throw new Error(`real_pass.run_missing ${o.run}: engine.log에 이 실행의 run.package 줄이 없다. list로 찾는다`);
  const p = passedOf(run);
  if (!p.ok) throw new Error(`real_pass.not_passed ${o.run}: ${p.why}`);
  const m = run.packages.find((x) => x.role === 'main');
  const record = { runId: run.runId, at: run.end.at, playbook: m.playbook, version: m.version, local: m.local, status: run.end.status, end: run.end.end, packages: run.packages, passed: p.passed };
  const text = `${JSON.stringify(record, null, 2)}\n`;
  if (o.dryRun) {
    process.stdout.write(text);
    return 0;
  }
  const file = path.join(o.out, `${run.runId}.json`);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== text) throw new Error(`real_pass.exists ${file}가 다른 내용으로 이미 있다`);
  fs.mkdirSync(o.out, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, text, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify({ written: file, passed: p.passed })}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exit(1);
  }
}
