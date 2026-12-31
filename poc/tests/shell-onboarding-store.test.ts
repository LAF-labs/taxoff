import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { ConsentRepo, FileCipher, openDatabase, type Db, type Profile } from '@sax/db';
import { BizVerifier, DataService } from '@sax/engine';
import { MAIN_ONLY } from '@sax/engine/protocol';
import { Egress } from '@sax/net';
import { MockOnboardingPorts, MOCK_CONSENT_CONFIG } from '../apps/desktop/src/onboarding-mock.ts';
import { EngineOnboardingStore, engineBizCheck, onboardingPorts } from '../apps/desktop/src/onboarding-store.ts';
import { CONSENT_NOTICES, OnboardingFlow, type OnbAnswer } from '../apps/desktop/src/onboarding.ts';

const NOW = () => new Date('2026-11-06T01:00:00Z');
const UPTO_AUTH: OnbAnswer[] = [
  { step: 'terms', choice: 'agree' },
  { step: 'welcome', choice: 'upload' },
  { step: 'biz-confirm', choice: 'confirm' },
];
const TO_SUMMARY: OnbAnswer[] = [{ step: 'auth', choice: 'cert', certId: 'npki-1' }];

describe('온보딩 저장소: 엔진 명령으로 DB에', () => {
  let root: string;
  let db: Db;
  let svc: DataService;
  let calls: string[];
  const rpc = async (m: string, p: Record<string, unknown>) => {
    calls.push(m);
    return svc.handle(m, p);
  };
  const flowOn = (store: EngineOnboardingStore) => new OnboardingFlow(onboardingPorts(new MockOnboardingPorts({ saveProfile: async () => {} }), store), null, NOW);
  const walk = async (flow: OnboardingFlow, answers: OnbAnswer[]) => {
    for (const a of answers) await flow.answer(a);
  };

  before(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'sax-onb-store-'));
  });
  after(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });
  beforeEach(() => {
    db = openDatabase(path.join(root, `${randomBytes(4).toString('hex')}.sqlite`), new Uint8Array(randomBytes(32)));
    svc = new DataService(db, new BizVerifier(new Egress()), new FileCipher(new Uint8Array(32)), { vaultDir: path.join(root, 'vault') });
    calls = [];
  });
  afterEach(() => db.close());

  it('사업자 확인은 엔진의 국세청 조회(게이트웨이)로 묻고, 못 물으면 까닭을 남기고 던진다', async () => {
    const nts: Record<string, { b_stt_cd: string; tax_type_cd: string; end_dt: string }> = {
      '1234567891': { b_stt_cd: '01', tax_type_cd: '01', end_dt: '' },
      '1234567892': { b_stt_cd: '02', tax_type_cd: '02', end_dt: '' },
      '1234567893': { b_stt_cd: '03', tax_type_cd: '01', end_dt: '20260101' },
      '1234567894': { b_stt_cd: '', tax_type_cd: '', end_dt: '' },
    };
    let down = false;
    const asked: unknown[] = [];
    const egress = {
      toGateway: async (req: { surface: string; body: { b_no: string[] } }) => {
        asked.push(req);
        if (down) throw new Error('offline');
        return { data: req.body.b_no.map((b) => ({ b_no: b, ...nts[b] })) };
      },
    } as unknown as Egress;
    const data = new DataService(db, new BizVerifier(egress), new FileCipher(new Uint8Array(32)), { vaultDir: path.join(root, 'vault') });
    const logged: unknown[] = [];
    const check = engineBizCheck((m, p) => data.handle(m, p), (n, d) => logged.push([n, d]));
    assert.deepEqual(await check('1234567891'), { status: 'active', label: '계속사업자', taxType: '일반과세자', source: '국세청 조회' });
    assert.deepEqual(asked, [{ surface: 'bizStatus', body: { b_no: ['1234567891'] } }]);
    assert.deepEqual(await check('1234567892'), { status: 'suspended', label: '휴업자', taxType: '간이과세자', source: '국세청 조회' });
    assert.equal((await check('1234567893')).status, 'closed');
    assert.deepEqual(await check('1234567894'), { status: 'unknown', label: '국세청에 없는 번호', taxType: null, source: '국세청 조회' });
    assert.deepEqual(logged, []);
    down = true;
    await assert.rejects(check('1234567891'), /network/);
    assert.deepEqual(logged, [['onb.biz_check_failed', { why: 'network' }]]);
  });

  it('끝까지: 동의 2행(약관·모델, 한 화면)이 프로필에 이어지고, 고른 인증서 이름(CN)이 profiles.cert_name에, 이어 하기는 한 행', async () => {
    const flow = flowOn(new EngineOnboardingStore(rpc));
    await walk(flow, UPTO_AUTH);
    const consents = new ConsentRepo(db);
    assert.deepEqual(consents.history(null).map((c) => [c.kind, c.via]), [['terms', 'onboarding'], ['model', 'onboarding']]);
    await walk(flow, TO_SUMMARY);
    assert.equal(flow.state.step, 'customers', '사업자와 인증을 마치면 홈택스 거래처를 가져올지 묻는다');
    const list = async () => ((await svc.handle('db.query.profiles.list', {})) as Profile[]).find((x) => x.kind === 'business')!;
    const p = await list();
    assert.equal(p.signMethod, 'cert');
    assert.equal(p.certName, '가나다컴퍼니()0001234567891', 'H-01 2.3.0이 인증서 창 행을 이 이름으로 고른다');
    assert.ok(calls.includes('profile.setCertName') && (MAIN_ONLY as readonly string[]).includes('profile.setCertName'));
    assert.equal(consents.history(null).length, 0, '프로필을 저장하면 앞의 동의가 그 프로필로 이어진다');
    const rows = consents.history(p.id);
    assert.deepEqual(rows.map((c) => [c.kind, c.choice]), [['terms', 'agreed'], ['model', 'agreed']]);
    const model = rows.find((c) => c.kind === 'model')!;
    assert.equal(model.processorsVersion, MOCK_CONSENT_CONFIG.processorsVersion);
    assert.equal(model.noticeVersion, CONSENT_NOTICES.model.version);
    assert.equal(rows.find((c) => c.kind === 'terms')!.noticeKey, CONSENT_NOTICES.terms.key);
    const st = (await svc.handle('onboarding.load', { profileKind: 'business' })) as { step: string; profileId: string | null };
    assert.equal(st.step, 'customers');
    assert.equal(st.profileId, p.id);
    assert.ok(!calls.includes('consent.latest') && !calls.some((m) => m.startsWith('secret')));
    await flow.answer({ step: 'customers', choice: 'later' });
    await flow.answer({ step: 'phone', choice: 'later' });
    await flow.answer({ step: 'first', choice: 'later' });
    await flow.reopen('auth');
    await flow.answer({ step: 'auth', choice: 'simple' });
    assert.deepEqual([(await list()).signMethod, (await list()).certName], ['simple_auth', null]);
  });

  it('인증 방식을 [나중에]로 넘기면 프로필의 발급 인증은 비어 있고, 사업자 정보를 다시 저장해도 공동인증서로 바뀌지 않는다. 고르면 그때 들어간다', async () => {
    const flow = flowOn(new EngineOnboardingStore(rpc));
    await walk(flow, [...UPTO_AUTH, { step: 'auth', choice: 'later' }]);
    assert.equal(flow.state.step, 'phone');
    const list = async () => ((await svc.handle('db.query.profiles.list', {})) as Profile[]).find((x) => x.kind === 'business')!;
    const p = await list();
    assert.deepEqual([p.signMethod, p.certName], [null, null]);
    await svc.handle('profile.upsert', { kind: 'business', displayName: '고친상사', bizNo: p.bizNo, corpNo: null, repName: p.repName, bizType: null, bizItem: null, address: null, email: null, signMethod: p.signMethod, keepSession: false });
    assert.deepEqual([(await list()).displayName, (await list()).signMethod], ['고친상사', null], '다시 저장해도 고르지 않은 채다');
    await walk(flow, [{ step: 'phone', choice: 'later' }, { step: 'first', choice: 'later' }]);
    await flow.reopen('auth');
    await flow.answer({ step: 'auth', choice: 'cert', certId: 'npki-1' });
    assert.deepEqual([(await list()).signMethod, (await list()).certName], ['cert', '가나다컴퍼니()0001234567891']);
    assert.equal(await svc.handle('profile.setSignMethod', { profileKind: 'business', signMethod: 'card' }).then(() => 'ok', (e: Error) => e.message), 'bad_sign_method');
  });

  it('이미 고른 인증은 [나중에]로 지워지지 않는다: 바꾸기에서 [나중에]를 눌러도, 처음 설정을 새로 밟으며 [나중에]를 눌러도 프로필의 인증과 인증서 이름이 그대로다', async () => {
    const list = async () => ((await svc.handle('db.query.profiles.list', {})) as Profile[]).find((x) => x.kind === 'business')!;
    const flow = flowOn(new EngineOnboardingStore(rpc));
    await walk(flow, [...UPTO_AUTH, { step: 'auth', choice: 'simple' }, { step: 'customers', choice: 'later' }, { step: 'phone', choice: 'later' }, { step: 'first', choice: 'later' }]);
    await flow.reopen('auth');
    await flow.answer({ step: 'auth', choice: 'later' });
    assert.deepEqual([flow.state.step, flow.state.auth, flow.missing(), (await list()).signMethod], ['done', 'simple', [], 'simple_auth']);
    await flow.reopen('auth');
    await flow.answer({ step: 'auth', choice: 'cert', certId: 'npki-1' });
    assert.deepEqual([(await list()).signMethod, (await list()).certName], ['cert', '가나다컴퍼니()0001234567891']);

    db.prepare('DELETE FROM onboarding_state').run();
    const again = flowOn(new EngineOnboardingStore(rpc));
    await walk(again, [...UPTO_AUTH, { step: 'auth', choice: 'later' }]);
    assert.deepEqual([again.state.auth, again.missing()], [null, ['auth']]);
    assert.deepEqual([(await list()).signMethod, (await list()).certName], ['cert', '가나다컴퍼니()0001234567891'], '있던 프로필의 인증은 그대로 둔다');
  });

  it('이어 하기: 껐다 켜면(새 저장소) 멈춘 질문부터, 앞의 동의는 다시 묻지 않는다', async () => {
    const a = flowOn(new EngineOnboardingStore(rpc));
    await walk(a, UPTO_AUTH);
    assert.equal(a.state.step, 'auth');
    const store = new EngineOnboardingStore(rpc);
    const saved = await store.load();
    assert.equal(saved?.step, 'auth');
    assert.deepEqual([saved?.consents.terms?.choice, saved?.consents.model?.choice], ['agreed', 'agreed']);
    const b = new OnboardingFlow(onboardingPorts(new MockOnboardingPorts({ saveProfile: async () => {} }), store), saved, NOW);
    await walk(b, TO_SUMMARY);
    const p = ((await svc.handle('db.query.profiles.list', {})) as Profile[]).find((x) => x.kind === 'business')!;
    assert.deepEqual([p.signMethod, p.certName], ['cert', '가나다컴퍼니()0001234567891'], '이어 하기 뒤에도 CN을 찾는다');
    assert.equal(new ConsentRepo(db).history(p.id).filter((c) => c.kind === 'terms').length, 1, '약관은 한 번만');
  });

  it('옛 판에서 ①(위임 등록)에 멈춘 이어 하기 행은 불러올 때 발급 인증 질문으로 돌아간다', async () => {
    const a = flowOn(new EngineOnboardingStore(rpc));
    await walk(a, UPTO_AUTH.slice(0, 3));
    assert.equal(a.state.step, 'auth');
    await new EngineOnboardingStore(rpc).save({ ...a.state, step: 'delegation', auth: 'card' } as never);
    const loaded = await new EngineOnboardingStore(rpc).load();
    assert.equal(loaded?.step, 'auth');
    assert.equal(loaded?.auth, null);
    const b = new OnboardingFlow(onboardingPorts(new MockOnboardingPorts({ saveProfile: async () => {} }), new EngineOnboardingStore(rpc)), loaded, NOW);
    assert.equal((await b.view()).consent, null);
  });

  it('프로필이 생긴 뒤 이어 하기를 불러오면 그 뒤 동의는 바로 그 프로필로 쌓인다', async () => {
    const a = flowOn(new EngineOnboardingStore(rpc));
    await walk(a, [...UPTO_AUTH, ...TO_SUMMARY]);
    const store = new EngineOnboardingStore(rpc);
    await store.load();
    await store.recordConsent({ v: 1, kind: 'telemetry', noticeKey: CONSENT_NOTICES.telemetry.key, noticeVersion: CONSENT_NOTICES.telemetry.version, choice: 'agreed', at: '2026-11-06T02:00:00.000Z', via: 'onboarding' });
    const p = ((await svc.handle('db.query.profiles.list', {})) as Profile[]).find((x) => x.kind === 'business')!;
    assert.equal(new ConsentRepo(db).latest(p.id, 'telemetry')?.choice, 'agreed');
    assert.equal(new ConsentRepo(db).history(null).length, 0);
  });

  it('옛 이어 하기 파일(M4-2 목업 JSON)은 한 번 옮기고 지운다. 모양이 틀리면 지우고 처음부터, 없으면 null', async () => {
    const a = flowOn(new EngineOnboardingStore(() => Promise.resolve(null)));
    await walk(a, UPTO_AUTH.slice(0, 2));
    const file = path.join(root, `legacy-${randomBytes(3).toString('hex')}.json`);
    await fsp.writeFile(file, JSON.stringify(a.state));
    const store = new EngineOnboardingStore(rpc);
    const moved = await store.importLegacyFile(file);
    assert.equal(moved?.step, a.state.step);
    assert.ok(!fs.existsSync(file));
    assert.equal((await new EngineOnboardingStore(rpc).load())?.step, a.state.step);
    await fsp.writeFile(file, '{"step":"nope"}');
    assert.equal(await store.importLegacyFile(file), null);
    assert.ok(!fs.existsSync(file));
    assert.equal(await store.importLegacyFile(file), null, '파일이 없으면 null');
  });
});
