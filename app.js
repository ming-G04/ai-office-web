/* AI 비서실 웹 대시보드
 * - Google Identity Services 로그인 게이트 (세션 토큰은 sessionStorage에만 보관)
 * - 보조 로그인: 인앱 브라우저에서 Google 로그인이 막힐 때 릴레이 공용 키(RELAY_SHARED_KEY)로 입장
 *   (키는 화면에서 입력받아 X-API-Key로만 보내고, 코드·config.js에는 절대 넣지 않습니다)
 * - 탭 1 비서실 지시: 클릭 없이 부른 이름으로 대상 결정(얘들아 → 전원, 피클아·@뮤즈 → 그 AI만),
 *   입력창 위 칩이 지금 어디로 가는지 실시간 표시, 25초 폴링, 화면 표시 즉시 ack
 * - 탭 2 에이전트 채팅방: 28초마다 /api/agent-chat/feed 동기화, 말풍선 대화
 * - 같은 group_id로 보낸 질문은 내 말풍선 1개 + 각자 답장으로 묶어서 그립니다.
 * - ⚙ 설정에서 피클·뮤즈 부르는 이름(별명)을 바꿀 수 있습니다(localStorage).
 * - 비밀값은 config.js에도, 코드에도 두지 않습니다. (서버 키는 릴레이에만)
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var KEY_TOKEN = "ai_office_token";
  var KEY_EMAIL = "ai_office_email";
  var KEY_TURNS = "ai_office_meeting_turns";
  var KEY_RELAY_KEY = "ai_office_relay_key";
  var KEY_SETTINGS = "ai_office_settings";

  // 부르는 이름(별명) 기본값. ⚙ 설정에서 바꾸면 화면 표시·호칭 인식이 함께 따라갑니다.
  var DEFAULT_SETTINGS = { names: { pickle: "", muse: "" }, defaultTarget: "both" };

  // ------------------------------------------------------------ 참여자 목록
  // 다른 AI(클로드·제미나이·GPT 등)를 붙일 때는 AGENTS에 한 덩어리만 추가하면
  // 이름 인식·대상 표시 칩·전송까지 같이 따라옵니다.
  //   key     : 화면·상태에서 쓰는 이름 (별명 저장 키, group_id 계산 기준)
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
      short: "뮤즈",
      avatar: "🪄",
      source: "web",
      aliases: ["메타 뮤즈", "메타뮤즈", "뮤즈", "muse"]
    }
  ];

  // 여러 AI를 한꺼번에 부르는 말 ("얘들아" → 전원)
  var GROUP_CALL = {
    key: "both",
    short: "모두",
    avatar: "🍼🪄",
    aliases: [
      "얘들아",
      "얘들",
      "애들아",
      "애들",
      "다들",
      "모두들",
      "모두",
      "전부",
      "전원",
      "전체",
      "여러분",
      "둘 다",
      "둘다",
      "both",
      "all"
    ]
  };

  var AGENT_BY_KEY = {};
  AGENTS.forEach(function (agent) {
    AGENT_BY_KEY[agent.key] = agent;
  });

  // "나" 말풍선 아바타. 상대 이름은 state.settings.names에서 읽습니다.
  var ME = { name: "나", avatar: "🙂" };

  var state = {
    token: "",
    email: "",
    authMode: "",
    relayKey: "",
    keyChecking: false,
    tab: "desk",
    mode: "single",
    turns: 8,
    settings: { names: { pickle: "", muse: "" }, defaultTarget: "both" },
    routeOverride: null,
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

  function readLocal(key) {
    try {
      return window.localStorage.getItem(key) || "";
    } catch (e) {
      return "";
    }
  }

  function writeLocal(key, value) {
    try {
      if (value) window.localStorage.setItem(key, String(value));
      else window.localStorage.removeItem(key);
    } catch (e) {
      /* 저장이 막힌 브라우저에서는 이번 방문에만 쓰고 넘어감 */
    }
  }

  // 공용 키 보관: 체크하면 localStorage(앱을 다시 열어도 유지), 아니면 sessionStorage(탭을 닫으면 삭제)
  function savedRelayKey() {
    return readLocal(KEY_RELAY_KEY) || readStored(KEY_RELAY_KEY) || "";
  }

  function saveRelayKey(key, persist) {
    clearSavedRelayKey();
    if (!key) return;
    if (persist) writeLocal(KEY_RELAY_KEY, key);
    else writeStored(KEY_RELAY_KEY, key);
  }

  function clearSavedRelayKey() {
    writeLocal(KEY_RELAY_KEY, "");
    writeStored(KEY_RELAY_KEY, "");
  }

  // ------------------------------------------------------ 이름 호출 인식
  function escapeRe(text) {
    return String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  var ALIAS_TARGET = {};
  var CALL_ENTRIES = [];
  var CALL_RE = null;

  // ------------------------------------------------------------ 이름(별명)
  function nicknameOf(key) {
    var names = (state.settings && state.settings.names) || {};
    return String(names[key] || "").trim();
  }

  /** 말풍선 머리말의 이름: 별명이 있으면 별명, 없으면 기본 이름("피클 AI") */
  function nameOf(key) {
    if (key === "me") return ME.name;
    var nick = nicknameOf(key);
    if (nick) return nick;
    var agent = AGENT_BY_KEY[key];
    return agent ? agent.name : "선택한 대상";
  }

  /** 부르는 이름·안내 문구에 쓰는 짧은 이름: 별명 > 기본 짧은 이름("피클") */
  function callNameOf(key) {
    if (key === "me") return ME.name;
    var nick = nicknameOf(key);
    if (nick) return nick;
    var agent = AGENT_BY_KEY[key];
    return agent ? agent.short : "선택한 대상";
  }

  function avatarName(key) {
    if (key === "me") return ME.avatar;
    var agent = AGENT_BY_KEY[key];
    return agent ? agent.avatar : "💬";
  }

  /**
   * 부른 이름 목록을 다시 만듭니다. 별명을 바꾸면 이 함수를 부르면
   * 화면 표시와 호칭 인식이 동시에 새 이름을 따릅니다. 예전 기본 이름도
   * 계속 알아듣도록 함께 남겨 둡니다(바꾼 뒤에도 "피클아"가 통하게).
   */
  function buildCallIndex() {
    var list = [];
    var seen = {};
    AGENTS.forEach(function (agent) {
      var names = [];
      var nick = nicknameOf(agent.key);
      if (nick) names.push(nick);
      agent.aliases.forEach(function (alias) {
        names.push(alias);
      });
      names.forEach(function (alias) {
        var low = String(alias || "").toLowerCase();
        if (!low || seen[low]) return;
        seen[low] = true;
        list.push({ target: agent.key, alias: String(alias) });
      });
    });
    GROUP_CALL.aliases.forEach(function (alias) {
      var low = String(alias || "").toLowerCase();
      if (!low || seen[low]) return;
      seen[low] = true;
      list.push({ target: GROUP_CALL.key, alias: String(alias) });
    });
    list.sort(function (a, b) {
      return b.alias.length - a.alias.length;
    });
    ALIAS_TARGET = {};
    list.forEach(function (entry) {
      ALIAS_TARGET[entry.alias.toLowerCase()] = entry.target;
    });
    CALL_ENTRIES = list;
    CALL_RE = new RegExp(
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
  }

  function targetsOf(target) {
    if (target === GROUP_CALL.key) {
      return AGENTS.map(function (agent) {
        return agent.key;
      });
    }
    return [AGENT_BY_KEY[target] ? target : AGENTS[0].key];
  }

  function labelsOf(keys) {
    return (keys || []).map(callNameOf).join("·");
  }

  function avatarOf(target) {
    if (target === GROUP_CALL.key) return GROUP_CALL.avatar;
    return avatarName(target);
  }

  /**
   * 입력문에서 부른 이름을 찾습니다.
   * - 맨 앞에서 부른 이름은 그대로 인식: "@뮤즈 …", "피클아 …", "얘들아 …"
   * - 문장 중간은 @를 붙였거나 호격(아/야/님/에게)을 붙인 경우만 인식해
   *   "뮤즈에서 만든 영상"·"작업은 모두 끝냈어" 같은 말을 잘못 알아듣지 않게 합니다.
   * @returns {{target:string, targets:string[], token:string, rest:string, leading:boolean}|null}
   */
  function detectCall(raw) {
    var text = String(raw || "").replace(/^\s+/, "");
    if (!text || !CALL_RE) return null;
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

  /** 지금 입력문이 어디로 가는지: 불린 이름 > 직접 고른 대상 > 설정된 기본 대상 */
  function routeOf(raw) {
    var call = detectCall(raw);
    if (call) return { targets: call.targets.slice(), call: call, source: "call" };
    if (state.routeOverride) return { targets: targetsOf(state.routeOverride), call: null, source: "pick" };
    return { targets: targetsOf(state.settings.defaultTarget), call: null, source: "default" };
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
    if (state.authMode === "key" && state.relayKey) {
      // 공용 키 입장: 세션 토큰 대신 키를 X-API-Key로 보냅니다(릴레이가 두 방식을 모두 받습니다).
      headers["X-API-Key"] = state.relayKey;
    } else if (state.token) {
      headers.Authorization = "Bearer " + state.token;
    }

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
                var unauthorized = new Error(
                  state.authMode === "key"
                    ? "공용 키가 거부됐어요. 다시 입력해 주세요."
                    : "세션이 만료됐어요. 다시 로그인해 주세요."
                );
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
    avatar.textContent = avatarName(who);

    var body = document.createElement("div");
    body.className = "msg-body";

    var meta = document.createElement("div");
    meta.className = "msg-meta";
    var name = document.createElement("span");
    name.className = "msg-name";
    name.textContent = nameOf(who);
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
      "🤝 회의 " + item.turn_index + "/" + item.max_turns + " · " + nameOf(speakerOf(item)) + "에게 전달 중";
    return node;
  }

  function speakerLabel(source) {
    return nameOf(source === "pickle" ? "pickle" : "muse");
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

  /** 한 질문을 여러 AI에게 보낸 묶음(group_id)을 하나의 블록으로 만듭니다. */
  function blockOf(item) {
    return { kind: "item", id: item.id, items: [item] };
  }

  function buildBlocks(items) {
    var blocks = [];
    var byGroup = {};
    (items || []).forEach(function (item) {
      var gid = item.group_id;
      if (!gid) {
        blocks.push(blockOf(item));
        return;
      }
      var block = byGroup[gid];
      if (!block) {
        block = { kind: "group", id: "group:" + gid, groupId: gid, items: [] };
        byGroup[gid] = block;
        blocks.push(block);
      }
      block.items.push(item);
    });
    return blocks;
  }

  /** 묶음: 내 질문 말풍선 1개 + 그 아래 각자 답장(대기 중이면 타이핑) */
  function groupNodes(block) {
    var nodes = [];
    var members = block.items;
    var question = members[0];
    nodes.push(
      messageRow("me", "me", {
        text: question.message,
        time: formatTime(question.created_at)
      })
    );

    var thread = document.createElement("div");
    thread.className = "reply-thread";
    members.forEach(function (member) {
      var speaker = speakerOf(member);
      var reply = null;
      if (member.reply) {
        reply = messageRow("them", speaker, {
          text: member.reply,
          time: formatTime(member.replied_at)
        });
      } else if (member.status === "pending") {
        reply = messageRow("them", speaker, { pending: true, time: "" });
      }
      if (reply) {
        reply.classList.add("is-group-reply");
        thread.appendChild(reply);
      }
    });
    if (thread.childNodes.length) nodes.push(thread);
    return nodes;
  }

  function blockNodes(block) {
    return block.kind === "group" ? groupNodes(block) : itemNodes(block.items[0]);
  }

  function visibleBlocks() {
    var blocks = buildBlocks(state.items);
    if (!state.tidy) return blocks;
    var keep = {};
    blocks.forEach(function (block) {
      var waiting = block.items.some(function (item) {
        return item.status === "pending";
      });
      if (waiting) keep[block.id] = true;
    });
    blocks.slice(-6).forEach(function (block) {
      keep[block.id] = true;
    });
    return blocks.filter(function (block) {
      return keep[block.id];
    });
  }

  function renderLog(container, emptyText) {
    if (!container) return;
    // 다시 그려도 읽던 자리를 지키도록 스크롤 위치를 기억합니다.
    // 바닥 근처였을 때만 따라 내려가고, 위로 올려 읽는 중이면 그 자리에 그대로 둡니다.
    var prevTop = container.scrollTop;
    var distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    var stickToBottom = distanceFromBottom < 120;
    container.innerHTML = "";
    var blocks = visibleBlocks();
    if (!blocks.length) {
      container.appendChild(emptyNode(emptyText));
      return;
    }
    var fragment = document.createDocumentFragment();
    blocks.forEach(function (block) {
      blockNodes(block).forEach(function (node) {
        fragment.appendChild(node);
      });
    });
    if (state.tidy && state.items.length > blocks.length) {
      var note = document.createElement("p");
      note.className = "filter-note";
      note.textContent = "최근 대화만 접어서 보는 중이에요 · 되돌리기로 전체를 볼 수 있어요";
      fragment.appendChild(note);
    }
    container.appendChild(fragment);
    if (stickToBottom) {
      container.scrollTop = container.scrollHeight;
    } else {
      // 새 메시지는 아래에만 붙으므로 같은 scrollTop이면 보던 대화가 그대로 눈에 남습니다.
      var maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      container.scrollTop = Math.max(0, Math.min(maxTop, prevTop));
    }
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
      if (state.authMode === "key") {
        logoutKey("공용 키가 거부됐어요. 키를 다시 확인해 주세요.");
      } else {
        logout("세션이 만료됐어요. 다시 로그인해 주세요.");
      }
      return true;
    }
    return false;
  }

  function syncFeed(silent) {
    if (!state.authMode || state.syncing) return Promise.resolve();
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

  // ------------------------------------------------- 공용 키 보조 로그인
  // 인앱 브라우저(뮤즈 WebView 등)에서 accounts.google.com이 하얀 화면으로 멈출 때의 우회로.
  // 키 값은 사용자가 직접 입력하고, 코드에는 절대 들어가지 않습니다.
  function setKeyHint(text, tone) {
    if (!el.keyHint) return;
    el.keyHint.textContent = text || "";
    if (el.keyHint.classList) {
      el.keyHint.classList.toggle("is-error", tone === "error");
      el.keyHint.classList.toggle("is-ok", tone === "ok");
    }
  }

  function setKeyFormOpen(open) {
    if (el.keyForm) el.keyForm.hidden = !open;
    if (el.keyToggle) el.keyToggle.setAttribute("aria-expanded", open ? "true" : "false");
    if (open && el.keyInput) {
      try {
        el.keyInput.focus();
      } catch (e) {
        /* 일부 인앱 브라우저는 focus를 막아도 그냥 진행 */
      }
    }
  }

  function setKeyBusy(busy) {
    if (el.keySubmit) {
      el.keySubmit.disabled = Boolean(busy);
      el.keySubmit.textContent = busy ? "확인 중…" : "입장";
    }
    if (el.keyInput) el.keyInput.disabled = Boolean(busy);
  }

  /**
   * 키가 실제로 통하는지 /api/muse-chat/signal로 먼저 확인합니다.
   * (읽기만 하는 엔드포인트라 메시지를 만들거나 ACK를 바꾸지 않습니다.)
   */
  function verifyRelayKey(key) {
    var base = baseUrl();
    if (!base) return Promise.reject(new Error("config.js의 RELAY_BASE_URL을 채워 주세요."));

    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller
      ? window.setTimeout(function () {
          controller.abort();
        }, 16000)
      : null;

    return fetch(base + "/api/muse-chat/signal", {
      method: "GET",
      headers: { Accept: "application/json", "X-API-Key": key },
      cache: "no-store",
      signal: controller ? controller.signal : undefined
    }).then(
      function (res) {
        if (timer) window.clearTimeout(timer);
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (res.status === 401) {
              var wrong = new Error(
                "공용 키가 맞지 않아요. 금고의 RELAY_SHARED_KEY 값을 그대로 붙여넣어 주세요."
              );
              wrong.status = 401;
              throw wrong;
            }
            if (!res.ok) {
              var message =
                res.status === 429
                  ? "요청이 너무 잦아요. 1분 뒤에 다시 눌러 주세요."
                  : (data && data.detail) || "키 확인에 실패했어요 (" + res.status + ")";
              var err = new Error(message);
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
            ? "서버 응답이 없어요. 잠시 뒤 다시 시도해 주세요."
            : "릴레이 서버에 연결하지 못했어요. 주소와 네트워크를 확인해 주세요.";
        throw new Error(message);
      }
    );
  }

  function enterWithKey(key, persist) {
    state.authMode = "key";
    state.relayKey = key;
    state.token = "";
    state.email = "🔑 공용 키";
    saveRelayKey(key, persist);
    if (el.keyInput) el.keyInput.value = "";
    setKeyHint("공용 키로 입장했어요.", "ok");
    showMain();
    setStatus("desk", "공용 키로 입장했어요. 지시를 보내면 답을 기다립니다.");
    startPolling();
    return syncFeed(false);
  }

  function logoutKey(message) {
    logoutLocal();
    setLoginHint("Google 계정으로 로그인하거나, 아래 공용 키로 들어올 수 있어요.");
    setKeyFormOpen(true);
    setKeyHint(message || "", message ? "error" : "");
    if (message) toast(message);
  }

  function handleKeySubmit(event) {
    if (event) event.preventDefault();
    if (state.keyChecking) return;

    var key = (el.keyInput && el.keyInput.value ? el.keyInput.value : "").trim();
    var persist = !el.keyRemember || el.keyRemember.checked;
    if (!key) {
      setKeyHint("공용 키를 입력해 주세요.", "error");
      if (el.keyInput) el.keyInput.focus();
      return;
    }

    state.keyChecking = true;
    setKeyBusy(true);
    setKeyHint("키를 확인하는 중…");

    verifyRelayKey(key)
      .then(function () {
        return enterWithKey(key, persist);
      })
      .catch(function (err) {
        setKeyHint((err && err.message) || "입장에 실패했어요.", "error");
        if (el.keyInput) {
          el.keyInput.value = "";
          try {
            el.keyInput.focus();
          } catch (e) {
            /* 무시 */
          }
        }
      })
      .then(function () {
        state.keyChecking = false;
        setKeyBusy(false);
      });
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
    state.authMode = "";
    state.relayKey = "";
    state.items = [];
    state.ackedLocal = {};
    state.lastSyncAt = null;
    writeStored(KEY_TOKEN, "");
    writeStored(KEY_EMAIL, "");
    clearSavedRelayKey();
    if (el.accountEmail) el.accountEmail.textContent = "";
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
    setKeyHint("");
    setLoginHint("Google 계정으로 로그인하세요.");
    if (message) toast(message);
  }

  function streamTokenIssued(data) {
    state.authMode = "google";
    state.relayKey = "";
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
    if (!(window.google && window.google.accounts && window.google.accounts.id)) {
      setLoginHint("Google 로그인을 불러오지 못했어요. 앱 안 브라우저라면 아래 공용 키로 들어가 주세요.");
      setKeyFormOpen(true);
      return;
    }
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
      setLoginHint("Google 로그인 스크립트를 불러오지 못했어요. 앱 안 브라우저라면 아래 공용 키로 들어가 주세요.");
      setKeyFormOpen(true);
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

    if (el.deskInput) {
      el.deskInput.placeholder = meeting
        ? "회의로 이어갈 주제를 적어주세요 (예: 12월 공모전 전략)"
        : "'" + callNameOf("pickle") + "아 …' 그 AI에게 · '얘들아 …' 둘 다에게";
    }
    if (el.deskGuidance) {
      el.deskGuidance.textContent = meeting
        ? "🤝 " +
          state.turns +
          "턴 동안 " +
          labelsOf(["muse", "pickle"]) +
          "가 번갈아 답해요. 마지막 답이 오면 회의가 끝나요."
        : "클릭 없이 이름만 불러 주세요. '" +
          callNameOf("pickle") +
          "아'·'@" +
          callNameOf("muse") +
          "' 하면 그 AI에게만, '얘들아'·'다들' 하면 " +
          labelsOf(["pickle", "muse"]) +
          " 모두에게 가요.";
    }
    updateRouteChip();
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
    if (state.authMode) syncFeed(true);
  }

  function setTidy(tidy) {
    state.tidy = Boolean(tidy);
    if (el.filterTidy) el.filterTidy.classList.toggle("is-active", state.tidy);
    if (el.filterUndo) el.filterUndo.classList.toggle("is-active", !state.tidy);
    renderAll();
  }

  // ------------------------------------------------------- 대상 표시 칩(호칭)
  /** 입력창 위 칩: 지금 이 글이 누구에게 가는지 실시간으로 보여 줍니다. */
  function updateRouteChip() {
    if (!el.routeChip) return;
    var raw = el.deskInput ? el.deskInput.value : "";
    var route = routeOf(raw);
    var label;
    if (state.mode === "meeting") {
      label = "→ " + state.turns + "턴 회의 · " + labelsOf(["muse", "pickle"]);
    } else if (route.source === "call") {
      label =
        "→ " +
        (route.targets.length > 1 ? "둘 다 불러서 " : "") +
        labelsOf(route.targets) +
        "에게";
    } else if (route.source === "pick") {
      label = "→ " + labelsOf(route.targets) + "에게 (직접 고름)";
    } else {
      label = "→ " + labelsOf(route.targets) + "에게";
    }
    el.routeChip.textContent = label;
    el.routeChip.classList.toggle("is-picked", route.source === "pick");
    el.routeChip.classList.toggle("is-call", route.source === "call");
    el.routeChip.disabled = state.mode === "meeting";

    Array.prototype.forEach.call(document.querySelectorAll(".route-opt"), function (btn) {
      var key = btn.getAttribute("data-route");
      var active = key === "auto" ? !state.routeOverride : key === state.routeOverride;
      btn.classList.toggle("is-active", active && route.source !== "call");
      btn.setAttribute("aria-pressed", active && route.source !== "call" ? "true" : "false");
    });
    if (el.routeHint) {
      el.routeHint.textContent =
        route.source === "call"
          ? "이름을 불렀으니 그 이름이 우선이에요. 다른 곳으로 보내려면 이름을 지우고 고르세요."
          : "이름을 부르면 여기서 고른 것보다 이름이 우선이에요.";
    }
  }

  /** 칩을 누르면 나오는 작은 선택지(자동/피클/뮤즈/둘 다). 이름이 바뀌면 다시 그립니다. */
  function renderRouteMenu() {
    if (!el.routeMenu) return;
    el.routeMenu.innerHTML = "";
    var options = [{ key: "auto", label: "이름대로 (자동)" }];
    AGENTS.forEach(function (agent) {
      options.push({ key: agent.key, label: callNameOf(agent.key) + "만" });
    });
    options.push({ key: GROUP_CALL.key, label: labelsOf(["pickle", "muse"]) + " 둘 다" });

    options.forEach(function (option) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "route-opt";
      btn.setAttribute("data-route", option.key);
      btn.setAttribute("aria-pressed", "false");
      btn.textContent = option.label;
      btn.addEventListener("click", function () {
        state.routeOverride = option.key === "auto" ? null : option.key;
        setRouteMenuOpen(false);
        updateRouteChip();
        if (el.deskInput) el.deskInput.focus();
      });
      el.routeMenu.appendChild(btn);
    });

    var hint = document.createElement("p");
    hint.className = "route-hint";
    el.routeMenu.appendChild(hint);
    el.routeHint = hint;
    updateRouteChip();
  }

  function setRouteMenuOpen(open) {
    if (!el.routeMenu) return;
    el.routeMenu.hidden = !open;
    if (el.routeChip) el.routeChip.setAttribute("aria-expanded", open ? "true" : "false");
  }

  // ------------------------------------------------------------------- send
  function setSendingUi(busy) {
    state.sending = busy;
    if (!el.sendBtn) return;
    el.sendBtn.disabled = busy;
    el.sendBtn.textContent = busy ? "보내는 중" : "보내기";
  }

  function newGroupId() {
    return (
      "grp_" +
      Date.now().toString(36) +
      Math.random().toString(36).slice(2, 8)
    );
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

  // 1회 질문: 부른 이름(또는 고른 대상)에게 1건씩. 여러 명이면 같은 group_id로 묶어
  // 화면에서 내 말풍선 1개 + 각자 답장으로 보입니다.
  function sendSingle(text, targets, call, groupId) {
    var label = labelsOf(targets);
    setSendingUi(true);
    setStatus("desk", label + "에게 전달하는 중…");

    var jobs = targets.map(function (key) {
      var agent = AGENT_BY_KEY[key];
      var body = { message: text, source: (agent && agent.source) || "web", meeting_turns: 1 };
      if (groupId) body.group_id = groupId;
      return api("/api/muse-chat/send", {
        method: "POST",
        body: body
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
          updateRouteChip();
        }

        if (!failed.length) {
          showRoute(okKeys);
          setStatus(
            "desk",
            okKeys.length > 1
              ? labelsOf(okKeys) + "에게 한 번에 물었어요. 한 말풍선 아래에 답이 달려요."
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
      meeting_turns: state.turns
    };

    setSendingUi(true);
    setStatus("desk", "전달하는 중…");

    api("/api/muse-chat/send", { method: "POST", body: payload })
      .then(function () {
        if (el.deskInput) el.deskInput.value = "";
        updateRouteChip();
        setStatus(
          "desk",
          state.turns + "턴 회의를 시작했어요 (" + labelsOf(["pickle", "muse"]) + "). 다음 답변을 기다려요."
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
    if (call && call.leading && call.rest) {
      // 앞에서 부른 이름은 메시지에서 빼고 보냅니다. ("피클아 …" → "…", 이름만 단독이면 그대로 전송)
      text = call.rest;
    }

    if (/(회의\s*(하자|해|열|시작)|아이디어|토론\s*(하자|해)|브레인스토밍)/.test(text)) {
      sendMeeting(text);
      return;
    }

    var route = routeOf(raw);
    var groupId = route.targets.length > 1 ? newGroupId() : null;
    sendSingle(text, route.targets.slice(), call, groupId);
  }

  // ---------------------------------------------------------------- settings
  function sanitizeName(value) {
    return String(value || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 8);
  }

  /** 자기 기본 이름과 같은 값은 굳이 저장하지 않습니다(기본값과 같은 상태). */
  function asNickname(name, key) {
    if (!name) return "";
    var agent = AGENT_BY_KEY[key];
    if (!agent) return name;
    var low = name.toLowerCase();
    var base = [agent.short, agent.name].concat(agent.aliases);
    var same = base.some(function (alias) {
      return String(alias).toLowerCase() === low;
    });
    return same ? "" : name;
  }

  function normalizeSettings(raw) {
    var names = { pickle: "", muse: "" };
    var defaultTarget = "both";
    if (raw && typeof raw === "object") {
      var given = raw.names || {};
      names.pickle = asNickname(sanitizeName(given.pickle), "pickle");
      names.muse = asNickname(sanitizeName(given.muse), "muse");
      var dt = raw.defaultTarget || raw.default_target;
      if (dt === "pickle" || dt === "muse" || dt === "both") defaultTarget = dt;
    }
    if (names.pickle && names.muse && names.pickle.toLowerCase() === names.muse.toLowerCase()) {
      names.muse = "";
    }
    return { names: names, defaultTarget: defaultTarget };
  }

  function loadSettings() {
    var raw = readLocal(KEY_SETTINGS);
    var parsed = null;
    if (raw) {
      try {
        parsed = JSON.parse(raw);
      } catch (e) {
        parsed = null;
      }
    }
    state.settings = normalizeSettings(parsed);
    state.routeOverride = null;
  }

  function saveSettings(next) {
    var clean = normalizeSettings(next);
    state.settings = clean;
    var isDefault =
      !clean.names.pickle && !clean.names.muse && clean.defaultTarget === DEFAULT_SETTINGS.defaultTarget;
    writeLocal(KEY_SETTINGS, isDefault ? "" : JSON.stringify(clean));
    applySettings();
  }

  function applySettings() {
    buildCallIndex();
    renderRouteMenu();
    applyMode();
    renderAll();
  }

  function validateName(value, key, otherKey) {
    var name = String(value || "").trim();
    if (!name) return "";
    if (name.length > 8) return "이름은 8자까지 쓸 수 있어요.";
    if (/\s/.test(name)) return "띄어쓰기 없이 한 단어로 적어 주세요.";
    if (/[@:,.;!?~]/.test(name)) return "@·:·, 같은 기호는 이름에 넣을 수 없어요.";
    var low = name.toLowerCase();
    var isGroupWord = GROUP_CALL.aliases.some(function (alias) {
      return String(alias).toLowerCase() === low;
    });
    if (isGroupWord) return "전체를 부르는 말(\"얘들아\" 같은)은 이름으로 쓸 수 없어요.";
    var other = AGENT_BY_KEY[otherKey];
    if (other) {
      if (low === nicknameOf(otherKey).toLowerCase()) return "같은 이름을 둘 다에 쓸 수는 없어요.";
      var taken = [other.short, other.name].concat(other.aliases).some(function (alias) {
        return String(alias).toLowerCase() === low;
      });
      if (taken) return "다른 AI를 부르는 이름이에요.";
    }
    if (AGENT_BY_KEY[key]) {
      var sameKey = [AGENT_BY_KEY[key].short, AGENT_BY_KEY[key].name].concat(AGENT_BY_KEY[key].aliases);
      // 자기 기본 이름은 그대로 두는 것과 같으니 저장하지 않습니다.
      if (sameKey.some(function (alias) {
        return String(alias).toLowerCase() === low;
      })) return "";
    }
    return "";
  }

  function setSettingsError(text) {
    if (!el.settingsError) return;
    el.settingsError.textContent = text || "";
    el.settingsError.hidden = !text;
  }

  function openSettings() {
    if (!el.settings) return;
    if (el.namePickle) el.namePickle.value = nicknameOf("pickle");
    if (el.nameMuse) el.nameMuse.value = nicknameOf("muse");
    if (el.defaultTarget) el.defaultTarget.value = state.settings.defaultTarget;
    if (el.settingsDefaultHint) {
      el.settingsDefaultHint.textContent =
        "아무 이름도 부르지 않았을 때 " + (state.settings.defaultTarget === "both" ? "둘 다에게" : callNameOf(state.settings.defaultTarget) + "에게") + " 가요.";
    }
    setSettingsError("");
    el.settings.hidden = false;
    if (el.namePickle) {
      try {
        el.namePickle.focus();
      } catch (e) {
        /* 인앱 브라우저에서 focus가 막혀도 진행 */
      }
    }
  }

  function closeSettings() {
    if (el.settings) el.settings.hidden = true;
    setSettingsError("");
  }

  function handleSettingsSave(event) {
    if (event) event.preventDefault();
    var pickleName = el.namePickle ? el.namePickle.value.trim() : "";
    var museName = el.nameMuse ? el.nameMuse.value.trim() : "";
    var error =
      validateName(pickleName, "pickle", "muse") || validateName(museName, "muse", "pickle");
    if (!error && pickleName && museName && pickleName.toLowerCase() === museName.toLowerCase()) {
      error = "같은 이름을 둘 다에 쓸 수는 없어요.";
    }
    if (error) {
      setSettingsError(error);
      return;
    }
    var dt = el.defaultTarget ? el.defaultTarget.value : "both";
    if (dt !== "pickle" && dt !== "muse") dt = "both";
    saveSettings({ names: { pickle: pickleName, muse: museName }, defaultTarget: dt });
    closeSettings();
    toast(
      (pickleName || callNameOf("pickle")) +
        "·" +
        (museName || callNameOf("muse")) +
        " 이름으로 바꿨어요"
    );
  }

  function handleSettingsReset() {
    if (el.namePickle) el.namePickle.value = "";
    if (el.nameMuse) el.nameMuse.value = "";
    if (el.defaultTarget) el.defaultTarget.value = DEFAULT_SETTINGS.defaultTarget;
    saveSettings({ names: { pickle: "", muse: "" }, defaultTarget: DEFAULT_SETTINGS.defaultTarget });
    closeSettings();
    toast("기본 이름으로 돌아갔어요");
  }

  // -------------------------------------------------------------- bootstrap
  function cacheElements() {
    el.loginView = $("login-view");
    el.mainView = $("main-view");
    el.loginHint = $("login-hint");
    el.gsiButton = $("gsi-button");
    el.keyToggle = $("key-toggle");
    el.keyForm = $("key-form");
    el.keyInput = $("key-input");
    el.keyRemember = $("key-remember");
    el.keySubmit = $("key-submit");
    el.keyHint = $("key-hint");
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
    el.routeChip = $("route-chip");
    el.routeMenu = $("route-menu");
    el.routeHint = null;
    el.settingsOpen = $("settings-open");
    el.settings = $("settings");
    el.settingsBackdrop = $("settings-backdrop");
    el.settingsForm = $("settings-form");
    el.namePickle = $("name-pickle");
    el.nameMuse = $("name-muse");
    el.defaultTarget = $("default-target");
    el.settingsDefaultHint = $("settings-default-hint");
    el.settingsError = $("settings-error");
    el.settingsSave = $("settings-save");
    el.settingsReset = $("settings-reset");
    el.settingsClose = $("settings-close");
  }

  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll(".tab"), function (btn) {
      btn.addEventListener("click", function () {
        setTab(btn.getAttribute("data-tab"));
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
        updateRouteChip();
      });
    }

    if (el.routeChip) {
      el.routeChip.addEventListener("click", function () {
        setRouteMenuOpen(Boolean(el.routeMenu && el.routeMenu.hidden));
      });
    }
    if (el.routeMenu) {
      // 다른 곳을 누르면 선택지가 접히도록
      el.routeMenu.addEventListener("keydown", function (event) {
        if (event.key === "Escape") setRouteMenuOpen(false);
      });
      document.addEventListener("click", function (event) {
        if (!el.routeMenu || el.routeMenu.hidden) return;
        var target = event.target;
        if (el.routeChip && el.routeChip.contains(target)) return;
        if (el.routeMenu.contains(target)) return;
        setRouteMenuOpen(false);
      });
    }

    var topMenuBtn = $("top-menu-btn");
    var topMenu = $("top-menu");
    if (topMenuBtn && topMenu) {
      topMenuBtn.addEventListener("click", function (event) {
        event.stopPropagation();
        topMenu.hidden = !topMenu.hidden;
        topMenuBtn.setAttribute("aria-expanded", topMenu.hidden ? "false" : "true");
      });
      document.addEventListener("click", function (event) {
        if (!topMenu.hidden && !topMenu.contains(event.target)) topMenu.hidden = true;
      });
    }
    var menuRefresh = $("menu-refresh");
    if (menuRefresh) menuRefresh.addEventListener("click", function () { window.location.reload(); });
    var menuNewWindow = $("menu-new-window");
    if (menuNewWindow) menuNewWindow.addEventListener("click", function () { window.open(window.location.href, "_blank"); });
    if (el.settingsOpen) el.settingsOpen.addEventListener("click", openSettings);
    window.addEventListener("message", function (event) {
      var data = event.data || {};
      if (data.type !== "ai-office-menu") return;
      if (data.action === "settings") openSettings();
      if (data.action === "logout" && el.logoutBtn) el.logoutBtn.click();
    });
    if (el.settingsForm) el.settingsForm.addEventListener("submit", handleSettingsSave);
    if (el.settingsClose) el.settingsClose.addEventListener("click", closeSettings);
    if (el.settingsReset) el.settingsReset.addEventListener("click", handleSettingsReset);
    if (el.settingsBackdrop) el.settingsBackdrop.addEventListener("click", closeSettings);
    if (el.settings) {
      el.settings.addEventListener("keydown", function (event) {
        if (event.key === "Escape") closeSettings();
      });
    }
    if (el.keyToggle) {
      el.keyToggle.addEventListener("click", function () {
        var open = el.keyForm ? el.keyForm.hidden : true;
        setKeyFormOpen(open);
        if (!open) setKeyHint("");
      });
    }
    if (el.keyForm) el.keyForm.addEventListener("submit", handleKeySubmit);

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
      if (!document.hidden && state.authMode) syncFeed(true);
    });
  }

  function boot() {
    cacheElements();
    bindEvents();

    state.token = readStored(KEY_TOKEN);
    state.email = readStored(KEY_EMAIL);
    state.turns = 8;

    // 저장된 공용 키가 있으면 입력 없이 바로 입장(키가 거부되면 401 처리에서 로그인 화면으로 돌아감)
    var relayKey = savedRelayKey();
    if (relayKey) {
      state.authMode = "key";
      state.relayKey = relayKey;
      state.token = "";
      state.email = "🔑 공용 키";
    } else if (state.token) {
      state.authMode = "google";
    }

    loadSettings();
    buildCallIndex();
    renderRouteMenu();
    applyMode();
    setTidy(false);

    if (state.authMode) {
      showMain();
      syncFeed(false);
      startPolling();
    } else {
      showLogin();
    }

    // 앱 안 브라우저에서 바로 키 입력칸을 열고 싶을 때: #key 또는 ?key=1
    if (!state.authMode && /(^#key)|([?#&]key=1)/.test(window.location.hash + window.location.search)) {
      setKeyFormOpen(true);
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
