import type { CSSProperties, MutableRefObject } from "react";
import {
  getSearchKeyboardKeyColumnSpan,
  getSearchKeyboardKeys,
  getSearchKeyboardRows,
  type SearchKeyboardInputMode
} from "./navigation";

export const SCREEN_KEYBOARD_HINT = "拼音候选在这里上屏；回车输入拼音原文，数字和英文可直接输入";

interface ScreenKeyboardProps {
  ariaLabel: string;
  focusIndex: number;
  isFocused: boolean;
  keyboardRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
  submitKeyLabel?: string;
  inputMode?: SearchKeyboardInputMode;
  onClose(): void;
  onKey(key: string, index: number, options?: { focusKeyboard?: boolean }): void;
}

function getScreenKeyboardAriaLabel(key: string, submitKeyLabel: string): string | undefined {
  if (key === submitKeyLabel) {
    return submitKeyLabel === "搜索" ? "键盘搜索" : undefined;
  }

  if (key === "清空") {
    return "键盘清空";
  }

  if (key === "空格") {
    return "空格";
  }

  if (key === "回车") {
    return "回车";
  }

  return undefined;
}

function getScreenKeyboardBaseKey(key: string, submitKeyLabel: string): string {
  return key === submitKeyLabel ? "搜索" : key;
}

function getScreenKeyboardRows(inputMode: SearchKeyboardInputMode, submitKeyLabel: string): string[][] {
  return getSearchKeyboardRows(inputMode).map((row) => row.map((key) => (key === "搜索" ? submitKeyLabel : key)));
}

export function getScreenKeyboardKeys(
  inputMode: SearchKeyboardInputMode = "chinese",
  submitKeyLabel = "搜索"
): string[] {
  return getSearchKeyboardKeys(inputMode).map((key) => (key === "搜索" ? submitKeyLabel : key));
}

export function ScreenKeyboard({
  ariaLabel,
  focusIndex,
  inputMode = "chinese",
  isFocused,
  keyboardRefs,
  submitKeyLabel = "搜索",
  onClose,
  onKey
}: ScreenKeyboardProps) {
  const keyboardRows = getScreenKeyboardRows(inputMode, submitKeyLabel);
  const keyboardKeys = getScreenKeyboardKeys(inputMode, submitKeyLabel);

  return (
    <section className="search-keyboard-drawer" aria-label={ariaLabel}>
      <div className="search-keyboard-header">
        <span>屏幕键盘</span>
        <button type="button" onClick={onClose}>
          关闭键盘
        </button>
      </div>
      <div className="search-keyboard-input-hint" role="status">
        {SCREEN_KEYBOARD_HINT}
      </div>
      <div className="search-keyboard">
        {keyboardRows.map((row, rowIndex) => (
          <div
            className="search-keyboard-row"
            data-row={rowIndex}
            key={`${rowIndex}:${row.join("")}`}
            style={
              {
                "--search-keyboard-row-columns": row.reduce(
                  (count, key) => count + getSearchKeyboardKeyColumnSpan(getScreenKeyboardBaseKey(key, submitKeyLabel)),
                  0
                )
              } as CSSProperties
            }
          >
            {row.map((key) => {
              const index = keyboardKeys.indexOf(key);
              const baseKey = getScreenKeyboardBaseKey(key, submitKeyLabel);
              const ariaKeyLabel = getScreenKeyboardAriaLabel(key, submitKeyLabel);

              return (
                <button
                  aria-label={ariaKeyLabel}
                  className="search-key"
                  data-focused={isFocused && focusIndex === index}
                  data-key={key}
                  key={key}
                  ref={(element) => {
                    keyboardRefs.current[index] = element;
                  }}
                  style={{ "--search-key-column-span": getSearchKeyboardKeyColumnSpan(baseKey) } as CSSProperties}
                  tabIndex={isFocused && focusIndex === index ? 0 : -1}
                  type="button"
                  onClick={() => onKey(key, index, { focusKeyboard: false })}
                  onMouseDown={(event) => event.preventDefault()}
                  onPointerDown={(event) => event.preventDefault()}
                >
                  {key}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}
