ARG TARGETARCH

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM node:22-bookworm AS prod-deps
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --foreground-scripts \
  && npm cache clean --force

FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS yt-dlp-download-base
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl \
  && rm -rf /var/lib/apt/lists/*

FROM yt-dlp-download-base AS yt-dlp-download
ARG TARGETARCH
ARG YT_DLP_VERSION=2026.07.04
ARG YT_DLP_SHA256_AMD64=6bbb3d314cde4febe36e5fa1d55462e29c974f63444e707871834f6d8cc210ae
ARG YT_DLP_SHA256_ARM64=b6ce97646773070d7a7ffd6bbbdcaecb47c48483909c54c915bf08a7a9b5e0b1
ARG YT_DLP_GITHUB_PROXY=https://gh-proxy.com/
# 下载阶段固定使用构建机架构，避免在 QEMU 目标架构层中执行网络请求。
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) yt_dlp_asset="yt-dlp_linux"; yt_dlp_sha256="$YT_DLP_SHA256_AMD64" ;; \
    arm64) yt_dlp_asset="yt-dlp_linux_aarch64"; yt_dlp_sha256="$YT_DLP_SHA256_ARM64" ;; \
    *) echo "unsupported yt-dlp architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  yt_dlp_url="https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}/${yt_dlp_asset}"; \
  if ! curl --http1.1 --fail --location --retry 1 --retry-all-errors \
    --connect-timeout 15 --max-time 600 --speed-limit 1024 --speed-time 20 \
    "${YT_DLP_GITHUB_PROXY}${yt_dlp_url}" --output /yt-dlp; then \
    curl --http1.1 --fail --location --retry 1 --retry-all-errors \
      --connect-timeout 15 --max-time 600 --speed-limit 1024 --speed-time 20 \
      "$yt_dlp_url" --output /yt-dlp; \
  fi; \
  echo "${yt_dlp_sha256}  /yt-dlp" | sha256sum --check --strict; \
  chmod 0755 /yt-dlp

FROM node:22-bookworm-slim AS runtime-base
ARG TARGETARCH
ARG DEBIAN_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian
ARG DEBIAN_SECURITY_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian-security
# 默认使用国内镜像加速多架构构建，可通过 build arg 覆盖。
# 纯 API 网关运行时：视频解码由客户端（LG webOS 等）完成。
# - 不再安装 mpv/weston/chromium 及其图形库（服务端本地播放与 HDMI Kiosk 已退役）；
# - ffmpeg 仅保留音频兜底转码（DTS/TrueHD → AAC），不做视频重编码；
# - evtest/v4l-utils 保留给 CEC/遥控诊断，libasound2 保留给音频设备探测。
RUN set -eu; \
  sed -i \
    -e "s@http://deb.debian.org/debian-security@$DEBIAN_SECURITY_MIRROR@g" \
    -e "s@http://deb.debian.org/debian@$DEBIAN_MIRROR@g" \
    /etc/apt/sources.list.d/debian.sources; \
  runtime_packages="ffmpeg ca-certificates curl evtest v4l-utils libasound2"; \
  apt-get update; \
  apt-get install -y --no-install-recommends $runtime_packages; \
  rm -rf /var/lib/apt/lists/*
COPY --from=yt-dlp-download /yt-dlp /usr/local/bin/yt-dlp
RUN chmod 0755 /usr/local/bin/yt-dlp; \
  /usr/local/bin/yt-dlp --version

FROM runtime-base AS runtime-amd64

FROM runtime-base AS runtime-arm64

FROM runtime-${TARGETARCH} AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY assets/audio ./assets/audio
COPY config/yt-dlp.conf /etc/yt-dlp.conf
COPY scripts/container-entrypoint.sh ./scripts/container-entrypoint.sh
COPY scripts/container-log-wrapper.sh ./scripts/container-log-wrapper.sh
RUN chmod +x ./scripts/container-entrypoint.sh ./scripts/container-log-wrapper.sh
EXPOSE 8088
CMD ["./scripts/container-entrypoint.sh"]
