import { wipeKeychainService } from './keychain/backend.ts';

/**
 * 지우기로 한 데이터 폴더의 키체인 항목을 지우는 짧은 프로세스(ADR-080 결정 6).
 * 맥 키체인 항목은 만든 프로그램(금고 프로세스)만 묻지 않고 읽고 지울 수 있다. 그래서 main이 아니라 금고와 같은 도우미 프로세스에서 지운다.
 * 받는 것: --service=<이름> 여러 개. 돌려주는 것: 서비스마다 지운 개수나 실패 이유 한 번.
 */
interface ParentPort {
  postMessage(m: unknown): void;
}
const parentPort = (process as unknown as { parentPort: ParentPort }).parentPort;
const services = process.argv.filter((a) => a.startsWith('--service=')).map((a) => a.slice('--service='.length));
const results: Array<{ service: string; items: number } | { service: string; error: string }> = [];
for (const service of services) {
  try {
    results.push({ service, items: await wipeKeychainService(service) });
  } catch (e) {
    results.push({ service, error: (e as Error).message.slice(0, 60) });
  }
}
parentPort.postMessage({ t: 'wiped', results });
