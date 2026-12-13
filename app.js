/* AI 비서실 웹 대시보드
 * - Google Identity Services 로그인 게이트 (세션 토큰은 sessionStorage에만 보관)
 * - 탭 1 비서실 지시: 대상 선택/이름 호출(@피클·@뮤즈·@둘다) → 1회 질문 또는 자동 회의, 25초 폴링, 화면 표시 즉시 ack
 * - 탭 2 에이전트 채팅방: 28초마다 /api/agent-chat/feed 동기화, 말풍선 대화
 * - 비밀값은 config.js에도, 코드에도 두지 않습니다. (서버 키는 릴레이에만)
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var KEY_TOKEN = "ai_office_token";
  var KEY_EMAIL = "ai_office_email";
  var KEY_TURNS = "ai_office_meeting_turns";

  // ------------------------------------------------------------ 참여자 목록
  // 다른 AI(클로드·제미나이·GPT 등)를 붙일 때는 AGENTS에 한 덩어리만 추가하면
  // 이름 인식·상단 버튼·전송까지 같이 따라옵니다.
  //   key     : 화면·상태에서 쓰는 이름 (state.target 값, HTML의 data-target과 같아야 함)
  //   source  : 릴레이 POST /api/muse-chat/send 의 source
  //             "pickle" = 피클 5분 확인이 가져감 / "web" = 뮤즈 60초 폴링이 가져감
  //   aliases : 부르는 이름들. 긴 것부터 먼저 맞춰 봅니다(예: "메타 뮤즈" > "뮤즈").
  var AGENTS = [
    {
      key: "pickle",
      name: "피클 AI",
      short: "피클",
      avatar: "🍼",
      source: "pickle",
      aliases: ["피클 ai", "피클ai", "피클", "pickle"]
    },
    {
      key: "muse",
      name: "메타 뮤즈",
      short: "메타 뮤즈",
      avatar: "🪄",
      source: "web",
      aliases: ["메타 뮤즈", "메타뮤즈", "뮤즈", "muse"]
    }
  ];

  // 여러 AI를 한꺼번에 부르는 말 (1회 질문 모드에서 각각 1건씩 전송)
  var GROUP_CALL = {
    key: "both",
    short: "피클과 메타 뮤즈",
    avatar: "🍼🪄",
    aliases: ["둘 다", "둘다", "모두", "전체", "both", "all"]
  };

  var AGENT_BY_KEY = {};
  AGENTS.forEach(function (agent) {
    AGENT_BY_KEY[agent.key] = agent;
  });

  var WHO = { me: { name: "나", avatar: "🙂" } };
  AGENTS.forEach(function (agent) {
    WHO[agent.key] = { name: agent.name, avatar: agent.avatar };
  });

  var state = {
    token: "",
    email: "",
    tab: "desk",
    target: "pickle",
    mode: "single",
    turns: 4,
    items: [],
    tidy: false,
    sending: false,
    syncing: false,
    timer: null,
    lastSyncAt: null,
    ackedLocal: {}
  };

  var el = {};
  var HEADER_RE = /^\[자동\s*회의\s*(\d+)\s*\/\s*(\d+)\]\s*([\s\S]*)$/;

  // 이름 뒤에 붙는 호격·조사 (피클아 / 뮤즈야 / 뮤즈님 / 둘다에게 …)
  var CALL_PARTICLES = ["에게도", "한테도", "에게는", "한테는", "님아", "에게", "한테", "님", "씨", "아", "야"];

  // ---------------------------------------------------------------- helpers
  function $(id) {
    return document.getElementById(id);
  }

  function readStored(key) {
    try {
      return window.sessionStorage.getItem(key) || "";
    } catch (e) {
      return "";
    }
  }

  function writeStored(key, value) {
    try {
      if (value) window.sessionStorage.setItem(key, String(value));
      else window.sessionStorage.removeItem(key);
    } catch (e) {
      /* 사생활 보호 모드 등에서 storage가 막혀도 화면은 계속 동작 */
    }
  }

  // ------------------------------------------------------ 이름 호출 인식
  function escapeRe(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  var ALIAS_TARGET = {};
  var CALL_ENTRIES = (function () {
    var list = [];
    AGENTS.forEach(function (agent) {
      agent.aliases.forEach(function (alias) {
        list.push({ target: agent.key, alias: alias });
      });
    });
    GROUP_CALL.aliases.forEach(function (alias) {
      list.push({ target: GROUP_CALL.key, alias: alias });
    });
    list.sort(function (a, b) {
      return b.alias.length - a.alias.length;
    });
    list.forEach(function (entry) {
      ALIAS_TARGET[entry.alias.toLowerCase()] = entry.target;
    });
    return list;
  })();

  var CALL_RE = new RegExp(
    "(^|[^\\w가-힣])@?(" +
      CALL_ENTRIES.map(function (entry) {
        return escapeRe(entry.alias);
      }).join("|") +
      ")((?:" +
      CALL_PARTICLES.map(escapeRe).join("|") +
      ")?)" +
      "(?=$|[\\s,.;:!?~)\\]\"'…，。：；！？～》」』-])",
    "gi"
  );

  function targetsOf(target) {
    if (target === GROUP_CALL.key) return ["pickle", "muse"];
    return [AGENT_BY_KEY[target] ? target : "pickle"];
  }

  function labelOf(target) {
    if (target === GROUP_CALL.key) return GROUP_CALL.short;
    var agent = AGENT_BY_KEY[target];
    return agent ? agent.short : "선택한 대상";
  }

  function labelsOf(keys) {
    if (!keys.length) return "";
    var names = keys.map(labelOf);
    if (names.length === 1) return names[0];
    var prev = names[names.length - 2];
    var code = prev.charAt(prev.length - 1).charCodeAt(0);
    var batchim = code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 !== 0;
    return names.slice(0, -1).join(", ") + (batchim ? "과 " : "와 ") + names[names.length - 1];
  }

  function avatarOf(target) {
    if (target === GROUP_CALL.key) return GROUP_CALL.avatar;
    var agent = AGENT_BY_KEY[target];
    return agent ? agent.avatar : "💬";
  }

  /**
   * 입력문에서 부른 이름을 찾습니다.
   * - 맨 앞에서 부른 이름은 그대로 인식: "@뮤즈 …", "피클아 …", "둘다 …"
   * - 문장 중간은 @를 붙였거나 호격(아/야/님)을 붙인 경우만 인식해
   *   "뮤즈에서 만든 영상" 같은 말을 잘못 알아듣지 않게 합니다.
   * - "모두"·"둘다" 같은 묶음 호칭은 문장 맨 앞에서만 인식합니다.
   * @returns {{target:string, targets:string[], token:string, rest:string, leading:boolean}|null}
   */
  function detectCall(raw) {
    var text = String(raw || "").replace(/^\s+/, "");
    if (!text) return null;
    CALL_RE.lastIndex = 0;
    var match;
    while ((match = CALL_RE.exec(text))) {
      var start = match.index + (match[1] ? match[1].length : 0);
      var tokenEnd = match.index + match[0].length;
      CALL_RE.lastIndex = tokenEnd;

      var target = ALIAS_TARGET[String(match[2] || "").toLowerCase()];
      if (!target) continue;

      var leading = start === 0;
      var hasAt = text.charAt(start) === "@";
      var hasParticle = Boolean(match[3]);
      if (!leading) {
        if (!hasAt && !hasParticle) continue;
        if (start > 0 && !/\s/.test(text.charAt(start - 1))) continue;
        if (target === GROUP_CALL.key) continue;
      }

      var rest = text.slice(tokenEnd).replace(/^[\s,.;:!?~…，。：；！？～\-、]+/, "");
      return {
        target: target,
        targets: targetsOf(target),
        token: text.slice(start, tokenEnd),
        rest: rest,
        leading: leading
      };
    }
    return null;
  }

  function clampTurns(value) {
    var allowed = [4, 6, 8];
    return allowed.indexOf(Number(value)) >= 0 ? Number(value) : 4;
  }

  function formatTime(iso) {
    if (!iso) return "";
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    var hh = String(d.getHours()).padStart(2, "0");
    var mm = String(d.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }

  function setStatus(which, text) {
    var node = which === "room" ? el.roomStatus : el.deskStatus;
    if (node) node.textContent = text;
  }

  var toastTimer = null;
  function toast(message) {
    if (!el.toast) return;
    el.toast.textContent = message;
    el.toast.hidden = false;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      el.toast.hidden = true;
    }, 4200);
  }

  function configIssues() {
    var issues = [];
    var clientId = String(CFG.GOOGLE_CLIENT_ID || "");
    var base = String(CFG.RELAY_BASE_URL || "");
    if (!clientId || clientId.indexOf("YOUR_GOOGLE_CLIENT_ID") === 0) issues.push("GOOGLE_CLIENT_ID");
    if (!base || /^https?:\/\/your-/i.test(base)) issues.push("RELAY_BASE_URL");
    return issues;
  }

  function baseUrl() {
    return String(CFG.RELAY_BASE_URL || "").replace(/\/+$/, "");
  }

  // ------------------------------------------------------------------- API
  function api(path, options) {
    options = options || {};
    var base = baseUrl();
    if (!base) return Promise.reject(new Error("config.js의 RELAY_BASE_URL을 채워주세요."));

    var headers = { Accept: "application/json" };
    if (options.body) headers["Content-Type"] = "application/json";
    if (state.token) headers.Authorization = "Bearer " + state.token;

    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller
      ? window.setTimeout(function () {
          controller.abort();
        }, 16000)
      : null;

    return fetch(base + path, {
      method: options.method || "GET",
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller ? controller.signal : undefined,
      cache: "no-store"
    })
      .then(
        function (res) {
          if (timer) window.clearTimeout(timer);
          return res
            .json()
            .catch(function () {
              return {};
            })
            .then(function (data) {
              if (res.status === 401) {
                var unauthorized = new Error("세션이 만료됐어요. 다시 로그인해 주세요.");
                unauthorized.status = 401;
                throw unauthorized;
              }
              if (!res.ok) {
                var err = new Error((data && data.detail) || "요청에 실패했어요 (" + res.status + ")");
                err.status = res.status;
                throw err;
              }
              return data || {};
            });
        },
        function (err) {
          if (timer) window.clearTimeout(timer);
          var message =
            err && err.name === "AbortError"
              ? "서버 응답이 없어요. 잠시 뒤 다시 시도할게요."
              : "릴레이 서버에 연결하지 못했어요. 주소와 네트워크를 확인해 주세요.";
          throw new Error(message);
        }
      );
  }

  // --------------------------------------------------------------- rendering
  function parseHeader(message) {
    var match = HEADER_RE.exec(String(message || "").trim());
    if (!match) return null;
    var rest = String(match[3] || "").replace(/^\s*주제\s*[:：]\s*/, "");
    var lines = rest
      .split(/\n+/)
      .map(function (line) {
        return line.trim();
      })
      .filter(Boolean);
    return {
      turn: Number(match[1]),
      total: Number(match[2]),
      topic: lines[0] || "",
      body: lines.slice(1).join("\n")
    };
  }

  function speakerOf(item) {
    return item.source === "pickle" ? "pickle" : "muse";
  }

  function speakerLabel(source) {
    return source === "pickle" ? WHO.pickle.name : WHO.muse.name;
  }

  function emptyNode(text) {
    var node = document.createElement("p");
    node.className = "empty-state";
    node.textContent = text;
    return node;
  }

  function messageRow(side, who, options) {
    options = options || {};
    var row = document.createElement("div");
    row.className = "msg-row " + (side === "me" ? "is-me" : "is-them") + " who-" + who;

    var avatar = document.createElement("div");
    avatar.className = "avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = WHO[who].avatar;

    var body = document.createElement("div");
    body.className = "msg-body";

    var meta = document.createElement("div");
    meta.className = "msg-meta";
    var name = document.createElement("span");
    name.className = "msg-name";
    name.textContent = WHO[who].name;
    meta.appendChild(name);

    if (options.badge) {
      var badge = document.createElement("span");
      badge.className = "msg-badge";
      badge.textContent = options.badge;
      meta.appendChild(badge);
    }
    if (options.time) {
      var time = document.createElement("span");
      time.className = "msg-time";
      time.textContent = options.time;
      meta.appendChild(time);
    }
    body.appendChild(meta);

    var bubble = document.createElement("div");
    if (options.pending) {
      bubble.className = "bubble is-typing";
      bubble.innerHTML = '<span class="dot"></span><span class="dot"></span><span class="dot"></span>';
    } else {
      bubble.className = "bubble";
      if (options.topic) {
        var topic = document.createElement("p");
        topic.className = "bubble-topic";
        topic.textContent = options.topic;
        bubble.appendChild(topic);
      }
      if (options.text) {
        var text = document.createElement("p");
        text.className = "bubble-text";
        text.textContent = options.text;
        bubble.appendChild(text);
      }
      if (!bubble.childNodes.length) bubble.textContent = "(빈 메시지)";
    }
    body.appendChild(bubble);

    if (side === "me") {
      row.appendChild(body);
      row.appendChild(avatar);
    } else {
      row.appendChild(avatar);
      row.appendChild(body);
    }
    return row;
  }

  function relayBadge(item) {
    var node = document.createElement("div");
    node.className = "relay-badge";
    node.textContent =
      "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + speakerLabel(item.source) + "에게 전달 중";
    return node;
  }

  function itemNodes(item) {
    var nodes = [];
    var meeting = Boolean(item.meeting_id);
    var turn = item.turn_index || 1;
    var total = item.max_turns || 1;
    var header = meeting ? parseHeader(item.message) : null;
    var isFirstTurn = meeting && turn === 1;

    if (!meeting) {
      nodes.push(
        messageRow("me", "me", {
          text: item.message,
          time: formatTime(item.created_at)
        })
      );
    } else if (isFirstTurn) {
      // 1턴 머리말([자동 회의 1/4] 주제:)은 떼고 주제 원문만 표시
      nodes.push(
        messageRow("me", "me", {
          topic: header ? header.topic : item.message,
          text: header ? header.body : "",
          badge: turn + "/" + total,
          time: formatTime(item.created_at)
        })
      );
    } else {
      // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접어서 표시
      nodes.push(relayBadge(item));
    }

    var speaker = speakerOf(item);
    if (item.reply) {
      nodes.push(
        messageRow("them", speaker, {
          text: item.reply,
          badge: meeting ? turn + "/" + total : "",
          time: formatTime(item.replied_at)
        })
      );
    } else if (item.status === "pending") {
      nodes.push(
        messageRow("them", speaker, {
          pending: true,
          badge: meeting ? turn + "/" + total : "",
          time: ""
        })
      );
    }
    return nodes;
  }

  function visibleItems() {
    if (!state.tidy) return state.items;
    var keep = {};
    state.items.forEach(function (item) {
      if (item.status === "pending") keep[item.id] = true;
    });
    state.items.slice(-6).forEach(function (item) {
      keep[item.id] = true;
    });
    return state.items.filter(function (item) {
      return keep[item.id];
    });
  }

  function renderLog(container, emptyText) {
    if (!container) return;
    var stickToBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
    container.innerHTML = "";
    var items = visibleItems();
    if (!items.length) {
      container.appendChild(emptyNode(emptyText));
      return;
    }
    var fragment = document.createDocumentFragment();
    items.forEach(function (item) {
      itemNodes(item).forEach(function (node) {
        fragment.appendChild(node);
      });
    });
    if (state.tidy && state.items.length > items.length) {
      var note = document.createElement("p");
      note.className = "filter-note";
      note.textContent = "최근 대화만 접어서 보는 중이에요 · 되돌리기로 전체를 볼 수 있어요";
      fragment.appendChild(note);
    }
    container.appendChild(fragment);
    if (stickToBottom) container.scrollTop = container.scrollHeight;
  }

  function renderStatus() {
    var pending = state.items.filter(function (item) {
      return item.status === "pending";
    });
    if (pending.length) {
      setStatus("desk", "다음 답변을 기다려요. (" + pending.length + "건 진행 중)");
    } else {
      setStatus("desk", "모든 답변이 도착했어요.");
    }
    if (state.lastSyncAt) {
      setStatus("room", "마지막 동기화 " + formatTime(state.lastSyncAt.toISOString()) + " · 28초마다 자동 갱신");
    }
  }

  function renderAll() {
    renderLog(el.deskLog, "아직 주고받은 내용이 없어요. 아래에 지시를 적어 보세요.");
    renderLog(el.roomLog, "아직 채팅 기록이 없어요. 비서실 지시 탭에서 첫 질문을 보내 보세요.");
    renderStatus();
  }

  // ------------------------------------------------------------------ sync
  function ackUnseen() {
    var ids = [];
    state.items.forEach(function (item) {
      if (!item.acked && !state.ackedLocal[item.id]) ids.push(item.id);
    });
    if (!ids.length) return;
    ids.forEach(function (id) {
      state.ackedLocal[id] = true;
    });
    api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } }).catch(function (err) {
      // 실패하면 다음 동기화에서 다시 시도
      ids.forEach(function (id) {
        delete state.ackedLocal[id];
      });
      handleApiError(err);
    });
  }

  function handleApiError(err) {
    if (err && err.status === 401) {
      logout("세션이 만료됐어요. 다시 로그인해 주세요.");
      return true;
    }
    return false;
  }

  function syncFeed(silent) {
    if (!state.token || state.syncing) return Promise.resolve();
    state.syncing = true;
    return api("/api/agent-chat/feed")
      .then(function (data) {
        state.items = Array.isArray(data.items) ? data.items : [];
        state.lastSyncAt = new Date();
        renderAll();
        ackUnseen();
      })
      .catch(function (err) {
        if (handleApiError(err)) return;
        if (!silent) setStatus("desk", err.message);
      })
      .then(function () {
        state.syncing = false;
      });
  }

  function startPolling() {
    stopPolling();
    var interval = state.tab === "desk" ? 25000 : 28000;
    state.timer = window.setInterval(function () {
      if (document.hidden) return;
      syncFeed(true);
    }, interval);
  }

  function stopPolling() {
    if (state.timer) window.clearInterval(state.timer);
    state.timer = null;
  }

  // ------------------------------------------------------------------ login
  function setLoginHint(text) {
    if (el.loginHint) el.loginHint.textContent = text;
  }

  function loginErrorMessage(err) {
    if (err && err.status === 403) return "허용되지 않은 계정이에요. 서버의 ALLOWED_EMAILS를 확인해 주세요.";
    if (err && err.status === 503) return "서버 환경변수가 아직 설정되지 않았어요. Render 설정을 확인해 주세요.";
    if (err && err.status === 401) return "Google 로그인 확인에 실패했어요. 다시 시도해 주세요.";
    return (err && err.message) || "로그인에 실패했어요.";
  }

  function showLogin() {
    if (el.loginView) el.loginView.hidden = false;
    if (el.mainView) el.mainView.hidden = true;
  }

  function showMain() {
    if (el.loginView) el.loginView.hidden = true;
    if (el.mainView) el.mainView.hidden = false;
    if (el.accountEmail) el.accountEmail.textContent = state.email || "";
  }

  function logoutLocal() {
    state.token = "";
    state.items = [];
    state.ackedLocal = {};
    state.lastSyncAt = null;
    writeStored(KEY_TOKEN, "");
    writeStored(KEY_EMAIL, "");
    stopPolling();
    showLogin();
    try {
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    } catch (e) {
      /* 무시 */
    }
  }

  function logout(message) {
    logoutLocal();
    setLoginHint("Google 계정으로 로그인하세요.");
    if (message) toast(message);
  }

  function streamTokenIssued(data) {
    state.token = data.token || data.session_token || "";
    state.email = data.email || "";
    writeStored(KEY_TOKEN, state.token);
    writeStored(KEY_EMAIL, state.email);
  }

  function handleCredential(response) {
    if (!response || !response.credential) return;
    setLoginHint("확인 중…");
    api("/api/auth/google", { method: "POST", body: { id_token: response.credential } })
      .then(function (data) {
        if (!data || (!data.token && !data.session_token)) throw new Error("세션 토큰을 받지 못했어요.");
        streamTokenIssued(data);
        setLoginHint("Google 계정으로 로그인하세요.");
        showMain();
        setStatus("desk", "로그인했어요. 지시를 보내면 답을 기다립니다.");
        startPolling();
        return syncFeed(false);
      })
      .catch(function (err) {
        logoutLocal();
        setLoginHint(loginErrorMessage(err));
      });
  }

  function initGoogle() {
    var issues = configIssues();
    if (issues.length) {
      setLoginHint("config.js에 " + issues.join(", ") + " 값을 채운 뒤 다시 열어 주세요.");
      return;
    }
    if (!(window.google && window.google.accounts && window.google.accounts.id)) return;
    window.google.accounts.id.initialize({
      client_id: CFG.GOOGLE_CLIENT_ID,
      callback: handleCredential,
      auto_select: false,
      cancel_on_tap_outside: true,
      use_fedcm_for_prompt: false
    });
    if (!el.gsiButton) return;
    el.gsiButton.innerHTML = "";
    window.google.accounts.id.renderButton(el.gsiButton, {
      type: "standard",
      theme: "outline",
      size: "large",
      shape: "pill",
      text: "signin_with",
      logo_alignment: "left",
      locale: "ko"
    });
    setLoginHint("Google 계정으로 로그인하세요. 허용된 계정만 들어올 수 있어요.");
  }

  function loadGoogleScript() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      initGoogle();
      return;
    }
    var script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = initGoogle;
    script.onerror = function () {
      setLoginHint("Google 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.");
    };
    document.head.appendChild(script);
  }

  // --------------------------------------------------------------- UI state
  function applyMode() {
    var meeting = state.mode === "meeting";
    if (el.turnsRow) el.turnsRow.hidden = !meeting;

    Array.prototype.forEach.call(document.querySelectorAll(".mode-btn"), function (btn) {
      var isActive = btn.getAttribute("data-mode") === state.mode;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    });

    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (pill) {
      var isActive = Number(pill.getAttribute("data-turns")) === state.turns;
      pill.classList.toggle("is-active", isActive);
      pill.setAttribute("aria-pressed", isActive ? "true" : "false");
    });

    var targetName =
      state.target === "muse" ? "메타 뮤즈" : state.target === GROUP_CALL.key ? "피클·메타 뮤즈" : "피클";
    if (el.deskInput) {
      el.deskInput.placeholder = meeting
        ? "회의로 이어갈 주제를 적어주세요 (예: 12월 공모전 전략)"
        : targetName + "에게 질문 · 이름을 부르면 그쪽으로 전달돼요 (@뮤즈 / 피클아 / @둘다)";
    }
    if (el.deskGuidance) {
      el.deskGuidance.textContent = meeting
        ? "🤝 " +
          state.turns +
          "턴 동안 메타 뮤즈 ↔ 피클 AI가 번갈아 답해요. 마지막 답이 오면 회의가 끝나요."
        : state.target === GROUP_CALL.key
        ? "피클과 메타 뮤즈에게 각각 한 번씩 보내요. 피클은 최대 5분, 뮤즈는 최대 1분 안에 답해요."
        : state.target === "pickle"
        ? "피클에게 한 번 묻고 답을 받아요(최대 5분). @뮤즈·@둘다처럼 이름을 부르면 그쪽으로 바로 가요."
        : "메타 뮤즈에게 한 번 묻고 답을 받아요(최대 1분). 피클아·@둘다처럼 이름을 부르면 그쪽으로 바로 가요.";
    }
  }

  function applyTarget(target) {
    state.target = target === "muse" || target === GROUP_CALL.key ? target : "pickle";
    Array.prototype.forEach.call(document.querySelectorAll(".chip[data-target]"), function (btn) {
      var isActive = btn.getAttribute("data-target") === state.target;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-pressed", isActive ? "true" : "false");
    });
    applyMode();
  }

  function setTab(tab) {
    state.tab = tab === "room" ? "room" : "desk";
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (btn) {
      var isActive = btn.getAttribute("data-tab") === state.tab;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-selected", isActive ? "true" : "false");
    });
    if (el.deskPanel) el.deskPanel.hidden = state.tab !== "desk";
    if (el.roomPanel) el.roomPanel.hidden = state.tab !== "room";
    startPolling();
    if (state.token) syncFeed(true);
  }

  function setTidy(tidy) {
    state.tidy = Boolean(tidy);
    if (el.filterTidy) el.filterTidy.classList.toggle("is-active", state.tidy);
    if (el.filterUndo) el.filterUndo.classList.toggle("is-active", !state.tidy);
    renderAll();
  }

  // ------------------------------------------------------------------- send
  function setSendingUi(busy) {
    state.sending = busy;
    if (!el.sendBtn) return;
    el.sendBtn.disabled = busy;
    el.sendBtn.textContent = busy ? "보내는 중" : "보내기";
  }

  // 입력하면서 부른 이름을 미리 체크 표시 (실제 전송은 보내기 때)
  function previewRoute(raw) {
    var call = detectCall(raw);
    Array.prototype.forEach.call(document.querySelectorAll(".chip[data-target]"), function (btn) {
      var key = btn.getAttribute("data-target");
      var on = false;
      if (call) {
        on = key === GROUP_CALL.key ? call.target === GROUP_CALL.key : call.targets.indexOf(key) >= 0;
      }
      btn.classList.toggle("is-preview", on);
    });
  }

  function clearRoutePreview() {
    Array.prototype.forEach.call(document.querySelectorAll(".chip.is-preview"), function (btn) {
      btn.classList.remove("is-preview");
    });
  }

  // 누구에게 보냈는지 입력창 아래에 남겨 둡니다. (상태 줄은 폴링이 덮어써서)
  function showRoute(targets) {
    if (!el.deskRoute) return;
    var icons = targets
      .map(function (key) {
        return avatarOf(key);
      })
      .join(" ");
    el.deskRoute.textContent = icons + " " + labelsOf(targets) + "에게 전달했어요";
    el.deskRoute.hidden = false;
  }

  // 1회 질문: 고른 대상(또는 부른 이름)에게 각각 1건씩
  function sendSingle(text, targets, call) {
    var label = labelsOf(targets);
    setSendingUi(true);
    setStatus("desk", label + "에게 전달하는 중…");

    var jobs = targets.map(function (key) {
      var agent = AGENT_BY_KEY[key];
      return api("/api/muse-chat/send", {
        method: "POST",
        body: { message: text, source: (agent && agent.source) || "web", meeting_turns: 1 }
      }).then(
        function () {
          return { key: key, ok: true };
        },
        function (err) {
          return { key: key, ok: false, error: err };
        }
      );
    });

    Promise.all(jobs)
      .then(function (results) {
        var okKeys = [];
        var failed = [];
        results.forEach(function (result) {
          if (result.ok) okKeys.push(result.key);
          else failed.push(result);
        });

        if (okKeys.length) {
          if (el.deskInput) el.deskInput.value = "";
          clearRoutePreview();
        }

        if (!failed.length) {
          showRoute(okKeys);
          setStatus(
            "desk",
            okKeys.length > 1
              ? labelsOf(okKeys) + "에게 각각 전달했어요. 두 답변을 기다려요."
              : labelsOf(okKeys) + "에게 전달했어요. 다음 답변을 기다려요."
          );
          if (call) toast(avatarOf(call.target) + " " + labelsOf(okKeys) + "에게 보냈어요");
          return syncFeed(true);
        }

        var firstError = failed[0].error;
        if (!okKeys.length && handleApiError(firstError)) return undefined;
        if (okKeys.length) {
          showRoute(okKeys);
          setStatus(
            "desk",
            labelsOf(okKeys) +
              "에는 전달했지만 " +
              labelsOf(
                failed.map(function (r) {
                  return r.key;
                })
              ) +
              "에는 실패했어요: " +
              firstError.message
          );
        } else {
          setStatus("desk", firstError.message);
        }
        return undefined;
      })
      .catch(function (err) {
        if (!handleApiError(err)) setStatus("desk", err.message);
      })
      .then(function () {
        setSendingUi(false);
      });
  }

  // 자동 회의: 기존과 같은 규격(서버가 source를 agent-room으로 잡고 교대 진행)
  function sendMeeting(text) {
    var payload = {
      message: text,
      source: state.target === "pickle" ? "pickle" : "web",
      meeting_turns: state.turns
    };

    setSendingUi(true);
    setStatus("desk", "전달하는 중…");

    api("/api/muse-chat/send", { method: "POST", body: payload })
      .then(function () {
        if (el.deskInput) el.deskInput.value = "";
        clearRoutePreview();
        setStatus(
          "desk",
          state.turns + "턴 회의를 시작했어요 (피클 ↔ 메타 뮤즈). 다음 답변을 기다려요."
        );
        return syncFeed(true);
      })
      .catch(function (err) {
        if (handleApiError(err)) return;
        setStatus("desk", err.message);
      })
      .then(function () {
        setSendingUi(false);
      });
  }

  function sendDesk(event) {
    if (event) event.preventDefault();
    if (state.sending) return;
    var raw = (el.deskInput && el.deskInput.value ? el.deskInput.value : "").trim();
    if (!raw) {
      setStatus("desk", "보낼 내용을 먼저 적어주세요.");
      if (el.deskInput) el.deskInput.focus();
      return;
    }

    var call = detectCall(raw);
    var text = raw;
    if (call && call.leading) {
      // 앞에서 부른 이름은 메시지에서 빼고 보냅니다. ("피클아 …" → "…")
      text = call.rest;
      if (!text) {
        setStatus("desk", "부른 이름 뒤에 보낼 내용을 함께 적어 주세요.");
        if (el.deskInput) el.deskInput.focus();
        return;
      }
    }

    if (call) applyTarget(call.target);

    if (state.mode === "meeting") {
      sendMeeting(text);
      return;
    }

    var targets = call ? call.targets.slice() : targetsOf(state.target);
    sendSingle(text, targets, call);
  }

  // -------------------------------------------------------------- bootstrap
  function cacheElements() {
    el.loginView = $("login-view");
    el.mainView = $("main-view");
    el.loginHint = $("login-hint");
    el.gsiButton = $("gsi-button");
    el.accountEmail = $("account-email");
    el.logoutBtn = $("logout-btn");
    el.deskPanel = $("tab-desk");
    el.roomPanel = $("tab-room");
    el.deskLog = $("desk-log");
    el.roomLog = $("room-log");
    el.deskForm = $("desk-form");
    el.deskInput = $("desk-input");
    el.deskGuidance = $("desk-guidance");
    el.deskRoute = $("desk-route");
    el.deskStatus = $("desk-status");
    el.roomStatus = $("room-status");
    el.turnsRow = $("turns-row");
    el.sendBtn = $("send-btn");
    el.filterTidy = $("filter-tidy");
    el.filterUndo = $("filter-undo");
    el.toast = $("toast");
  }

  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (btn) {
      btn.addEventListener("click", function () {
        setTab(btn.getAttribute("data-tab"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll(".chip[data-target]"), function (btn) {
      btn.addEventListener("click", function () {
        applyTarget(btn.getAttribute("data-target"));
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll(".mode-btn"), function (btn) {
      btn.addEventListener("click", function () {
        state.mode = btn.getAttribute("data-mode") === "meeting" ? "meeting" : "single";
        applyMode();
      });
    });

    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (pill) {
      pill.addEventListener("click", function () {
        state.turns = clampTurns(pill.getAttribute("data-turns"));
        writeStored(KEY_TURNS, state.turns);
        applyMode();
      });
    });

    if (el.deskForm) el.deskForm.addEventListener("submit", sendDesk);
    if (el.deskInput) {
      el.deskInput.addEventListener("input", function () {
        previewRoute(el.deskInput.value);
      });
    }
    if (el.logoutBtn) el.logoutBtn.addEventListener("click", function () {
      logout("로그아웃했어요.");
    });
    if (el.filterTidy) el.filterTidy.addEventListener("click", function () {
      setTidy(true);
    });
    if (el.filterUndo) el.filterUndo.addEventListener("click", function () {
      setTidy(false);
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden && state.token) syncFeed(true);
    });
  }

  function boot() {
    cacheElements();
    bindEvents();

    state.token = readStored(KEY_TOKEN);
    state.email = readStored(KEY_EMAIL);
    state.turns = clampTurns(readStored(KEY_TURNS) || 4);
    applyTarget("pickle");
    applyMode();
    setTidy(false);

    if (state.token) {
      showMain();
      syncFeed(false);
      startPolling();
    } else {
      showLogin();
    }

    var issues = configIssues();
    if (issues.length) {
      setLoginHint("config.js에 " + issues.join(", ") + " 값을 채운 뒤 다시 열어 주세요.");
      return;
    }
    loadGoogleScript();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
