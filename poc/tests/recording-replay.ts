import fs from 'node:fs';
import path from 'node:path';
import { LOGIN_END_STEP, type PackageFiles, type Step } from '@sax/engine/core';
import { parseRecording, recordingPrivacyFindings, RECORD_PLACEHOLDER, type Recording } from '@sax/engine/record';
import { readPackage } from './cert-fixture-package.ts';
import { startReplay } from './hometax-replay.ts';
import { startCertRunner, type CertRunner } from './replay-run.ts';
import type { RecordingCheck } from '../services/registry/src/publish/pipeline.ts';

const REAL_HOST = /(^|\.)hometax\.go\.kr$/;

export const recordingFiles = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? recordingFiles(path.join(d, e.name)) : e.name.endsWith('.jsonl') ? [path.join(d, e.name)] : [])).sort();

function realOf(rec: Recording): boolean {
  const hosts = rec.events.flatMap((e) => (e.k === 'snap' && /^https?:/.test(e.url) ? [new URL(e.url).hostname] : []));
  return hosts.length > 0 && hosts.every((h) => REAL_HOST.test(h));
}

function committedOf(rec: Recording, f: PackageFiles): boolean {
  const submit = f.playbook.steps.findLast((s): s is Extract<Step, { type: 'submit' }> => s.type === 'submit');
  if (!submit) return false;
  const targets = submit.signFlow?.openTargets?.length ? submit.signFlow.openTargets : [submit.target];
  const ids = new Set(targets.flatMap((t) => f.selectors.entries[t]?.candidates.flatMap((c) => (c.kind === 'css' && /^#[\w-]+$/.test(c.value) ? [c.value.slice(1)] : [])) ?? []));
  return rec.events.some((e) => e.k === 'act' && e.a === 'click' && ids.has(e.id));
}

/**
 * 지금 패키지가 가야 할 끝. 고친 문제를 담은 녹화는 녹화 때의 끝이 틀린 끝이므로 옆에 <녹화 이름>.expect.json({"status","code"})을 둔다.
 */
function expectedEnd(file: string, rec: Recording): { status: string; code: string | null } | null {
  const side = file.replace(/\.jsonl$/, '.expect.json');
  if (fs.existsSync(side)) {
    const e = JSON.parse(fs.readFileSync(side, 'utf8')) as { status: string; code: string | null };
    return { status: e.status, code: e.code };
  }
  const end = rec.events.find((e) => e.k === 'end');
  return end ? { status: end.status, code: end.code } : null;
}

/**
 * recordings 폴더의 녹화(hometax/<패키지 id>/*.jsonl)를 packagesDir의 패키지로 재생한다. only가 있으면 그 패키지 녹화만.
 * 재생은 로그인 뒤(s10)부터다. 개인 값이 남았거나, 녹화에 없는 동작·창·요청이 있거나, 녹화의 단추를 다 누르지 않았거나, 끝이 다르면 ok가 아니다.
 */
export async function checkRecordings(o: { recordings: string; packagesDir: string; only?: readonly string[] }): Promise<RecordingCheck[]> {
  if (!fs.existsSync(o.recordings)) throw new Error(`recordings.missing ${o.recordings}`);
  const out: RecordingCheck[] = [];
  let runner: CertRunner | null = null;
  try {
    for (const file of recordingFiles(o.recordings)) {
      const rel = path.relative(o.recordings, file).split(path.sep).join('/');
      const text = fs.readFileSync(file, 'utf8');
      let rec: Recording;
      try {
        rec = parseRecording(text);
      } catch (e) {
        out.push({ file: rel, flow: '', own: '', real: false, end: '', committed: false, ok: false, problems: [`읽지 못함 ${(e as Error).message}`] });
        continue;
      }
      const flow = rec.head.flow;
      if (o.only && !o.only.includes(flow)) continue;
      const problems = recordingPrivacyFindings(text).map((p) => `개인 값 ${p}`);
      const pkg = fs.existsSync(path.join(o.packagesDir, flow, 'manifest.json')) ? readPackage(o.packagesDir, flow) : null;
      const start = rec.events.find((e) => e.k === 'step' && e.name === 'step.started' && e.stepId === LOGIN_END_STEP);
      const end = expectedEnd(file, rec);
      if (!pkg) problems.push(`패키지 없음 ${flow}`);
      if (!start || !('t' in start)) problems.push(`로그인 뒤 첫 스텝(${LOGIN_END_STEP})이 녹화에 없다`);
      if (!end) problems.push('끝나지 않은 녹화');
      if (pkg && start && 't' in start && end) {
        runner ??= await startCertRunner();
        runner.profile({ bizNo: RECORD_PLACEHOLDER.bizNo, name: RECORD_PLACEHOLDER.name, repName: RECORD_PLACEHOLDER.repName });
        const replay = await startReplay(rec, { from: start.t });
        try {
          const got = await runner.run({ origin: replay.origin, productId: flow, inputs: rec.head.inputs as Record<string, unknown>, replay: true, packagesDir: o.packagesDir }).catch((e: Error) => e);
          problems.push(...replay.violations, ...replay.unreached().map((u) => `안 누름 ${u}`), ...replay.unopened().map((u) => `안 연 창 ${u}`));
          if (got instanceof Error) problems.push(got.message);
          else if (got.status !== end.status || (got.code ?? null) !== end.code) problems.push(`끝이 다름: ${got.status} ${got.code ?? ''}${got.stoppedAt ? ` ${got.stoppedAt.stepId}` : ''} (녹화 ${end.status} ${end.code ?? ''})`);
        } finally {
          await replay.close();
        }
      }
      out.push({ file: rel, flow, own: rec.head.parts.own, real: realOf(rec), end: end?.status ?? '', committed: pkg ? committedOf(rec, pkg) : false, ok: problems.length === 0, problems });
    }
  } finally {
    await runner?.close();
  }
  return out;
}
