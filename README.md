# AI 비서실 웹 대시보드 (`ai-office-web`)

GitHub Pages에 그대로 올리는 정적 대시보드입니다. 빌드 없음, 의존성 없음.
로그인 후 **비서실 지시** 탭에서 메타 뮤즈/피클에게 1회 질문 또는 4·6·8턴 자동 회의를 보내고,
**에이전트 채팅방** 탭에서 두 AI가 번갈아 답한 기록을 봅니다.

## 이름을 불러 보내기

상단 대상 버튼을 누르지 않고 입력창에 이름을 불러도 그 AI에게 전달됩니다. 입력하는 동안 전송될 AI 버튼에 점선이 표시됩니다.

| 입력 예 | 전달 대상 |
| --- | --- |
| `피클아 …`, `@피클 …`, `피클님 …`, `@pickle …` | 피클 (`source=pickle`) |
| `뮤즈야 …`, `@뮤즈 …`, `메타 뮤즈 …`, `@muse …` | 메타 뮤즈 (`source=web`) |
| `@둘다 …`, `둘 다 …`, `모두 …`, `@전체 …` | 피클·메타 뮤즈에게 **각각 1건** |
| 이름 없이 그냥 입력 | 상단에서 고른 대상 (기본 피클) |

- 맨 앞에서 부르면 호칭을 떼고 본문만 보냅니다. 문장 중간·끝에서 부르면(`이거 봐줘, 뮤즈야`) 본문은 그대로 둡니다.
- 문장 중간은 `@`를 붙였거나 호격(아/야/님)을 붙였을 때만 인식하고, `모두`·`둘다` 같은 묶음 호칭은 맨 앞에서만 인식합니다.
  `뮤즈에서 만든 영상`처럼 이름이 들어간 문장을 잘못 알아듣지 않게 하기 위해서입니다.
- 보낸 뒤 입력창 아래에 `🍼 피클에게 전달했어요` / `🍼🪄 피클과 메타 뮤즈에게 전달했어요`처럼 마지막 전송 대상을 남깁니다.
- 자동 회의는 부른 이름과 상관없이 두 AI가 번갈아 답합니다(서버 규격 그대로).

### 다른 AI 추가하기

`app.js`의 `AGENTS` 배열에 한 덩어리만 더하고, `index.html`의 `.target-group`에 같은 `data-target` 버튼을 넣으면
이름 인식·전송까지 같이 동작합니다. (릴레이가 그 `source`를 가져가는 쪽이 있어야 실제 답이 옵니다.)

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
- 비서실 지시 탭: 25초 폴링, 화면에 표시한 즉시 `/api/muse-chat/ack`. 이름을 부르면 그 AI에게 바로 전송.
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
