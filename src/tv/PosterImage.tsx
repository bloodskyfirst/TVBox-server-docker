import { useEffect, useMemo, useState } from "react";

export type PosterPlaceholderKind = "audiobook" | "kids" | "live" | "missing" | "music" | "video";

export const posterPlaceholderSrc: Record<PosterPlaceholderKind, string> = {
  audiobook: "/posters/default-audiobook.png",
  kids: "/posters/default-kids.png",
  live: "/posters/default-live.png",
  missing: "/posters/default-missing.png",
  music: "/posters/default-music.png",
  video: "/posters/default-video.png"
};

export function buildPosterProxyUrl(coverUrl: string): string {
  const trimmedUrl = coverUrl.trim();
  return /^https?:\/\//i.test(trimmedUrl) ? `/api/posters/proxy?url=${encodeURIComponent(trimmedUrl)}` : coverUrl;
}

interface PosterImageProps {
  coverUrl?: string;
  sourceName?: string;
  subtitle?: string;
  tags?: string[];
  title: string;
}

function includesAnyKeyword(value: string, keywords: string[]): boolean {
  const normalized = value.toLowerCase();
  return keywords.some((keyword) => normalized.includes(keyword.toLowerCase()));
}

function inferPlaceholderKind(input: Omit<PosterImageProps, "coverUrl">): Exclude<PosterPlaceholderKind, "missing"> {
  const text = [input.title, input.subtitle, input.sourceName, ...(input.tags ?? [])].filter(Boolean).join(" ");
  if (includesAnyKeyword(text, ["少儿", "儿童", "儿歌", "启蒙", "贝乐虎", "故事"])) {
    return "kids";
  }
  if (includesAnyKeyword(text, ["听书", "有声", "评书", "广播剧", "小说", "fm", "电台"])) {
    return "audiobook";
  }
  if (includesAnyKeyword(text, ["音乐", "歌曲", "歌单", "dj", "mv"])) {
    return "music";
  }
  if (includesAnyKeyword(text, ["直播", "轮播", "电视", "cctv", "卫视"])) {
    return "live";
  }
  return "video";
}

export function PosterImage({ coverUrl, sourceName, subtitle, tags, title }: PosterImageProps) {
  const [hasCoverError, setHasCoverError] = useState(false);
  const [isCoverLoading, setIsCoverLoading] = useState(Boolean(coverUrl));

  useEffect(() => {
    setHasCoverError(false);
    setIsCoverLoading(Boolean(coverUrl));
  }, [coverUrl]);

  const placeholderKind = useMemo(
    () => (coverUrl && !hasCoverError ? null : hasCoverError ? "missing" : inferPlaceholderKind({ sourceName, subtitle, tags, title })),
    [coverUrl, hasCoverError, sourceName, subtitle, tags, title]
  );
  const src = placeholderKind ? posterPlaceholderSrc[placeholderKind] : coverUrl;
  const imageSrc = src && !placeholderKind ? buildPosterProxyUrl(src) : src;

  return (
    <img
      alt=""
      data-loading={coverUrl && !placeholderKind && isCoverLoading ? "true" : undefined}
      data-placeholder-kind={placeholderKind ?? undefined}
      decoding="async"
      loading="lazy"
      src={imageSrc}
      onLoad={() => {
        setIsCoverLoading(false);
      }}
      onError={() => {
        setIsCoverLoading(false);
        if (coverUrl && !hasCoverError) {
          setHasCoverError(true);
        }
      }}
    />
  );
}
