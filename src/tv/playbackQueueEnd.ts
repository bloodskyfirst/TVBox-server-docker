import type { PlaybackQueue } from "../shared/media";

export type PlaybackQueueEndAction = { type: "not-queue" } | { type: "play"; index: number } | { type: "stop" };

function resolveNextPlaybackQueueIndex(queue: PlaybackQueue, currentIndex: number): number | null {
  if (queue.items.length === 0) {
    return null;
  }

  if (queue.mode === "loop") {
    return (currentIndex + 1) % queue.items.length;
  }

  if (queue.mode === "shuffle") {
    if (queue.items.length === 1) {
      return 0;
    }
    const nextIndex = Math.floor(Math.random() * queue.items.length);
    return nextIndex === currentIndex ? (nextIndex + 1) % queue.items.length : nextIndex;
  }

  const nextIndex = currentIndex + 1;
  return nextIndex < queue.items.length ? nextIndex : null;
}

export function resolvePlaybackQueueEndAction(
  queue: PlaybackQueue,
  activeQueueItemId: string | null
): PlaybackQueueEndAction {
  if (!activeQueueItemId) {
    return { type: "not-queue" };
  }

  if (queue.items.length === 0) {
    return { type: "stop" };
  }

  const activeIndex = queue.items.findIndex((item) => item.id === activeQueueItemId);
  if (activeIndex < 0) {
    return {
      index: Math.max(0, Math.min(queue.currentIndex, queue.items.length - 1)),
      type: "play"
    };
  }

  const nextIndex = resolveNextPlaybackQueueIndex(queue, activeIndex);
  return nextIndex === null ? { type: "stop" } : { index: nextIndex, type: "play" };
}
