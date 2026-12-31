// @ts-check
/**
 * Parses an HTTP response expected to be JSON without throwing a raw SyntaxError
 * when the server returns plain text, HTML, or an empty body.
 * @param {Response} response
 * @param {string} [fallback]
 * @returns {Promise<any>}
 */
export async function readJsonResponse(response, fallback = "Request failed.") {
  const text = await response.text();
  /** @type {any} */
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { /* Handled below. */ }
  }
  if (!response.ok) {
    const message = (data && typeof data === "object" && typeof data.error === "string" && data.error)
      || (response.status ? `${fallback} (HTTP ${response.status})` : fallback);
    throw Object.assign(new Error(message), { status: response.status });
  }
  if (data == null || typeof data !== "object") {
    throw Object.assign(new Error(fallback), { status: response.status });
  }
  return data;
}
