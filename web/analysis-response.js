// @ts-check
// A streamed report can include the roster and fight odds before the recommendation.
export async function readAnalysisResponse(response, onPrimary, onBoard, resultKey = "analysis") {
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) {
    const data = await response.json();
    if (!response.ok || !data.ok) throw Object.assign(new Error(data.error ?? "Analysis failed."), { status: response.status });
    return data;
  }
  let buffer = "";
  let complete;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = chunk.split("\n");
    for (const line of lines.slice(0, -1)) {
      const record = JSON.parse(buffer + line);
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
