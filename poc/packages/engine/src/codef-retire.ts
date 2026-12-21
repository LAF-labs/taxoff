import type { Db } from '@sax/db';
import type { VaultClient } from './vault-client.ts';

const CODEF_SETTING = 'codef.link';

function linkedCertId(raw: string): string | null {
  try {
    const certId = (JSON.parse(raw) as { link?: { certId?: unknown } | null }).link?.certId;
    return typeof certId === 'string' ? certId : null;
  } catch {
    return null;
  }
}

/**
 * CODEF(헥토데이터) 계좌 자동조회를 뺐다(대표 결정 2026-12-21). 기동 때마다 부르고, 할 일이 없으면 바로 끝난다.
 * CODEF로 이은 계좌는 파일 계좌로 돌린다(계좌·거래내역은 그대로, 은행 누리집 연결이 같은 계좌번호로 다시 잇는다).
 * 그 기능을 쓴 PC면 금고의 CODEF용 인증서 비밀번호 사본을 지운 뒤에 연결 기록을 지운다. 금고가 실패하면 기록이 남아 다음 기동에 다시 한다.
 */
export async function retireCodef(db: Db, vault: Pick<VaultClient, 'rpc'>, log: { event(name: string, data?: Record<string, unknown>): void }): Promise<void> {
  const accounts = db.prepare("UPDATE bank_accounts SET link_state = 'file_only', link_provider = NULL, link_error = NULL WHERE link_provider = 'codef'").run().changes;
  const raw = db.prepare('SELECT value_json FROM settings WHERE key = ?').pluck().get(CODEF_SETTING) as string | undefined;
  if (raw !== undefined) {
    const certId = linkedCertId(raw);
    const { removed } = await vault.rpc<{ removed: number }>('codef.retire', { certIds: certId ? [certId] : [] });
    db.prepare('DELETE FROM settings WHERE key = ?').run(CODEF_SETTING);
    log.event('engine.codef_retired', { removed });
  }
  if (accounts) log.event('engine.codef_accounts_unlinked', { accounts });
}
