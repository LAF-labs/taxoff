import type { CodefEnv } from '@sax/net';

/** 출시 판이 믿는 CODEF 환경과 공개키(게이트웨이 CODEF_ENV, CODEF_PUBLIC_KEY와 같은 값). null이면 계좌 자동조회를 켜지 않고 출시 확인이 멈춘다(ADR-081) */
export interface CodefPin {
  env: CodefEnv;
  publicKey: string;
}

export const CODEF_PIN: CodefPin | null = {
  env: 'demo',
  publicKey: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAkXFGnoOv2j6C51QxMPw2lm8QOFiX6BOLG3pcFGNvS4mhyrCbanbX6bTxTHfiKgT7OVadsBRuIsyMrWqdsE9T4vjM68hVLbepqXuHSY2yVrrj2PK/lJu7NDBKMuUc8M214RArJY27a0jTbr9fNsyjx6ZmsatkjDuYtcOD1jUg5xwuODm0zwETy3WIoSGixywCKcoCmniZMcy2UXDrZx88Lrhww74rR/EnoqMV81QoB1V4MgnY7dk7+gUnPjmSuHRxySV3WZ1eZtDJOLkdEaXuXKD79KjGFoCVv53Rtu0wRkHskkFvHPySSMtTEhOt/aJZavM+wH3A+VlimpWmDr1oZwIDAQAB',
};
