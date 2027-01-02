import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

const projectRoot = path.resolve(import.meta.dirname, "..");

function makeDomEnv(elements, { dialogOpen = false } = {}) {
  const docListeners = new Map();
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch,
  };
  const document = {
    hidden: false,
    querySelector(selector) {
      if (selector === "dialog[open]") return dialogOpen ? { open: true } : null;
      return elements[selector] ?? null;
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    dispatchEvent(event) {
      for (const fn of docListeners.get(event.type) ?? []) fn(event);
    },
  };
  const window = {
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    open: () => null,
  };
  globalThis.document = document;
  globalThis.window = window;
  return {
    document,
    window,
    setDialogOpen(open) { dialogOpen = open; },
    restore() {
      globalThis.document = prev.document;
      globalThis.window = prev.window;
      globalThis.fetch = prev.fetch;
    },
  };
}

function makeElement(extra = {}) {
  const listeners = new Map();
  return {
    hidden: true,
    checked: false,
    textContent: "",
    href: "",
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) ?? []) fn(event);
    },
    ...extra,
  };
}

function makeStreamResponse(chunks) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return { ok: true, status: 200, body };
}

test("initAppUpdate rejects non-https and malformed release URLs and accepts https URLs", async () => {
  const { initAppUpdate } = await import("../web/game-build.js");

  for (const badUrl of ["javascript:alert(1)", "http://example.com/release", "data:text/html,hi", "not a url", ""]) {
    const notice = makeElement({ hidden: true });
    const message = makeElement();
    const link = makeElement({ href: "" });
    const hide = makeElement();
    const env = makeDomEnv({
      "#appUpdateNotice": notice,
      "#appUpdateMessage": message,
      "#appUpdateLink": link,
      "#appUpdateHide": hide,
    });
    try {
      await initAppUpdate({ api: async () => ({ release: { version: "1.2.3", url: badUrl } }) });
      assert.equal(notice.hidden, true, `should stay hidden for ${badUrl}`);
      assert.equal(link.href, "", `should not set href for ${badUrl}`);
    } finally {
      env.restore();
    }
  }

  const notice = makeElement({ hidden: true });
  const message = makeElement();
  const link = makeElement({ href: "" });
  const hide = makeElement();
  const env = makeDomEnv({
    "#appUpdateNotice": notice,
    "#appUpdateMessage": message,
    "#appUpdateLink": link,
    "#appUpdateHide": hide,
  });
  try {
    await initAppUpdate({ api: async () => ({ release: { version: "2.0.0", url: "https://example.com/releases/v2.0.0" } }) });
    assert.equal(notice.hidden, false);
    assert.equal(link.href, "https://example.com/releases/v2.0.0");
    assert.equal(message.textContent, "Simulator 2.0.0 is available.");
  } finally {
    env.restore();
  }
});

test("listenToSlot processes trailing non-empty buffer and throws readable error on malformed JSON", async () => {
  const { listenToSlot } = await import("../web/slot-follow.js");
  const prevFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => makeStreamResponse([
      '{"state":"updating"}\n',
      '{"state":"current"}', // no trailing newline
    ]);
    const received = [];
    await listenToSlot({}, new AbortController().signal, (msg) => received.push(msg));
    assert.deepEqual(received, [{ state: "updating" }, { state: "current" }]);

    globalThis.fetch = async () => makeStreamResponse(['{bad json}\n']);
    await assert.rejects(
      () => listenToSlot({}, new AbortController().signal, () => {}),
      /Could not read update from the simulator\./,
    );
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("initSlotFollow serializes concurrent result updates, handles show() rejection, and ignores storage write errors", async () => {
  const { initSlotFollow } = await import("../web/slot-follow.js");
  const panel = makeElement({ hidden: true });
  const toggle = makeElement({ checked: false });
  const status = makeElement({ textContent: "" });
  const env = makeDomEnv({
    "#slotFollow": panel,
    "#slotFollowEnabled": toggle,
    "#slotFollowStatus": status,
  });

  let unhandled = null;
  const onUnhandled = (reason) => { unhandled = reason; };
  process.on("unhandledRejection", onUnhandled);

  try {
    const encoder = new TextEncoder();
    let streamController;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      body: new ReadableStream({
        start(controller) { streamController = controller; },
      }),
    });

    const activeShows = [];
    let currentRunning = 0;
    let maxConcurrent = 0;
    let releaseFirst;
    const secondDone = new Promise((resolve) => {
      // resolved when second show finishes
      globalThis.__resolveSecond = resolve;
    });

    const controller = initSlotFollow({
      storage: {
        getItem: () => "off",
        setItem: () => { throw new Error("QuotaExceededError"); },
      },
      loaded: () => ({ slotName: "slot1", savedAt: 1 }),
      situation: () => ({ busy: false, planning: false, scenario: false, otherView: false, editing: false }),
      settings: () => ({ targetId: "boss" }),
      show: async (data) => {
        currentRunning += 1;
        maxConcurrent = Math.max(maxConcurrent, currentRunning);
        activeShows.push(data.seq);
        if (data.seq === 1) {
          await new Promise((resolve) => { releaseFirst = resolve; });
        }
        currentRunning -= 1;
        if (data.seq === 3) {
          globalThis.__resolveSecond();
          throw new Error("Render failed");
        }
        return true;
      },
    });

    // Toggling on must not throw even when storage.setItem throws.
    toggle.checked = true;
    assert.doesNotThrow(() => toggle.dispatchEvent({ type: "change" }));
    controller.update();

    // Wait a tick for connect() -> fetch() to start.
    await new Promise((r) => setTimeout(r, 20));

    // Send 3 results rapidly while the first show() is still pending.
    streamController.enqueue(encoder.encode(
      `${JSON.stringify({ state: "result", data: { seq: 1 } })}\n`
      + `${JSON.stringify({ state: "result", data: { seq: 2 } })}\n`
      + `${JSON.stringify({ state: "result", data: { seq: 3 } })}\n`,
    ));
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(activeShows, [1], "must not invoke show() concurrently");
    assert.equal(maxConcurrent, 1);

    releaseFirst();
    await secondDone;
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(maxConcurrent, 1, "show() must never overlap");
    assert.deepEqual(activeShows, [1, 3], "should skip superseded intermediate result and show latest");
    assert.equal(status.textContent, "Render failed", "rejected show() should update status");
    assert.equal(unhandled, null, "must not produce an unhandled rejection");

    toggle.checked = false;
    toggle.dispatchEvent({ type: "change" });
    streamController.close();
  } finally {
    delete globalThis.__resolveSecond;
    process.off("unhandledRejection", onUnhandled);
    env.restore();
  }
});

test("initShortcuts ignores keydown events while a dialog is open", async () => {
  const { initShortcuts } = await import("../web/shortcuts.js");
  const env = makeDomEnv({}, { dialogOpen: true });
  try {
    const calls = [];
    initShortcuts({
      reloadSteam: () => calls.push("reload"),
      setGoal: (g) => calls.push(`goal:${g}`),
      focusTargetFilter: () => calls.push("filter"),
      openHelp: () => calls.push("help"),
    });

    const fire = (key) => {
      let prevented = false;
      env.document.dispatchEvent({
        type: "keydown",
        key,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: { tagName: "BODY", isContentEditable: false },
        preventDefault() { prevented = true; },
      });
      return prevented;
    };

    assert.equal(fire("r"), false);
    assert.equal(fire("1"), false);
    assert.equal(fire("?"), false);
    assert.deepEqual(calls, []);

    env.setDialogOpen(false);
    assert.equal(fire("r"), true);
    assert.equal(fire("2"), true);
    assert.deepEqual(calls, ["reload", "goal:target"]);
  } finally {
    env.restore();
  }
});

test("createAnalysisHistory.pushHistory swallows storage.setItem errors", async () => {
  const { createAnalysisHistory } = await import("../web/analysis-history.js");
  const { pushHistory } = createAnalysisHistory({
    storage: {
      getItem: () => "[]",
      setItem: () => { throw new Error("QuotaExceededError"); },
    },
    state: { isBusy: false, modelVersion: "1" },
    list: makeElement(),
    analyze: async () => false,
    openTargetForecast: () => {},
    escapeHtml: (v) => String(v),
    percent: (v) => `${v}`,
  });

  assert.doesNotThrow(() => pushHistory({
    bundle: { platform: "steam", gameVersion: "1.0" },
    target: { name: "Boss" },
    result: { winRate: 0.5 },
    recommendation: { action: "fight_target" },
    assumedVictoryIds: [],
  }, null));
});

test("web/index.html accessibility attributes and table scopes are present", () => {
  const html = fs.readFileSync(path.join(projectRoot, "web", "index.html"), "utf8");
  assert.match(html, /id="clearHistoryButton"[^>]*aria-label="Clear history"/);
  assert.match(html, /id="tipCard"[^>]*role="dialog"[^>]*aria-label="Tip"/);

  const fullCompareSection = html.match(/<section id="fullComparePanel"[\s\S]*?<\/section>/);
  assert.ok(fullCompareSection, "#fullComparePanel should exist");
  const fullCompareThs = [...fullCompareSection[0].matchAll(/<th\b[^>]*>/g)];
  assert.ok(fullCompareThs.length >= 7);
  for (const [tag] of fullCompareThs) {
    assert.match(tag, /\bscope="col"/, `missing scope="col" in ${tag}`);
  }

  const assumptionTable = html.match(/<table[^>]*>[\s\S]*?<tbody id="assumptionComparisonTable">/);
  assert.ok(assumptionTable, "#assumptionComparisonTable table should exist");
  const assumptionThs = [...assumptionTable[0].matchAll(/<th\b[^>]*>/g)];
  assert.ok(assumptionThs.length >= 6);
  for (const [tag] of assumptionThs) {
    assert.match(tag, /\bscope="col"/, `missing scope="col" in ${tag}`);
  }
});

test("statLabel and formatZeroBuffNote share consistent formatting", async () => {
  const { statLabel, statLabelInline } = await import("../web/stat-format.js");
  const { formatZeroBuffNote } = await import("../web/board-tools.js");
  assert.equal(statLabel("critDmg"), "Crit damage");
  assert.equal(statLabelInline("maxHp"), "max HP");
  assert.equal(statLabelInline("hp"), "HP");
  assert.equal(statLabelInline("armorPen"), "armor penetration");
  assert.equal(
    formatZeroBuffNote(["leapChance", "curseChance", "maxHp"]),
    " Leap chance, curse chance and max HP are 0 in your build, so those buffs have no effect.",
  );
});
