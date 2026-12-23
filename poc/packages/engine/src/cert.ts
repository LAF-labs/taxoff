import { createHash } from 'node:crypto';
import type { InputDecl } from './core/types.ts';
import { jcs } from './gate.ts';

/** 민원증명 승인 카드 id(GATE_CARDS). */
export const CERT_CARD = 'cert.confirm';
/** 서류 발급 실행(run.startCert)이 받는 승인 카드: 홈택스 민원증명과 정부24 서류. */
export const CERT_CARDS: ReadonlySet<string> = new Set([CERT_CARD, 'gov24.confirm']);

/** main → 엔진 run.startCert 인자. inputs 키는 그 패키지 playbook.inputs 선언 키다(예: purpose·submitTo·rrnDisclosure). */
export interface CertStartParams {
  runId: string;
  playbookId: string;
  inputs?: Record<string, unknown>;
  rehearsal?: boolean;
  /** 앞서 낸 신청만 찾아 받는다. 목록에 없으면 새로 신청하지 않고 cert.not_applied로 끝난다. */
  checkOnly?: boolean;
}

/** 빠진 필수 칸은 H-01과 같은 input.missing(데스크톱 문구 있음). 선언 밖 값·키는 데스크톱이 카드 선택지만 보내면 생기지 않는 오류다. */
export type CertInputCode = 'input.missing' | 'cert.input_invalid' | 'cert.input_unknown';

export type CertInputResult = { ok: true; inputs: Record<string, string> } | { ok: false; code: CertInputCode; field: string };

const MAX_LEN = 100;
// eslint-disable-next-line no-control-regex -- 제어 문자를 거르는 것이 목적이다
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SCALAR = new Set<InputDecl['type']>(['enum', 'string', 'date']);

/**
 * 패키지 선언으로 입력을 검사하고 기본값을 채운다. 값은 문자열만(앞뒤 공백은 잘라 낸다).
 * - 선언에 없는 키 → cert.input_unknown
 * - 값이 없고 기본값도 없는데 required → input.missing(빈 문자열도 없음으로 본다)
 * - 문자열이 아님·위험 문자·너무 김·enum 밖·date 모양 아님·지원하지 않는 선언 종류 → cert.input_invalid
 */
export function certInputs(decl: Readonly<Record<string, InputDecl>>, raw: unknown): CertInputResult {
  if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) return { ok: false, code: 'cert.input_invalid', field: '' };
  const given = (raw ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!Object.hasOwn(decl, k)) return { ok: false, code: 'cert.input_unknown', field: k.slice(0, 40).replace(/[^A-Za-z0-9_]/g, '_') };
  const out: Record<string, string> = {};
  for (const [k, d] of Object.entries(decl)) {
    if (!SCALAR.has(d.type)) return { ok: false, code: 'cert.input_invalid', field: k };
    let v: unknown = given[k];
    if (typeof v === 'string') v = v.trim();
    if (v === undefined || v === null || v === '') v = d.default;
    if (v === undefined || v === null || v === '') {
      if (d.required) return { ok: false, code: 'input.missing', field: k };
      continue;
    }
    if (typeof v !== 'string' || v.length > MAX_LEN || UNSAFE.test(v)) return { ok: false, code: 'cert.input_invalid', field: k };
    const s = v.normalize('NFC');
    if (d.type === 'enum' && !(d.values ?? []).includes(s)) return { ok: false, code: 'cert.input_invalid', field: k };
    if (d.type === 'date' && !DATE.test(s)) return { ok: false, code: 'cert.input_invalid', field: k };
    out[k] = s;
  }
  return { ok: true, inputs: out };
}

/**
 * 민원증명 업무 키(원장 business_key): SHA-256(JCS{kind, playbookId, bizNo, day, inputs}). 같은 날 같은 사업자가 같은 서류를 같은 입력으로
 * 다시 떼려 하면 같은 값이다(승인 카드 $dup.businessKey). 값 자체는 원장에 해시로만 남는다.
 */
export function certBusinessKey(x: { playbookId: string; bizNo: string; day: string; inputs: Readonly<Record<string, string>> }): string {
  return createHash('sha256').update(jcs({ kind: 'cert', playbookId: x.playbookId, bizNo: x.bizNo.replace(/\D/g, ''), day: x.day, inputs: x.inputs })).digest('hex');
}

/** 사장님이 직접 낸 신청의 업무 키. 어떤 내용으로 냈는지 모르므로 이 PC가 낸 신청(certBusinessKey)과 섞이지 않는다. */
export function certByHandKey(x: { playbookId: string; bizNo: string }): string {
  return createHash('sha256').update(jcs({ kind: 'cert', playbookId: x.playbookId, bizNo: x.bizNo.replace(/\D/g, ''), byHand: true })).digest('hex');
}
export { INSTANT_CERTS, type InstantCertDocType } from '@sax/chat-core';
/** 정부24 서류(ADR-078). 신청 화면 주소의 민원 번호는 2026-11-30 공개 민원안내에서 읽었다. */
export const GOV24_CERTS = [
  { code: 'G-01', id: 'gov24.resident.copy', docType: 'resident_copy', cappBizCd: '13100000015', name: '주민등록표 등본', label: '주민등록표 등본' },
  { code: 'G-02', id: 'gov24.resident.abstract', docType: 'resident_abstract', cappBizCd: '13100000015', name: '주민등록표 초본', label: '주민등록표 초본' },
  { code: 'G-03', id: 'gov24.localtax.cert', docType: 'localtax_cert', cappBizCd: '13100000056', name: '지방세 납세증명서', label: '지방세 납세증명서' },
] as const;

export type Gov24CertDocType = (typeof GOV24_CERTS)[number]['docType'];

export const ADDRESS_ASK = 'gov24.address_card';
export const ADDRESS_ROWS = 'gov24.address.results';
export interface CertAddress { search: string; road: string; detail: string }
export interface AddressTurn { search: string; rows: string[]; road: string | null; detail: string }

const SIDO_FULL: Readonly<Record<string, string>> = {
  서울: '서울특별시', 부산: '부산광역시', 대구: '대구광역시', 인천: '인천광역시', 광주: '광주광역시', 대전: '대전광역시', 울산: '울산광역시', 세종: '세종특별자치시',
  경기: '경기도', 강원: '강원특별자치도', 강원도: '강원특별자치도', 충북: '충청북도', 충남: '충청남도', 전북: '전북특별자치도', 전라북도: '전북특별자치도',
  전남: '전라남도', 경북: '경상북도', 경남: '경상남도', 제주: '제주특별자치도', 제주도: '제주특별자치도',
};
const ROAD_NO = /^(.*?([가-힣A-Za-z0-9·.]+(?:로|길)))\s*(\d+(?:-\d+)?)(?=$|[\s,(])/u;

/** 정부24 주소 검색은 "도로명 건물번호"만 찾고(시도를 붙이면 0건), 결과는 "시도 … 건물번호(동,건물명)"이다(2026-12-21 실화면, ADR-078). */
export function gov24Address(address: string | null | undefined): CertAddress | null {
  const a = (address ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  const m = ROAD_NO.exec(a);
  if (!m) return null;
  const head = m[1]!.trim().split(' ');
  head[0] = SIDO_FULL[head[0]!] ?? head[0]!;
  const detail = a.slice(m[0].length).replace(/^[\s,]+/, '').replace(/\s*\([^()]*\)$/, '').trim();
  return { search: `${m[2]} ${m[3]}`, road: `${head.join(' ')} ${m[3]}`, detail };
}
