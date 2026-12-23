import path from 'node:path';
import { defaultAppRoot, DEV_APP_DIR_NAME } from '@sax/platform';

export const QA_SOCKET = path.join(defaultAppRoot(process.platform, `${DEV_APP_DIR_NAME}-qa`), 'door.sock');

export type QaRequest = { cmd: 'status' } | { cmd: 'issue'; target: string; dryRun?: boolean; checkOnly?: boolean } | { cmd: 'chat'; text: string } | { cmd: 'stop'; run: string };

export interface QaCert {
  run: string;
  code: string;
  name: string;
  status: string;
  step?: string;
  needsPerson?: string;
  note?: string;
  endCode?: string;
  certEnd?: 'refused' | 'missing';
  checkOnly?: true;
  pdf?: boolean;
  inDoubt?: boolean;
}

export type QaEvent = { event: 'run'; cert: QaCert } | { event: 'end'; ok: true; result: unknown } | { event: 'end'; ok: false; error: string };
