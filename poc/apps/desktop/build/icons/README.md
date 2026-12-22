# 아이콘

원본은 `services/deploy/vercel/public/`의 `app-icon.svg`(흰 타일)와 `mark.svg`(T만)다. Windows의 48px 이하는 T를 키우고 그림자를 뺀 그림을 쓴다.

- `icon.icns`: Mac 앱 아이콘(64~1024, Dock 여백·그림자 포함). 16·32px 그림을 넣으면 macOS가 아이콘을 줄여 회색 판 위에 올리므로 넣지 않는다
- `icon.ico`: Windows 실행 파일·설치본·바로가기 아이콘(16·24·32·48·64·128·256)

`scripts/package-win.mjs`가 만드는 OS에 맞는 파일을 고른다.
