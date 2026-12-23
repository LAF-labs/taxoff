/**
 * 사업자등록번호 가운데 두 자리(개인·법인 구분 코드)로 본 사업자 갈래. 01~79 개인 과세, 90~99 개인 면세,
 * 81·86·87·88 영리법인 본점, 85 영리법인 지점, 82 비영리법인, 84 외국법인. 그 밖(80, 83, 89)은 other다.
 */
export function bizNoKind(bizNo: string | null | undefined): 'individual' | 'exempt' | 'corporate' | 'other' | null {
  const d = (bizNo ?? '').replace(/\D/g, '');
  if (d.length !== 10) return null;
  const mid = Number(d.slice(3, 5));
  if (mid >= 1 && mid <= 79) return 'individual';
  if (mid >= 90) return 'exempt';
  return [81, 82, 84, 85, 86, 87, 88].includes(mid) ? 'corporate' : 'other';
}

export const isSoleProprietor = (bizNo: string | null | undefined, corpNo: string | null | undefined): boolean => !corpNo && ['individual', 'exempt'].includes(bizNoKind(bizNo) ?? '');
