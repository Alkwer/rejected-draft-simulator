// @ts-check
import { isBrushMinutes, isBrushSoftcaps, MAX_BRUSH_MINUTES, MAX_BRUSH_SOFTCAPS } from "./brush-plan.js";
import { isClosedHours, MAX_CLOSED_HOURS } from "./redraw-timing.js";
import { requestError } from "./web-request-limits.js";

/**
 * Run journal and webhook settings. Returns the JSON answer. The caller checks that the request is local.
 * @param {{ journal: ReturnType<typeof import("./run-journal.js").createRunJournal>,
 *   notifier: ReturnType<typeof import("./notifications.js").createNotifier>, pathname: string, method: string,
 *   searchParams: URLSearchParams,
 *   headers: import("node:http").IncomingHttpHeaders, readBody: () => Promise<Record<string, any>> }} request
 */
export async function handleRunRequest({ journal, notifier, pathname, searchParams, method, headers, readBody }) {
  if (!["GET", "POST"].includes(method)) throw requestError("Unsupported operation.", 405);
  /** @type {Record<string, any> | null} */
  let body = null;
  if (method === "POST") {
    // A custom header needs a preflight, so another site cannot send this form for the user.
    if (headers["x-redraw-control"] !== "1" || headers["content-type"]?.split(";")[0] !== "application/json")
      throw requestError("Change these settings in the local simulator.", 403);
    body = await readBody();
  }
  if (pathname === "/api/run-journal") {
    const closedHours = searchParams.has("closedHours") ? Number(searchParams.get("closedHours")) : undefined;
    if (closedHours !== undefined && !isClosedHours(closedHours)) throw requestError(`Enter more than 0 and at most ${MAX_CLOSED_HOURS} hours.`);
    const brushMinutes = searchParams.has("brushMinutes") ? Number(searchParams.get("brushMinutes")) : undefined;
    if (brushMinutes !== undefined && !isBrushMinutes(brushMinutes)) throw requestError(`Enter whole minutes from 1 to ${MAX_BRUSH_MINUTES}.`);
    const brushSoftcaps = searchParams.has("brushSoftcaps") ? Number(searchParams.get("brushSoftcaps")) : undefined;
    if (brushSoftcaps !== undefined && !isBrushSoftcaps(brushSoftcaps)) throw requestError(`Enter a whole number of softcaps from 1 to ${MAX_BRUSH_SOFTCAPS}.`);
    if (body) {
      if (body.action !== "label" || !journal.known(body.loadout)) throw requestError("Choose a loadout from the journal.");
      journal.setLabel(body.loadout, body.label);
    }
    return { ok: true, ...journal.overview({ closedHours, brushMinutes, brushSoftcaps }) };
  }
  if (body?.action === "save") notifier.save(body);
  else if (body?.action === "remove") notifier.remove();
  else if (body?.action === "test") await notifier.test();
  else if (body) throw requestError("Unknown alert operation.");
  return { ok: true, ...notifier.get() };
}
