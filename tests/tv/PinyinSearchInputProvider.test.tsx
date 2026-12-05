import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PinyinSearchInputProvider, preloadPinyinSearchInputEngine } from "../../src/tv/PinyinSearchInputProvider";

vi.mock("pinyin-ime/dictionary/google_pinyin_dict", () => ({
  dict: {
    ni: [{ w: "你", f: 100 }],
    qing: [{ w: "庆", f: 100 }],
    qyn: [{ w: "庆余年", f: 200 }]
  }
}));

function renderProvider(inputId: string, initialValue = "") {
  const handleValueChange = vi.fn();
  const result = render(
    <PinyinSearchInputProvider inputSelector={`#${inputId}`} onValueChange={handleValueChange}>
      <input aria-label={inputId} id={inputId} type="text" defaultValue={initialValue} />
    </PinyinSearchInputProvider>
  );
  const input = screen.getByRole("textbox", { name: inputId }) as HTMLInputElement;
  return { handleValueChange, input, ...result };
}

async function waitForDictionaryReady() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  await waitFor(() => {
    expect(document.querySelector(".pinyin-search-input-provider")).toHaveAttribute("data-pinyin-state", "ready");
  });
}

describe("PinyinSearchInputProvider", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("commits a pinyin candidate into the existing search input", async () => {
    const { handleValueChange, input } = renderProvider("media-search");

    await act(async () => {
      input.focus();
    });
    await waitForDictionaryReady();

    await act(async () => {
      fireEvent.keyDown(input, { code: "KeyN", key: "n" });
      fireEvent.keyDown(input, { code: "KeyI", key: "i" });
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });

    expect(screen.getByRole("listbox", { name: "拼音候选" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "1 你" })).toBeInTheDocument();

    await act(async () => {
      fireEvent.keyDown(input, { code: "Digit1", key: "1" });
    });

    await waitFor(() => {
      expect(handleValueChange).toHaveBeenLastCalledWith("你");
    });
  });

  it("preloads the pinyin dictionary once for later input mounts", async () => {
    const engine = await preloadPinyinSearchInputEngine();
    const reusedEngine = await preloadPinyinSearchInputEngine();

    expect(reusedEngine).toBe(engine);
  });

  it("commits raw pinyin with Enter for playlist title input", async () => {
    const { handleValueChange, input } = renderProvider("playlist-name-input", "片单");

    await act(async () => {
      input.focus();
    });
    await waitForDictionaryReady();

    await act(async () => {
      fireEvent.keyDown(input, { code: "KeyQ", key: "q" });
      fireEvent.keyDown(input, { code: "KeyY", key: "y" });
      fireEvent.keyDown(input, { code: "KeyN", key: "n" });
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    await act(async () => {
      fireEvent.keyDown(input, { code: "Enter", key: "Enter" });
    });

    await waitFor(() => {
      expect(handleValueChange).toHaveBeenLastCalledWith("片单qyn");
    });
  });
});
