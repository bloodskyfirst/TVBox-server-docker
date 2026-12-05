import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { DanmakuComment, PlaybackDanmaku } from "../shared/media";
import { fetchDanmakuComments } from "./api";

interface DanmakuOverlayProps {
  currentSeconds: number;
  paused?: boolean;
  sources: PlaybackDanmaku[];
  visible?: boolean;
}

function laneForComment(comment: DanmakuComment): number {
  let hash = 0;
  for (const character of comment.id) hash = (Math.imul(hash, 31) + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % 11;
}

export function DanmakuOverlay(props: DanmakuOverlayProps) {
  const [comments, setComments] = useState<DanmakuComment[]>([]);

  useEffect(() => {
    let active = true;
    setComments([]);
    if (props.sources.length === 0) return () => undefined;
    void fetchDanmakuComments(props.sources)
      .then((items) => {
        if (active) setComments(items);
      })
      .catch(() => {
        // 弹幕属于增强信息，加载失败不能中断视频播放。
      });
    return () => {
      active = false;
    };
  }, [props.sources]);

  const activeComments = useMemo(
    () =>
      comments.filter((comment) => {
        const lifetime = comment.mode === "scroll" || !comment.mode ? 9 : 5;
        return comment.timeSeconds <= props.currentSeconds && props.currentSeconds < comment.timeSeconds + lifetime;
      }),
    [comments, props.currentSeconds]
  );

  if (!props.visible || activeComments.length === 0) return null;
  return (
    <div aria-label="视频弹幕" className="danmaku-overlay" aria-live="off">
      {activeComments.map((comment) => {
        const lane = laneForComment(comment);
        const elapsed = Math.max(0, props.currentSeconds - comment.timeSeconds);
        const style = {
          "--danmaku-color": comment.color ?? "#ffffff",
          "--danmaku-delay": `${-elapsed}s`,
          "--danmaku-lane": lane,
          animationPlayState: props.paused ? "paused" : "running"
        } as CSSProperties;
        return (
          <span className="danmaku-comment" data-mode={comment.mode ?? "scroll"} key={comment.id} style={style}>
            {comment.text}
          </span>
        );
      })}
    </div>
  );
}
