import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { MediaDetail, MediaItem } from "../../src/shared/media";
import { useMediaDetailController, type UseMediaDetailControllerResult } from "../../src/tv/hooks/useMediaDetailController";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function mediaItem(id: string): MediaItem {
  return {
    id,
    sourceId: "source-a",
    tags: [],
    title: `影片 ${id}`
  };
}

function mediaDetail(id: string): MediaDetail {
  return {
    ...mediaItem(id),
    episodes: []
  };
}

describe("useMediaDetailController", () => {
  it("uses a generation guard for A/B requests and close", async () => {
    const requestA = deferred<MediaDetail>();
    const requestB = deferred<MediaDetail>();
    const requestC = deferred<MediaDetail>();
    const fetchMediaDetail = vi.fn((_sourceId: string, mediaId: string) => {
      if (mediaId === "a") {
        return requestA.promise;
      }
      return mediaId === "b" ? requestB.promise : requestC.promise;
    });
    let latest: UseMediaDetailControllerResult | undefined;

    function Harness() {
      latest = useMediaDetailController({ fetchMediaDetail });
      return null;
    }

    render(<Harness />);
    const controller = () => {
      if (!latest) {
        throw new Error("detail controller did not render");
      }
      return latest;
    };

    let openA!: ReturnType<UseMediaDetailControllerResult["openDetail"]>;
    let openB!: ReturnType<UseMediaDetailControllerResult["openDetail"]>;
    await act(async () => {
      openA = controller().openDetail(mediaItem("a"));
      openB = controller().openDetail(mediaItem("b"));
      await Promise.resolve();
    });

    await act(async () => {
      requestB.resolve(mediaDetail("b"));
      await openB;
      requestA.resolve(mediaDetail("a"));
      await openA;
    });

    expect(controller().detail?.id).toBe("b");

    let openC!: ReturnType<UseMediaDetailControllerResult["openDetail"]>;
    await act(async () => {
      openC = controller().openDetail(mediaItem("c"));
      controller().closeDetail();
      requestC.resolve(mediaDetail("c"));
      await openC;
    });

    expect(controller().detail).toBeNull();
    expect(controller().isOpeningDetail).toBe(false);
  });
});
