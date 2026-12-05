export interface SearchKeyboardSyntheticKey {
  code: string;
  key: string;
}

export interface SearchKeyboardDispatchResult {
  valueBeforeKeyEvent: string;
  wasHandled: boolean;
}

export const SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS = 0;

export function getSearchKeyboardSyntheticKey(key: string): SearchKeyboardSyntheticKey | null {
  if (/^[A-Z]$/.test(key)) {
    return { code: `Key${key}`, key: key.toLowerCase() };
  }

  if (/^[0-9]$/.test(key)) {
    return { code: `Digit${key}`, key };
  }

  if (key === "空格") {
    return { code: "Space", key: " " };
  }

  if (key === "退格") {
    return { code: "Backspace", key: "Backspace" };
  }

  if (key === "回车") {
    return { code: "Enter", key: "Enter" };
  }

  return null;
}

export function resolveSearchKeyboardTextKey(key: string): string {
  return key;
}

export function focusSearchInputForKeyboard(input: HTMLInputElement) {
  if (document.activeElement !== input) {
    input.focus();
  }

  try {
    input.setSelectionRange(input.value.length, input.value.length);
  } catch {
    // search 输入框在部分浏览器实现里可能不支持手动设置选区，聚焦仍然可用。
  }

  // 屏幕键盘不会产生真实的输入框点击，需要主动通知输入法当前光标位置。
  document.dispatchEvent(new Event("selectionchange"));
}

export function isSearchImeReady(): boolean {
  return document.querySelector(".pinyin-search-input-provider")?.getAttribute("data-pinyin-state") === "ready";
}

export function dispatchSearchInputKeyboardEvents(
  input: HTMLInputElement,
  syntheticKey: SearchKeyboardSyntheticKey,
  options: { includeKeyUp: boolean }
): SearchKeyboardDispatchResult {
  const valueBeforeKeyEvent = input.value;
  const keyboardEventInit: KeyboardEventInit = {
    bubbles: true,
    cancelable: true,
    code: syntheticKey.code,
    key: syntheticKey.key
  };
  const keydownEvent = new KeyboardEvent("keydown", keyboardEventInit);
  const wasNotCanceled = input.dispatchEvent(keydownEvent);
  const wasHandled = keydownEvent.defaultPrevented || !wasNotCanceled;

  if (options.includeKeyUp) {
    input.dispatchEvent(new KeyboardEvent("keyup", keyboardEventInit));
  }

  return {
    valueBeforeKeyEvent,
    wasHandled: wasHandled || input.value !== valueBeforeKeyEvent
  };
}
