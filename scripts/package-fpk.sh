#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BUILD_DIR="${ROOT_DIR}/dist-fpk"
STAGE_DIR="${BUILD_DIR}/stage"
APP_DIR="${STAGE_DIR}/bao-tv-box"
FRONTEND_DIST_DIR="${ROOT_DIR}/dist/public"
FNPACK_BIN="${FNPACK:-$(command -v fnpack || true)}"
DOCKER_BIN="${DOCKER:-$(command -v docker || true)}"
IMAGE_PLATFORM="${IMAGE_PLATFORM:-linux/amd64,linux/arm64}"
# android-spider 可单独指定平台：只做 arm64 时可跳过 Houdini amd64 基座与跨架构 COPY，明显更快。
ANDROID_IMAGE_PLATFORM="${ANDROID_IMAGE_PLATFORM:-$IMAGE_PLATFORM}"
# 主镜像沿用 Docker schema2 media type（已验证可推送）。
REGISTRY_OUTPUT="${REGISTRY_OUTPUT:-type=registry,oci-mediatypes=false}"
# android-spider 的基座（ghcr.io Android SDK / ReDroid）含 zstd 压缩层；用 oci-mediatypes=false
# 导出时会把 zstd 层当 gzip 读，触发 "magic number mismatch"。改用 OCI media type 并显式 gzip 重压缩。
ANDROID_REGISTRY_OUTPUT="${ANDROID_REGISTRY_OUTPUT:-type=registry,oci-mediatypes=true,compression=gzip}"
USE_RUNTIME_BASE="${USE_RUNTIME_BASE:-1}"
RUNTIME_BASE_CONFIG="${ROOT_DIR}/scripts/runtime-base.env"
ANDROID_SPIDER_VERSION_FILE="${ROOT_DIR}/android-spider-bridge/VERSION"
MANIFEST_TEMPLATE="${ROOT_DIR}/manifest.template"
APP_BUILD_READY=0

read_package_value() {
  local key="$1"
  node - "${ROOT_DIR}/package.json" "$key" <<'NODE'
const { readFileSync } = require("node:fs");

const [packagePath, key] = process.argv.slice(2);
const packageJson = JSON.parse(readFileSync(packagePath, "utf8"));
const value = packageJson[key];
if (typeof value !== "string" || value.trim() === "") {
  process.stderr.write(`package.json field must be a non-empty string: ${key}\n`);
  process.exit(1);
}
process.stdout.write(value.trim());
NODE
}

APP_NAME="$(read_package_value name)"
VERSION="$(read_package_value version)"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "BaoTvBox version in package.json must use major.minor.patch: $VERSION" >&2
  exit 1
fi
node "${ROOT_DIR}/scripts/verify-release-version.mjs" --root "$ROOT_DIR" --version "$VERSION"
RELEASE_TAG="v${VERSION}"
if [ ! -f "$MANIFEST_TEMPLATE" ]; then
  echo "FPK manifest template not found: $MANIFEST_TEMPLATE" >&2
  exit 1
fi
if [ ! -f "$ANDROID_SPIDER_VERSION_FILE" ]; then
  echo "Android Spider version file not found: $ANDROID_SPIDER_VERSION_FILE" >&2
  exit 1
fi
ANDROID_SPIDER_VERSION="$(tr -d '[:space:]' < "$ANDROID_SPIDER_VERSION_FILE")"
if [[ ! "$ANDROID_SPIDER_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Android Spider version must use major.minor.patch: $ANDROID_SPIDER_VERSION" >&2
  exit 1
fi
OUTPUT_NAME="${APP_NAME}_${VERSION}_all.fpk"
DEFAULT_IMAGE_REPOSITORY="${IMAGE_REPOSITORY:-bloodskyfirst/tvbox-server}"
APP_IMAGE="${IMAGE_TAG:-${DEFAULT_IMAGE_REPOSITORY}:${VERSION}}"
LATEST_IMAGE="${LATEST_IMAGE_TAG:-${DEFAULT_IMAGE_REPOSITORY}:latest}"
if [ -n "${ANDROID_IMAGE_REPOSITORY:-}" ]; then
  DEFAULT_ANDROID_IMAGE_REPOSITORY="$ANDROID_IMAGE_REPOSITORY"
elif [ -n "${IMAGE_REPOSITORY:-}" ]; then
  DEFAULT_ANDROID_IMAGE_REPOSITORY="${IMAGE_REPOSITORY}-android-spider"
else
  DEFAULT_ANDROID_IMAGE_REPOSITORY="bloodskyfirst/tvbox-server-android-spider"
fi
ANDROID_IMAGE="${ANDROID_IMAGE_TAG:-${DEFAULT_ANDROID_IMAGE_REPOSITORY}:${ANDROID_SPIDER_VERSION}}"
ANDROID_LATEST_IMAGE="${ANDROID_LATEST_IMAGE_TAG:-${DEFAULT_ANDROID_IMAGE_REPOSITORY}:latest}"
BUILD_ANDROID_IMAGE="${BUILD_ANDROID_IMAGE:-1}"
BUILD_REVISION="${BUILD_REVISION:-$(git -C "$ROOT_DIR" rev-parse --verify HEAD 2>/dev/null || printf 'unknown')}"
if [ -n "${BUILD_DIRTY:-}" ]; then
  BUILD_DIRTY="$BUILD_DIRTY"
elif [ -n "$(git -C "$ROOT_DIR" status --porcelain --untracked-files=normal 2>/dev/null)" ]; then
  BUILD_DIRTY="true"
else
  BUILD_DIRTY="false"
fi

dependency_fingerprint() {
  node - "${ROOT_DIR}/package-lock.json" <<'NODE'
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
// 快速发布镜像复用的是 npm ci --omit=dev 的运行时层；纯构建依赖由宿主机生成 dist，不应强制重建多架构基座。
lock.packages = productionPackages;
process.stdout.write(createHash("sha256").update(JSON.stringify(lock)).digest("hex"));
NODE
}

build_application() {
  if [ "$APP_BUILD_READY" = "1" ]; then
    return
  fi

  if [ "${SKIP_APP_BUILD:-0}" != "1" ]; then
    (
      cd "$ROOT_DIR"
      npm run build
    )
  fi

  if [ ! -f "${FRONTEND_DIST_DIR}/index.html" ] || [ ! -d "${FRONTEND_DIST_DIR}/assets" ]; then
    echo "Frontend build output is incomplete: ${FRONTEND_DIST_DIR}. Run npm run build before packaging." >&2
    exit 1
  fi
  APP_BUILD_READY=1
}

prepare_runtime_base() {
  [ -f "$RUNTIME_BASE_CONFIG" ] || {
    echo "runtime base config not found: $RUNTIME_BASE_CONFIG" >&2
    exit 1
  }
  # 配置文件只包含仓库内维护的镜像摘要和依赖指纹，不接受安装向导或外部输入。
  # shellcheck disable=SC1090
  source "$RUNTIME_BASE_CONFIG"
  current_dependency_sha256="$(dependency_fingerprint)"
  if [ "$current_dependency_sha256" != "$RUNTIME_BASE_DEPENDENCY_SHA256" ]; then
    echo "Runtime dependency fingerprint changed. Rebuild the full multi-arch image with USE_RUNTIME_BASE=0, then update scripts/runtime-base.env." >&2
    exit 1
  fi
  if [ -z "${RUNTIME_BASE_IMAGE:-}" ]; then
    echo "RUNTIME_BASE_IMAGE is empty in $RUNTIME_BASE_CONFIG" >&2
    exit 1
  fi

  # dist 是架构无关的服务端 bundle 和前端静态文件，在宿主机只构建一次即可。
  build_application
  DOCKERFILE_ARGS=(-f "${ROOT_DIR}/Dockerfile.release" --build-arg "RUNTIME_BASE_IMAGE=${RUNTIME_BASE_IMAGE}")
}

DOCKERFILE_ARGS=(-f "${ROOT_DIR}/Dockerfile")

build_docker_image() {
  local image="$1"
  local latest_image="$2"
  local custom_tag="$3"
  local push_latest="$4"
  local image_version="$5"
  shift 5
  local -a build_args
  local -a dockerfile_args=("$@")
  local -a image_labels=(
    --label "org.opencontainers.image.version=$image_version"
    --label "org.opencontainers.image.revision=$BUILD_REVISION"
  )

  if [ "${PUSH_IMAGE:-0}" = "1" ]; then
    build_args=(buildx build "${dockerfile_args[@]}" -t "$image")
    # FPK 固定使用版本 tag；未自定义 tag 时额外维护 latest，方便普通 Docker 用户升级。
    if [ -z "$custom_tag" ] && [ "$push_latest" != "0" ]; then
      build_args+=(-t "$latest_image")
    fi
    build_args+=(--provenance=false --output="$REGISTRY_OUTPUT")
    if [ -n "$IMAGE_PLATFORM" ]; then
      build_args+=(--platform "$IMAGE_PLATFORM")
    fi
    build_args+=("${image_labels[@]}")
    "$DOCKER_BIN" "${build_args[@]}" .
  else
    "$DOCKER_BIN" build "${dockerfile_args[@]}" -t "$image" "${image_labels[@]}" .
  fi
}

if [ "${BUILD_IMAGE:-0}" = "1" ] || [ "${PUSH_IMAGE:-0}" = "1" ]; then
  if [ -z "$DOCKER_BIN" ]; then
    echo "docker not found. Install docker or set DOCKER=/path/to/docker, then rerun." >&2
    exit 127
  fi
  if [ "$BUILD_ANDROID_IMAGE" = "1" ] && [ -n "${IMAGE_TAG:-}" ] && [ -z "${ANDROID_IMAGE_TAG:-}" ]; then
    echo "ANDROID_IMAGE_TAG is required when IMAGE_TAG is customized and BUILD_ANDROID_IMAGE=1." >&2
    exit 2
  fi
  if [ "$USE_RUNTIME_BASE" = "1" ]; then
    prepare_runtime_base
  fi

  (
    cd "$ROOT_DIR"
    if [ "${SKIP_APP_IMAGE:-0}" != "1" ]; then
      build_docker_image \
        "$APP_IMAGE" \
        "$LATEST_IMAGE" \
        "${IMAGE_TAG:-}" \
        "${PUSH_LATEST_IMAGE:-1}" \
        "$VERSION" \
        "${DOCKERFILE_ARGS[@]}"
    fi
    if [ "$BUILD_ANDROID_IMAGE" = "1" ]; then
      REGISTRY_OUTPUT="$ANDROID_REGISTRY_OUTPUT" IMAGE_PLATFORM="$ANDROID_IMAGE_PLATFORM" build_docker_image \
        "$ANDROID_IMAGE" \
        "$ANDROID_LATEST_IMAGE" \
        "${ANDROID_IMAGE_TAG:-}" \
        "${PUSH_ANDROID_LATEST_IMAGE:-${PUSH_LATEST_IMAGE:-1}}" \
        "$ANDROID_SPIDER_VERSION" \
        -f "${ROOT_DIR}/Dockerfile.android-spider"
    fi
  )
fi

build_application

rm -rf "$APP_DIR"
mkdir -p "$APP_DIR"

# fnOS manifest 不支持运行时变量；只在 FPK 暂存目录中写入 package.json 的真实版本，避免仓库内维护第二份主版本号。
node - "$MANIFEST_TEMPLATE" "$APP_DIR/manifest" "$VERSION" <<'NODE'
const { readFileSync, writeFileSync } = require("node:fs");

const [templatePath, outputPath, version] = process.argv.slice(2);
const placeholder = "__PACKAGE_VERSION__";
const template = readFileSync(templatePath, "utf8");
const placeholderCount = template.split(placeholder).length - 1;
if (placeholderCount !== 1) {
  process.stderr.write(`FPK manifest template must contain exactly one ${placeholder} placeholder; found ${placeholderCount}\n`);
  process.exit(1);
}
writeFileSync(outputPath, template.replace(placeholder, version));
NODE
cp -R "${ROOT_DIR}/app" "$APP_DIR/app"
cp -R "$FRONTEND_DIST_DIR" "$APP_DIR/app/frontend"
cp -R "${ROOT_DIR}/cmd" "$APP_DIR/cmd"
cp -R "${ROOT_DIR}/config" "$APP_DIR/config"
cp -R "${ROOT_DIR}/wizard" "$APP_DIR/wizard"
cp -R "${ROOT_DIR}/i18n" "$APP_DIR/i18n"
chmod +x "$APP_DIR"/cmd/*
chmod +x "$APP_DIR/app/docker/generate-hardware-compose.sh"

# fnpack 只会收录约定目录；将构建信息放入 config，确保它进入最终 FPK 的 app.tgz。
cat > "$APP_DIR/config/BUILD_INFO" <<EOF
version=$VERSION
release_tag=$RELEASE_TAG
android_version=$ANDROID_SPIDER_VERSION
commit=$BUILD_REVISION
dirty=$BUILD_DIRTY
image=$APP_IMAGE
android_image=$ANDROID_IMAGE
EOF

COMPOSE_FILE="$APP_DIR/app/docker/docker-compose.yaml"
ANDROID_COMPOSE_FILE="$APP_DIR/app/docker/docker-compose.android-1.yaml"
awk -v app_image="$APP_IMAGE" -v android_image="$ANDROID_IMAGE" '
  /^  baotvbox-android-spider:[[:space:]]*$/ {
    service = "android-spider"
    print
    next
  }
  /^  baotvbox:[[:space:]]*$/ {
    service = "main"
    print
    next
  }
  /^  baotvbox[^:]*:[[:space:]]*$/ {
    service = "sidecar"
    print
    next
  }
  /^[[:space:]]{4}volumes:[[:space:]]*$/ {
    print
    if (service == "main") {
      # 仅 FPK 暂存 Compose 挂载包内前端；源码 Compose 仍可直接使用镜像内置前端。
      print "      - ../frontend:/app/dist/public:ro"
    }
    next
  }
  /^[[:space:]]*image:/ {
    print "    image: " (service == "android-spider" ? android_image : app_image)
    next
  }
  { print }
' "$COMPOSE_FILE" > "${COMPOSE_FILE}.tmp"
mv "${COMPOSE_FILE}.tmp" "$COMPOSE_FILE"

# Android 服务在首次 Compose 解析时按安装选项动态 include，需单独把可选文件固定到独立版本镜像。
awk -v android_image="$ANDROID_IMAGE" '
  /^[[:space:]]*image:/ {
    print "    image: " android_image
    next
  }
  { print }
' "$ANDROID_COMPOSE_FILE" > "${ANDROID_COMPOSE_FILE}.tmp"
mv "${ANDROID_COMPOSE_FILE}.tmp" "$ANDROID_COMPOSE_FILE"

if [ ! -f "$APP_DIR/app/ui/images/icon_128.png" ] || [ ! -f "$APP_DIR/app/ui/images/icon_256.png" ]; then
  echo "app icon assets missing. Expected app/ui/images/icon_128.png and icon_256.png." >&2
  exit 1
fi
cp "$APP_DIR/app/ui/images/icon_128.png" "$APP_DIR/ICON.PNG"
cp "$APP_DIR/app/ui/images/icon_256.png" "$APP_DIR/ICON_256.PNG"

if [ -z "$FNPACK_BIN" ]; then
  echo "fnpack not found. Install fnpack or set FNPACK=/path/to/fnpack, then rerun npm run package:fpk." >&2
  echo "staging directory: $APP_DIR" >&2
  exit 127
fi

mkdir -p "$BUILD_DIR"
(
  cd "$BUILD_DIR"
  "$FNPACK_BIN" build --directory "$APP_DIR"
  if [ -f "${APP_NAME}.fpk" ]; then
    mv -f "${APP_NAME}.fpk" "$OUTPUT_NAME"
  fi
)

echo "FPK package: ${BUILD_DIR}/${OUTPUT_NAME}"
echo "Release tag: ${RELEASE_TAG}"
