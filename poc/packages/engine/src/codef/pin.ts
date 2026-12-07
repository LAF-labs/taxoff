import type { CodefEnv } from '@sax/net';

/** 출시 판이 믿는 CODEF 환경과 공개키(게이트웨이 CODEF_ENV, CODEF_PUBLIC_KEY와 같은 값). null이면 계좌 자동조회를 켜지 않고 출시 확인이 멈춘다(ADR-081) */
export interface CodefPin {
  env: CodefEnv;
  publicKey: string;
}

export const CODEF_PIN: CodefPin | null = null;
