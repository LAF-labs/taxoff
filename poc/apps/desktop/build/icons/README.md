# 아이콘

원본은 `services/deploy/vercel/public/`의 `app-icon.svg`(흰 타일)와 `mark.svg`(T만)다. 32px 아래는 T를 키우고 그림자를 뺀 그림을 쓴다.

- `icon.icns`: Mac 앱 아이콘(16~1024, Dock 여백·그림자 포함)
- `icon.ico`: Windows 실행 파일·설치본·바로가기 아이콘(16·24·32·48·64·128·256)

`scripts/package-win.mjs`가 만드는 OS에 맞는 파일을 고른다.
