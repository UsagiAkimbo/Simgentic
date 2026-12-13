// claude-export.mjs — shared reader for a claude.ai data export (the zips next to its manifest).
// No dependencies: a small ZIP reader handles stored and deflated entries (not zip64).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

// ---- Minimal ZIP reader -------------------------------------------------------------------
export function readZip(file) {
  const buf = fs.readFileSync(file);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file}: not a zip`);
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error(`${file}: zip64 not supported`);
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error(`${file}: bad central directory`);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOffset + 26), lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    entries.set(name, () => (method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : (() => { throw new Error(`${name}: method ${method}`); })()));
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}



export function zipFor(exportDir, category) {
  const f = fs.readdirSync(exportDir).find((n) => n.startsWith(`${category}-`) && n.endsWith(".zip"));
  return f ? readZip(path.join(exportDir, f)) : null;
}

export const json = (getter) => JSON.parse(getter().toString("utf8"));

export const PROJECT_PATH = /\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//g;
