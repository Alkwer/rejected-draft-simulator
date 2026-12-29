// @ts-check
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Journals, observations and the refreshed catalog. The installed app keeps them outside its own folder, which every update replaces. */
export const DATA_DIR = path.resolve(process.env.REJECTED_DRAFT_DATA_DIR || fileURLToPath(new URL("../.local", import.meta.url)));
