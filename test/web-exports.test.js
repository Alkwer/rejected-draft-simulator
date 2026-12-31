import test from "node:test";
import assert from "node:assert/strict";

import { formatDecisionMarkdown, initDecisionExport } from "../web/decision-export.js";
import { renderPatchDiff } from "../web/patch-diff.js";

function makeNode(tag, created = []) {
  const node = {
    tag, textContent: "", className: "", children: [], hidden: false,
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
  };
  created.push(node);
  return node;
}

function withGlobals(overrides, fn) {
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(overrides)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  try {
    return fn();
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test("decision Markdown falls back to placeholders when the analysis is sparse", () => {
  assert.equal(formatDecisionMarkdown(null), "");
  assert.equal(formatDecisionMarkdown({}), [
    "# Rejected Draft Simulator — Decision report",
    "",
    "- **Model version:** unknown",
    "- **Selected target:** unknown",
    "- **Target win chance:** — (p90: —)",
    "- **Recommended next move:** **—** — —",
    "",
  ].join("\n"));
});

test("decision Markdown reads the alternative planner fields", () => {
  const markdown = formatDecisionMarkdown({
    targetId: "rose_window",
    modelVersion: 31,
    simulation: { winRate: 0.5, trials: 10, p90Seconds: 3 },
    strategicPlan: { approach: { decision: "farm" } },
    recommendation: { reason: "needs more attack" },
    currentRun: { targets: [{ id: "a|b" }, { id: "plain", winRate: 0.25 }] },
  });
  assert.match(markdown, /Model version:\*\* 31/);
  assert.match(markdown, /Selected target:\*\* rose_window/);
  assert.match(markdown, /50\.0% \(0\/10 trials\) \(p90: 3\.0s\)/);
  assert.match(markdown, /\*\*farm\*\* — needs more attack/);
  assert.match(markdown, /\| a\\\|b \| — \| — \| — \|/);
  assert.match(markdown, /\| plain \| — \| 25\.0% \| — \|/);
});

test("decision Markdown lists at most 25 board rows", () => {
  const activeSketches = Array.from({ length: 30 }, (_, index) => ({ id: `s${index}` }));
  const rows = formatDecisionMarkdown({ activeSketches }).split("\n").filter(line => /^\| s\d+ /.test(line));
  assert.equal(rows.length, 25);
  assert.equal(rows.at(-1), "| s24 | — | — | — |");
});

test("decision export buttons follow the analysis and download both formats", () => {
  const buttons = {};
  const downloads = [];
  const statuses = [];
  const revoked = [];
  let analysis = null;
  const button = () => {
    const listeners = {};
    return { disabled: false, addEventListener: (type, listener) => { listeners[type] = listener; }, click: () => listeners.click() };
  };
  buttons["#exportDecisionMarkdown"] = button();
  buttons["#exportDecisionJson"] = button();
  const document = {
    querySelector: selector => buttons[selector] ?? null,
    createElement: () => ({ click() { downloads.push({ name: this.download, href: this.href }); }, remove() {} }),
    body: { append() {} },
  };
  class FakeBlob {
    constructor(parts, options) { this.text = parts.join(""); this.type = options.type; }
  }
  const blobs = [];
  const URL = {
    createObjectURL: blob => { blobs.push(blob); return `blob:${blobs.length}`; },
    revokeObjectURL: url => revoked.push(url),
  };
  const window = { setTimeout: callback => callback() };

  withGlobals({ document, Blob: FakeBlob, URL, window }, () => {
    const update = initDecisionExport({ getAnalysis: () => analysis, onStatus: message => statuses.push(message) });
    assert.equal(buttons["#exportDecisionMarkdown"].disabled, true);
    assert.equal(buttons["#exportDecisionJson"].disabled, true);

    buttons["#exportDecisionMarkdown"].click();
    assert.deepEqual(downloads, []);

    analysis = { targetId: "duct" };
    update();
    assert.equal(buttons["#exportDecisionMarkdown"].disabled, false);
    buttons["#exportDecisionMarkdown"].click();
    buttons["#exportDecisionJson"].click();
  });

  assert.deepEqual(downloads, [
    { name: "decision-report.md", href: "blob:1" },
    { name: "decision-report.json", href: "blob:2" },
  ]);
  assert.equal(blobs[0].type, "text/markdown;charset=utf-8");
  assert.match(blobs[0].text, /Selected target:\*\* duct/);
  assert.equal(blobs[1].type, "application/json;charset=utf-8");
  assert.deepEqual(JSON.parse(blobs[1].text), { targetId: "duct" });
  assert.deepEqual(revoked, ["blob:1", "blob:2"]);
  assert.deepEqual(statuses, ["Exported decision-report.md.", "Exported decision-report.json."]);
});

test("decision export is inert when its buttons are missing", () => {
  withGlobals({ document: { querySelector: () => null } }, () => {
    const update = initDecisionExport({ getAnalysis: () => ({}) });
    assert.equal(typeof update, "function");
    assert.equal(update(), undefined);
  });
});

test("patch diff hides itself without data and reports an unchanged patch", () => {
  const created = [];
  withGlobals({ document: { createElement: tag => makeNode(tag, created) } }, () => {
    assert.doesNotThrow(() => renderPatchDiff(null, {}));

    const container = makeNode("div");
    container.children.push("stale");
    renderPatchDiff(container, null);
    assert.equal(container.hidden, true);
    assert.deepEqual(container.children, []);

    renderPatchDiff(container, { previousRevision: "0123456789abcdef" });
    assert.equal(container.hidden, false);
    assert.equal(container.children.length, 1);
    assert.equal(container.children[0].textContent,
      "Patch diff (01234567 -> current): no sketch or combat mechanic changes detected.");
  });
});

test("patch diff lists mechanics and catalog changes with shortened hashes and limits", () => {
  const created = [];
  const hash = "a".repeat(40);
  withGlobals({ document: { createElement: tag => makeNode(tag, created) } }, () => {
    const container = makeNode("div");
    renderPatchDiff(container, {
      mechanicsDiff: { changes: Array.from({ length: 22 }, (_, index) => ({ field: `m${index}`, before: hash, after: index })) },
      catalogChanges: [
        { name: "Vinchy", summary: "attack 10 -> 12" },
        { id: "rose_window", kind: "added" },
        {},
        ...Array.from({ length: 30 }, (_, index) => ({ field: `c${index}`, before: "x", after: null })),
      ],
    });
    assert.equal(container.hidden, false);
    const [heading, mechanicsTitle, mechanicsList, catalogTitle, catalogList] = container.children;
    assert.equal(heading.textContent,
      "Patch diff (previous -> current): 33 sketch change(s), 22 combat mechanic change(s).");
    assert.equal(mechanicsTitle.textContent, "Combat mechanics");
    assert.equal(mechanicsList.children.length, 20);
    assert.equal(mechanicsList.children[0].textContent, "m0: aaaaaaaaaaaa… -> 0");
    assert.equal(catalogTitle.textContent, "Catalog changes");
    assert.equal(catalogList.children.length, 25);
    assert.deepEqual(catalogList.children.slice(0, 4).map(node => node.textContent), [
      "Vinchy: attack 10 -> 12",
      "rose_window: added",
      "sketch: updated",
      "c0: \"x\" -> null",
    ]);
  });
});

test("decision Markdown describes the next move in the words of the dashboard", () => {
  const markdown = formatDecisionMarkdown({
    recommendation: { action: "fight_artist", reason: "artist_ready" },
    nextAction: { type: "fight_artist", title: "Fight the Artist", detail: "Win chance 95.0% in 200 simulated fights." },
  });
  assert.match(markdown, /\*\*Fight the Artist\*\* — Win chance 95\.0% in 200 simulated fights\.$/m);
  assert.doesNotMatch(markdown, /artist_ready|fight_artist/);
});
