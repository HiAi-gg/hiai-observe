#!/usr/bin/env bun
/**
 * OSS Hygiene Check for HiAi Observe.
 *
 * Scans tracked public files for private infrastructure references, legacy
 * repository URLs, misspelled brand names in prose, and non-English docs.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const files = execFileSync("git", ["ls-files"], { encoding: "utf8" })
  .split("\n")
  .map((f) => f.trim())
  .filter(Boolean);

const IGNORED_FILES = new Set([
  "bun.lock",
  "frontend/bun.lock",
  "CHANGELOG.md",
  "scripts/oss-hygiene-check.ts",
  "scripts/docker-reader.ts",
  "tests/monitoring/docker-reader.test.ts",
  "tests/monitoring/log-streamer.test.ts",
]);

interface Rule {
  name: string;
  pattern: RegExp;
  skip?: (file: string) => boolean;
}

const RULES: Rule[] = [
  { name: "private Tailscale domain", pattern: /\btail[0-9a-f]{6}\.ts\.net/i },
  {
    name: "internal host reference (INFRA-01/DEV-01/BUILD-01)",
    pattern: /\b(?:INFRA-01|DEV-01|BUILD-01)\b/,
  },
  { name: "obsolete GitHub org (hiai-tools)", pattern: /hiai-tools/i },
  { name: "obsolete GitHub URL (github.com/hiai/observe)", pattern: /github\.com\/hiai\/observe/i },
  {
    name: "Cyrillic text in public file",
    pattern: /[\u0400-\u04FF]/,
  },
  {
    name: "brand spelling HiAI (use HiAi)",
    pattern: /\bHiAI\b/,
    skip: (file) => file.endsWith(".json") || file.endsWith(".ts") || file.endsWith(".js"),
  },
];

let violations = 0;

for (const file of files) {
  if (IGNORED_FILES.has(file)) continue;
  if (/\.(png|jpg|jpeg|gif|webp|ico|woff2?|pdf)$/i.test(file)) continue;

  let content: string;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    continue;
  }

  const lines = content.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const rule of RULES) {
      if (rule.skip?.(file)) continue;
      if (rule.pattern.test(line)) {
        console.error(`${file}:${i + 1}: [${rule.name}] ${line.trim().slice(0, 140)}`);
        violations++;
      }
    }
  }
}

if (violations > 0) {
  console.error(`\nOSS hygiene check failed with ${violations} violation(s).`);
  process.exit(1);
}

console.log(`OSS hygiene check passed (${files.length} tracked files scanned).`);
