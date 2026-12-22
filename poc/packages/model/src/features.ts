import fs from 'node:fs';
import { APP_FEATURES, SOON_FEATURES, type AppFeature } from '@sax/chat-core';

/**
 * 머리말의 화면 토막은 손으로 쓰지 않고 APP_FEATURES에서 만든다. scripts/features-prompt.ts가 쓰고 tests/app-features.test.ts가 대조한다.
 * agent는 도구(open_screen)로 화면 단추를 붙이는 대화 모델, reply는 도구가 없어 말로만 안내하는 짧은 응대(개인 프로필이나 에이전트가 없을 때)다.
 */
export type FeatureUse = 'agent' | 'reply';
const HEAD: Record<FeatureUse, string> = {
  agent: '# 앱 안 화면 (open_screen의 screen과 그 화면에서 할 수 있는 일)',
  reply: '# 앱 안 화면 (이 화면들에서 할 수 있는 일, 말로 안내만 한다)',
};
export const FEATURE_SECTION_HEAD = HEAD.agent;

export function featureSection(where: AppFeature['where'], use: FeatureUse = 'agent'): string {
  const chatOnly = use === 'agent' ? '대화창에서 하는 일이라 열 화면이 없다. open_screen을 붙이지 않는다' : '대화창에서 하는 일이라 열 화면이 없다';
  const lines = APP_FEATURES.filter((f) => f.where === where).map((f) => ('screen' in f ? `- ${f.name}(${chatOnly}): ${f.can}.` : `- ${f.id} ${f.name}: ${f.can}.${use === 'agent' && 'chat' in f ? ` 대화에서는 화면 대신 ${f.chat}.` : ''}`));
  if (where === 'pc') {
    const phone = APP_FEATURES.filter((f) => f.where === 'phone').map((f) => f.can).join(', ');
    lines.push(use === 'agent'
      ? `- 폰 앱에서 하는 일(이 PC에는 열 화면이 없다. 폰 앱에서 한다고 말하고 폰을 잇는 devices 단추를 붙인다): ${phone}.`
      : `- 폰 앱에서 하는 일(이 PC에는 화면이 없다. 폰 앱에서 한다고 말한다): ${phone}.`);
    lines.push(use === 'agent'
      ? `- 아직 없는 것: ${SOON_FEATURES.join(', ')}. 열 화면이 없다. 물으면 reply kind answer로 아직 준비 중이라고 말한다(cannot이 아니다).`
      : `- 아직 없는 것: ${SOON_FEATURES.join(', ')}. 물으면 kind help로 아직 준비 중이라고 말한다(out_of_scope가 아니다).`);
  }
  return [HEAD[use], ...lines].join('\n');
}

export const FEATURE_PROMPTS: ReadonlyArray<{ where: AppFeature['where']; file: URL; use: FeatureUse }> = [
  { where: 'pc', file: new URL('../toolsets/chat_agent.ko.txt', import.meta.url), use: 'agent' },
  { where: 'phone', file: new URL('../toolsets/chat_phone.ko.txt', import.meta.url), use: 'agent' },
  { where: 'pc', file: new URL('../toolsets/chat_reply.ko.txt', import.meta.url), use: 'reply' },
];

export function readFeatureSection(file: URL, use: FeatureUse = 'agent'): string {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const from = lines.indexOf(HEAD[use]);
  if (from < 0) throw new Error(`${file.pathname}: "${HEAD[use]}" 줄이 없다`);
  const rest = lines.slice(from + 1).findIndex((l) => l.startsWith('#'));
  return lines.slice(from, rest < 0 ? undefined : from + 1 + rest).join('\n').trimEnd();
}

export function writeFeatureSection(file: URL, where: AppFeature['where'], use: FeatureUse = 'agent'): boolean {
  const text = fs.readFileSync(file, 'utf8');
  const now = readFeatureSection(file, use);
  const next = featureSection(where, use);
  if (now === next) return false;
  fs.writeFileSync(file, text.replace(now, next));
  return true;
}
