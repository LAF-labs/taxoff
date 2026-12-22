import { registerChatRecords, type ChatRecord } from '@sax/chat-core';
import { CounterpartyRepo, ProfileRepo, type Db } from '@sax/db';
import type { Redactor } from '@sax/redaction';

/** 마스킹 사전에 올리는 장부 기록(D06 §4): 거래처 상호·대표자·이메일·사업자번호, 내 프로필 상호·대표자·사업자번호. */
export function ledgerRecords(db: Db): ChatRecord[] {
  return [
    ...new CounterpartyRepo(db).listAll().map((c) => ({ recordId: `cp:${c.id}`, ...(c.deletedAt ? { deleted: true } : {}), names: [c.name, ...(c.repName ? [c.repName] : [])], emails: c.email ? [c.email] : [], bizNos: [c.bizNo] })),
    ...new ProfileRepo(db).list().map((p) => ({ recordId: `pf:${p.id}`, names: [p.displayName, ...(p.repName ? [p.repName] : [])], emails: [] as string[], bizNos: p.bizNo ? [p.bizNo] : [] })),
  ];
}

/** 대화·의도 해석·실행이 모델로 보내기 전에 같은 장부 기록으로 사전을 채운다. text는 이번 문장(실행은 빈 문자열)이다. */
export function registerLedgerRecords(red: Redactor, db: Db, text = ''): void {
  registerChatRecords(red, text, ledgerRecords(db));
}
