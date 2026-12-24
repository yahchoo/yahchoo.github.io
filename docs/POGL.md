# Pogl 업로드

오늘도 야추를 [Pogl](https://pogl.com)에도 올린다. 기존 웹과 iOS·Android 앱은 그대로 둔다.

## 기존 웹과 다른 점

`web/js/config.js`의 `POGL = true`일 때만 바뀐다 (`html.pogl`). 저장소의 기본값과 웹 배포(`ci.yml`), 앱 빌드(`app/scripts/build-web.mjs`)는 모두 `false`다.

| 항목 | 기존 웹·앱 | Pogl |
| --- | --- | --- |
| 계정 | 구글·Apple 로그인 | 첫 게임 때 자동 계정 (로그인·로그아웃 버튼 없음, 계정 삭제는 있음) |
| 광고 | 배너, 광고 보고 2배 | 없음. 2배는 하루 무료 1번, 2배 패스가 있으면 하루 5번 자동 |
| 눈 | 겨울 테마면 내림 | 기본 끔. 설정의 "눈 내리기"로 켠다 (쌓인 눈은 그대로) |
| 초대 | 링크 공유 | 방 코드 복사만 |
| 주소의 `?room=` | 초대 링크로 입장 | 읽지도 바꾸지도 않음 |
| 이용약관·개인정보처리방침·오상플레이 링크, 앱에서 열기 | 있음 | 없음 |
| 화면 배치 | 그대로 | 낮은 가로 화면은 2단, 세로 화면은 점수판만 스크롤 |
| 2배 패스 별 | 없음 | 패스를 가진 사람 이름 옆 |
| 키보드 | 일부 | Enter로 시작·굴리기, 위·아래 화살표로 칸 고르기 |
| 사용 기록 플랫폼 | web / ios / android | pogl |
| 글꼴 | Google Fonts | 같이 올리는 `fonts/` |

## 자동 계정

- 클라이언트가 64자리 hex key를 만들어 `pogl.save({ version: 1, key })`에 넣고 `POST /api/auth/pogl`로 토큰을 받는다. 같은 key면 같은 계정이다.
- `pogl.load()`가 실패하면(포글 셸 밖 등) 브라우저 저장소의 key를 쓰고, 그 실행에서는 `pogl.save`를 부르지 않는다.
- 서버는 key를 저장하지 않고 해시만 `users.google_sub`에 `pogl:…`로 둔다.
- 포글 주소(`https://*.poglusercontent.com` 하위 한 칸)와 localhost에서 온 요청만 받는다. Origin 확인은 브라우저만 막는다. 직접 만든 요청은 Origin을 꾸밀 수 있다.

## 2배 패스

- 상품: sku `double_pass`, 한 번 사면 계속 갖는 상품(permanent). **게시 전에 Pogl의 `products` 도구로 등록해야 한다.** 가격은 코드에 적지 않고 `pogl.shop.list()`의 `priceCoins`를 보여 준다. 목록이 비면 구매 UI는 나오지 않는다.
- 서버는 결제 여부를 확인할 수 없다. 그래서 패스를 샀다고 보내 와도 하루 5번을 넘지 않는다.
- 별 표시: 패스를 가진 사람의 이름 옆에 금색 별이 붙는다 (포글 빌드에서만). 게임이 상점 조회에 성공할 때마다 `POST /api/me/pass`(포글 계정만)로 `users.pogl_pass`를 맞춘다. 별 표시와 리포트에만 쓰고 포인트 규칙에는 쓰지 않는다. 랭킹 API는 포글·localhost에서 온 요청에만 `pass`를 보낸다.
- 리포트: 처음 산 때(`users.pogl_pass_at`)를 남기고 `pass_sale`을 한 번 기록한다. 그 뒤에 끝낸 판을 구매자의 플레이로 센다 (`worker/src/stats.ts`의 `passPlay`). 만든 사람과 스튜디오의 0포코 구매는 `pogl.me().creator`와 `pogl.env`로 가려 `pogl_pass_test = 1`로 두고 뺀다. 게임이 알려 준 값이라 실제 판매액은 포글 스튜디오에서 본다.
- 사용 기록: `pass_offer`, `pass_buy`, `double_free`, `double_pass`.

## 서버

- 허용 주소: `worker/wrangler.toml`의 `https://*.poglusercontent.com` (`worker/src/origins.ts`).
- `rankings.source`: 기록이 온 곳(`pogl`, `web`, `ios`, `android`, `unknown`). API 응답과 화면에는 내보내지 않는다.

## 빌드

```sh
python3 tool/make_pogl_build.py          # build/pogl
python3 tool/make_pogl_fonts.py          # 게임에 새 글자가 생겼다고 빌드가 멈추면 (npm, fonttools, brotli)
```

`main`에 합치면 `pogl-dist` 브랜치에 빌드 결과가 올라간다 (`.github/workflows/pogl.yml`).

## 올리기

1. 서버 변경이 먼저 배포돼 있어야 한다 (`main`에 합치면 배포된다).
2. `git clone -b pogl-dist --depth 1 <저장소>`로 받아 Pogl MCP(`https://mcp.pogl.com/mcp`)의 `upload_files`로 폴더 전체를 올린다.
3. `get_status`·`get_screenshots`로 자동 검사를 확인한다.
4. `products`로 `double_pass`를 등록한다.
5. 게시는 따로 결정한다. 그 전까지는 비공개로 둔다.

## 알려진 점

- 게임 소리는 Web Audio를 직접 쓴다. 포글의 소리 끄기를 따르지 않는다.
- 혼자 하기 기록과 설정 일부는 브라우저 저장소에 있다. 기기를 바꾸면 계정(포인트·아바타)만 따라온다.
