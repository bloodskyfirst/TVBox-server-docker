import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { buildPosterProxyUrl, PosterImage, posterPlaceholderSrc } from "../../src/tv/PosterImage";

describe("PosterImage", () => {
  it("uses the music placeholder when a media item has no cover and looks like music", () => {
    const { container } = render(<PosterImage title="芸芸音乐" tags={["音乐"]} />);

    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", posterPlaceholderSrc.music);
    expect(image).toHaveAttribute("data-placeholder-kind", "music");
  });

  it("uses the audiobook placeholder when a media item has no cover and looks like listening content", () => {
    const { container } = render(<PosterImage sourceName="酷我听书" title="三体有声书" tags={["听书"]} />);

    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", posterPlaceholderSrc.audiobook);
    expect(image).toHaveAttribute("data-placeholder-kind", "audiobook");
  });

  it("falls back to the missing-cover placeholder when the real cover fails to load", () => {
    const { container } = render(<PosterImage coverUrl="https://img.example/broken.jpg" title="封面失效影片" />);

    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", buildPosterProxyUrl("https://img.example/broken.jpg"));

    fireEvent.error(image as HTMLImageElement);

    expect(image).toHaveAttribute("src", posterPlaceholderSrc.missing);
    expect(image).toHaveAttribute("data-placeholder-kind", "missing");
  });

  it("marks a real cover as loading until the image load event arrives", () => {
    const { container } = render(<PosterImage coverUrl="https://img.example/poster.jpg" title="有封面影片" />);

    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", buildPosterProxyUrl("https://img.example/poster.jpg"));
    expect(image).toHaveAttribute("data-loading", "true");

    fireEvent.load(image as HTMLImageElement);

    expect(image).not.toHaveAttribute("data-loading");
  });

  it("keeps relative cover urls unproxied", () => {
    expect(buildPosterProxyUrl("/posters/local.png")).toBe("/posters/local.png");
  });
});
