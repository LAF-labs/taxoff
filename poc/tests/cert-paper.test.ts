import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { certByYear, readCertPaper, type AskedPaper } from '../packages/engine/src/run/cert-paper.ts';

const BIZ = '1234567891';
const CORP_BIZ = '1238112341';
const CORP_NO = '110111-1234567';
const SHOWN = '990101-1234567';
const HIDDEN = '990101-*******';

const ask = (docType: string, inputs: Record<string, string>, o: Partial<AskedPaper> = {}): AskedPaper => ({ docType, inputs: { certDoc: '-', certLanguage: '한글증명', purpose: '대출용', submitTo: '금융기관', rrnDisclosure: '비공개', ...inputs }, bizNo: BIZ, corpNo: null, ...o });
const financial = (year: string, no = HIDDEN) => `표준재무제표증명(개인) 상호 가나다컴퍼니 사업자등록번호 123-45-67891 성명(대표자) 김가나 주민(법인)등록번호 ${no} 사업연도 ${year}년 01월 01일 ~ ${year}년 12월 31일 국세청장`;
const vat = (rows: string[], no = HIDDEN) => `부가가치세 과세표준증명 상호 가나다컴퍼니 사업자등록번호 123-45-67891 주민(법인)등록번호 ${no} 과세기간 과세표준 ${rows.join(' 1,000,000 ')} 국세청장`;
const register = (no: string, biz = '123-45-67891') => `사업자등록증명 상호 가나다컴퍼니 사업자등록번호 ${biz} 성명(대표자) 김가나 주민(법인)등록번호 ${no} 개업일 2020년 03월 02일 국세청장`;
const read = (text: string | null, a: AskedPaper) => {
  const r = readCertPaper(text, a);
  return [r.verdict, r.about];
};

describe('받은 증명서 원본이 부탁한 것인가(cert-paper)', () => {
  it('표준재무제표증명: 종이의 사업연도가 부탁한 해일 때만 같다', () => {
    const a = ask('financial_statements_cert', { fiscalYear: '2024' });
    assert.deepEqual(read(financial('2024'), a), ['same', '2024년']);
    assert.deepEqual(read(financial('2023'), a), ['different', '2023년']);
    assert.deepEqual(read(financial('2024').replace('2024년 01월 01일 ~ 2024년 12월 31일', '2024.01.01.～2024.12.31.'), a), ['same', '2024년']);
    assert.deepEqual(read(financial('2024').replace(/2024년 01월 01일 ~ 2024년 12월 31일/, '2024'), a), ['same', '2024년']);
    assert.deepEqual(read(financial('2023').replace('사업연도', '사업연도 성명 김가나'), a), ['different', '2023년'], '칸 이름과 값이 떨어져 나옴');
    assert.deepEqual(read(`${financial('2024').replace('사업연도', '사업연도 당기')} 전기 2023.01.01 ~ 2023.12.31`, a), ['unknown', '']);
    assert.deepEqual(read(financial('2024').replace('2024년 12월 31일', '2025년 06월 30일'), a), ['unknown', ''], '해를 넘는 사업연도는 어느 해인지 종이만으로 모른다');
    assert.deepEqual(read(financial('2024').replace(/사업연도.*31일/, ''), a), ['unknown', '']);
  });

  it('부가가치세 과세표준증명: 줄들의 처음과 끝이 부탁한 기간일 때만 같다', () => {
    const a = ask('vat_tax_base_cert', { periodStartYear: '2024', periodStartHalf: '1기', periodEndYear: '2024', periodEndHalf: '2기' });
    const first = '2024년 01월 01일 부터 2024년 06월 30일 까지';
    const second = '2024년 07월 01일 부터 2024년 12월 31일 까지';
    assert.deepEqual(read(vat([first, second]), a), ['same', '2024년 1기~2024년 2기']);
    assert.deepEqual(read(vat([second, first]), a), ['same', '2024년 1기~2024년 2기']);
    assert.deepEqual(read(vat([first]), a), ['different', '2024년 1기']);
    assert.deepEqual(read(vat(['2023년 07월 01일 부터 2023년 12월 31일 까지', first, second]), a), ['different', '2023년 2기~2024년 2기']);
    assert.deepEqual(read(vat(['2024년 제1기', '2024년 제2기']), a), ['same', '2024년 1기~2024년 2기']);
    assert.deepEqual(read(vat([]), a), ['unknown', '']);
  });

  it('주민등록번호가 보이는지가 부탁한 것과 다르면 다른 서류다', () => {
    const hidden = ask('biz_registration_cert', {});
    const open = ask('biz_registration_cert', { rrnDisclosure: '공개' });
    assert.deepEqual(read(register(HIDDEN), hidden), ['same', '']);
    assert.deepEqual(read(register('990101-1●●●●●●'), hidden), ['same', '']);
    assert.deepEqual(read(register(SHOWN), hidden), ['different', '(주민번호 공개)']);
    assert.deepEqual(read(register(SHOWN), open), ['same', '(주민번호 공개)']);
    assert.deepEqual(read(register(HIDDEN), open), ['different', '']);
    assert.deepEqual(read(register(''), hidden), ['unknown', ''], '번호 칸을 읽지 못했으면 가려졌다고 하지 않는다');
    assert.deepEqual(read(financial('2024', SHOWN), ask('financial_statements_cert', { fiscalYear: '2024' })), ['different', '2024년 (주민번호 공개)']);
  });

  it('법인: 법인등록번호는 보여도 사람의 번호가 아니다', () => {
    const a = ask('biz_registration_cert', {}, { bizNo: CORP_BIZ, corpNo: CORP_NO });
    const text = (no: string) => register(no, '123-81-12341');
    assert.deepEqual(read(text(CORP_NO), a), ['same', '']);
    assert.deepEqual(read(text(`${CORP_NO} 대표자 ${HIDDEN}`), a), ['same', '']);
    assert.deepEqual(read(text(`${CORP_NO} 대표자 ${SHOWN}`), a), ['different', '(주민번호 공개)']);
    assert.deepEqual(read(text(SHOWN), { ...a, corpNo: null }), ['unknown', ''], '법인등록번호를 모르면 누구의 번호인지 모른다');
  });

  it('다른 사업장의 서류나 영문 증명은 다른 서류고, 글자를 못 읽으면 모르는 것이다', () => {
    const a = ask('biz_registration_cert', {});
    assert.equal(read(register(HIDDEN, '987-65-43215'), a)[0], 'different');
    assert.equal(read(`Certificate of Business Registration 123-45-67891 ${HIDDEN}`, a)[0], 'different');
    assert.deepEqual(read(null, a), ['unknown', '']);
    assert.deepEqual(read('', a), ['unknown', '']);
    assert.deepEqual(read(register(HIDDEN), ask('biz_registration_cert', { newField: '1' })), ['unknown', ''], '종이에서 견줄 줄 모르는 칸');
  });

  it('양식에서 연도나 기간을 고르는데 앱이 묻지 않은 서류는 어느 해의 것인지 모른다', () => {
    assert.deepEqual(['biz_registration_cert', 'national_tax_cert', 'financial_statements_cert', 'vat_tax_base_cert', 'tax_paid_history_cert'].map(certByYear), [false, false, true, true, true]);
    assert.equal(read(`납부내역증명 사업자등록번호 123-45-67891 주민(법인)등록번호 ${HIDDEN} 국세청장`, ask('tax_paid_history_cert', {}))[0], 'unknown');
  });
});
