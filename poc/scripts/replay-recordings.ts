import os from 'node:os';
import path from 'node:path';
import { checkRecordings } from '../tests/recording-replay.ts';
import { PLAYBOOKS_DIR } from '../tests/cert-fixture-package.ts';

export const RECORDINGS_DIR = path.join(os.homedir(), 'sax-publish', 'recordings', 'hometax');

const HELP = `node --conditions=development scripts/replay-recordings.ts [--recordings <폴더>] [--packages <폴더>] [--only <패키지 id>]... [--json]

실홈택스 녹화(비공개 저장소 LAF-labs/taxoff-recordings의 hometax/)를 지금 패키지로 재생한다(ADR-097).
녹화에 없는 단추·순서·이동·창·요청, 녹화에서 누른 단추를 안 누름, 녹화와 다른 끝, 남은 개인 값이 하나라도 있으면 1로 끝난다.
게시 CLI(dry-run·prepare)가 바뀐 증명 패키지마다 이것을 돌리고, 하나라도 어긋나면 게시하지 않는다.

  --recordings  녹화 폴더(기본: SAX_RECORDINGS, 없으면 ${RECORDINGS_DIR})
  --packages    패키지 폴더(<폴더>/<패키지 id>/, 기본: 저장소 packages/engine/playbooks)
  --only        이 패키지의 녹화만(여러 번)
  --json        결과를 한 줄에 하나씩 JSON으로`;

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(HELP);
  process.exit(0);
}
let recordings = process.env.SAX_RECORDINGS || RECORDINGS_DIR;
let packagesDir = PLAYBOOKS_DIR;
const only: string[] = [];
let json = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (a === '--json') {
    json = true;
    continue;
  }
  const v = argv[++i];
  if (!v || v.startsWith('--')) {
    console.error(`replay.usage ${a} 값이 없다. --help를 본다`);
    process.exit(2);
  }
  if (a === '--recordings') recordings = path.resolve(v);
  else if (a === '--packages') packagesDir = path.resolve(v);
  else if (a === '--only') only.push(v);
  else {
    console.error(`replay.usage 모르는 인자 ${a}. --help를 본다`);
    process.exit(2);
  }
}

try {
  const checks = await checkRecordings({ recordings, packagesDir, ...(only.length ? { only } : {}) });
  for (const c of checks) console.log(json ? JSON.stringify(c) : `${c.ok ? '통과' : '실패'} ${c.file} (${c.flow}, 끝 ${c.end}${c.committed ? ', 신청 누름' : ''}${c.real ? '' : ', 실홈택스 아님'})${c.problems.map((p) => `\n  - ${p}`).join('')}`);
  if (!json) console.log(`녹화 ${checks.length}개, 실패 ${checks.filter((c) => !c.ok).length}개`);
  process.exit(checks.every((c) => c.ok) ? 0 : 1);
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}
