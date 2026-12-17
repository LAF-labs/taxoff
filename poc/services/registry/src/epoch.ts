import { epochPath } from '@sax/engine/core';

/** 키 세대 n의 저장 키(버킷·로그 경로, 앞 / 없음). 세대 1은 지금 키 그대로, 2부터는 `registry/e{n}/` 아래(ADR-037 결정 6). */
export const epochKey = (keyEpoch: number, rel: string): string => epochPath(keyEpoch, `/${rel}`).slice(1);

/** 키 세대 n의 게시 PUT 경로. 세대 1은 `/admin/v1{p}`, 2부터는 `/admin/v1/e{n}{p}`. */
export const adminPath = (keyEpoch: number, p: string): string => (keyEpoch === 1 ? `/admin/v1${p}` : `/admin/v1/e${keyEpoch}${p}`);

export { epochPath };
