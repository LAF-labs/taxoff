import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { chromium, type Browser } from 'playwright-core';
import { createWorker, type Worker } from 'tesseract.js';
import { syntheticBizNo } from '@sax/db';
import { parseBizCert } from '@sax/engine';

const require = createRequire(import.meta.url);
const kor = require('@tesseract.js-data/kor') as { langPath: string; gzip: boolean };

describe('사업자등록증 OCR', () => {
  let browser: Browser;
  let worker: Worker;
  let cache: string;

  before(async () => {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    cache = await fs.mkdtemp(path.join(os.tmpdir(), 'sax-ocr-'));
    worker = await createWorker('kor', 1, { langPath: kor.langPath, gzip: kor.gzip, cachePath: cache });
  });

  after(async () => {
    await worker?.terminate();
    await browser?.close();
    await fs.rm(cache, { recursive: true, force: true });
  });

  it('파서: OCR 공백·혼동 문자가 섞인 텍스트', () => {
    const b = syntheticBizNo(3);
    const noisy = `사 업 자 등 록 증\n( 법 인 사 업 자 )\n등 록 번 호 : ${b.slice(0, 3)} - ${b.slice(3, 5)} - ${b.slice(5).replace('0', 'O')}\n법 인 명 ( 단 체 명 ) : 주식회사 가나다\n대 표 자 : 홍 길 동\n개 업 연 월 일 : 2019 년 3 월 7 일\n법 인 등 록 번 호 : 110111-1234567\n사 업 장 소 재 지 : 서울특별시 강남구 테헤란로 1\n사 업 의 종 류 : 업 태 서비스 종 목 소프트웨어 개발\n`;
    const r = parseBizCert(noisy);
    assert.equal(r.fields.bizNo, b);
    assert.equal(r.bizNoChecksumOk, true);
    assert.equal(r.fields.name, '주식회사 가나다');
    assert.equal(r.fields.repName, '홍길동');
    assert.equal(r.fields.openDate, '20190307');
    assert.equal(r.fields.corpNo, '1101111234567');
    assert.equal(r.fields.kind, 'corporate');
    assert.equal(r.fields.bizType, '서비스');
    assert.equal(r.fields.bizItem, '소프트웨어 개발');
    assert.deepEqual(r.missing, []);
    assert.equal(parseBizCert('등록번호 : 190-08-71096').bizNoSuggestions.includes('1000871096'), true);
  });
});
