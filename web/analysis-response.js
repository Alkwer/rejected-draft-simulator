// @ts-check
import { readJsonResponse } from "./http-json.js";

// A streamed report can include the roster and fight odds before the recommendation.
export async function readAnalysisResponse(response, onPrimary, onBoard, resultKey = "analysis") {
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) {
    const data = await readJsonResponse(response, "Analysis failed.");
    if (!data.ok) throw Object.assign(new Error(data.error ?? "Analysis failed."), { status: response.status });
    return data;
  }
  if (!response.body) throw new Error("The connection closed before the full analysis arrived. Run the simulation again.");
  let buffer = "";
  let complete;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = chunk.split("\n");
    for (const line of lines.slice(0, -1)) {
      let record;
      try {
        record = JSON.parse(buffer + line);
      } catch {
        throw new Error("Received a malformed analysis record. Run the simulation again.");
      }
      buffer = "";
      if (record.roster || record.board) onBoard?.(record);
      else if (record.primary) onPrimary?.(record.primary, record);
      else if (record.progress) onPrimary?.(record, record);
      else if (record.ok && record[resultKey]) complete = record;
      else throw new Error(record.error ?? "Invalid analysis response.");
    }
    buffer += lines.at(-1);
  }
  if (complete && !buffer) return complete;
  throw new Error("The connection closed before the full analysis arrived. Run the simulation again.");
}
