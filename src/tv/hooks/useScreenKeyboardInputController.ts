import { useRef, type MutableRefObject } from "react";
import {
  dispatchSearchInputKeyboardEvents,
  focusSearchInputForKeyboard,
  getSearchKeyboardSyntheticKey,
  isSearchImeReady,
  resolveSearchKeyboardTextKey,
  SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS
} from "../searchKeyboardInput";

export interface ScreenKeyboardKeyOptions {
  focusKeyboard?: boolean;
}

interface PendingScreenKeyboardDispatch {
  focusKeyboard: boolean;
  index?: number;
  replacePrevious: boolean;
  textKey: string;
}

interface UseScreenKeyboardInputControllerOptions {
  inputRef: MutableRefObject<HTMLInputElement | null>;
  onComposingKey?(key: string): void;
  onFallbackKey(key: string, options: { replacePrevious?: boolean }): void;
  onFocusPreference(focusKeyboard: boolean, index?: number): void;
  onKeyboardOpen(): void;
  onRawEnter?(): void;
}

export interface UseScreenKeyboardInputControllerResult {
  pressScreenKeyboardKey(key: string, index?: number, options?: ScreenKeyboardKeyOptions): void;
  resetImeSelection(): void;
}

export function useScreenKeyboardInputController(
  options: UseScreenKeyboardInputControllerOptions
): UseScreenKeyboardInputControllerResult {
  const imeSelectionReadyRef = useRef(false);
  const keyboardDispatchQueueRef = useRef<PendingScreenKeyboardDispatch[]>([]);
  const isKeyboardDispatchingRef = useRef(false);

  const resetImeSelection = () => {
    imeSelectionReadyRef.current = false;
  };

  const processKeyboardDispatchQueue = () => {
    if (isKeyboardDispatchingRef.current) {
      return;
    }

    const pending = keyboardDispatchQueueRef.current.shift();
    if (!pending) {
      return;
    }

    isKeyboardDispatchingRef.current = true;
    const finishDispatch = () => {
      isKeyboardDispatchingRef.current = false;
      processKeyboardDispatchQueue();
    };
    const syntheticKey = getSearchKeyboardSyntheticKey(pending.textKey);
    const input = options.inputRef.current;

    if (!syntheticKey || !input || typeof window === "undefined") {
      options.onFallbackKey(pending.textKey, { replacePrevious: pending.replacePrevious });
      finishDispatch();
      return;
    }

    const needsImeSelectionSettle = !imeSelectionReadyRef.current;
    if (needsImeSelectionSettle) {
      focusSearchInputForKeyboard(input);
      imeSelectionReadyRef.current = true;
    }
    const dispatchDelayMs = needsImeSelectionSettle && isSearchImeReady() ? SEARCH_KEYBOARD_IME_SELECTION_SETTLE_MS : 0;

    window.setTimeout(() => {
      try {
        if (!input.isConnected) {
          return;
        }

        const imeReady = isSearchImeReady();
        const backspaceSyntheticKey = pending.replacePrevious ? getSearchKeyboardSyntheticKey("退格") : null;
        if (backspaceSyntheticKey) {
          dispatchSearchInputKeyboardEvents(input, backspaceSyntheticKey, {
            includeKeyUp: !imeReady
          });
        }
        const { valueBeforeKeyEvent, wasHandled } = dispatchSearchInputKeyboardEvents(input, syntheticKey, {
          includeKeyUp: !imeReady
        });
        options.onFocusPreference(pending.focusKeyboard, pending.index);
        options.onKeyboardOpen();

        if (wasHandled) {
          if (imeReady) {
            options.onComposingKey?.(pending.textKey);
          }
          return;
        }

        if (imeReady) {
          if (pending.textKey === "回车") {
            options.onRawEnter?.();
            return;
          }
          if (input.value === valueBeforeKeyEvent) {
            options.onFallbackKey(pending.textKey, { replacePrevious: pending.replacePrevious });
          }
          return;
        }

        if (input.value === valueBeforeKeyEvent) {
          options.onFallbackKey(pending.textKey, { replacePrevious: pending.replacePrevious });
        }
      } finally {
        finishDispatch();
      }
    }, dispatchDelayMs);
  };

  const queueKeyboardDispatch = (pending: PendingScreenKeyboardDispatch) => {
    keyboardDispatchQueueRef.current.push(pending);
    processKeyboardDispatchQueue();
  };

  const pressScreenKeyboardKey = (key: string, index?: number, keyOptions: ScreenKeyboardKeyOptions = {}) => {
    const focusKeyboard = keyOptions.focusKeyboard ?? true;
    options.onFocusPreference(focusKeyboard, index);
    options.onKeyboardOpen();

    const textKey = resolveSearchKeyboardTextKey(key);
    const replacePrevious = false;
    if (key === "清空" || key === "搜索") {
      options.onFallbackKey(textKey, { replacePrevious });
      return;
    }

    queueKeyboardDispatch({ focusKeyboard, index, replacePrevious, textKey });
  };

  return {
    pressScreenKeyboardKey,
    resetImeSelection
  };
}
