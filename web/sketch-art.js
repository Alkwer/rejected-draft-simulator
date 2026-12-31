import { readJsonResponse } from "./http-json.js";

// Drawings come from the player's own Steam install. Without one, every sketch keeps a blank paper card with its initial.
let known = new Set();

export async function loadSketchArt(fetcher = fetch) {
  try {
    const response = await fetcher("/api/sketch-art");
    const data = await readJsonResponse(response, "Could not load sketch art.");
    known = new Set(Array.isArray(data.ids) ? data.ids : []);
  } catch {
    known = new Set();
  }
  return known.size;
}

/** The sketch's name is always written next to its drawing, so the drawing itself stays out of the accessibility tree. */
export function sketchArt({ id, name = id }, { className = "", eager = false } = {}) {
  const card = document.createElement("span");
  card.className = `sketch-art ${className}`.trim();
  card.setAttribute("aria-hidden", "true");
  if (known.has(id)) {
    const image = document.createElement("img");
    image.alt = "";
    image.width = image.height = 256;
    image.decoding = "async";
    if (!eager) image.loading = "lazy";
    image.src = `/api/sketch-art/${encodeURIComponent(id)}`;
    image.addEventListener("error", () => { card.textContent = initial(name); });
    card.append(image);
  } else card.textContent = initial(name);
  return card;
}

function initial(name) {
  return (String(name).match(/[\p{L}\p{N}]/u)?.[0] ?? "?").toUpperCase();
}
