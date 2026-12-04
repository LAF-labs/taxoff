import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MemoryRelay, MobilePairing, decodeQr, deriveSas, docScopeJson, encodeQr, toHex, utf8 } from '@sax/remote';
import { RELAY, pairOnce, pairWorld, until } from './remote-support.ts';

describe('페어링 정상 흐름', () => {
  it('QR → XXpsk0 → 양쪽 같은 SAS → PC 입력 → pair.ok 검증', async () => {
    const w = await pairWorld();
    const { pc, phone } = await pairOnce(w);
    assert.equal(pc.pairId, phone.pairId);
    assert.equal(w.mob.state, 'paired');
    assert.equal(w.pc.state, 'paired');
    assert.match(w.mob.sas!, /^\d{6}$/);
    assert.equal(w.enrolled.length, 1, 'PC가 폰을 한 번 대리 등록한다');
    assert.equal(w.enrolled[0]!.deviceId, w.phone.keys.deviceId);
    assert.deepEqual(w.enrolled[0]!.roomId, w.pc.roomId, '이 페어링 룸 id로 등록한다');
    assert.equal(w.enrolled[0]!.phoneState, 'show_sas', 'pair.ok 전(룸이 열려 있을 때) 등록한다');
    assert.deepEqual([phone.identity.accountId, phone.desktopDeviceId], [w.desk.accountId, w.desk.deviceId]);
    assert.equal(phone.identity.desktopName, null);
    assert.deepEqual(pc.docScope, { slots: ['business'], docTypes: '*' });
    pc.channel.close();
  });

  it('우편함 ID·토큰은 서로 다른 32B 난수이고, 릴레이가 본 프레임에 평문으로 나오지 않는다', async () => {
    const w = await pairWorld();
    const { pc } = await pairOnce(w);
    const vals = [pc.mbxId, pc.tokRead, pc.tokWrite].map(toHex);
    assert.equal(new Set(vals).size, 3);
    const seen = w.relay.observed.map((o) => toHex(o.frame)).join('|');
    for (const v of vals) assert.ok(!seen.includes(v), 'token visible to relay');
    assert.ok(!seen.includes(toHex(utf8(w.phone.keys.name))), 'device name visible to relay');
    assert.ok(!seen.includes(toHex(w.phone.keys.noise.publicKey)), 'phone static visible to relay');
  });

  it('SAS 유도는 핸드셰이크 해시에 결정적이고 6자리(앞자리 0 유지)', () => {
    const h = new Uint8Array(64);
    assert.equal(deriveSas(h), deriveSas(h.slice()));
    let zeroLead = false;
    for (let i = 0; i < 200 && !zeroLead; i++) zeroLead = deriveSas(new Uint8Array(64).fill(i)).startsWith('0');
    assert.match(deriveSas(h), /^\d{6}$/);
  });

  it('서류 열람 범위: 기본 사업자만, 개인 프로필이 없으면 개인을 켤 수 없다', () => {
    assert.equal(docScopeJson({ business: true, personal: false }, true), '{"slots":["business"],"docTypes":"*"}');
    assert.equal(docScopeJson({ business: true, personal: true }, false), '{"slots":["business"],"docTypes":"*"}');
    assert.equal(docScopeJson({ business: true, personal: true }, true), '{"slots":["business","personal"],"docTypes":"*"}');
  });
});

describe('SAS 입력(PC)', () => {
  it('틀린 6자리 3번이면 룸 폐기, 폰은 시간 초과로 실패', async () => {
    const w = await pairWorld();
    const { qr } = w.pc.offer();
    const pcRun = w.pc.run(await w.relay.joinRoom(w.pc.roomId, 'desktop'));
    assert.ok(w.mob.scan(qr));
    const phRun = w.mob.run(await w.relay.joinRoom(w.mob.roomId, 'mobile'));
    await pcRun;
    await until(() => w.mob.state === 'show_sas');
    const wrong = w.mob.sas === '000000' ? '111111' : '000000';
    assert.deepEqual(await w.pc.submitSas(wrong), { ok: false, triesLeft: 2 });
    assert.deepEqual(await w.pc.submitSas('12345'), { ok: false, triesLeft: 1 });
    assert.deepEqual(await w.pc.submitSas(wrong), { ok: false, triesLeft: 0 });
    assert.equal(w.pc.state, 'failed');
    await assert.rejects(() => w.pc.submitSas(w.mob.sas!));
    assert.equal(await phRun, null);
    assert.equal(w.mob.state, 'failed');
    assert.equal(w.enrolled.length, 0, '폰을 등록하지 않는다');
  });

  it('QR TTL(120초)이 지나면 SAS가 맞아도 거부', async () => {
    let t = Date.now();
    const w = await pairWorld({ now: () => t });
    const { qr } = w.pc.offer();
    const pcRun = w.pc.run(await w.relay.joinRoom(w.pc.roomId, 'desktop'));
    assert.ok(w.mob.scan(qr));
    void w.mob.run(await w.relay.joinRoom(w.mob.roomId, 'mobile'));
    await pcRun;
    t += 121_000;
    assert.equal((await w.pc.submitSas(w.mob.sas!)).ok, false);
    assert.equal(w.pc.state, 'failed');
  });

  it('대리 등록이 거부되면(룸 소비 실패·상한) pair.ok를 보내지 않는다', async () => {
    const w = await pairWorld({ enrollFails: true });
    await assert.rejects(() => pairOnce(w));
    assert.equal(w.pc.state, 'failed');
    assert.equal(w.mob.state, 'failed');
  });

});

describe('폰 스캔 검사(3단계)', () => {
  it('만료·허용 목록 밖 릴레이·형식 오류', async () => {
    const w = await pairWorld();
    const { qr } = w.pc.offer();
    const q = decodeQr(qr)!;
    const mk = () => new MobilePairing({ keys: w.phone.keys, relayAllowlist: [RELAY] });
    let m = mk();
    assert.equal(m.scan(encodeQr({ ...q, exp: Math.floor(Date.now() / 1000) - 1 })), false);
    assert.equal(m.failure, 'qr_expired');
    m = mk();
    assert.equal(m.scan(encodeQr({ ...q, relayHost: 'evil.example' })), false);
    assert.equal(m.failure, 'relay_not_allowed');
    m = mk();
    assert.equal(m.scan('https://sax.example/pair?x=1'), false);
    assert.equal(m.failure, 'qr_invalid');
    m = mk();
    assert.equal(m.scan(encodeQr({ ...q, intent: 'recover' })), false);
  });

  it('실패 뒤 다시 스캔하면 지난 실패를 지우고, 진행 중에는 스캔을 받지 않는다', async () => {
    const w = await pairWorld();
    const { qr } = w.pc.offer();
    const m = new MobilePairing({ keys: w.phone.keys, relayAllowlist: [RELAY] });
    assert.equal(m.scan('garbage'), false);
    assert.equal(m.failure, 'qr_invalid');
    assert.equal(m.scan(qr), true);
    assert.equal(m.failure, null);
    assert.equal(m.sas, null);
    assert.equal(m.state, 'scanned');
    m.state = 'show_sas';
    assert.throws(() => m.scan(qr), /busy/);
  });

  it('스캔은 계정 서버 없이 QR만 본다(폰은 기기 목록을 조회하지 않는다)', async () => {
    const w = await pairWorld();
    const { qr } = w.pc.offer();
    const m = new MobilePairing({ keys: w.phone.keys, relayAllowlist: [RELAY] });
    assert.equal(m.scan(qr), true);
    assert.equal(m.state, 'scanned');
  });
});

describe('핸드셰이크 공격', () => {
  it('PSK가 다르면(QR 일부만 유출·변조) 핸드셰이크 실패', async () => {
    const w = await pairWorld();
    const { qr } = w.pc.offer();
    const q = decodeQr(qr)!;
    const pcRun = w.pc.run(await w.relay.joinRoom(w.pc.roomId, 'desktop'));
    assert.ok(w.mob.scan(encodeQr({ ...q, psk: new Uint8Array(32).fill(9) })));
    const r = await w.mob.run(await w.relay.joinRoom(w.mob.roomId, 'mobile'));
    await pcRun;
    assert.equal(r, null);
    assert.equal(w.pc.state, 'failed');
  });

  it('릴레이가 프레임을 바꾸면 실패(조용히)', async () => {
    const relay = new MemoryRelay();
    relay.faults = { tamper: 1, rand: () => 0.5 };
    const w = await pairWorld({ relay });
    const { qr } = w.pc.offer();
    const pcRun = w.pc.run(await w.relay.joinRoom(w.pc.roomId, 'desktop'));
    assert.ok(w.mob.scan(qr));
    const r = w.mob.run(await w.relay.joinRoom(w.mob.roomId, 'mobile'));
    await pcRun;
    assert.equal(w.pc.state, 'failed');
    assert.equal(await r, null);
  });

  it('룸은 1회용: 같은 룸에 다시 들어갈 수 없다', async () => {
    const w = await pairWorld();
    await pairOnce(w);
    await assert.rejects(() => w.relay.joinRoom(w.mob.roomId, 'mobile'));
  });
});

describe('계정 확인 주장 acct_claim(설계 #120, 팀장 결정 2026-11-06)', () => {
  it('PC가 알린 이름은 참고로만 받고, 제어·양방향 문자가 있으면 버린다', async () => {
    let w = await pairWorld({ desktopName: '사무실 PC' });
    assert.equal((await pairOnce(w)).phone.identity.desktopName, '사무실 PC');
    w = await pairWorld({ desktopName: 'PC\u202Egnp.exe' });
    assert.equal((await pairOnce(w)).phone.identity.desktopName, null);
  });

});
