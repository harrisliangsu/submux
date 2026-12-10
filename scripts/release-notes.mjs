#!/usr/bin/env node
/**
 * Assembles bilingual GitHub Release notes (Chinese first, English second)
 * from CHANGELOG.zh-CN.md and CHANGELOG.md for a given version.
 *
 * Usage: node scripts/release-notes.mjs <version>
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rawVersion = process.argv[2]?.trim();

if (!rawVersion) {
  console.error("Usage: node scripts/release-notes.mjs <version>");
  process.exit(1);
}

const version = rawVersion.replace(/^v/i, "");

function extractSection(filePath, ver) {
  const content = fs.readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);
  const heading = `## ${ver}`;
  const startIdx = lines.findIndex((line) => line.trim() === heading);
  if (startIdx === -1) {
    throw new Error(`Section '${heading}' not found in ${path.basename(filePath)}`);
  }
  const body = [];
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (lines[i].startsWith("## ")) break;
    body.push(lines[i]);
  }
  const trimmed = body.join("\n").trim();
  if (!trimmed) {
    throw new Error(`Section '${heading}' in ${path.basename(filePath)} is empty`);
  }
  return trimmed;
}

const zhNotes = extractSection(path.join(ROOT, "CHANGELOG.zh-CN.md"), version);
const enNotes = extractSection(path.join(ROOT, "CHANGELOG.md"), version);

const output = [
  "## 中文更新说明",
  "",
  zhNotes,
  "",
  "---",
  "",
  "## English Release Notes",
  "",
  enNotes,
  ""
].join("\n");

process.stdout.write(output);
