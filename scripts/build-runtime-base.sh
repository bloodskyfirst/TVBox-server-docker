#!/bin/bash
set -euo pipefail

# 构建并把自托管运行时基座推送到 Docker Hub，随后原子更新 scripts/runtime-base.env。
# 基座内容等价于根目录 Dockerfile 的 prod-deps + yt-dlp-download + runtime-base 三层，
# 使用 Dockerfile.runtime-base 构建，务必保持 buildx 双架构（better-sqlite3 是原生模块）。
# 前置条件：先执行 npm run docker:login（或保证本机已 docker login）。

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DOCKER_BIN="${DOCKER:-$(command -v docker || true)}"
RUNTIME_BASE_CONFIG="${ROOT_DIR}/scripts/runtime-base.env"
RUNTIME_BASE_DOCKERFILE="${ROOT_DIR}/Dockerfile.runtime-base"
RUNTIME_BASE_REPOSITORY="${RUNTIME_BASE_REPOSITORY:-bloodskyfirst/bao-tv-box-runtime-base}"
IMAGE_PLATFORM="${IMAGE_PLATFORM:-linux/amd64,linux/arm64}"
PUSH_LATEST="${PUSH_LATEST:-1}"

if [ -z "$DOCKER_BIN" ]; then
  echo "docker not found. Install docker or set DOCKER=/path/to/docker." >&2
  exit 127
fi
if [ ! -f "$RUNTIME_BASE_DOCKERFILE" ]; then
  echo "runtime base Dockerfile not found: $RUNTIME_BASE_DOCKERFILE" >&2
  exit 1
fi
if [ ! -f "$RUNTIME_BASE_CONFIG" ]; then
  echo "runtime base config not found: $RUNTIME_BASE_CONFIG" >&2
  exit 1
fi

VERSION="$(node - "${ROOT_DIR}/package.json" <<'NODE'
const { readFileSync } = require("node:fs");
const version = JSON.parse(readFileSync(process.argv[2], "utf8")).version;
if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
  process.stderr.write("package.json version must be major.minor.patch\n");
  process.exit(1);
}
process.stdout.write(version);
NODE
)"

# 与 package-fpk.sh 的 dependency_fingerprint() 保持完全一致：只统计生产依赖。
DEPENDENCY_SHA256="$(node - "${ROOT_DIR}/package-lock.json" <<'NODE'
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const lock = JSON.parse(readFileSync(process.argv[2], "utf8"));
delete lock.version;
const productionPackages = {};
for (const [path, value] of Object.entries(lock.packages ?? {})) {
  if (path === "") {
    const root = structuredClone(value);
    delete root.version;
    delete root.devDependencies;
    productionPackages[path] = root;
  } else if (value.dev !== true) {
    productionPackages[path] = value;
  }
}
lock.packages = productionPackages;
process.stdout.write(createHash("sha256").update(JSON.stringify(lock)).digest("hex"));
NODE
)"

VERSION_TAG="${RUNTIME_BASE_REPOSITORY}:${VERSION}"
LATEST_TAG="${RUNTIME_BASE_REPOSITORY}:latest"

echo "Runtime base repository: $RUNTIME_BASE_REPOSITORY"
echo "Version: $VERSION"
echo "Dependency fingerprint: $DEPENDENCY_SHA256"
echo "Platforms: $IMAGE_PLATFORM"
echo ""

BUILD_ARGS=(
  buildx build
  -f "$RUNTIME_BASE_DOCKERFILE"
  --target runtime-base
  --platform "$IMAGE_PLATFORM"
  -t "$VERSION_TAG"
  --provenance=false
  --output=type=registry,oci-mediatypes=false
)
if [ "$PUSH_LATEST" != "0" ]; then
  BUILD_ARGS+=(-t "$LATEST_TAG")
fi

(
  cd "$ROOT_DIR"
  "$DOCKER_BIN" "${BUILD_ARGS[@]}" .
)

echo ""
echo "Resolving manifest digest for $VERSION_TAG ..."
# 不同 buildx 版本对 inspect 模板字段支持不一致：部分版本 {{.Manifest.Digest}} 会输出
# 整段 inspect 文本而不是摘要（多架构 manifest list 尤其常见）。直接解析顶层 Digest 行。
DIGEST="$(
  "$DOCKER_BIN" buildx imagetools inspect "$VERSION_TAG" \
    | awk '/^[[:space:]]*Digest:[[:space:]]*sha256:/ { sub(/^[[:space:]]*Digest:[[:space:]]*/, ""); print $1; exit }' \
    | tr -d '[:space:]'
)"
if [[ ! "$DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo "Unexpected manifest digest: $DIGEST" >&2
  exit 1
fi

PINNED_IMAGE="${RUNTIME_BASE_REPOSITORY}@${DIGEST}"
TMP_CONFIG="${RUNTIME_BASE_CONFIG}.tmp.$$"
cat > "$TMP_CONFIG" <<EOF
# 由 scripts/build-runtime-base.sh 生成：自托管运行时基座，固定到当前生产依赖的多架构清单。
# 基座内容 = Dockerfile.runtime-base（等价于原 prod-deps + yt-dlp + runtime-base 三层）。
RUNTIME_BASE_IMAGE=${PINNED_IMAGE}
RUNTIME_BASE_DEPENDENCY_SHA256=${DEPENDENCY_SHA256}
EOF
mv "$TMP_CONFIG" "$RUNTIME_BASE_CONFIG"

echo ""
echo "Runtime base pinned: $PINNED_IMAGE"
echo "Updated: $RUNTIME_BASE_CONFIG"
echo ""
echo "Next: rebuild the app image with USE_RUNTIME_BASE=1 (default), e.g."
echo "  BUILD_ANDROID_IMAGE=0 PUSH_IMAGE=1 bash scripts/package-fpk.sh"
