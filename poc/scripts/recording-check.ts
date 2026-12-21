import fs from 'node:fs';
import { parseRecording, privacyFindings } from '@sax/engine/record';

const HELP = `node --conditions=development scripts/recording-check.ts <녹화.jsonl>...

맥 개발판(SAX_RECORD=1)이 남긴 실홈택스 녹화(<앱 데이터>/recordings/<실행 id>.jsonl)를 비공개 저장소
LAF-labs/taxoff-recordings의 hometax/<패키지 id>/에 넣기 전에 본다(ADR-097). 개인·사업자 값이 남아 있거나
읽을 수 없는 녹화가 하나라도 있으면 1로 끝난다. 녹화마다 패키지·판·끝·누른 단추·연 창을 한 줄로 보인다.`;

const args = process.argv.slice(2);
if (!args.length || args.includes('--help')) {
  console.log(HELP);
  process.exit(args.length ? 0 : 1);
}
let bad = 0;
for (const f of args) {
  try {
    const text = fs.readFileSync(f, 'utf8');
    const r = parseRecording(text);
    const end = r.events.find((e) => e.k === 'end');
    const pressed = r.events.flatMap((e) => (e.k === 'act' && e.a === 'click' && /^(button|a)$|^input$/.test(e.tag) && !/^(radio|checkbox|text)$/.test(e.type) ? [e.label || e.id] : []));
    const pages = r.events.filter((e) => e.k === 'page').length;
    const found = privacyFindings(text);
    if (found.length) bad++;
    console.log(JSON.stringify({ file: f, flow: r.head.flow, version: r.head.version, app: r.head.app, end: end ? `${end.status}${end.code ? ` ${end.code}` : ''}` : '끝 없음', pages, pressed, privacy: found }));
    if (!end) bad++;
  } catch (e) {
    bad++;
    console.log(JSON.stringify({ file: f, error: (e as Error).message }));
  }
}
process.exit(bad ? 1 : 0);
