// @ts-check
import fs from "node:fs";
import { isIP } from "node:net";
import { formatDuration, formatQ } from "../web/run-journal-text.js";
import { writeJsonFile } from "./run-journal.js";
import { requestError } from "./web-request-limits.js";

export const NOTIFICATION_EVENTS = ["matched", "audit", "error", "redrawDue"];
const TYPES = ["discord", "ntfy", "json"];
const TIMEOUT_MS = 10_000;
const MAX_TEXT = 1500;

function isPrivateHost(hostname) {
  let host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host === "::1") return true;
  const mappedDotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(host);
  if (mappedDotted) host = mappedDotted[1];
  else {
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      host = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    }
  }
  if (isIP(host) === 6) return /^f[cd]|^fe[89ab]/.test(host);
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split(".").map(Number);
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b < 32);
}

export function validateWebhook({ type, url, events }) {
  if (!TYPES.includes(type)) throw requestError("Choose Discord, ntfy or JSON.");
  let parsed;
  try { parsed = new URL(String(url ?? "").trim()); } catch { throw requestError("Enter the full webhook address, starting with https://."); }
  if (parsed.username || parsed.password) throw requestError("Remove the user name and password from the webhook address.");
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isPrivateHost(parsed.hostname)))
    throw requestError("Use https. Plain http works only for this computer or your local network.");
  if (type === "discord" && !(/(^|\.)discord(app)?\.com$/.test(parsed.hostname) && parsed.pathname.startsWith("/api/webhooks/")) && !isPrivateHost(parsed.hostname))
    throw requestError("A Discord webhook starts with https://discord.com/api/webhooks/.");
  if (type === "ntfy" && !/^\/[\w-]+$/.test(parsed.pathname)) throw requestError("Add your topic to the ntfy address, such as https://ntfy.sh/your-topic.");
  if (!Array.isArray(events) || !events.length || !events.every(event => NOTIFICATION_EVENTS.includes(event)))
    throw requestError("Choose at least one alert.");
  return { type, url: parsed.href, events: [...new Set(events)] };
}

/**
 * The request for one alert. Discord mentions stay off because sketch names are free text.
 * @param {{ type: string }} config
 * @param {Alert} alert
 * @returns {{ headers: Record<string, string>, body: string }}
 */
export function webhookRequest({ type }, { event, title, message }) {
  const text = message.slice(0, MAX_TEXT);
  if (type === "ntfy") return { headers: { "content-type": "text/plain; charset=utf-8", title }, body: text };
  const body = type === "discord" ? { content: `**${title}**\n${text}`, allowed_mentions: { parse: [] } } : { event, title, message: text };
  return { headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

/**
 * The alert for an automation or journal event, or null when the event needs none.
 * @param {Record<string, any>} event
 * @param {(id: string) => string} [nameFor]
 * @returns {Alert | null}
 */
export function alertFor(event, nameFor = id => id) {
  if (event.type === "matched") {
    const detail = [...(event.hits ?? []).map(nameFor), ...(event.projectedQ ? [`projected Q ${formatQ(event.projectedQ)}`] : [])].join(", ");
    return { event: "matched", title: "Redraw matched", message: `Kept redraw #${event.number}${detail ? `: ${detail}` : ""}.` };
  }
  if (event.type === "audit-complete") return { event: "audit", title: "Audit complete", message: event.message || "Audit complete." };
  if (event.type === "error") return { event: "error", title: event.auditing ? "Audit stopped" : "Redraw stopped", message: event.message };
  if (event.type === "redraw-due") {
    const { current, elapsedSeconds, readyTimeSkips = 0, saveTimeSkips = 0, skillUpgrades = null } = event.timing;
    const action = readyTimeSkips > 0
      ? `Use ${readyTimeSkips === 1 ? "your Temporal Skip" : `${readyTimeSkips} Temporal Skips`} before redrawing. `
      : saveTimeSkips > 0
        ? `Save your ${saveTimeSkips === 1 ? "ready Temporal Skip" : `${saveTimeSkips} ready Temporal Skips`} for the next run. `
        : "";
    const reason = skillUpgrades
      ? `Redraw #${event.number} can buy ${skillUpgrades.levels} skill ${skillUpgrades.levels === 1 ? "level" : "levels"}: `
      : `Redraw #${event.number} has peaked: `;
    return { event: "redrawDue", title: readyTimeSkips > 0 ? "Use Temporal Skip, then redraw" : "Time to redraw",
      message: `${action}${reason}${formatQ(current.quintessence)} Q after ${formatDuration(elapsedSeconds)}, ${formatQ(current.perHour)} Q per hour.` };
  }
  return null;
}

/** @typedef {{ type: string, url: string, events: string[] }} WebhookConfig */
/** @typedef {{ event: string, title: string, message: string }} Alert */

/**
 * Sends alerts to one webhook. The address stays in a local file and is never returned in full.
 * @param {{ file: string, nameFor?: (id: string) => string, onError?: (error: Error) => void, fetchImpl?: typeof fetch }} options
 */
export function createNotifier({ file, nameFor, onError = () => {}, fetchImpl = fetch }) {
  /** @type {{ at: number, ok: boolean, error: string | null } | null} */
  let last = null;
  /** @returns {WebhookConfig | null} */
  function read() {
    try {
      const config = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!config || typeof config !== "object" || Array.isArray(config)) return null;
      return validateWebhook(config);
    } catch (/** @type {any} */ error) {
      if (error.code === "ENOENT" || error instanceof SyntaxError || error instanceof TypeError || error.status === 400) return null;
      throw error;
    }
  }
  /** @param {WebhookConfig} config @param {Alert} alert */
  async function deliver(config, alert) {
    /** @type {string | null} */
    let failure = null;
    try {
      const response = await fetchImpl(config.url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), ...webhookRequest(config, alert) });
      await response.body?.cancel();
      if (!response.ok) failure = `The webhook answered with status ${response.status}.`;
    } catch (/** @type {any} */ error) {
      failure = error.name === "TimeoutError" ? "The webhook did not answer in 10 seconds." : "Could not reach the webhook.";
    }
    const result = { at: Date.now(), ok: !failure, error: failure };
    last = result;
    if (failure) onError(new Error(failure));
    return result;
  }
  return {
    get() {
      const config = read();
      if (!config) return { configured: false, last };
      const { host } = new URL(config.url);
      return { configured: true, type: config.type, events: config.events, address: `${host}/…${config.url.slice(-4)}`, last };
    },
    save(input) {
      const previous = read();
      // The page never receives the saved address, so an empty field keeps it.
      const url = String(input.url ?? "").trim() || (previous && previous.type === input.type ? previous.url : "");
      writeJsonFile(file, validateWebhook({ ...input, url }));
      last = null;
    },
    remove() { fs.rmSync(file, { force: true }); last = null; },
    async test() {
      const config = read();
      if (!config) throw requestError("Save a webhook first.");
      const result = await deliver(config, { event: "test", title: "Rejected Draft Simulator", message: "Test alert. Alerts from this simulator arrive here." });
      if (!result.ok) throw requestError(result.error ?? "", 502);
    },
    notify(event) {
      const alert = alertFor(event, nameFor);
      const config = alert && read();
      if (!alert || !config?.events.includes(alert.event)) return null;
      return deliver(config, alert);
    },
  };
}
