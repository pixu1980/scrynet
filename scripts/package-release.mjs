import { createReadStream, lstatSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { gzipSync } from "node:zlib";

const stage = process.argv[2];
const output = process.argv[3];
if (!stage || !output) {
  console.error("usage: package-release.mjs <stage-dir> <output.tar.gz>");
  process.exit(2);
}

function walk(dir, prefix, entries) {
  const names = readdirSync(dir).sort();
  for (const name of names) {
    const full = join(dir, name);
    const rel = prefix.length > 0 ? `${prefix}/${name}` : name;
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      entries.push({ rel, type: "dir", mode: 0o755 });
      walk(full, rel, entries);
    } else if (stat.isSymbolicLink()) {
      entries.push({ rel, type: "symlink", mode: 0o777, link: readlinkSync(full) });
    } else if (stat.isFile()) {
      entries.push({ rel, type: "file", mode: stat.mode & 0o111 ? 0o755 : 0o644, full });
    }
  }
  return entries;
}

function writeString(buffer, offset, length, value) {
  Buffer.from(value, "utf8").copy(buffer, offset, 0, length);
}

function octal(buffer, offset, length, value) {
  const text = value.toString(8).padStart(length - 1, "0");
  writeString(buffer, offset, length, `${text}\0`);
}

function header(name, { mode, size, type, link }) {
  const buf = Buffer.alloc(512, 0);
  let fileName = name;
  let prefix = "";
  if (Buffer.byteLength(fileName) > 100) {
    const idx = fileName.lastIndexOf("/", 154);
    if (idx > 0) {
      prefix = fileName.slice(0, idx);
      fileName = fileName.slice(idx + 1);
    }
  }
  writeString(buf, 0, 100, fileName);
  octal(buf, 100, 8, mode);
  octal(buf, 108, 8, 0);
  octal(buf, 116, 8, 0);
  octal(buf, 124, 12, size);
  octal(buf, 136, 12, 0);
  writeString(buf, 148, 8, "        ");
  buf.write(type, 156, 1, "ascii");
  if (link) writeString(buf, 157, 100, link);
  writeString(buf, 257, 6, "ustar\0");
  writeString(buf, 263, 2, "00");
  writeString(buf, 345, 155, prefix);
  let checksum = 0;
  for (const byte of buf) checksum += byte;
  writeString(buf, 148, 8, `${checksum.toString(8).padStart(6, "0")}\0 `);
  return buf;
}

function paxHeader(name, fields) {
  const records = Object.entries(fields)
    .map(([key, value]) => {
      const base = ` ${key}=${value}\n`;
      let len = Buffer.byteLength(base) + 1;
      while (String(len).length + Buffer.byteLength(base) !== len) len = String(len).length + Buffer.byteLength(base);
      return `${len}${base}`;
    })
    .join("");
  const data = Buffer.from(records, "utf8");
  return Buffer.concat([header(`PaxHeaders/${basename(name)}`, { mode: 0o644, size: data.length, type: "x" }), data, Buffer.alloc((512 - (data.length % 512)) % 512, 0)]);
}

const entries = walk(stage, "", []);
const chunks = [];
for (const entry of entries) {
  const longName = Buffer.byteLength(entry.rel) > 100;
  const longLink = entry.link && Buffer.byteLength(entry.link) > 100;
  if (longName || longLink) {
    const fields = {};
    if (longName) fields.path = entry.rel;
    if (longLink) fields.linkpath = entry.link;
    chunks.push(paxHeader(entry.rel, fields));
  }
  if (entry.type === "dir") {
    chunks.push(header(entry.rel, { mode: entry.mode, size: 0, type: "5" }));
  } else if (entry.type === "symlink") {
    chunks.push(header(entry.rel, { mode: entry.mode, size: 0, type: "2", link: entry.link }));
  } else {
    const data = readFileSync(entry.full);
    chunks.push(header(entry.rel, { mode: entry.mode, size: data.length, type: "0" }));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
}
chunks.push(Buffer.alloc(1024, 0));
const gz = gzipSync(Buffer.concat(chunks), { level: 9 });
writeFileSync(output, gz);
