import { openAead, sealAead } from '@sax/svc-shared';
import { MEMBER } from './constants.ts';

const aad = (id: string) => `sax-member-phone-v1|${id}`;

/** 회원 정보를 모으는 때와 번호 열쇠(ADR-108). 처리방침을 게시한 날(from) 전에는 아무것도 모으지 않는다. */
export class MemberInfo {
  private readonly key: Buffer;
  private readonly from: number;

  constructor(o: { key: Buffer; from: number }) {
    this.key = o.key;
    this.from = o.from;
  }

  on(now: number): boolean {
    return now >= this.from;
  }

  /** 게시일부터 가입한 회원은 바로, 그 전에 가입한 회원은 게시 30일 뒤부터 모은다. */
  covers(createdAt: number, now: number): boolean {
    return this.on(now) && (createdAt >= this.from || now >= this.from + MEMBER.noticeMs);
  }

  seal(id: string, phone: string): Buffer {
    return sealAead(this.key, aad(id), Buffer.from(phone, 'utf8'));
  }

  open(id: string, sealed: Buffer): string | null {
    return openAead(this.key, aad(id), Buffer.from(sealed))?.toString('utf8') ?? null;
  }
}
