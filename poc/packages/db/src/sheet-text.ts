/**
 * 수식처럼 보이는 글자 칸 이스케이프(docparse formula_like_text, 팀장 전달 2026-11-05). 가게 이름·메모·거래처 상호처럼 밖에서 들어온 글자가
 * '=', '+', '-', '@', 탭, 줄바꿈(전각 ＝＋－＠ 포함)으로 시작하면 앞에 작은따옴표를 붙여 글자로만 보이게 한다(OWASP CSV injection 권고).
 * write-excel-file은 문자열을 수식으로 쓰지 않지만, 세무사가 엑셀에서 칸을 고치거나 CSV로 다시 저장하면 수식이 될 수 있어서다.
 */
export const escapeFormulaText = (s: string): string => (/^[=+\-@\t\r\n＝＋－＠]/u.test(s) ? `'${s}` : s);
