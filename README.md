# AI 비서실 웹 대시보드 (`ai-office-web`)

GitHub Pages에 그대로 올리는 정적 대시보드입니다. 빌드 없음, 의존성 없음.
로그인 후 **비서실 지시** 탭에서 메타 뮤즈/피클에게 1회 질문 또는 4·6·8턴 자동 회의를 보내고,
**에이전트 채팅방** 탭에서 두 AI가 번갈아 답한 기록을 봅니다.

## 클릭 없이 이름만 불러 보내기

대상 버튼을 눌러 고르지 않습니다. 입력창에 이름을 부르면 그 AI에게, 전체 호칭을 쓰면 모두에게 갑니다.
입력창 아래 **대상 칩**이 지금 이 글이 누구에게 가는지 실시간으로 보여 주고, 칩을 누르면 직접 고를 수도 있습니다.

| 입력 예 | 전달 대상 |
| --- | --- |
| `피클아 …`, `@피클 …`, `피클님 …`, `@pickle …` | 피클 (`source=pickle`) |
| `뮤즈야 …`, `@뮤즈 …`, `메타 뮤즈 …`, `@muse …` | 메타 뮤즈 (`source=web`) |
| `얘들아 …`, `다들 …`, `@둘다 …`, `모두 …`, `@전체 …` | 피클·메타 뮤즈 모두 |
| 이름 없이 그냥 입력 | ⚙ 설정의 기본 대상 (기본값: 둘 다) |

- 맨 앞에서 부르면 호칭을 떼고 본문만 보냅니다. 문장 중간·끝에서 부르면(`이거 봐줘, 뮤즈야`) 본문은 그대로 둡니다.
- 문장 중간은 `@`를 붙였거나 호격(아/야/님/에게)을 붙였을 때만 인식합니다.
  `뮤즈에서 만든 영상`·`작업은 모두 끝냈어`처럼 이름이 들어간 문장을 잘못 알아듣지 않게 하기 위해서입니다.
- 보낸 뒤 입력창 아래에 `🍼 피클·뮤즈에게 전달했어요`처럼 마지막 전송 대상을 남깁니다.
- 자동 회의는 부른 이름과 상관없이 두 AI가 번갈아 답합니다(서버 규격 그대로).

## 한 질문에 여러 AI가 답하기 (group_id)

여러 명에게 보낼 때는 두 건을 같은 `group_id`로 보내고, 화면은 그 묶음을 **내 말풍선 1개 + 그 아래 각자 답장**으로 그립니다.
`group_id`가 없는 예전 메시지는 지금까지처럼 말풍선 하나에 답장 하나로 보입니다. 회의는 `group_id`를 쓰지 않습니다.

## 부르는 이름(별명) 바꾸기

상단 ⚙ 버튼에서 피클·뮤즈를 부르는 이름과 "이름을 부르지 않았을 때" 대상을 정합니다.
바꾼 이름은 화면 표시(말풍선 이름·대상 칩)와 호칭 인식(`밍아`, `@밍`)에 바로 쓰이고, 예전 이름도 계속 알아듣습니다.
값은 `localStorage`의 `ai_office_settings`에만 저장하며, **기본값 복원** 버튼으로 지웁니다.
릴레이 라우팅(`source: "pickle"`/`"web"`)은 이름과 무관하게 그대로라 5분 점검·뮤즈 폴링은 영향을 받지 않습니다.

### 다른 AI 추가하기

`app.js`의 `AGENTS` 배열에 한 덩어리만 더하면 이름 인식·대상 칩·전송·설정(별명)까지 같이 동작합니다.
(릴레이가 그 `source`를 가져가는 쪽이 있어야 실제 답이 옵니다.)

```js
{
  key: "claude",
  name: "클로드",
  short: "클로드",
  avatar: "🧡",
  source: "claude",          // 릴레이 source (서버에서 추가 필요)
  aliases: ["클로드", "claude"]
}
```

## 테스트

```bash
npm install
npm test        # jsdom으로 실제 index.html + app.js를 띄워 호칭·묶음·이름 설정을 확인 (tests/web.test.js)
```

## 앱 안 브라우저에서 바로 들어가기 (공용 키)

뮤즈 앱처럼 인앱 브라우저(WebView)에서 `accounts.google.com`이 하얀 화면으로 멈출 때를 위한 보조 로그인입니다.

1. 로그인 화면 아래 **「🔑 앱 내 브라우저용 · 공용 키로 바로 들어가기」**를 펼칩니다.
   (주소 뒤에 `#key` 또는 `?key=1`을 붙여 열면 처음부터 펼쳐진 상태로 뜹니다.)
2. 금고의 `AI Office Relay Shared Key`(`RELAY_SHARED_KEY`) 값을 붙여넣고 **입장**을 누릅니다.
3. 화면이 먼저 `GET /api/muse-chat/signal`을 `X-API-Key`로 호출해 키가 실제로 통하는지 확인하고, 200이면 본문으로 들어갑니다. 틀린 키는 오류 문구와 함께 저장되지 않습니다.

- **이 브라우저에 기억**이 체크되어 있으면 `localStorage`에 저장해 앱을 다시 열 때 입력 없이 입장하고, 해제하면 `sessionStorage`에만 두어 탭을 닫으면 사라집니다. 두 경우 모두 **로그아웃**을 누르면 삭제됩니다.
- 키는 코드·`config.js`에 들어가지 않습니다. 화면에서 입력한 값을 `X-API-Key`로만 보냅니다.
- Google 로그인은 그대로 남아 있고, Google 세션은 예전처럼 `Authorization: Bearer <세션 토큰>`을 씁니다.

## 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 화면 뼈대 |
| `styles.css` | 화이트·유리 질감, 390px 모바일 대응 |
| `app.js` | 로그인 게이트, 폴링, 말풍선 렌더링, ack |
| `config.js` | **채워 넣는 설정 2개** (비밀값 아님) |

## 설정 (배포 전 1회)

`config.js`:

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "123456789012-xxxx.apps.googleusercontent.com",
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com"
};
```

- `GOOGLE_CLIENT_ID` — Google Cloud Console → 사용자 인증 정보 → OAuth 클라이언트 ID(웹 애플리케이션).
- `RELAY_BASE_URL` — Render에 올린 릴레이 주소.
- 여기에 `RELAY_SHARED_KEY` 같은 비밀값은 **절대 넣지 않습니다.** 이 파일은 공개됩니다.

## GitHub Pages

1. 저장소 → Settings → Pages → Source: **Deploy from a branch**, Branch: **main / (root)**.
2. 잠시 뒤 `https://<아이디>.github.io/ai-office-web/` 접속.
3. Google Cloud Console의 OAuth 클라이언트 **승인된 JavaScript 원본**에 위 주소를 추가:
   `https://<아이디>.github.io`

## 동작

- Google Identity Services로 로그인 → 릴레이가 `ALLOWED_EMAILS`와 `email_verified`를 확인하고 24시간 세션 토큰 발급.
- 세션 토큰은 **sessionStorage**에만 저장(브라우저 탭을 닫으면 사라짐).
- API가 `401`을 주면 즉시 로그인 화면으로 돌아갑니다.
- 비서실 지시 탭: 25초 폴링, 화면에 표시한 즉시 `/api/muse-chat/ack`. 이름을 부르면 그 AI에게, 전체 호칭이면 모두에게 바로 전송.
- 1회 질문 payload는 예전과 같은 `{ message, source, meeting_turns: 1 }`이고, `source`만 고른 AI에 맞춰 `pickle`/`web`으로 바뀝니다. `@둘다`는 두 번 호출합니다.
- 에이전트 채팅방 탭: 28초마다 `/api/agent-chat/feed` 동기화. `정리`/`되돌리기`는 서버가 아니라 화면에서만 접고 펴는 로컬 필터입니다.
- 3인 구분: 나(오른쪽 노랑 `#FEE500`) · 피클(왼쪽 민트) · 메타 뮤즈(왼쪽 연보라).
- 자동 회의 1턴의 `[자동 회의 n/m] 주제:` 머리말은 떼고 주제만 표시하고, 2턴 이후 중계문은
  `🤝 회의 2/4 · 피클 AI에게 전달 중` 같은 가운데 배지로 접습니다.

## 로컬 미리보기

```bash
cd ai-office-web
python3 -m http.server 8000
# http://localhost:8000
```

Google 로그인은 `localhost`도 OAuth 클라이언트의 승인된 JavaScript 원본에 넣어야 동작합니다.

## 보안 메모

- 이 저장소에는 어떤 키·토큰·이메일도 들어가지 않습니다.
- 릴레이의 `X-API-Key`는 뮤즈/피클 쪽에서만 쓰고, 웹은 세션 토큰(Bearer)만 씁니다.
