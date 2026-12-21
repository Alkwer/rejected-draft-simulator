// @ts-check
import { requestError } from "./web-request-limits.js";

/**
 * Run journal and webhook settings. Returns the JSON answer. The caller checks that the request is local.
 * @param {{ journal: ReturnType<typeof import("./run-journal.js").createRunJournal>,
 *   notifier: ReturnType<typeof import("./notifications.js").createNotifier>, pathname: string, method: string,
 *   headers: import("node:http").IncomingHttpHeaders, readBody: () => Promise<Record<string, any>> }} request
 */
export async function handleRunRequest({ journal, notifier, pathname, method, headers, readBody }) {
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
    if (body) {
      if (body.action !== "label" || !journal.known(body.loadout)) throw requestError("Choose a loadout from the journal.");
      journal.setLabel(body.loadout, body.label);
    }
    return { ok: true, ...journal.overview() };
  }
  if (body?.action === "save") notifier.save(body);
  else if (body?.action === "remove") notifier.remove();
  else if (body?.action === "test") await notifier.test();
  else if (body) throw requestError("Unknown alert operation.");
  return { ok: true, ...notifier.get() };
}
