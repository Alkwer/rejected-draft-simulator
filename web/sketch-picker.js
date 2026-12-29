import { statLabel } from "./stat-format.js";

const removeIcon = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"/></svg>`;
const same = (left, right) => left.toLowerCase() === right.toLowerCase();

function createOption({ name, detail }) {
  const option = document.createElement("option");
  option.value = name;
  if (detail) option.label = `${name} · ${detail}`;
  return option;
}

/** Sketch names for the pickers, with the sketches on the board first. */
export function sketchChoices({ all = [], board = [] } = {}) {
  const onBoard = new Set(board.map(({ id }) => id));
  return all.filter(({ id, rarity }) => rarity !== "custom" && !id.startsWith("training_dummy_"))
    .map(({ id, name, rarity }) => ({ id, name, onBoard: onBoard.has(id), detail: onBoard.has(id) ? "on the board" : rarity }))
    .sort((a, b) => Number(b.onBoard) - Number(a.onBoard) || a.name.localeCompare(b.name));
}

export const statChoices = stats => stats.map(id => ({ id, name: statLabel(id) }));

/** The one choice a text names: its exact name or ID, or with `partial` the only name that contains it. */
export function findChoice(choices, text, partial = false) {
  const exact = choices.find(({ id, name }) => same(name, text) || same(id, text));
  if (exact || !partial) return exact;
  const matches = choices.filter(({ name }) => name.toLowerCase().includes(text.toLowerCase()));
  return matches.length === 1 ? matches[0] : undefined;
}

/**
 * A field that picks from `getChoices()` by name and keeps IDs. Picks appear below it as removable entries.
 * `getSuggested` narrows the list the browser offers; any known name or ID is still accepted.
 */
export function createPicker({ label, id, limit, noun = "sketch", ordered = false, ids = [], getChoices, getSuggested = getChoices }) {
  const root = document.createElement("div");
  root.className = "sketch-picker";
  const caption = document.createElement("label");
  caption.textContent = label;
  const input = document.createElement("input");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  if (id) input.id = id;
  const suggestions = document.createElement("datalist");
  suggestions.id = `picker-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;
  input.setAttribute("list", suggestions.id);
  caption.append(input);
  const list = document.createElement(ordered ? "ol" : "ul");
  list.className = "picked-sketches";
  const note = document.createElement("p");
  note.className = "picker-note";
  note.setAttribute("role", "status");
  root.append(caption, suggestions, list, note);
  let picked = [...ids];
  let suggested = "";

  const nameOf = value => getChoices().find(choice => choice.id === value)?.name ?? value;
  function say(text, visible = true) {
    note.textContent = text;
    note.classList.toggle("visually-hidden", !visible);
  }
  function render() {
    list.replaceChildren(...picked.map((value, index) => {
      const item = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = nameOf(value);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.innerHTML = removeIcon;
      remove.setAttribute("aria-label", `Remove ${name.textContent}`);
      remove.addEventListener("click", () => {
        picked.splice(index, 1);
        render();
        say(`Removed ${name.textContent}.`, false);
        (list.children[Math.min(index, picked.length - 1)]?.querySelector("button") ?? input).focus();
        changed();
      });
      item.append(name, remove);
      return item;
    }));
    list.hidden = picked.length === 0;
    const full = limit > 1 && picked.length >= limit;
    // Read-only keeps the focus in place, which disabling the field would drop.
    input.readOnly = full;
    input.placeholder = full ? `All ${limit} picked` : limit === 1 && picked.length ? `Pick another ${noun}` : `Pick a ${noun}`;
  }
  function changed() {
    root.dispatchEvent(new Event("input", { bubbles: true }));
  }
  /** Turns the typed text into picks. What cannot be used stays in the field with the reason below it. */
  function commit(partial = false) {
    const text = input.value.trim();
    if (!text) return "";
    const whole = findChoice(getChoices(), text, partial);
    const names = whole ? [whole.id] : text.split(",").map(part => part.trim()).filter(Boolean);
    const left = [];
    const added = [];
    let problem = "";
    for (const name of names) {
      const choice = findChoice(getChoices(), name, partial);
      if (!choice) {
        problem ||= `No ${noun} is called “${name}”. Pick one from the list.`;
        left.push(name);
      } else if (!ordered && picked.includes(choice.id)) {
        problem ||= `${choice.name} is already picked.`;
      } else if (limit === 1) {
        picked = [choice.id];
        added.push(choice.name);
      } else if (picked.length >= limit) {
        problem ||= `Only ${limit} fit here. Remove one to add ${choice.name}.`;
        left.push(name);
      } else {
        picked.push(choice.id);
        added.push(choice.name);
      }
    }
    input.value = left.join(", ");
    render();
    if (problem) say(problem);
    else say(`Added ${added.join(", ")}.`, false);
    return left.length ? problem : "";
  }
  function refresh() {
    const choices = getSuggested();
    const key = JSON.stringify(choices);
    if (key === suggested) return;
    suggested = key;
    suggestions.replaceChildren(...choices.map(createOption));
    render();
  }

  input.addEventListener("focus", refresh);
  input.addEventListener("input", event => {
    if (!note.classList.contains("visually-hidden")) say("");
    // Choosing from the list arrives as a replacement. Typing must not add “Ink” on the way to “Ink Blot”.
    const chosen = !event.inputType || event.inputType === "insertReplacementText";
    if (!chosen || !findChoice(getChoices(), input.value.trim())) return;
    commit();
    changed();
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing) return;
    // Enter picks here. It must not also submit the form around the field.
    event.preventDefault();
    if (!input.value.trim()) return;
    commit(true);
    changed();
  });
  refresh();
  render();
  return {
    root, refresh,
    get ids() { return [...picked]; },
    set ids(next) { picked = [...next]; render(); },
    /** The picked IDs, including a complete name still in the field. Throws and shows the field when the text names nothing. */
    read() {
      const problem = commit();
      if (problem) {
        for (let node = root.closest("details"); node; node = node.parentElement?.closest("details")) node.open = true;
        input.focus();
        throw new Error(problem);
      }
      return [...picked];
    },
  };
}
