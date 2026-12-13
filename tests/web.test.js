/* AI 비서실 웹 대시보드 — jsdom 통합 테스트
 *
 * 실제 index.html + config.js + app.js 를 그대로 불러오고 fetch만 가로채서
 *   1) 클릭 없이 호칭으로 대상이 정해지는지 (얘들아/이름/@이름/별명)
 *   2) 여러 명에게 보낼 때 group_id로 묶여 나가는지
 *   3) 같은 group_id가 내 말풍선 1개 + 각자 답장으로 그려지는지
 *   4) ⚙ 설정에서 이름(별명)·기본 대상을 바꾸고 저장·복원되는지
 * 를 확인합니다.
 *
 *   cd ai-office-web && npm install && npm test      (또는 node tests/web.test.js)
 */
const fs = require("fs");
const path = require("path");
const { JSDOM } = require("jsdom");

const WEB = path.resolve(__dirname, "..");
const rawHtml = fs.readFileSync(path.join(WEB, "index.html"), "utf8");
const configJs = fs.readFileSync(path.join(WEB, "config.js"), "utf8");
const appJs = fs.readFileSync(path.join(WEB, "app.js"), "utf8");

// 외부 스크립트 태그는 빼고 직접 eval 합니다(jsdom은 네트워크로 받지 않음).
const localHtml = rawHtml
  .replace(/<script src="config\.js"><\/script>/, "")
  .replace(/<script src="app\.js" defer><\/script>/, "");

const ORIGIN = "https://ming-g04.github.io/ai-office-web/";
const SESSION_TOKEN = "session-test-token";

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

/** 앱 한 벌을 띄웁니다. local/session으로 "이미 저장된 상태"를 흉내냅니다. */
function createApp(opts = {}) {
  const dom = new JSDOM(localHtml, { url: ORIGIN, runScripts: "dangerously", pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  const requests = [];
  let feedItems = opts.feedItems || [];

  window.fetch = function (url, options = {}) {
    const u = String(url);
    const body = options.body ? JSON.parse(options.body) : null;
    const headers = options.headers || {};
    requests.push({ url: u, method: options.method || "GET", body, headers });
    const res = (status, payload) => ({
      ok: status >= 200 && status < 300,
      status,
      json: () => Promise.resolve(payload)
    });
    if (u.endsWith("/api/agent-chat/feed")) {
      return Promise.resolve(res(200, { ok: true, count: feedItems.length, items: feedItems }));
    }
    if (u.endsWith("/api/muse-chat/send")) {
      return Promise.resolve(res(200, { ok: true, item: { id: "msg_" + requests.length } }));
    }
    if (u.endsWith("/api/muse-chat/ack")) {
      return Promise.resolve(res(200, { ok: true, acked: [], count: 0 }));
    }
    return Promise.resolve(res(200, { ok: true }));
  };

  window.google = {
    accounts: {
      id: {
        initialize() {},
        renderButton() {},
        disableAutoSelect() {}
      }
    }
  };

  Object.keys(opts.local || {}).forEach((k) => window.localStorage.setItem(k, opts.local[k]));
  window.sessionStorage.setItem("ai_office_token", SESSION_TOKEN);
  window.sessionStorage.setItem("ai_office_email", "tester@example.com");

  window.eval(configJs);
  window.eval(appJs);

  return {
    window,
    document,
    requests,
    $: (id) => document.getElementById(id),
    close: () => window.close(),
    setFeed: (items) => {
      feedItems = items;
    },
    reset: () => {
      requests.length = 0;
    }
  };
}

let failures = 0;
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failures += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}` +
      (ok ? "" : `\n   기대: ${JSON.stringify(expected)}\n   실제: ${JSON.stringify(actual)}`)
  );
}

const bodies = (app) =>
  app.requests.filter((r) => r.url.endsWith("/api/muse-chat/send")).map((r) => r.body);
const shape = (list) => list.map((b) => [b.source, b.message, b.meeting_turns]);

function typeInto(app, text) {
  const input = app.$("desk-input");
  input.value = text;
  input.dispatchEvent(new app.window.Event("input", { bubbles: true }));
}

async function submit(app, text) {
  typeInto(app, text);
  const chip = app.$("route-chip").textContent;
  app.reset();
  app.$("desk-form").dispatchEvent(new app.window.Event("submit", { cancelable: true, bubbles: true }));
  await tick();
  await tick();
  return {
    chip,
    calls: bodies(app),
    value: app.$("desk-input").value,
    status: app.$("desk-status").textContent,
    route: app.$("desk-route").hidden ? "" : app.$("desk-route").textContent
  };
}

function click(app, id) {
  app.$(id).dispatchEvent(new app.window.Event("click", { bubbles: true }));
}

function openSettings(app) {
  click(app, "settings-open");
}

function saveSettings(app, pickleName, museName, defaultTarget) {
  app.$("name-pickle").value = pickleName;
  app.$("name-muse").value = museName;
  if (defaultTarget) app.$("default-target").value = defaultTarget;
  app.$("settings-form").dispatchEvent(new app.window.Event("submit", { cancelable: true, bubbles: true }));
}

const groupIds = (list) => list.map((b) => b.group_id || null);

(async () => {
  await tick(60);

  // ------------------------------------------------------- 1) 클릭 없이 호칭
  {
    const app = createApp();
    await tick(80);
    const { $, document } = app;

    check("1) 부팅 후 본문 표시", $("main-view").hidden, false);
    check("1) 대상 선택 버튼(칩)은 사라짐", document.querySelectorAll(".chip[data-target]").length, 0);
    check("1) 호칭 안내 문구", /얘들아/.test($("desk-guidance").textContent), true);
    check("1) 칩 기본값 = 모두에게", $("route-chip").textContent, "→ 피클·뮤즈에게");

    let r = await submit(app, "오늘 할 일 정리해줘");
    check("1) 이름 없음 → 둘 다에게 2건", shape(r.calls).sort(), [
      ["pickle", "오늘 할 일 정리해줘", 1],
      ["web", "오늘 할 일 정리해줘", 1]
    ]);
    check("1) 2건이 같은 group_id", new Set(groupIds(r.calls)).size, 1);
    check("1) group_id 형식", /^grp_/.test(groupIds(r.calls)[0]), true);
    check("1) 입력창 비움", r.value, "");

    r = await submit(app, "피클아 공모전 전략 짜줘");
    check("1) '피클아' → 피클만 + 호칭 제거", shape(r.calls), [["pickle", "공모전 전략 짜줘", 1]]);
    check("1) 한 명이면 group_id 없음", groupIds(r.calls), [null]);
    check("1) 칩이 피클로", r.chip, "→ 피클에게");

    r = await submit(app, "@뮤즈 이 영상 어때?");
    check("1) '@뮤즈' → 뮤즈만", shape(r.calls), [["web", "이 영상 어때?", 1]]);

    r = await submit(app, "얘들아 12월 계획 세워줘");
    check("1) '얘들아' → 둘 다 + 호칭 제거", shape(r.calls).sort(), [
      ["pickle", "12월 계획 세워줘", 1],
      ["web", "12월 계획 세워줘", 1]
    ]);
    check("1) '얘들아'도 한 묶음", new Set(groupIds(r.calls)).size, 1);
    check("1) 칩이 모두로", r.chip, "→ 둘 다 불러서 피클·뮤즈에게");

    r = await submit(app, "다들 이거 확인 부탁해");
    check("1) '다들' → 둘 다", shape(r.calls).length, 2);

    r = await submit(app, "@둘다 회의 자료 정리");
    check("1) '@둘다' → 둘 다 + 호칭 제거", shape(r.calls).map((c) => c[1]).sort(), [
      "회의 자료 정리",
      "회의 자료 정리"
    ]);

    // 문장 중간 호격은 본문을 건드리지 않음
    r = await submit(app, "이거 좀 봐줘, 뮤즈야");
    check("1) 중간 '뮤즈야' 인식 + 본문 유지", shape(r.calls), [["web", "이거 좀 봐줘, 뮤즈야", 1]]);

    // 오탐 방지
    r = await submit(app, "뮤즈에서 만든 영상 정리해줘");
    check("1) '뮤즈에서'는 호출 아님 → 기본(둘 다)", shape(r.calls).length, 2);
    r = await submit(app, "작업은 모두 끝냈어");
    check("1) 중간 '모두'는 호출 아님 → 기본(둘 다)", shape(r.calls).length, 2);

    // 중간에서 부른 '얘들아'는 호격이 있어 인식, 본문 유지
    r = await submit(app, "이거 봐줘 얘들아");
    check("1) 중간 '얘들아' 인식 + 본문 유지", shape(r.calls).length, 2);
    check("1) 중간 '얘들아' 본문 유지", shape(r.calls)[0][1], "이거 봐줘 얘들아");

    // 호칭만 있고 내용 없음
    r = await submit(app, "피클아");
    check("1) 호칭만 → 전송 안 함", r.calls.length, 0);
    check("1) 호칭만 → 안내", /부른 이름 뒤에/.test(r.status), true);

    // 자동 회의는 한 건(묶음 아님)
    click(app, "desk-form");
    document.querySelector('.mode-btn[data-mode="meeting"]').dispatchEvent(new app.window.Event("click", { bubbles: true }));
    r = await submit(app, "12월 공모전 회의하자");
    check("1) 회의는 1건", r.calls.length, 1);
    check("1) 회의에는 group_id 없음", groupIds(r.calls), [null]);
    check("1) 회의 턴 수", r.calls[0].meeting_turns, 4);
    document.querySelector('.mode-btn[data-mode="single"]').dispatchEvent(new app.window.Event("click", { bubbles: true }));

    app.close();
  }

  // --------------------------------------------- 2) 이름(별명) 바꾸기 · 저장
  {
    const app = createApp();
    await tick(80);
    const { $, window } = app;

    openSettings(app);
    check("2) ⚙ 누르면 설정 열림", $("settings").hidden, false);
    check("2) 처음엔 빈 입력칸", [$("name-pickle").value, $("name-muse").value], ["", ""]);

    saveSettings(app, "밍", "뮤", "both");
    await tick();
    check("2) 저장 후 설정 닫힘", $("settings").hidden, true);
    check("2) localStorage에 저장", JSON.parse(window.localStorage.getItem("ai_office_settings")), {
      names: { pickle: "밍", muse: "뮤" },
      defaultTarget: "both"
    });

    check("2) 칩 이름 즉시 반영", $("route-chip").textContent, "→ 밍·뮤에게");
    typeInto(app, "밍아 오늘 뭐하지");
    check("2) 새 이름 칩 미리보기", $("route-chip").textContent, "→ 밍에게");

    let r = await submit(app, "밍아 오늘 뭐하지");
    check("2) '밍아' → 피클만", shape(r.calls), [["pickle", "오늘 뭐하지", 1]]);
    r = await submit(app, "@뮤 이거 봐");
    check("2) '@뮤' → 뮤즈만", shape(r.calls), [["web", "이거 봐", 1]]);
    r = await submit(app, "피클아 옛날 이름도 돼?");
    check("2) 예전 이름도 계속 인식", shape(r.calls), [["pickle", "옛날 이름도 돼?", 1]]);
    r = await submit(app, "얘들아 다 같이");
    check("2) 전체 호출은 이름을 바꿔도 그대로", shape(r.calls).length, 2);

    // 말풍선 이름에 별명 반영
    app.setFeed([
      {
        id: "g1",
        message: "밍아 확인해줘",
        source: "pickle",
        status: "done",
        reply: "확인했어요",
        created_at: "2026-12-13T02:00:00Z",
        replied_at: "2026-12-13T02:01:00Z",
        acked: true,
        meeting_id: null,
        group_id: "grp_one"
      }
    ]);
    app.document.dispatchEvent(new app.window.Event("visibilitychange"));
    await tick();
    check("2) 말풍선 이름 = 별명", $("desk-log").textContent.includes("밍"), true);

    // 같은 이름은 둘 다 쓸 수 없음
    openSettings(app);
    saveSettings(app, "밍", "밍", "both");
    await tick();
    check("2) 같은 이름 거부", /같은 이름/.test($("settings-error").textContent), true);
    check("2) 거부 시 저장값 유지", JSON.parse(window.localStorage.getItem("ai_office_settings")).names, {
      pickle: "밍",
      muse: "뮤"
    });

    // 전체 호출어는 이름으로 못 씀
    saveSettings(app, "얘들아", "", "both");
    await tick();
    check("2) '얘들아'는 이름 거부", /전체를 부르는 말/.test($("settings-error").textContent), true);

    // 기본값 복원
    openSettings(app);
    click(app, "settings-reset");
    await tick();
    check("2) 복원 → 저장값 삭제", window.localStorage.getItem("ai_office_settings"), null);
    check("2) 복원 → 이름 원래대로", $("route-chip").textContent, "→ 피클·뮤즈에게");
    check("2) 복원 → 설정 닫힘", $("settings").hidden, true);

    app.close();
  }

  // ------------------------------------ 3) 저장된 별명·기본 대상으로 다시 열기
  {
    const app = createApp({
      local: {
        ai_office_settings: JSON.stringify({ names: { pickle: "밍", muse: "뮤" }, defaultTarget: "pickle" })
      }
    });
    await tick(80);
    const { $ } = app;

    check("3) 저장된 별명으로 시작", $("route-chip").textContent, "→ 밍에게");
    let r = await submit(app, "그냥 일반 메시지");
    check("3) 기본 대상 = 피클만", shape(r.calls), [["pickle", "그냥 일반 메시지", 1]]);

    // 기본 대상을 바꾸면 다음 글부터 적용
    openSettings(app);
    saveSettings(app, "밍", "뮤", "both");
    await tick();
    r = await submit(app, "이제 둘 다?");
    check("3) 기본 대상 저장 반영", shape(r.calls).length, 2);

    openSettings(app);
    saveSettings(app, "밍", "뮤", "muse");
    await tick();
    r = await submit(app, "뮤즈만");
    check("3) 기본 대상 = 뮤즈", shape(r.calls), [["web", "뮤즈만", 1]]);

    // 이름을 불러도 설정은 그대로 저장
    r = await submit(app, "밍아 이건 피클");
    check("3) 이름 호출이 기본값보다 우선", shape(r.calls), [["pickle", "이건 피클", 1]]);
    check("3) 호출 뒤에도 기본 대상 유지", $("route-chip").textContent, "→ 뮤에게");

    app.close();
  }

  // ------------------------------------------ 4) 칩을 눌러 직접 대상 고르기
  {
    const app = createApp();
    await tick(80);
    const { $ } = app;

    check("4) 선택지 처음엔 접힘", $("route-menu").hidden, true);
    click(app, "route-chip");
    check("4) 칩 누르면 선택지 열림", $("route-menu").hidden, false);
    const options = Array.from(app.document.querySelectorAll(".route-opt")).map((b) => b.textContent);
    check("4) 선택지 이름", options, ["이름대로 (자동)", "피클만", "뮤즈만", "피클·뮤즈 둘 다"]);

    const museOnly = Array.from(app.document.querySelectorAll(".route-opt")).find(
      (b) => b.textContent === "뮤즈만"
    );
    museOnly.dispatchEvent(new app.window.Event("click", { bubbles: true }));
    await tick();
    check("4) 직접 고르면 선택지 닫힘", $("route-menu").hidden, true);
    check("4) 직접 고른 표시", /직접 고름/.test($("route-chip").textContent), true);

    let r = await submit(app, "한 명에게만");
    check("4) 직접 고른 대상으로 1건", shape(r.calls), [["web", "한 명에게만", 1]]);

    // 이름을 부르면 직접 고른 것보다 이름이 우선
    r = await submit(app, "피클아 이건 피클");
    check("4) 이름이 직접 선택보다 우선", shape(r.calls), [["pickle", "이건 피클", 1]]);

    // 자동으로 되돌리기
    click(app, "route-chip");
    const auto = Array.from(app.document.querySelectorAll(".route-opt")).find(
      (b) => b.textContent === "이름대로 (자동)"
    );
    auto.dispatchEvent(new app.window.Event("click", { bubbles: true }));
    await tick();
    r = await submit(app, "다시 자동");
    check("4) 자동으로 복귀 → 기본(둘 다)", shape(r.calls).length, 2);

    app.close();
  }

  // ------------------------------- 5) group_id 묶음 = 말풍선 1개 + 답장 여러 개
  {
    const app = createApp();
    await tick(80);
    const { $ } = app;

    app.setFeed([
      {
        id: "g1",
        message: "얘들아 12월 계획",
        source: "pickle",
        status: "done",
        reply: "피클 답장입니다",
        created_at: "2026-12-13T02:00:00Z",
        replied_at: "2026-12-13T02:03:00Z",
        acked: true,
        meeting_id: null,
        group_id: "grp_both_1"
      },
      {
        id: "g2",
        message: "얘들아 12월 계획",
        source: "web",
        status: "pending",
        reply: null,
        created_at: "2026-12-13T02:00:01Z",
        replied_at: null,
        acked: true,
        meeting_id: null,
        group_id: "grp_both_1"
      },
      {
        id: "old1",
        message: "예전 단독 메시지",
        source: "pickle",
        status: "done",
        reply: "예전 답장",
        created_at: "2026-12-13T01:00:00Z",
        replied_at: "2026-12-13T01:01:00Z",
        acked: true,
        meeting_id: null,
        group_id: null
      }
    ]);
    app.document.dispatchEvent(new app.window.Event("visibilitychange"));
    await tick();

    const deskLog = $("desk-log");
    const meRows = deskLog.querySelectorAll(".msg-row.is-me");
    check("5) 내 질문 말풍선은 1개", meRows.length, 2); // 묶음 1 + 예전 단일 1
    check("5) 묶음 질문은 한 번만", deskLog.textContent.split("얘들아 12월 계획").length - 1, 1);

    const thread = deskLog.querySelector(".reply-thread");
    check("5) 답장 묶음 컨테이너", Boolean(thread), true);
    check("5) 묶음 안 답장 2개(답 + 대기)", thread.querySelectorAll(".msg-row.is-group-reply").length, 2);
    check("5) 피클 답장", thread.textContent.includes("피클 답장입니다"), true);
    check("5) 대기 중 표시", thread.innerHTML.includes("is-typing"), true);
    check("5) 두 AI 이름", [/피클/.test(thread.textContent), /뮤즈/.test(thread.textContent)], [true, true]);

    check("5) group_id 없는 예전 메시지도 정상", deskLog.textContent.includes("예전 단독 메시지"), true);
    check("5) 예전 답장도 정상", deskLog.textContent.includes("예전 답장"), true);

    // 피드가 갱신되면(둘 다 답변 완료) 답장만 늘고 질문은 그대로 1개
    app.setFeed([
      {
        id: "g1",
        message: "얘들아 12월 계획",
        source: "pickle",
        status: "done",
        reply: "피클 답장입니다",
        created_at: "2026-12-13T02:00:00Z",
        replied_at: "2026-12-13T02:03:00Z",
        acked: true,
        meeting_id: null,
        group_id: "grp_both_1"
      },
      {
        id: "g2",
        message: "얘들아 12월 계획",
        source: "web",
        status: "done",
        reply: "뮤즈 답장입니다",
        created_at: "2026-12-13T02:00:01Z",
        replied_at: "2026-12-13T02:01:00Z",
        acked: true,
        meeting_id: null,
        group_id: "grp_both_1"
      }
    ]);
    app.document.dispatchEvent(new app.window.Event("visibilitychange"));
    await tick();
    const thread2 = $("desk-log").querySelector(".reply-thread");
    check("5) 완료 후 질문 1개", $("desk-log").textContent.split("얘들아 12월 계획").length - 1, 1);
    check("5) 완료 후 답장 2개", thread2.querySelectorAll(".msg-row.is-group-reply").length, 2);
    check("5) 뮤즈 답장", thread2.textContent.includes("뮤즈 답장입니다"), true);
    check("5) 타이핑 사라짐", thread2.innerHTML.includes("is-typing"), false);

    app.close();
  }

  // --------------------------------------- 6) 기존 회의·ack·정리 필터 유지
  {
    const app = createApp({
      feedItems: [
        {
          id: "m1",
          message: "[자동 회의 1/4] 공모전 전략\n\n이번 주 안에 정리해줘",
          source: "agent-room",
          status: "done",
          reply: "좋아요, 초안을 잡아볼게요.",
          created_at: "2026-12-13T01:00:00Z",
          replied_at: "2026-12-13T01:01:00Z",
          acked: true,
          meeting_id: "mtg_1",
          topic: "공모전 전략",
          turn_index: 1,
          max_turns: 4
        },
        {
          id: "m2",
          message: "[자동 회의 2/4] 공모전 전략\n\n직전 답변:",
          source: "pickle",
          status: "done",
          reply: "저는 일정부터 짜는 걸 추천해요.",
          created_at: "2026-12-13T01:02:00Z",
          replied_at: "2026-12-13T01:03:00Z",
          acked: false,
          meeting_id: "mtg_1",
          topic: "공모전 전략",
          turn_index: 2,
          max_turns: 4
        }
      ]
    });
    await tick(80);
    const { $ } = app;

    const deskLog = $("desk-log").innerHTML;
    check("6) 1턴 주제 표시", deskLog.includes("공모전 전략"), true);
    check("6) 회의 2턴 중계 배지", /회의 2\/4 · 피클 AI에게 전달 중/.test(deskLog), true);
    check("6) 회의 답장 표시", $("desk-log").textContent.includes("일정부터"), true);
    check("6) ack 전송", app.requests.some((r) => r.url.endsWith("/api/muse-chat/ack")), true);

    click(app, "filter-tidy");
    check("6) 정리 필터", $("filter-tidy").classList.contains("is-active"), true);
    click(app, "filter-undo");
    check("6) 되돌리기", $("filter-undo").classList.contains("is-active"), true);

    click(app, "tab-btn-room");
    check("6) 채팅방 탭 열림", $("tab-room").hidden, false);
    click(app, "tab-btn-desk");
    check("6) 지시 탭 복귀", $("tab-desk").hidden, false);

    app.close();
  }

  console.log(failures ? `\n${failures}개 실패` : "\n모두 통과");
  process.exit(failures ? 1 : 0);
})();
