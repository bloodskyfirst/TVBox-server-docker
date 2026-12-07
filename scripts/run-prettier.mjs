import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

const mode = process.argv[2] === "--write" ? "--write" : "--check";
const formatBase = process.env.FORMAT_BASE?.trim();

function readGitLines(args) {
  try {
    return execFileSync("git", args, { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function isFormatTarget(file) {
  if (file === "package-lock.json" || !existsSync(file)) {
    return false;
  }
  if (file === "index.html" || /^(?:vite|vitest)\.config\.ts$/.test(file)) {
    return true;
  }
  return /^(?:src|tests)\/.*\.(?:css|ts|tsx)$/.test(file);
}

let candidates;
if (formatBase && /^[0-9a-f]{7,40}$/i.test(formatBase) && !/^0+$/.test(formatBase)) {
  candidates = readGitLines(["diff", "--name-only", "--diff-filter=ACMR", `${formatBase}...HEAD`, "--"]);
} else {
  candidates = [
    ...readGitLines(["diff", "--name-only", "--diff-filter=ACMR", "HEAD", "--"]),
    ...readGitLines(["ls-files", "--others", "--exclude-standard"])
  ];
}

const files = [...new Set(candidates)].filter(isFormatTarget).sort();
if (files.length === 0) {
  console.log("No changed source files require formatting checks.");
  process.exit(0);
}

const prettier = process.platform === "win32" ? "node_modules/.bin/prettier.cmd" : "node_modules/.bin/prettier";
const result = spawnSync(prettier, [mode, ...files], { stdio: "inherit" });
process.exit(result.status ?? 1);
