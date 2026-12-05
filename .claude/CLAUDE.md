## 하네스: BusanFriend 웹 (bf-front)

**목표:** busanfriend.com 소개 사이트(정적 HTML·CSS·JS, 빌드 단계 없음)를 관리한다. 영어 기본 + 한국어, 해안 코스 지도(`map/`), 웹 로그인·회원가입(`login.js`), 질문·신청서 창(`survey.js`).

> 이 파일이 `.claude/` 안에 있는 이유: 저장소 맨 위 폴더가 그대로 사이트라서, `.`·`_` 로 시작하는 폴더만 GitHub Pages(Jekyll 기본 빌드)에 공개되지 않는다. 데모 배포도 `.claude/` 를 빼고 올린다.

## ⚠ 공개 저장소로도 올라간다 — 비밀값·서버 내부 정보 금지

- `main` 은 busanfriend.com 이전(6단계) 전까지 **두 원격에 함께 push** 한다: `origin`(kado79/bf-front, 비공개) + `pages`(kado79/busanfriend, **공개** — GitHub Pages 가 busanfriend.com 을 서비스).
  ```bash
  git push origin main && git push pages main
  ```
- 그래서 이 저장소에는 **키·비밀번호·서버 경로·배포 스크립트를 두지 않는다.** 다른 BusanFriend 레포의 「민감 파일 커밋 허용」 규칙은 여기에 적용하지 않는다.
  - 예외: 구글 OAuth client ID·카카오 JavaScript 키처럼 **브라우저에 원래 공개되는 값**만 둔다(`login.js`, `map/kakao-key.js`).
  - 배포 파이프라인은 비공개 bf-infra 의 `jenkins/bf-front-deploy.Jenkinsfile` 에 있다.
- `CNAME`(busanfriend.com)은 GitHub Pages 용이라 이전 전까지 그대로 둔다.

## 주소별 동작

| 주소 | 서비스 | 로그인 버튼 | GA4 집계 | 검색 노출 |
|---|---|---|---|---|
| `https://busanfriend.com` | GitHub Pages(`pages` 원격 main) | 숨김 (`/api` 없음) | 켬 | 허용 |
| `https://busanfriend.duckdns.org:7070` (데모) | 데모 서버 nginx `/` (Jenkins `bf-front-deploy`) | 보임 | 끔 | 막음(서버 설정 noindex·robots) |

- 로그인 버튼은 `login.js` 의 `AUTH_HOSTS` 에 있는 주소에서만 보인다(`location.hostname` 비교라 포트와 상관없다 — 데모 `:7070` 도 그대로 맞는다). busanfriend.com 을 오라클로 옮기면(6단계) `busanfriend.com`·`www.busanfriend.com` 을 넣는다.
- GA4 는 `index.html`·`map/index.html` 머리에서 주소가 busanfriend.com 일 때만 불러온다. 새 페이지를 만들면 같은 조건을 쓴다.

## 웹 로그인·회원가입 (`login.js`)

- **회원가입 절차는 웹에만 있다.** 관리자 화면(bf-admin)에는 가입이 없고, 관리자는 웹에서 가입한 계정의 권한을 DB 에서 바꿔 만든다(규칙 원문: bf-back `CLAUDE.md` 「회원가입·관리자 계정 규칙」).
- 흐름 (2026-12-05 로그인 교체 2단계, 설계: bf-back `docs/plan/2026-12-05-login-replacement.md` §3.7):
  - 구글: `POST /api/auth/nonce` 로 1회용 nonce 를 받아 공식 버튼(GIS `initialize({ nonce })`·`renderButton`) → id_token → `POST /api/auth/social/login` (`clientKind: "WEB"`).
    nonce 는 한 번 시도하면 끝이고 10분 뒤 만료라, 시도할 때마다·만료 30초 전에 새로 받아 버튼을 다시 그린다.
  - 카카오: SDK 없이 `/api/auth/social/kakao/authorize?clientKind=WEB&returnTo=/` 로 페이지를 옮긴다 → 서버가 카카오와 직접 주고받고
    `/#bf_handoff=…`(취소·장애는 `/#bf_login_error=CANCELLED|UNAVAILABLE`)로 돌려보낸다 → login.js 가 # 뒤 값을 곧바로 지우고 `POST /api/auth/social/handoff {handoff, clientKind:"WEB"}`.
    응답은 social/login 과 같아 아래 가입·재동의 처리를 같이 쓴다. 카카오 JS SDK v1(2026-12-31 종료)은 더 이상 불러오지 않는다(지도는 다른 SDK).
  - 페이지를 떠나므로 열려던 질문·신청서 창과 언어를 sessionStorage `bf_web_login_return` 에 적어 두고, 돌아와 로그인이 끝나면 그 창을 다시 연다(창에 적던 글은 사라진다).
  - 가입 안 됐으면 약관 동의 → `POST /api/auth/social/signup` → `GET /api/auth/me` 로 이름 표시. 로그아웃 `POST /api/auth/logout`.
- 가입한 회원이라도 로그인 응답에 `pendingAgreements`(새 필수 약관·올라간 버전)가 있으면 같은 동의 화면으로 재동의를 받아 `POST /api/agreements` 로 저장한 뒤 로그인을 끝낸다. 동의하지 않고 창을 닫으면 받은 토큰을 서버에서 폐기한다(관리자 화면과 같은 처리).
- 토큰은 localStorage `bf_web_auth` 에 둔다(서버 없는 정적 사이트라 HttpOnly 쿠키를 못 쓴다 — 서버가 주는 쿠키로 바꿀지는 로그인 교체 3단계). 다시 들어오면 `/auth/me` 로 확인한다.
  - **401 만** 「로그인이 풀렸을 수 있다」로 본다: refresh 한 번 → 원래 요청 한 번 더 → 또 401(또는 refresh 가 401)이면 토큰을 지우고 로그아웃 상태.
    403(권한 없음·보안 장치 거절)·5xx·네트워크 오류에서는 토큰을 지우지 않는다. 질문·신청서 창은 403 이면 「이 요청은 허용되지 않았습니다」를 보인다.
  - refresh 는 한 번 쓰면 폐기되므로 탭 사이 잠금(Web Locks `bf-web-refresh`, 없는 브라우저는 잠금 없이) 안에서 하고, 다른 탭이 먼저 새 토큰을 저장했으면 그것을 쓴다.
  - 로그아웃(재동의 취소 포함)은 Bearer access 와 본문 `{refreshToken}` 을 함께 보낸다. 서버는 access 가 유효하면 access 로, 만료·폐기면 refresh 로 끊는다(`/auth/logout` 은 로그인 없이 부를 수 있고 항상 204 라 401 재시도가 일어나지 않는다).
- 로그인 버튼이 보이면 login.js 가 `body.auth-on` 을 붙인다. 좁은 화면(760px 이하)에서는 이 표시로 로고를 버튼 묶음 아래로 내린다(오른쪽 위 묶음이 로고를 덮지 않게). 버튼에 무엇을 더 넣으면 휴대폰 폭 360px 에서 다시 확인한다.
- 구글 동의화면이 「테스트 중」이라 테스트 사용자로 등록한 계정만 구글 로그인된다(일반 공개는 개인정보처리방침·이용약관 공개 주소가 필요).
- 구글 OAuth 「승인된 JavaScript 원본」은 포트까지 포함한 주소(origin)로 등록한다 — 데모는 `https://busanfriend.duckdns.org:7070`. 빠지면 데모에서 구글 로그인이 실패한다.
  카카오는 웹 화면이 SDK 를 쓰지 않으므로 콘솔의 「Redirect URI」(서버 콜백 `https://busanfriend.duckdns.org:7070/api/auth/social/kakao/callback`)가 맞아야 한다(bf-back 설정).

## 질문·신청서 창 (`survey.js`)

- 「먼저 물어보기」 링크 3곳·「신청하기」 링크 2곳에 `data-survey`(`ask`·`apply`)가 붙어 있다. `href` 는 구글 폼 주소 그대로 둔다.
  - 로그인 버튼이 보이는 주소(`AUTH_HOSTS`)에서는 `survey.js` 가 링크를 가로채 로그인(`window.bfAuth.ensureLogin`, 안내 줄 `#auth-why`) → `dialog#survey-ask`(질문) / `dialog#survey-apply`(3단계 신청서)를 연다.
  - 그 밖의 주소(지금의 busanfriend.com)에서는 `login.js`·`survey.js` 가 아무것도 하지 않아 구글 폼으로 그대로 간다.
- 보내기: `POST /api/web/data/survey/ask-first`·`/apply-to-stay`(`window.bfAuth.authedFetch`). 401·403 은 로그인이 풀렸을 때만 다시 로그인 창을 띄우고, 로그인이 살아 있는데 거절되면 「보내지 못했습니다」로 끝낸다(로그인 창이 되풀이해 뜨지 않게). 429 는 「잠시 뒤 다시」.
- 입력 칸 글자 수·필수·날짜 규칙(도착 ≥ 한국 오늘, 출발 ≥ 도착, 최대 5일)은 서버 검사와 같게 맞춰 두었다. 서버 규칙을 바꾸면 여기도 같이 바꾼다.
- **「하고 싶은 것」 선택지는 `#together` 체험 카드(`.card[data-photos]`)에서 자동으로 만든다.** 카드를 더하거나 키를 바꾸면 bf-admin `apps/admin/app/(admin)/_pages/ApplyToStay/activityLabels.ts` 의 글자 표도 함께 바꾼다(관리자 화면에 키 대신 이름을 보이는 표).
- 비용·안전·촬영·개인정보·알게 된 곳 문구는 구글 폼 원본 그대로다. 손님이 적은 값은 `textContent`·`value` 로만 다룬다(`innerHTML` 금지).

## 글·디자인 규칙

- 두 언어를 `<span lang="en">…</span><span lang="ko">…</span>` 로 나란히 두고, 고르지 않은 쪽을 CSS 가 숨긴다. 자바스크립트로 만드는 문구도 같은 방식.
- 디자인 기준(2026-11-12): 남색·모래·종이 + 주황(coral)은 신청 버튼·오픈 기념가·서명 곡선에만. 간격 4px 단위, 알약 모양 없음. 상세는 `index.html` `<style>` 머리 주석.
- 스크립트를 고치면 `index.html` 의 `?v=날짜` 를 올려 캐시를 끊는다.

## 배포

- 데모: Jenkins `bf-front-deploy`(ENV=demo) — bf-front main 을 묶어 서버 `releases/<빌드번호>` 에 풀고 `current` 링크를 바꾼다. 헬스체크가 실패하면 직전 릴리스로 되돌린다. **커밋·push 한 것만 배포된다.**
- busanfriend.com: `pages` 원격에 push 하면 GitHub Pages 가 다시 빌드한다(몇 분).

## BusanFriend 공통 운영 규칙

> BusanFriend 4개 레포(`bf-back`·`bf-admin`·`bf-front`·`bf-infra`)가 각자 사본을 보관한다. 규칙이 바뀌면 4개 파일을 모두 갱신한다. (bf-front 는 공개 저장소로도 올라가므로 위 「비밀값 금지」가 우선한다)

- **커밋은 사용자가 명시적으로 "커밋해"라고 지시한 경우에만 한다.** "수정해" = 코드 수정만. 커밋은 별도 지시 필요.
- **브랜치를 따지 않고 `main` 에서 바로 작업한다** (혼자 쓰는 저장소 — 2026-12-05 사용자 지시). 기능 브랜치·PR 을 만들지 않고 `main` 에 커밋해 push 한다.
  Jenkins 는 GitHub `main` 만 받아 빌드하므로 **커밋·push 하지 않은 수정은 배포해도 들어가지 않는다** — 배포를 요청할 때 커밋·push 여부를 함께 알린다.
- **환경은 데모·운영 두 개뿐이다 — 로컬에서 띄워 시험하지 않는다** (2026-12-05 사용자 지시 「개념이 데모, 운영 두개만 있을꺼야. 내가 로컬에서 띄울일은 이제 없어. 테스트 하는건 전부 데모에서 할꺼야 / 규칙이야」).
  확인은 커밋·push → 사용자가 데모 배포 → 데모 서버에서 한다. 설계·계획·완료 보고에 「로컬 bootRun·localhost:3100 에서 확인」 같은 단계를 넣지 않는다.
  코드가 컴파일·테스트를 통과하는지 보는 빌드 검사(`./gradlew build`, `pnpm typecheck`·`lint`)는 서버를 띄우는 일이 아니라서 그대로 돌린다.
- **배포(Jenkins 빌드 트리거)는 사용자가 명시적으로 "배포해"라고 지시한 경우에만 실행한다.** 코드가 완성됐어도 배포는 따로 지시 없으면 하지 않는다.
- **코드 작업이 끝나 배포가 필요한 시점에는 사용자에게 "배포해 주세요" 라고 능동 요청한다.** 배포 트리거는 항상 사용자 본인이 수행.
- 서버 SSH 조작(DB 쿼리 실행·파일 전송 등): 사용자 지시 없어도 자동 수행.
- **작업일지는 `docs/daily/<YYYYMMDD>_todo.md` 에 쓴다** (2026-12-05 사용자 지시, ginMobile 방식). 여러 레포에 걸친 일은 bf-back 일지가 정본이고, bf-front 는 공개 저장소(`pages`)에 함께 올라가므로 일지를 두지 않는다(그 일은 bf-back 일지에). 표는 🔴 미해결·✅ 해결됨 두 개, 날짜가 바뀌면 미해결을 전부 오늘 일지로 옮기고 전날 일지는 고치지 않는다, 작업 도중 들어온 지시는 먼저 일지에 적는다. 규약: `c:/busanfriend/bf-back/docs/standards/work-log.md`.
- 파괴적 명령(`rm -rf`, DB drop, 운영 서버 조작)은 확인 후 실행.
- **외부 콘솔에서 만드는 키·클라이언트·프로젝트 이름은 항상 `busanfriend` 로 시작한다** (예: `busanfriend-js`, `busanfriend-web`, GCP 프로젝트 `busanfriend`).
- 자격증명·서버 접속·공통 문서는 bf-back 레포 `docs/` (플랫폼 공통 문서 허브)를 본다.
- **서버**:
  - **데모 = 자택 서버, 화면 주소 `https://busanfriend.duckdns.org:7070`** (2026-12-05 전환). 데모 화면·API 주소를 안내하거나 확인할 때는 항상 `:7070` 을 붙인다.
  - **운영 = 오라클 프리티어 ARM (구축 전)**. 5단계에서 구축하고 6단계에서 `busanfriend.com` 을 GitHub Pages 에서 이곳으로 옮긴다. 구축 전까지 DB 적용·배포·점검 등 서버 작업은 데모만 대상으로 한다.
  - 운영 서버를 구축하면 bf-admin Jenkinsfile 에 `real` 선택지를 넣고, busanfriend.com 을 옮기면 bf-front 의 이중 push·`CNAME`·`pages` 원격을 없앤다. 그때 4개 레포 CLAUDE.md 의 이 항목을 함께 갱신한다.

## 변경 이력

| 날짜 | 변경 내용 |
|------|----------|
| 2026-12-05 | 처음 만듦 — 데모 배포(bf-front-deploy), 웹 로그인·회원가입, 데모 GA 끔, 지도 카카오 키를 My BusanFriend `busanfriend-js` 로 교체 (플랫폼 구축 4단계) |
| 2026-12-05 | 공통 운영 규칙에 「main 에서 바로 작업」 추가 (사용자 지시) |
| 2026-12-05 | 공통 운영 규칙에 「환경은 데모·운영 두 개뿐 — 로컬에서 띄워 시험하지 않음」 추가 (사용자 지시) |
| 2026-12-05 | 데모 주소를 `https://busanfriend.duckdns.org:7070` 으로 고침 — 주소별 동작 표, 소셜 로그인 origin 등록 안내, 공통 운영 규칙 「서버」 항목(4개 레포 같은 문구) |
| 2026-12-05 | 「질문·신청서 창 (`survey.js`)」 절 추가 — 링크 가로채기·로그인 연결·보내기 오류 처리, 체험 카드에서 선택지 자동 생성(카드를 바꾸면 bf-admin 글자 표도) |
| 2026-12-05 | 공통 운영 규칙에 「작업일지는 `docs/daily/`」 한 줄 추가 — bf-front 는 공개 저장소라 일지를 두지 않고 bf-back 일지에 적는다 |
| 2026-12-05 | 로그인 교체 2단계 반영 — 카카오를 서버 이동(authorize → `#bf_handoff` → handoff)으로, 구글에 서버 nonce, 401 만 갱신·탭 잠금, 열려던 질문·신청서 창 되살리기, 카카오 SDK·`map/kakao-key.js` 를 첫 화면에서 뺌 |
