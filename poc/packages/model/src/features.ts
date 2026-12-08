import fs from 'node:fs';
import { APP_FEATURES, SOON_FEATURES, type AppFeature } from '@sax/chat-core';

/** 머리말의 화면 토막은 손으로 쓰지 않고 APP_FEATURES에서 만든다. scripts/features-prompt.ts가 쓰고 tests/app-features.test.ts가 대조한다. */
export const FEATURE_SECTION_HEAD = '# 앱 안 화면 (open_screen의 screen과 그 화면에서 할 수 있는 일)';

export function featureSection(where: AppFeature['where']): string {
  const lines = APP_FEATURES.filter((f) => f.where === where).map((f) => `- ${f.id} ${f.name}: ${f.can}.`);
  if (where === 'pc') lines.push(`- 아직 없는 것: ${SOON_FEATURES.join(', ')}. 열 화면이 없다. 물으면 reply kind answer로 아직 준비 중이라고 말한다(cannot이 아니다).`);
  return [FEATURE_SECTION_HEAD, ...lines].join('\n');
}

export const FEATURE_PROMPTS: ReadonlyArray<{ where: AppFeature['where']; file: URL }> = [
  { where: 'pc', file: new URL('../toolsets/chat_agent.ko.txt', import.meta.url) },
  { where: 'phone', file: new URL('../toolsets/chat_phone.ko.txt', import.meta.url) },
];

export function readFeatureSection(file: URL): string {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const from = lines.indexOf(FEATURE_SECTION_HEAD);
  if (from < 0) throw new Error(`${file.pathname}: "${FEATURE_SECTION_HEAD}" 줄이 없다`);
  const rest = lines.slice(from + 1).findIndex((l) => l.startsWith('#'));
  return lines.slice(from, rest < 0 ? undefined : from + 1 + rest).join('\n').trimEnd();
}

export function writeFeatureSection(file: URL, where: AppFeature['where']): boolean {
  const text = fs.readFileSync(file, 'utf8');
  const now = readFeatureSection(file);
  const next = featureSection(where);
  if (now === next) return false;
  fs.writeFileSync(file, text.replace(now, next));
  return true;
}
