#!/usr/bin/env bash
# 백오피스 비밀번호를 정하는 1회용 링크(ADR-102). 연결된 맥에서:
#   bash admin-invite.sh <이름> <배포 명령...>   예: bash admin-invite.sh "$NAME" vercel deploy --prod
# 링크는 화면에 찍지 않고 배포가 끝나면 브라우저로 바로 연다. 서버에는 해시만 가고, 하루 뒤나 한 번 쓰면 못 쓴다.
# 비밀번호를 잊었을 때도 같은 이름으로 다시 돌린다.
# 그만둔 운영자는 앞에 --remove를 붙여 뺀다: bash admin-invite.sh --remove "$NAME" vercel deploy --prod
set -euo pipefail
REMOVE=; [ "${1:-}" != --remove ] || { REMOVE=1; shift; }
NAME="${1:?이름}"; shift
[ $# -gt 0 ] || { echo "배포 명령이 없어요"; exit 1; }
[ -f .vercel/project.json ] || { echo "vercel에 연결된 폴더에서 돌려 주세요"; exit 1; }
TOKEN="$(openssl rand 32 | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
INVITES="$(printf '%s' "$TOKEN" | node -e '
const token = require("fs").readFileSync(0, "utf8");
const name = process.argv[1].normalize("NFC");
if (!/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}$/.test(name) && !/^[\p{L}\p{N} ]{1,20}$/u.test(name)) { console.error("이메일을 소문자로 적어 주세요"); process.exit(1); }
process.stdout.write(JSON.stringify([{ name, hash: require("crypto").createHash("sha256").update(token).digest("hex"), exp: Date.now() + 24 * 3600_000, ...(process.argv[2] ? { remove: true } : {}) }]));
' "$NAME" "$REMOVE")"
vercel env rm ADMIN__INVITES production --yes >/dev/null 2>&1 || true
printf '%s' "$INVITES" | vercel env add ADMIN__INVITES production >/dev/null
"$@"
if [ -n "$REMOVE" ]; then
  printf '{"token":"%s"}' "$TOKEN" | curl -sf -o /dev/null -X POST -H 'origin: https://tax.laf-co.com' -H 'content-type: application/json' --data-binary @- https://tax.laf-co.com/admin/api/invite || { echo "빼지 못했어요. 이름을 확인해 주세요"; exit 1; }
  echo "$NAME 뺐어요"
  exit 0
fi
open "https://tax.laf-co.com/admin#invite=$TOKEN"
echo "브라우저에서 비밀번호를 정해 주세요"
