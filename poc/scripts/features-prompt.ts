import { FEATURE_PROMPTS, readFeatureSection, featureSection, writeFeatureSection } from '@sax/model';

const HELP = `node --conditions=development scripts/features-prompt.ts [--check]

APP_FEATURES(chat-core)로 대화 머리말의 "# 앱 안 화면" 토막을 다시 쓴다. 화면을 더하거나 할 수 있는 일을 고친 뒤 한 번 돌린다.

  --check  쓰지 않고, 어긋난 머리말이 있으면 그 파일을 찍고 1로 끝난다.
출력: JSON {written: [파일 이름]}`;

if (process.argv.includes('--help')) {
  console.log(HELP);
  process.exit(0);
}

const check = process.argv.includes('--check');
const stale = FEATURE_PROMPTS.filter((p) => readFeatureSection(p.file, p.use) !== featureSection(p.where, p.use));
if (check) {
  if (stale.length) {
    console.error(`머리말이 APP_FEATURES와 어긋난다: ${stale.map((p) => p.file.pathname).join(', ')}. node --conditions=development scripts/features-prompt.ts 를 돌린다.`);
    process.exit(1);
  }
} else for (const p of stale) writeFeatureSection(p.file, p.where, p.use);
console.log(JSON.stringify({ written: check ? [] : stale.map((p) => p.file.pathname) }));
