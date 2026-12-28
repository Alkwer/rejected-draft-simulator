import fs from "node:fs";
import path from "node:path";

/** Writes a Steam install with an Electron archive holding the given files, for tests that must not read the real game. */
export function writeSteamArchive(dir, members) {
  const tree = { files: {} };
  const chunks = [];
  let offset = 0;
  for (const [name, content] of Object.entries(members)) {
    const segments = name.split("/");
    const file = segments.pop();
    let folder = tree;
    for (const part of segments) folder = folder.files[part] ??= { files: {} };
    const bytes = Buffer.from(content);
    folder.files[file] = { offset: String(offset), size: bytes.length };
    chunks.push(bytes);
    offset += bytes.length;
  }
  const index = Buffer.from(JSON.stringify(tree));
  const header = Buffer.alloc(16 + Math.ceil(index.length / 4) * 4);
  [4, header.length - 8, header.length - 12, index.length].forEach((value, i) => header.writeUInt32LE(value, 4 * i));
  index.copy(header, 16);
  fs.mkdirSync(path.join(dir, "resources"), { recursive: true });
  fs.writeFileSync(path.join(dir, "resources", "app.asar"), Buffer.concat([header, ...chunks]));
}
