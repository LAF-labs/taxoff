import './os-guard.js';
import { readFileSync } from 'node:fs';
import { FileEventLog } from '@sax/platform';
import { app } from 'electron';
import { openQaDoor } from './qa-door.ts';
import { QA_SOCKET } from './qa-protocol.ts';

app.setName((JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { name: string }).name);
const { started } = await import('../dist/shell.js');

void started.then(async (shell) => {
  if (app.isPackaged) return;
  await openQaDoor(shell, { socket: QA_SOCKET, log: new FileEventLog(app.getPath('logs'), 'qa'), localGateway: !!process.env.SAX_DEV_GATEWAY });
  console.log(JSON.stringify({ qa: 'ready', socket: QA_SOCKET }));
});
