import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fc from 'fast-check';
import { parseBizCert } from '@sax/engine';

const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '');
const address = fc.record({
  city: fc.constantFrom('서울특별시 마포구', '경기도 성남시 분당구', '부산광역시 해운대구'),
  road: fc.constantFrom('월드컵로', '판교로', '센텀중앙로'),
  no: fc.integer({ min: 1, max: 999 }),
  dong: fc.constantFrom('상암동', '삼평동', '우동'),
  bld: fc.constantFrom('가나빌딩 3층', '다라타워 102호', '마바센터'),
}).map((a) => `${a.city} ${a.road} ${a.no} (${a.dong}, ${a.bld})`);
const kind = (pool: string[]) => fc.uniqueArray(fc.constantFrom(...pool), { minLength: 1, maxLength: 2 });

describe('속성: 사업자등록증명 읽기', () => {
  it('칸 폭에서 괄호 안 띄어쓰기 자리가 꺾여 두 줄이 된 주소를 한 주소로 잇고, 칸 이름이 홀로 선 업태와 종목은 처음 적힌 것을 고른다(#157)', () => {
    fc.assert(
      fc.property(
        address,
        fc.nat(),
        kind(['도매 및 소매업', '서비스업', '제조업', '정보통신업']),
        kind(['전자상거래 소매업', '소프트웨어 개발', '커피 원두', '사무용 문구']),
        (addr, cut, types, items) => {
          const spaces = [...addr.matchAll(/ /g)].map((m) => m.index!).filter((i) => i > addr.indexOf('('));
          const at = spaces[cut % spaces.length]!;
          const kinds = [...(types.length === 2 ? [types[0]!, '업 태', types[1]!] : ['업 태', types[0]!]), ...items.slice(0, -1), `종 목 ${items.at(-1)}`];
          const text = ['사 업 자 등 록 증 명', '상 호 : 가나상사', '개 업 연월일 : 2020 년 01 월 15 일', ...kinds, `사업장 소재지 : ${addr.slice(0, at)}`, addr.slice(at), '발 급 사유 : 신규'].join('\n');
          const f = parseBizCert(text).fields;
          assert.equal(squash(f.address), squash(addr), text);
          assert.equal(f.bizType, types[0], text);
          assert.equal(f.bizItem, items[0], text);
        },
      ),
    );
  });
});
