import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

function readArgument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1]?.trim() ?? "" : "";
}

function git(repository, args, allowMissing = false) {
  const result = spawnSync("git", ["-C", repository, ...args], {
    encoding: "utf8"
  });
  if (result.status === 0) {
    return result.stdout.trim();
  }
  if (allowMissing) {
    return "";
  }
  const detail = result.stderr.trim() || result.stdout.trim() || `退出状态 ${result.status ?? "未知"}`;
  throw new Error(`Git 校验失败：${detail}`);
}

const repository = resolve(readArgument("--root") || process.cwd());
const version = readArgument("--version");
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  process.stderr.write("release-version: --version 必须使用 major.minor.patch\n");
  process.exit(2);
}

try {
  const headCommit = git(repository, ["rev-parse", "--verify", "HEAD"]);
  const tagName = `v${version}`;
  const tagCommit = git(repository, ["rev-parse", "--verify", `${tagName}^{commit}`], true);
  if (!tagCommit) {
    process.stdout.write(`release-version: available; version=${version}; commit=${headCommit}\n`);
  } else if (tagCommit === headCommit) {
    process.stdout.write(`release-version: aligned; version=${version}; commit=${headCommit}\n`);
  } else {
    process.stderr.write(
      `release-version: 版本号已由其他提交发布；version=${version}; tagCommit=${tagCommit}; headCommit=${headCommit}；请先递增 package.json 版本\n`
    );
    process.exit(1);
  }
} catch (error) {
  process.stderr.write(`release-version: ${error instanceof Error ? error.message : "未知校验错误"}\n`);
  process.exit(1);
}
