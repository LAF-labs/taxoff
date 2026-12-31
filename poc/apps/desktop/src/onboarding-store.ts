import fs from 'node:fs/promises';
import type { Profile as DbProfile, TaxKind } from '@sax/db';
import { bizCheckOf, parseOnbState, type AppConsentRecord, type BizCheck, type BizFindResult, type OnboardingPorts, type OnbProfile, type OnbState } from './onboarding.ts';

export type EngineRpc = (method: string, params: Record<string, unknown>) => Promise<unknown>;

const PROFILE_KIND = 'business';

export class EngineOnboardingStore {
  private readonly rpc: EngineRpc;
  private profileId: string | null = null;
  constructor(rpc: EngineRpc) {
    this.rpc = rpc;
  }

  async load(): Promise<OnbState | null> {
    const r = (await this.rpc('onboarding.load', { profileKind: PROFILE_KIND })) as { profileId: string | null; state: unknown } | null;
    if (!r) return null;
    if (typeof r.profileId === 'string') this.profileId = r.profileId;
    return parseOnbState(r.state);
  }

  async save(s: OnbState): Promise<void> {
    await this.rpc('onboarding.save', { profileKind: PROFILE_KIND, profileId: this.profileId, step: s.step, state: s });
  }

  async recordConsent(rec: AppConsentRecord): Promise<void> {
    await this.rpc('consent.record', {
      profileId: this.profileId,
      kind: rec.kind,
      noticeKey: rec.noticeKey,
      noticeVersion: rec.noticeVersion,
      ...(rec.processorsVersion ? { processorsVersion: rec.processorsVersion } : {}),
      choice: rec.choice,
      at: rec.at,
      via: rec.via,
    });
  }

  /**
   * signMethod가 null이면 사장님이 발급 인증을 아직 고르지 않은 것이다. 이번에 처음 만드는 프로필만 비워 두고,
   * 이미 있던 프로필의 인증과 인증서 이름은 건드리지 않는다.
   */
  async saveProfile(p: OnbProfile, certName: string | null = null, authOnly = false): Promise<DbProfile> {
    const { certId, ...row } = p;
    const fresh = row.signMethod === null && !((await this.rpc('db.query.profiles.list', {})) as DbProfile[]).some((x) => x.kind === row.kind);
    let saved = authOnly && row.signMethod !== null
      ? (await this.rpc('profile.setSignMethod', { profileKind: row.kind, signMethod: row.signMethod })) as DbProfile | null
      : null;
    saved ??= (await this.rpc('profile.upsert', { ...row, corpNo: null })) as DbProfile;
    if (fresh && saved.signMethod !== null) saved = ((await this.rpc('profile.setSignMethod', { profileKind: row.kind, signMethod: null })) as DbProfile | null) ?? saved;
    this.profileId = saved.id;
    await this.rpc('consent.attach', { profileId: saved.id });
    if (row.signMethod === null) return saved;
    if (row.signMethod !== 'cert') {
      if (saved.certName) saved = (await this.rpc('profile.setCertName', { id: saved.id, name: null })) as DbProfile;
    } else if (certId && certName) saved = (await this.rpc('profile.setCertName', { id: saved.id, name: certName })) as DbProfile;
    return saved;
  }

  async importLegacyFile(file: string): Promise<OnbState | null> {
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      return null;
    }
    let s: OnbState | null;
    try {
      s = parseOnbState(JSON.parse(raw));
    } catch {
      s = null;
    }
    if (s) await this.save(s);
    await fs.rm(file, { force: true });
    return s;
  }
}

export type OnboardingExternal = Pick<OnboardingPorts, 'recognizeBizCert' | 'checkBizNo' | 'findCerts' | 'consentConfig'> & {
  certName?(certId: string): Promise<string | null>;
  findBiz(certId: string): Promise<BizFindResult>;
};

export function engineBizCheck(rpc: EngineRpc, log: (name: string, data: Record<string, string | number>) => void): (bizNo: string) => Promise<BizCheck> {
  return async (bizNo) => {
    const r = (await rpc('bizverify.statusMany', { bizNos: [bizNo] }).catch((e: Error) => ({ code: e.message }))) as { statuses?: unknown; code?: unknown } | null;
    const got = Array.isArray(r?.statuses) ? (r.statuses as Array<{ bizNo?: unknown; statusCode?: unknown; taxKind?: TaxKind | null }>).find((x) => x?.bizNo === bizNo) : undefined;
    if (got) return bizCheckOf(got);
    const code = String(r?.code ?? 'no_answer').slice(0, 40);
    log('onb.biz_check_failed', { why: code });
    throw new Error(code);
  };
}

export function onboardingPorts(external: OnboardingExternal, store: EngineOnboardingStore, afterProfile: () => Promise<void> = async () => {}): OnboardingPorts {
  return {
    recognizeBizCert: () => external.recognizeBizCert(),
    checkBizNo: (bizNo) => external.checkBizNo(bizNo),
    findCerts: () => external.findCerts(),
    consentConfig: () => external.consentConfig(),
    recordConsent: (rec) => store.recordConsent(rec),
    saveProfile: async (p, authOnly) => {
      const name = p.certId && external.certName ? await external.certName(p.certId).catch(() => null) : null;
      await store.saveProfile(p, name, authOnly);
      await afterProfile();
    },
    save: (st) => store.save(st),
  };
}
