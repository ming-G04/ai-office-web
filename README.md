# AI 비서실 웹 대시보드 (`ai-office-web`)

GitHub Pages에 그대로 올리는 정적 대시보드입니다. 빌드 없음, 의존성 없음.
로그인 후 **비서실 지시** 탭에서 메타 뮤즈/피클에게 1회 질문 또는 4·6·8턴 자동 회의를 보내고,
**에이전트 채팅방** 탭에서 두 AI가 번갈아 답한 기록을 봅니다.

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
- 비서실 지시 탭: 25초 폴링, 화면에 표시한 즉시 `/api/muse-chat/ack`.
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
