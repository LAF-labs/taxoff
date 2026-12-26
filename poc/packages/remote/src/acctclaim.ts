/** 제어 문자·줄 구분자·양방향 재정렬 문자(화면을 속이는 데 쓰인다)가 있으면 참. */
export function hasControl(t: string): boolean {
  for (const ch of t) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return true;
  }
  return false;
}
