import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, it } from 'node:test';
import { certRows, nextToRun, refreshEndOf, settleRefresh, type DocRefresh } from '../apps/desktop/src/doc-refresh.ts';
import { ShellRuns } from '../apps/desktop/src/shell-runs.ts';

class FakeHost extends EventEmitter {
  async control(): Promise<unknown> {
    return {};
  }
  async rpc(): Promise<unknown> {
    return {};
  }
}

const TODAY = '2026-12-16';
const OLD = [{ id: 'old', docType: 'biz_registration_cert', issuedOn: '2026-09-10', createdAt: '2026-09-10T01:00:00Z' }];
const LIST: DocRefresh[] = [{ code: 'H-03', purpose: '금융기관제출용', submitTo: '금융기관' }];

async function refreshRun(end: Record<string, unknown>) {
  const host = new FakeHost();
  const runs = new ShellRuns(host, { counterparties: () => [], auth: () => '공동인증서' } as never);
  const run = runs.createCertDraft('H-03', { purpose: '금융기관제출용', submitTo: '금융기관', rrnDisclosure: '비공개' });
  await runs.prepare(run.id);
  host.emit('run', { runId: run.id, type: 'end', ...end });
  if (!runs.get(run.id)!.replaced) return runs.get(run.id)!;
  assert.equal(refreshEndOf(runs.get(run.id)!), null, '앱이 한 번 더 받는 동안은 끝이 아니다');
  await new Promise<void>((r) => setImmediate(() => setImmediate(r)));
  const next = runs.list().find((r) => r.resumedFrom === run.id)!;
  host.emit('run', { runId: next.id, type: 'end', ...end });
  return runs.get(next.id)!;
}

describe('3개월마다 새로 발급(ADR-077)', () => {
  it('신청은 나갔는데 PDF를 못 받은 실행은 발급이 아니고, 석 달 동안 또 신청하지 않으며 까닭을 남긴다(ADR-062, ADR-104)', async () => {
    for (const [end, failure] of [
      [{ status: 'completed_with_issues', code: 'save_pdf.failed', approvalNo: '1' }, '증명서를 받지 못했어요.'],
      [{ status: 'completed_with_issues', code: 'cert.result_page_moved', approvalNo: '1' }, '증명서를 받지 못했어요.'],
      [{ status: 'in_doubt', code: 'verify.unknown' }, '증명서를 받지 못했어요.'],
      [{ status: 'completed_with_issues', code: 'cert.not_issued', approvalNo: '1' }, '홈택스에서 발급할 수 없대요.'],
    ] as const) {
      const r = await refreshRun(end);
      assert.equal(r.result, null, end.code);
      const row = certRows(settleRefresh(LIST, 'H-03', refreshEndOf(r)!, TODAY), OLD, '2026-12-17', true)[0]!;
      assert.equal(nextToRun([row]), null, end.code);
      assert.deepEqual([row.dueOn, row.failure], ['2027-03-16', failure], end.code);
    }
  });

  it('PDF를 받은 실행은 문서함 문서로 다음 날짜를 정하고, 발급 전에 멈춘 실행은 다음 날 다시 해 본다', async () => {
    const saved = await refreshRun({ status: 'success', approvalNo: '123-2026-1-500-000002', documentId: 'doc-1' });
    assert.equal(saved.result?.noFile, false);
    const docs = [...OLD, { id: 'doc-1', docType: 'biz_registration_cert', issuedOn: TODAY, createdAt: '2026-12-16T01:00:00Z' }];
    assert.equal(certRows(settleRefresh(LIST, 'H-03', refreshEndOf(saved)!, TODAY), docs, TODAY, true)[0]!.dueOn, '2027-03-16');
    const stopped = await refreshRun({ status: 'failed', code: 'login.failed' });
    const list = settleRefresh(LIST, 'H-03', refreshEndOf(stopped)!, TODAY);
    assert.equal(nextToRun(certRows(list, OLD, TODAY, true)), null);
    assert.equal(nextToRun(certRows(list, OLD, '2026-12-17', true))?.code, 'H-03');
  });
});
