export const recordRuns = (packaged: boolean, env: NodeJS.ProcessEnv): boolean => !packaged && env.SAX_RECORD === '1';

export function runVersion(packaged: boolean, env: NodeJS.ProcessEnv, real: () => string): string {
  const v = env.SAX_DEV_APP_VERSION;
  return !packaged && typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : real();
}

