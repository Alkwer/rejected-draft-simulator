import { readJsonResponse } from "./http-json.js";
import { formatAmount, statLabel } from "./stat-format.js";

const $ = id => document.getElementById(id);
const glossary = {
  vulnerability: "The enemy takes extra damage from the named source. Check the multiplier in its catalog record.",
  remedy: "Removes negative status stacks. Compare status application with the target's capacity to clear them.",
  opacity: "Can prevent incoming status applications. Consider direct damage when status stacks fail to build.",
  thorns: "Deals reactive damage to an attacker. Check survival as well as the damage of multi-hit attacks.",
  leap: "Can interrupt an opponent's attack opportunity. Inspect the event trace when timing determines the outcome.",
  counter: "Can queue a retaliatory attack. A counter cannot start another counter.",
  varnish: "Can intercept lethal damage and restore health. A single nominally lethal hit may leave the target alive.",
  armor: "Reduces direct damage. Compare armor penetration and damage per hit against this target.",
  rewardDecay: "Repeated victories can reduce the next reward. The farm planners use the save's current counters."
};
function element(tag, value) { const el = document.createElement(tag); el.textContent = value; return el; }
for (const [name, description] of Object.entries(glossary)) $("glossary").append(element("dt", name), element("dd", description));
const normalize = text => String(text).normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_-]/g, " ");
let catalog;
let generation = 0;
let requestedId;
function historicalNames(item) { return catalog.previousNames?.[item.id] ?? []; }
function selectMatches(preferred = $("sketch").value, keepRequested = false) {
  const query = normalize($("search").value.trim());
  const matches = catalog.sketches.filter(s => normalize([s.name, s.id, s.rarity, ...s.tags, ...s.aliases, ...historicalNames(s),
    ...Object.keys(s.stats), ...(s.vulnerability ?? []), ...(s.immunities ?? []), ...s.rewards.map(r => r.statName), ...s.currencyRewards.map(r => r.name)].join(" ")).includes(query));
  $("sketch").replaceChildren(...matches.map(s => new Option(s.name + " · " + s.rarity, s.id)));
  if (matches.some(s => s.id === preferred)) $("sketch").value = preferred;
  $("libraryStatus").textContent = matches.length + (matches.length === 1 ? " sketch · " : " sketches · ") + (catalog.metadata?.gameVersion ?? "unknown patch") + (catalog.metadata?.buildId ? " · build " + catalog.metadata.buildId : "");
  if (keepRequested && preferred && !matches.some(s => s.id === preferred)) {
    $("sketch").selectedIndex = -1;
    $("libraryStatus").textContent = "The linked sketch is unavailable in this catalog. Choose another sketch.";
  }
  if (catalog.warnings?.length) $("libraryStatus").textContent += " " + catalog.warnings.join(" ");
  render();
}
function render() {
  const item = catalog.sketches.find(s => s.id === $("sketch").value);
  $("sketchName").textContent = item?.name ?? "No matching sketch";
  const facts = $("sketchFacts");
  facts.replaceChildren();
  if (!item) {
    $("patchDiff").hidden = true;
    return;
  }
  const url = new URL(location.href);
  url.searchParams.set("sketch", item.id); url.searchParams.set("edition", $("edition").value); url.searchParams.set("revision", $("revision").value);
  history.replaceState(null, "", url);
  function group(title, values) {
    facts.append(element("h3", title));
    const list = element("dl", ""); list.className = "log-stats";
    for (const [name, value] of values) list.append(element("dt", name), element("dd", value));
    facts.append(list);
  }
  group("Catalog", [["ID", item.id], ["Rarity", item.rarity], ["Aliases and previous names", [...new Set([...item.aliases, ...historicalNames(item)])].join(", ") || "None recorded"],
    ["Vulnerability", vulnerabilityLabel(item.vulnerability) || "None listed"], ["Immunities", item.immunities?.map(statLabel).join(", ") || "None listed"]]);
  group("Victory rewards", [...item.rewards.map(r => [statLabel(r.statName), formatAmount(r.amount)]), ...item.currencyRewards.map(r => [r.name, formatAmount(r.amount)])]);
  if (!item.rewards.length && !item.currencyRewards.length) facts.append(element("p", "No catalog reward."));
  group("Enemy stats and effects", Object.entries(item.stats).map(([key, value]) => [statLabel(key), formatAmount(value)]));
  if (item.advice) facts.append(element("h3","Approach"), element("p", item.advice + " Tags: " + item.tags.map(tag => String(tag).replaceAll("_", " ")).join(", ")));
  if (item.countermeasures?.length) group("Countermeasures for this catalog",
    item.countermeasures.map(rule => [rule.counter, statLabel(rule.stat) + " " + formatAmount(rule.value) + " · " + rule.advice]));
  const relevant = catalog.changes.filter(x => x.field === "sketches." + item.id || x.field.startsWith("sketches." + item.id + "."));
  $("patchDiff").hidden = $("revision").value === "current";
  $("changes").replaceChildren(...(relevant.length ? relevant.map(x => element("p", x.field + ": " + JSON.stringify(x.before) + " → " + JSON.stringify(x.after))) : [element("p", "No changes for this sketch.")]));
}
// Vulnerability is stored as [source, multiplier]; name the source and keep the multiplier readable.
function vulnerabilityLabel(vulnerability) {
  if (!vulnerability?.length) return "";
  return vulnerability.map((part, index) => index === 0 ? statLabel(part) : formatAmount(part)).join(" × ");
}
async function load(preferred) {
  requestedId = preferred;
  catalog = null;
  const run = ++generation;
  $("sketch").replaceChildren(); $("sketchName").textContent = "Loading sketch…";
  $("sketchFacts").replaceChildren(); $("patchDiff").hidden = true;
  $("libraryStatus").textContent = "Loading catalog…"; $("reload").hidden = true; $("sketch").disabled = true;
  try {
    const revision = $("revision").value;
    const response = await fetch("/api/sketch-library?" + new URLSearchParams({ edition: $("edition").value, revision }));
    const data = await readJsonResponse(response, "Could not load sketch catalog.");
    if (run !== generation) return;
    catalog = data;
    const revisions = [new Option("Current", "current"), ...data.revisions.map(r => new Option(r.gameVersion + " · " + (r.buildId || r.id.slice(0,8)), r.id))];
    // A linked archive that the list does not include still loaded, so keep it selectable.
    if (!revisions.some(option => option.value === revision)) revisions.push(new Option("Archived · " + revision.slice(0, 8), revision));
    $("revision").replaceChildren(...revisions);
    $("revision").value = revision; $("sketch").disabled = false;
    selectMatches(preferred, true);
  } catch (error) {
    if (run !== generation) return;
    catalog = null; $("sketch").replaceChildren(); $("sketchName").textContent = "Catalog unavailable"; $("sketchFacts").replaceChildren();
    $("patchDiff").hidden = true; $("libraryStatus").textContent = error.message; $("reload").hidden = false;
  }
}
$("edition").onchange = () => { $("revision").value = "current"; void load(); };
$("revision").onchange = () => load($("sketch").value);
$("search").oninput = () => { if (catalog) selectMatches(); };
$("sketch").onchange = render;
$("reload").onclick = () => load(requestedId);
const params = new URLSearchParams(location.search);
if (params.get("edition") === "web") $("edition").value = "web";
const revision = params.get("revision");
if (revision && /^[a-f0-9]{64}$/.test(revision)) $("revision").add(new Option("Archived", revision, true, true));
await load(params.get("sketch"));
