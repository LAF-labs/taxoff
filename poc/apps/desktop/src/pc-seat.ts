import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const run = (file: string, args: string[]): Promise<string | null> =>
  new Promise((resolve) => execFile(file, args, { timeout: 5_000, maxBuffer: 256 * 1024, windowsHide: true, encoding: 'utf8' }, (err, out) => resolve(err ? null : out)));

const WINDOWS_GUID = /MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/;
const MAC_UUID = /"IOPlatformUUID"\s*=\s*"([0-9A-Fa-f-]{36})"/;

async function machineId(platform: NodeJS.Platform): Promise<string | null> {
  if (platform === 'win32') {
    const reg = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    return (await run(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64']))?.match(WINDOWS_GUID)?.[1]?.toLowerCase() ?? null;
  }
  if (platform === 'darwin') return (await run('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice']))?.match(MAC_UUID)?.[1]?.toLowerCase() ?? null;
  return null;
}

/**
 * 이 PC·이 OS 사용자 자리. 앱을 지우고 다시 깔아도 같고, 계정마다 다른 기기 번호를 만든다(ADR-080 결정 5).
 * 기기 고유값을 읽지 못하면 null이고, 그때는 기기 번호를 새로 뽑는다.
 */
export async function pcSeat(platform: NodeJS.Platform = process.platform): Promise<string | null> {
  const id = await machineId(platform);
  return id ? `${id}\0${os.userInfo().username}` : null;
}

export function seatDeviceId(seat: string, accountId: string): string {
  const b = createHash('sha256').update('SAX-pc-seat-v1\0').update(accountId).update('\0').update(seat).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
