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
  return runs.get(run.id)!;
}

describe('3개월마다 새로 발급(ADR-077)', () => {
  it('발급했지만 PDF를 못 받은 실행은 PDF 없음으로 끝나고, 3개월 동안 다시 발급하지 않는다(ADR-062)', async () => {
    for (const code of ['save_pdf.failed', 'post_commit.error', 'pick.no_match']) {
      const r = await refreshRun({ status: 'completed_with_issues', code, approvalNo: '123-2026-1-500-000001' });
      assert.equal(r.result?.noFile, true, code);
      const list = settleRefresh(LIST, 'H-03', refreshEndOf(r)!, TODAY);
      assert.equal(nextToRun(certRows(list, OLD, TODAY)), null, code);
      assert.equal(nextToRun(certRows(list, OLD, '2026-12-17')), null, code);
      assert.equal(certRows(list, OLD, TODAY)[0]!.dueOn, '2027-03-16', code);
    }
  });

  it('발급됐는지 모르는 실행은 다음 날 다시 발급하지 않는다', async () => {
    const r = await refreshRun({ status: 'in_doubt', code: 'verify.unknown' });
    const list = settleRefresh(LIST, 'H-03', refreshEndOf(r)!, TODAY);
    const row = certRows(list, OLD, '2026-12-17')[0]!;
    assert.equal(nextToRun([row]), null);
    assert.ok(row.failure, '확인할 일은 남긴다');
  });

  it('PDF를 받은 실행은 문서함 문서로 다음 날짜를 정하고, 발급 전에 멈춘 실행은 다음 날 다시 해 본다', async () => {
    const saved = await refreshRun({ status: 'success', approvalNo: '123-2026-1-500-000002', documentId: 'doc-1' });
    assert.equal(saved.result?.noFile, false);
    const docs = [...OLD, { id: 'doc-1', docType: 'biz_registration_cert', issuedOn: TODAY, createdAt: '2026-12-16T01:00:00Z' }];
    assert.equal(certRows(settleRefresh(LIST, 'H-03', refreshEndOf(saved)!, TODAY), docs, TODAY)[0]!.dueOn, '2027-03-16');
    const stopped = await refreshRun({ status: 'failed', code: 'login.failed' });
    const list = settleRefresh(LIST, 'H-03', refreshEndOf(stopped)!, TODAY);
    assert.equal(nextToRun(certRows(list, OLD, TODAY)), null);
    assert.equal(nextToRun(certRows(list, OLD, '2026-12-17'))?.code, 'H-03');
  });
});
