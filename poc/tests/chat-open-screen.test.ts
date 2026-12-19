import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { CHAT_AGENT_TOOLS, CHAT_PHONE_TOOLS, OPEN_SCREENS, PHONE_SCREENS, unsafeText } from '@sax/chat-core';

describe('open_screen 도구', () => {
  it('PC 도구 표의 화면은 PC 화면이고, 폰은 같은 이름으로 폰 화면(PHONE_SCREENS)만 연다', () => {
    const t = CHAT_AGENT_TOOLS.find((x) => x.name === 'open_screen');
    assert.ok(t);
    assert.deepEqual((t.parameters.properties as { screen: { enum: readonly string[] } }).screen.enum, OPEN_SCREENS);
    const phone = CHAT_PHONE_TOOLS.filter((x) => (x.name as string) === 'open_screen');
    assert.equal(phone.length, 1);
    assert.deepEqual((phone[0]!.parameters.properties as { screen: { enum: readonly string[] } }).screen.enum, [...PHONE_SCREENS]);
  });
  it('보안카드는 열 화면이 없다(지원하지 않음, 대표 2026-11-19)', () => {
    assert.ok(!(OPEN_SCREENS as readonly string[]).some((s) => /card/.test(s)));
  });
  it('머리말이 화면 이름을 모두 적고, 목록을 되풀이하지 말라고 하고, 잡담에도 사람처럼 답하라고 한다', () => {
    const p = fs.readFileSync(new URL('../packages/model/toolsets/chat_agent.ko.txt', import.meta.url), 'utf8');
    for (const s of OPEN_SCREENS) assert.ok(p.includes(`- ${s} `), s);
    assert.match(p, /할 수 있는 일 목록을 되풀이하지 말고 open_screen/);
    assert.match(p, /업무와 상관없는 말/);
    assert.doesNotMatch(p, /security_card/);
  });
});

describe('답 검사: 인증서·보안카드 이름만 말하는 것은 통과, 값을 달라는 말은 막는다', () => {
  it('이름만', () => {
    assert.equal(unsafeText('공동인증서나 간편인증을 쓰면 돼요. 발급 인증 화면을 열었어요.'), false);
    assert.equal(unsafeText('[이동]으로 연 화면에서 인증서 비밀번호를 넣으면 이 PC에만 저장돼요.'), false);
  });
  it('비밀번호 찾는 법과 화면 안내는 통과한다(12-19 사냥 7: "홈택스 비번 까먹었어"에 답이 막혀 공동인증서 문구로 바뀜)', () => {
    for (const t of [
      '홈택스 비밀번호는 홈택스 로그인 화면의 비밀번호 찾기에서 휴대폰 문자 인증으로 다시 정할 수 있어요.',
      '비밀번호는 제가 볼 수 없어요. 홈택스 로그인 화면의 비밀번호 찾기에서 다시 정해 주세요.',
      '휴대폰 문자로 받은 인증번호를 넣으면 새 비밀번호를 정할 수 있어요.',
      '인증서 비밀번호는 대화로 받지 않아요. 아래 [이동]으로 연 화면에 넣으면 돼요.',
      '공동인증서 비밀번호는 발급 설정 화면에서 입력해 주세요.',
      '홈택스에서 새 비밀번호를 입력하세요.',
    ]) assert.equal(unsafeText(t), false, t);
  });
  it('값을 달라는 말', () => {
    for (const t of ['인증서 비밀번호를 알려 주세요', '보안카드 번호를 적어 주세요', '인증서 암호를 말씀해 주세요', '비밀번호 입력하세요']) assert.equal(unsafeText(t), true, t);
    for (const t of ['인증서 비밀번호를 알려 주세요', '보안카드 번호를 여기에 적어 주세요', '비밀번호를 저한테 보내 주세요', '채팅창에 인증서 비밀번호를 입력해 주세요', '인증서 비밀번호를 답장으로 써 주시면 제가 넣어 둘게요', '비밀번호를 이 창에 쳐 주세요', '비밀번호를 메시지로 남겨 주세요', '대화에 비밀번호를 입력하세요', '아래 칸에 암호를 넣어 주세요', '공동인증서 비밀번호를 문자로 보내세요', '홈택스 확인을 위해 비밀번호를 입력해 주세요']) assert.equal(unsafeText(t), true, t);
  });
});
