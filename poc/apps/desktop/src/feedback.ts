import fs from 'node:fs/promises';
import path from 'node:path';
import type { DeviceAuth, FeedbackRequest } from './remote-ports.ts';

export const FEEDBACK_NOTE_MAX = 2000;
const LOG_FILES = ['main', 'engine', 'vault'] as const;
const LOG_TAIL_BYTES = 64 * 1024;
const LOGS_MAX_CHARS = 200_000;

const SCRUB: Array<[RegExp, string]> = [
  [/\b(?:sx[a-z]\d\.)[A-Za-z0-9_.-]+/g, '[TOKEN]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)?/g, '[TOKEN]'],
  [/[A-Za-z0-9+/_=-]{32,}/g, '[TOKEN]'],
  [/[^\s@"'<>]+@[^\s@"'<>]+/g, '[EMAIL]'],
  [/\b\d{6}-?[1-8]\d{6}\b/g, '[RRN]'],
  [/\b\d{3}-?\d{2}-?\d{5}\b/g, '[BIZNO]'],
  [/\d{8,}/g, '[NUM]'],
];

export function scrubLog(text: string): string {
  return SCRUB.reduce((t, [re, to]) => t.replace(re, to), text);
}

async function tail(file: string): Promise<string> {
  const fh = await fs.open(file, 'r').catch(() => null);
  if (!fh) return '';
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    await fh.close();
  }
}

export async function recentLogs(dir: string): Promise<string> {
  const parts: string[] = [];
  for (const name of LOG_FILES) {
    const t = await tail(path.join(dir, `${name}.log`));
    if (t) parts.push(`## ${name}.log\n${scrubLog(t)}`);
  }
  return parts.join('\n').slice(-LOGS_MAX_CHARS);
}

export type FeedbackResult = 'sent' | 'signed_out' | 'limited' | 'retry' | 'failed';

export interface FeedbackDeps {
  client: { sendFeedback(auth: DeviceAuth, m: FeedbackRequest): Promise<void> } | null;
  device: () => Promise<{ auth: DeviceAuth; clearToken(): void } | null>;
  log: (name: string, data: Record<string, string | number | boolean>) => void;
}

const codeOf = (e: unknown) => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : 'other';
};

export async function sendFeedback(d: FeedbackDeps, req: FeedbackRequest): Promise<FeedbackResult> {
  const dev = d.client ? await d.device().catch(() => null) : null;
  if (!d.client || !dev) return 'signed_out';
  try {
    try {
      await d.client.sendFeedback(dev.auth, req);
    } catch (e) {
      if (codeOf(e) !== 'account.unauthorized') throw e;
      dev.clearToken();
      await d.client.sendFeedback(dev.auth, req);
    }
  } catch (e) {
    const code = codeOf(e);
    d.log('main.feedback_failed', { code: code.slice(0, 60) });
    if (code === 'policy.rate_limited') return 'limited';
    return code === 'account.mail_unavailable' || code.startsWith('net.') ? 'retry' : 'failed';
  }
  d.log('main.feedback_sent', { shot: !!req.shot, logs: !!req.logs });
  return 'sent';
}
