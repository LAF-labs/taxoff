export const recordRuns = (packaged: boolean, env: NodeJS.ProcessEnv): boolean => !packaged && env.SAX_RECORD === '1';

export function devGateway(packaged: boolean, env: NodeJS.ProcessEnv): string | null {
  const v = env.SAX_DEV_GATEWAY;
  if (packaged || !v) return null;
  if (!/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/[0-9a-f]{32}$/.test(v)) throw new Error('bad_dev_gateway');
  return v;
}

export function runVersion(packaged: boolean, env: NodeJS.ProcessEnv, real: () => string): string {
  const v = env.SAX_DEV_APP_VERSION;
  return !packaged && typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : real();
}

