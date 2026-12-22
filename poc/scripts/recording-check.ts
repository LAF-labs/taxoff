import fs from 'node:fs';
import { parseRecording, recordingPrivacyFindings, rescrubRecording, secretActFindings } from '@sax/engine/record';

const HELP = `node --conditions=development scripts/recording-check.ts [--scrub] <녹화.jsonl>...

맥 개발판(SAX_RECORD=1)이 남긴 실홈택스 녹화(<앱 데이터>/recordings/<실행 id>.jsonl)를 비공개 저장소
LAF-labs/taxoff-recordings의 hometax/<패키지 id>/에 넣기 전에 본다(ADR-099). 개인·사업자 값이 남아 있거나
읽을 수 없는 녹화가 하나라도 있으면 1로 끝난다. 녹화마다 패키지·판·끝·누른 단추·연 창을 한 줄로 보인다.
키패드·비밀번호 칸 동작이 남은 녹화도 1로 끝나고, 그 녹화는 누른 단추를 보이지 않는다. --scrub으로도 고치지 않으니 올리지 말고 지운다.
--scrub: 개인·사업자 값이 남은 녹화를 지금 녹화기의 지우기로 그 자리에서 다시 쓴 뒤 본다.`;

const args = process.argv.slice(2);
const scrub = args.includes('--scrub');
const files = args.filter((a) => a !== '--scrub');
if (!files.length || args.includes('--help')) {
  console.log(HELP);
  process.exit(args.includes('--help') ? 0 : 1);
}
let bad = 0;
for (const f of files) {
  try {
    let text = fs.readFileSync(f, 'utf8');
    const scrubbed = scrub && recordingPrivacyFindings(text).length > 0;
    if (scrubbed) {
      text = rescrubRecording(text);
      fs.writeFileSync(f, text);
    }
    const r = parseRecording(text);
    const end = r.events.find((e) => e.k === 'end');
    const pressed = r.events.flatMap((e) => (e.k === 'act' && e.a === 'click' && /^(button|a)$|^input$/.test(e.tag) && !/^(radio|checkbox|text)$/.test(e.type) ? [e.label || e.id] : []));
    const pages = r.events.filter((e) => e.k === 'page').length;
    const found = recordingPrivacyFindings(text);
    if (found.length) bad++;
    const secret = secretActFindings(text).length > 0;
    console.log(JSON.stringify({ file: f, flow: r.head.flow, version: r.head.version, app: r.head.app, end: end ? `${end.status}${end.code ? ` ${end.code}` : ''}` : '끝 없음', pages, pressed: secret ? '키패드 입력이 있어 보이지 않음' : pressed, privacy: found, ...(scrubbed ? { scrubbed: true } : {}) }));
    if (!end) bad++;
  } catch (e) {
    bad++;
    console.log(JSON.stringify({ file: f, error: (e as Error).message }));
  }
}
process.exit(bad ? 1 : 0);
