#!/usr/bin/env node
/**
 * Write a macOS Finder `.DS_Store` directly onto a mounted HFS+ DMG volume.
 *
 * Unlike AppleScript (`tell application "Finder"`), this requires zero GUI
 * Automation/TCC permissions, never flashes a Finder window, and works reliably
 * in local terminals, agent shells, and headless CI.
 *
 * Usage:
 *   node scripts/write-dmg-dsstore.mjs \
 *     --mount /Volumes/LinkR2 \
 *     --volname LinkR2 \
 *     --app "LinkR2.app" \
 *     --background ".background/background.tiff"
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DMG_LAYOUT } from "./generate-dmg-bg.mjs";

const MAC_EPOCH_OFFSET_SEC = 2082844800; // Seconds between 1904-01-01 and 1970-01-01
const TITLEBAR_HEIGHT = 28;

function toMacTimestamp(ms) {
  const sec = Math.floor(ms / 1000) + MAC_EPOCH_OFFSET_SEC;
  return Math.max(0, Math.min(0xffffffff, sec)) >>> 0;
}

function encodeUtf16BE(str) {
  const buf = Buffer.alloc(str.length * 2);
  for (let i = 0; i < str.length; i += 1) {
    buf.writeUInt16BE(str.charCodeAt(i), i * 2);
  }
  return buf;
}

function encodePascalString(str, maxBytes) {
  const raw = Buffer.from(str, "utf8").subarray(0, maxBytes);
  const out = Buffer.alloc(1 + maxBytes);
  out.writeUInt8(raw.length, 0);
  raw.copy(out, 1);
  return out;
}

function encodeTlv(tag, payload) {
  const pad = payload.length % 2 === 1 ? 1 : 0;
  const buf = Buffer.alloc(4 + payload.length + pad);
  buf.writeInt16BE(tag, 0);
  buf.writeUInt16BE(payload.length, 2);
  payload.copy(buf, 4);
  return buf;
}

/**
 * Build a standard macOS Alias v2 record pointing to the background image inside
 * a mounted HFS+ volume (matching Finder / appdmg / dmgbuild).
 */
function buildHfsAliasV2({ mountDir, volName, bgRelPath }) {
  const bgAbsPath = path.join(mountDir, bgRelPath);
  const parentRel = path.dirname(bgRelPath);
  const parentName = path.basename(parentRel);
  const targetName = path.basename(bgRelPath);
  const parentAbsPath = path.join(mountDir, parentRel);

  const volStat = fs.statSync(mountDir);
  const parentStat = fs.statSync(parentAbsPath);
  const targetStat = fs.statSync(bgAbsPath);

  const header = Buffer.alloc(150);
  // 0..3: appInfo = 0
  // 4..5: totalLength (filled after assembling TLVs)
  header.writeUInt16BE(2, 6); // alias version 2
  header.writeUInt16BE(0, 8); // kind = file
  encodePascalString(volName, 27).copy(header, 10); // 10..37
  header.writeUInt32BE(toMacTimestamp(volStat.birthtimeMs || volStat.ctimeMs), 38);
  header.write("H+", 42, "ascii"); // HFS+ signature
  header.writeUInt16BE(5, 44); // ejectable disk image
  header.writeUInt32BE(Number(parentStat.ino) >>> 0, 46);
  encodePascalString(targetName, 63).copy(header, 50); // 50..113
  header.writeUInt32BE(Number(targetStat.ino) >>> 0, 114);
  header.writeUInt32BE(toMacTimestamp(targetStat.birthtimeMs || targetStat.ctimeMs), 118);
  // 122..129: fileType & creator = 0
  header.writeInt16BE(-1, 130); // nlvlFrom
  header.writeInt16BE(-1, 132); // nlvlTo
  header.writeUInt32BE(0x00000d02, 134); // volume attributes
  header.writeUInt16BE(0, 138); // volumeFSId

  const cnidPath = Buffer.alloc(4);
  cnidPath.writeUInt32BE(Number(parentStat.ino) >>> 0, 0);

  const unicodeTarget = Buffer.concat([
    Buffer.from([(targetName.length >> 8) & 0xff, targetName.length & 0xff]),
    encodeUtf16BE(targetName),
  ]);
  const unicodeVol = Buffer.concat([
    Buffer.from([(volName.length >> 8) & 0xff, volName.length & 0xff]),
    encodeUtf16BE(volName),
  ]);

  const carbonPath = `${volName}:${bgRelPath.split("/").join(":")}`;
  const posixRel = bgRelPath.replace(/^\/+/, "");

  const tlvs = [
    encodeTlv(0, Buffer.from(parentName, "utf8")),
    encodeTlv(1, cnidPath),
    encodeTlv(2, Buffer.from(carbonPath, "utf8")),
    encodeTlv(14, unicodeTarget),
    encodeTlv(15, unicodeVol),
    encodeTlv(18, Buffer.from(posixRel, "utf8")),
    encodeTlv(19, Buffer.from(mountDir, "utf8")),
    encodeTlv(-1, Buffer.alloc(0)),
  ];

  const alias = Buffer.concat([header, ...tlvs]);
  alias.writeUInt16BE(alias.length, 4);
  return alias;
}

function escapeXml(str) {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function plistValueXml(val) {
  if (typeof val === "boolean") return val ? "<true/>" : "<false/>";
  if (typeof val === "number") {
    return Number.isInteger(val) ? `<integer>${val}</integer>` : `<real>${val}</real>`;
  }
  if (typeof val === "string") return `<string>${escapeXml(val)}</string>`;
  if (Buffer.isBuffer(val)) return `<data>${val.toString("base64")}</data>`;
  if (val && typeof val === "object" && "__real" in val) {
    return `<real>${val.__real}</real>`;
  }
  throw new Error(`Unsupported plist value: ${typeof val}`);
}

function toBinaryPlist(dict) {
  const entries = Object.entries(dict)
    .map(([k, v]) => `  <key>${escapeXml(k)}</key>\n  ${plistValueXml(v)}`)
    .join("\n");
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n${entries}\n</dict>\n</plist>\n`;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "linkr2-bplist-"));
  try {
    const xmlPath = path.join(tmpDir, "in.plist");
    const binPath = path.join(tmpDir, "out.plist");
    fs.writeFileSync(xmlPath, xml, "utf8");
    execFileSync("plutil", ["-convert", "binary1", "-o", binPath, xmlPath], {
      stdio: "pipe",
    });
    return fs.readFileSync(binPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function encodeRecord({ filename, structId, type, value }) {
  const nameBuf = encodeUtf16BE(filename);
  const nameLen = Buffer.alloc(4);
  nameLen.writeUInt32BE(filename.length, 0);

  const idBuf = Buffer.from(structId, "ascii");
  const typeBuf = Buffer.from(type, "ascii");

  let payload;
  if (type === "blob") {
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(value.length, 0);
    payload = Buffer.concat([lenBuf, value]);
  } else if (type === "long") {
    payload = Buffer.alloc(4);
    payload.writeUInt32BE(value >>> 0, 0);
  } else if (type === "type") {
    payload = Buffer.from(value, "ascii");
  } else {
    throw new Error(`Unsupported DS_Store type: ${type}`);
  }

  return Buffer.concat([nameLen, nameBuf, idBuf, typeBuf, payload]);
}

function encodeIloc(x, y) {
  const buf = Buffer.alloc(16);
  buf.writeUInt32BE(Math.round(x) >>> 0, 0);
  buf.writeUInt32BE(Math.round(y) >>> 0, 4);
  buf.writeUInt32BE(0xffffffff, 8);
  buf.writeUInt32BE(0xffff0000, 12);
  return buf;
}

/**
 * Assemble a complete Bud1 `.DS_Store` binary containing the given records.
 */
function buildDsStoreBuffer(records) {
  const sorted = [...records].sort((a, b) => {
    const an = a.filename.toLowerCase();
    const bn = b.filename.toLowerCase();
    if (an !== bn) return an < bn ? -1 : 1;
    return a.structId < b.structId ? -1 : a.structId > b.structId ? 1 : 0;
  });

  const encodedRecords = sorted.map(encodeRecord);
  const leafHeader = Buffer.alloc(8);
  leafHeader.writeUInt32BE(0, 0); // P = 0 (leaf node)
  leafHeader.writeUInt32BE(encodedRecords.length, 4);
  const leafData = Buffer.concat([leafHeader, ...encodedRecords]);

  // Pick smallest power-of-2 block >= 4096 that fits leafData
  let nodePower = 12;
  while ((1 << nodePower) < leafData.length) nodePower += 1;
  const nodeSize = 1 << nodePower;
  const nodeOffset = nodeSize; // aligned to nodeSize (0x1000 for 4KB, 0x2000 for 8KB)

  const rootOffset = 0x800; // 2048
  const rootSize = 0x800;
  const rootPower = 11;

  const dsdbOffset = 0x20; // 32
  const dsdbPower = 5;

  const fileSize = 4 + nodeOffset + nodeSize;
  const out = Buffer.alloc(fileSize);

  // 1) Alignment preamble
  out.writeUInt32BE(1, 0);

  // 2) Bud1 header (at offset 4)
  out.write("Bud1", 4, "ascii");
  out.writeUInt32BE(rootOffset, 8);
  out.writeUInt32BE(rootSize, 12);
  out.writeUInt32BE(rootOffset, 16);
  out.writeUInt32BE(0x0000100c, 20);

  // 3) Block 1: DSDB B-tree superblock (at 4 + 0x20)
  const dsdbBase = 4 + dsdbOffset;
  out.writeUInt32BE(2, dsdbBase + 0); // root node block index = 2
  out.writeUInt32BE(0, dsdbBase + 4); // internal levels = 0
  out.writeUInt32BE(sorted.length, dsdbBase + 8); // total records
  out.writeUInt32BE(1, dsdbBase + 12); // total nodes = 1
  out.writeUInt32BE(nodeSize, dsdbBase + 16); // page size

  // 4) Block 0: Root allocator directory (at 4 + 0x800)
  let p = 4 + rootOffset;
  out.writeUInt32BE(3, p); // 3 allocated blocks
  p += 4;
  out.writeUInt32BE(0, p);
  p += 4;

  // Block address table (padded to 256 entries)
  out.writeUInt32BE(rootOffset | rootPower, p);
  p += 4;
  out.writeUInt32BE(dsdbOffset | dsdbPower, p);
  p += 4;
  out.writeUInt32BE(nodeOffset | nodePower, p);
  p += 4;
  p += (256 - 3) * 4;

  // TOC: 1 entry ("DSDB" -> block 1)
  out.writeUInt32BE(1, p);
  p += 4;
  out.writeUInt8(4, p);
  p += 1;
  out.write("DSDB", p, "ascii");
  p += 4;
  out.writeUInt32BE(1, p);
  p += 4;

  // Free lists for powers 0..31 covering unused gaps in [0..nodeOffset+nodeSize)
  const freeByPower = new Map([
    [6, [0x40]],
    [7, [0x80]],
    [8, [0x100]],
    [9, [0x200]],
    [10, [0x400]],
  ]);
  for (let k = 12; k < nodePower; k += 1) {
    freeByPower.set(k, [1 << k]);
  }
  for (let k = 0; k < 32; k += 1) {
    const list = freeByPower.get(k) || [];
    out.writeUInt32BE(list.length, p);
    p += 4;
    for (const off of list) {
      out.writeUInt32BE(off, p);
      p += 4;
    }
  }

  // 5) Block 2: B-tree leaf node (at 4 + nodeOffset)
  leafData.copy(out, 4 + nodeOffset);

  return out;
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith("--")) {
      out[argv[i].slice(2)] = argv[i + 1];
      i += 1;
    }
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const mountDir = args.mount;
  const volName = args.volname || "LinkR2";
  const appName = args.app || "LinkR2.app";
  const bgRelPath = args.background || ".background/background.tiff";

  if (!mountDir || !fs.existsSync(mountDir)) {
    throw new Error(`Missing or invalid --mount directory: ${mountDir}`);
  }

  const { width, height, iconSize, appPos, applicationsPos } = DMG_LAYOUT;
  const aliasBuf = buildHfsAliasV2({ mountDir, volName, bgRelPath });

  const bwsp = toBinaryPlist({
    ContainerShowSidebar: false,
    ShowPathbar: false,
    ShowSidebar: false,
    ShowStatusBar: false,
    ShowTabView: false,
    ShowToolbar: false,
    WindowBounds: `{{160, 140}, {${width}, ${height + TITLEBAR_HEIGHT}}}`,
  });

  const icvp = toBinaryPlist({
    arrangeBy: "none",
    backgroundColorBlue: { __real: 0.9922 },
    backgroundColorGreen: { __real: 0.9765 },
    backgroundColorRed: { __real: 0.9647 },
    backgroundImageAlias: aliasBuf,
    backgroundType: 2,
    gridOffsetX: { __real: 0 },
    gridOffsetY: { __real: 0 },
    gridSpacing: { __real: 100 },
    iconSize: { __real: iconSize },
    labelOnBottom: true,
    showIconPreview: true,
    showItemInfo: false,
    textSize: { __real: 12 },
    viewOptionsVersion: 1,
  });

  const records = [
    { filename: ".", structId: "bwsp", type: "blob", value: bwsp },
    { filename: ".", structId: "icvp", type: "blob", value: icvp },
    { filename: ".", structId: "vSrn", type: "long", value: 1 },
    { filename: ".", structId: "vstl", type: "type", value: "icnv" },
    {
      filename: "Applications",
      structId: "Iloc",
      type: "blob",
      value: encodeIloc(applicationsPos.x, applicationsPos.y),
    },
    {
      filename: appName,
      structId: "Iloc",
      type: "blob",
      value: encodeIloc(appPos.x, appPos.y),
    },
  ];

  const dsStorePath = path.join(mountDir, ".DS_Store");
  const dsStoreBuf = buildDsStoreBuffer(records);
  fs.writeFileSync(dsStorePath, dsStoreBuf);
  console.log(
    `Wrote ${dsStorePath} (${dsStoreBuf.length} bytes, ${records.length} records, alias ${aliasBuf.length} bytes)`,
  );
}

main();
