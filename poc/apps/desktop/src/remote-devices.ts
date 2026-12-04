import type { AccountClient, DeviceAuth, ServerDevice } from './remote-ports.ts';

export interface DeviceView {
  deviceId: string;
  role: 'desktop' | 'mobile';
  platform: ServerDevice['platform'];
  name: string;
  state: 'pending' | 'active' | 'suspended';
  registeredAt: number;
  deleteAfter: number | null;
  lastSeenAt: number | null;
  self: boolean;
}

export interface DeviceManagerSession {
  readonly deviceId: string;
  readonly auth: DeviceAuth;
  clearToken(): void;
  setCounts(rows: readonly ServerDevice[]): Promise<void>;
}

interface DeviceManagerOptions {
  client: Pick<AccountClient, 'devices' | 'stopDevice' | 'leaveDevice'>;
  session: () => DeviceManagerSession | null;
  dropPhone: (deviceId: string) => Promise<void>;
  log?: (name: string, data: Record<string, string | number>) => void;
}

const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code });
};
const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' && /^[a-z_]+\.[a-z_]+$/.test(c) ? c : 'account.failed';
};

export class DeviceManager {
  #o: DeviceManagerOptions;
  #log: NonNullable<DeviceManagerOptions['log']>;
  #chain: Promise<unknown> = Promise.resolve();

  constructor(o: DeviceManagerOptions) {
    this.#o = o;
    this.#log = o.log ?? (() => {});
  }

  async list(): Promise<DeviceView[]> {
    return this.#serial(async () => this.#view(await this.#sync()));
  }

  /** 다른 기기를 멈춘다. 서버가 기기 목록을 정한다(ADR-080 결정 4). 폰이면 이 PC의 연결도 지운다. */
  async unlink(deviceId: string): Promise<DeviceView[]> {
    return this.#serial(async () => {
      const s = this.#need();
      if (deviceId === s.deviceId) fail('account.use_leave');
      const role = (await this.#sync()).find((d) => d.deviceId === deviceId)?.role;
      if (!role) return fail('account.device_not_found');
      await this.#call(s, (a) => this.#o.client.stopDevice(a, deviceId));
      if (role === 'mobile') await this.#o.dropPhone(deviceId).catch((e) => this.#log('main.device_unlink', { step: 'drop_phone', result: codeOf(e) }));
      this.#log('main.device_unlink', { result: 'ok', role });
      return this.#view(await this.#sync());
    });
  }

  async leave(): Promise<void> {
    return this.#serial(async () => {
      const s = this.#need();
      await this.#call(s, (a) => this.#o.client.leaveDevice(a));
      this.#log('main.device_leave', { result: 'ok' });
    });
  }

  /** 서버 목록에 맞춘다: 활성 PC와 폰 수를 적고, 서버에서 빠진 폰은 이 PC의 연결도 지운다. */
  async reconcile(): Promise<void> {
    await this.#serial(() => this.#sync());
  }

  async #sync(): Promise<ServerDevice[]> {
    const s = this.#need();
    const rows = await this.#call(s, (a) => this.#o.client.devices(a));
    await s.setCounts(rows);
    for (const d of rows) if (d.role === 'mobile' && d.state === 'revoked') await this.#o.dropPhone(d.deviceId).catch(() => {});
    return rows;
  }

  #view(rows: readonly ServerDevice[]): DeviceView[] {
    const s = this.#need();
    return rows
      .filter((d) => d.state !== 'revoked')
      .map((d): DeviceView => {
        return {
          deviceId: d.deviceId,
          role: d.role,
          platform: d.platform,
          name: d.name,
          state: d.state as DeviceView['state'],
          registeredAt: d.registeredAt,
          deleteAfter: d.deleteAfter,
          lastSeenAt: d.deviceId === s.deviceId ? Date.now() : d.lastSeenAt,
          self: d.deviceId === s.deviceId,
        };
      })
      .sort((a, b) => (a.role === b.role ? a.registeredAt - b.registeredAt : a.role === 'desktop' ? -1 : 1));
  }

  #need(): DeviceManagerSession {
    return this.#o.session() ?? fail('account.signed_out');
  }

  async #call<T>(s: DeviceManagerSession, f: (auth: DeviceAuth) => Promise<T>): Promise<T> {
    try {
      return await f(s.auth);
    } catch (e) {
      if ((e as { code?: unknown }).code !== 'account.unauthorized') throw e;
      s.clearToken();
      return f(s.auth);
    }
  }

  #serial<T>(f: () => Promise<T>): Promise<T> {
    const p = this.#chain.then(f, f);
    this.#chain = p.catch(() => {});
    return p;
  }
}
