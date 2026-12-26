import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SecretVault } from '@sax/engine';
import type { PackageFiles } from '@sax/engine/core';
import { realDryRun, type Outcome } from './h01-real-dryrun.ts';

class FakeVault implements SecretVault {
  calls: string[] = [];
  sendOnce = true;
  async rpc<T>(m: string, p?: Record<string, unknown>): Promise<T> {
    this.calls.push(m === 'browser.sendOnce' ? `${m}:${String(p?.on)}` : m);
    if (m === 'browser.sendOnce') return { ok: this.sendOnce } as T;
    return { ok: false, reason: 'not_found' } as T;
  }
  on() {
    return () => {};
  }
}

const asked = (v: FakeVault) => v.calls.filter((c) => c !== 'popups.configure' && !c.startsWith('browser.sendOnce'));
const show = (o: Outcome) => `end=${JSON.stringify(o.end)} steps=${o.steps.join(' ')} journal=${o.journal.join(',')}`;
const commits = (o: Outcome) => o.actions.filter((a) => /^ATEETBAA002C0[458]$/.test(a));
const withSecret = (files: PackageFiles) => {
  const s21 = files.playbook.steps.find((s) => s.id === 's21') as { signFlow: { steps: Record<string, string[]> } };
  s21.signFlow.steps.cert = ['human:secret'];
};

describe('H-01 실화면 패키지 + 공동인증서 비밀번호 포트(B1·B2)', { concurrency: 2 }, () => {
  it('게시본 그대로: 금고에 인증서 창 칸을 한 번 묻고, 못 찾으면(not_found) 사람이 인증서 창에서 직접 → 서명 차례 → success', async () => {
    const vault = new FakeVault();
    const o = await realDryRun({ loggedIn: true, secret: { vault, targetId: () => 'T1' } });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(asked(vault), ['secretWindow.openForHuman'], '금고에 한 번만 묻는다(값은 엔진에 오지 않는다)');
    assert.deepEqual(vault.calls.filter((c) => c.startsWith('browser.sendOnce')), ['browser.sendOnce:true', 'browser.sendOnce:false'], '누르기 전에 켜고 확인이 끝나면 끈다');
    const at = (t: string) => o.journal.indexOf(t);
    assert.ok(at('human.secret_manual') >= 0 && at('sign.turn_opened') > at('human.secret_manual'), show(o));
    assert.deepEqual(commits(o), ['ATEETBAA002C04', 'ATEETBAA002C05', 'ATEETBAA002C08']);
  });

  it('한 번만 보내기를 켜지 못하면 발급 단추를 누르지 않는다', async () => {
    const vault = new FakeVault();
    vault.sendOnce = false;
    const o = await realDryRun({ loggedIn: true, secret: { vault, targetId: () => 'T1' }, handoffCapMs: 1_000 });
    assert.ok(o.journal.includes('submit.not_sent'), show(o));
    assert.deepEqual(commits(o), []);
  });

  it('사람에게 넘길 때 로그인 스텝만 빼고 한 번만 보내기를 켠다(단계 표에 없는 스텝에서도 사장님이 직접 발급할 수 있다)', async () => {
    const turn = async (sc: Parameters<typeof realDryRun>[0]) => {
      const vault = new FakeVault();
      const o = await realDryRun({ ...sc, secret: { vault, targetId: () => 'T1' }, human: () => {}, handoffCapMs: 1_000 });
      return { at: o.end?.stoppedAt?.stepId, sent: vault.calls.filter((c) => c.startsWith('browser.sendOnce')), o };
    };
    const unlisted = (f: PackageFiles) => void (f.playbook.steps.find((s) => s.id === 's19b')!.id = 's19z');
    const form = await turn({ loggedIn: true, knobs: { tamperPreview: true }, patchIssue: unlisted });
    assert.deepEqual([form.at, form.sent], ['s19z', ['browser.sendOnce:true', 'browser.sendOnce:false']], show(form.o));
    const login = await turn({ loggedIn: false });
    assert.deepEqual([login.at?.startsWith('s4'), login.sent], [true, []], show(login.o));
  });

  it('human:secret을 넣은 판: 금고가 칸을 못 찾으면 금고 창 없이 곧바로 서명 차례(handoff sign) → doneTarget이 보여 [다 했어요] 없이 verify → success', async () => {
    const vault = new FakeVault();
    const o = await realDryRun({ loggedIn: true, secret: { vault, targetId: () => 'T1' }, patchIssue: withSecret });
    assert.equal(o.end?.status, 'success', show(o));
    assert.deepEqual(asked(vault), ['secretWindow.openForHuman'], '금고에 한 번만 묻는다(값은 엔진에 오지 않는다)');
    const at = (t: string) => o.journal.indexOf(t);
    assert.ok(at('human.secret_manual') >= 0 && at('signflow.timeout') > at('human.secret_manual'), show(o));
    assert.ok(at('sign.turn_opened') > at('human.secret_manual') && at('sign.turn_closed') > at('sign.turn_opened'), show(o));
    assert.ok(!o.journal.includes('human.secret_ttl'), '금고 창 TTL을 기다리지 않는다');
    assert.deepEqual(commits(o), ['ATEETBAA002C04', 'ATEETBAA002C05', 'ATEETBAA002C08'], '커밋 요청 각 1번(엔진은 다시 누르지 않는다)');
  });

  it('human:secret을 넣은 판 + 금고 없음(대역): 같은 사람 직접 입력 길로 success', async () => {
    const o = await realDryRun({ loggedIn: true, patchIssue: withSecret });
    assert.equal(o.end?.status, 'success', show(o));
    assert.ok(o.journal.includes('sign.turn_opened'), show(o));
  });
});
