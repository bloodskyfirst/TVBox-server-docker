import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from "react";
import {
  PinyinIMEController,
  createPinyinEngine,
  type CandidateItem,
  type PinyinDict,
  type PinyinEngine,
  type PinyinIMEControllerSnapshot
} from "pinyin-ime";

type PinyinInputState = "disabled" | "loading" | "ready" | "error";

interface PinyinSearchInputProviderProps {
  children: ReactNode;
  enabled?: boolean;
  inputSelector?: string;
  onValueChange(value: string): void;
  pageSize?: number;
}

let defaultPinyinEnginePromise: Promise<PinyinEngine> | null = null;

function loadDefaultPinyinEngine(): Promise<PinyinEngine> {
  if (!defaultPinyinEnginePromise) {
    defaultPinyinEnginePromise = import("pinyin-ime/dictionary/google_pinyin_dict").then((module) =>
      createPinyinEngine(module.dict as PinyinDict)
    );
  }

  return defaultPinyinEnginePromise;
}

export function preloadPinyinSearchInputEngine(): Promise<PinyinEngine> {
  return loadDefaultPinyinEngine();
}

function readInputPosition(input: HTMLInputElement | null): DOMRect | null {
  if (!input?.isConnected) {
    return null;
  }

  return input.getBoundingClientRect();
}

function buildPopupStyle(rect: DOMRect | null): CSSProperties | undefined {
  if (!rect) {
    return undefined;
  }

  return {
    left: Math.max(8, rect.left),
    minWidth: Math.max(220, rect.width),
    top: rect.bottom + 6
  };
}

function compositionText(snapshot: PinyinIMEControllerSnapshot): string {
  const cursor = snapshot.pinyinCursorPosition;
  return `${snapshot.pinyinInput.slice(0, cursor)}|${snapshot.pinyinInput.slice(cursor)}`;
}

export function PinyinSearchInputProvider({
  children,
  enabled = true,
  inputSelector = "#media-search",
  onValueChange,
  pageSize = 5
}: PinyinSearchInputProviderProps) {
  const onValueChangeRef = useRef(onValueChange);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const engineRef = useRef<PinyinEngine | null>(null);
  const controllerRef = useRef<PinyinIMEController<HTMLInputElement> | null>(null);
  const [inputState, setInputState] = useState<PinyinInputState>(enabled ? "loading" : "disabled");
  const [snapshot, setSnapshot] = useState<PinyinIMEControllerSnapshot | null>(null);
  const [inputRect, setInputRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    onValueChangeRef.current = onValueChange;
  }, [onValueChange]);

  useEffect(() => {
    if (!enabled) {
      engineRef.current = null;
      setInputState("disabled");
      controllerRef.current?.setOptions({ enabled: false, getEngine: () => null });
      return;
    }

    let isCancelled = false;
    setInputState(engineRef.current ? "ready" : "loading");
    void loadDefaultPinyinEngine()
      .then((engine) => {
        if (isCancelled) {
          return;
        }
        engineRef.current = engine;
        setInputState("ready");
        controllerRef.current?.setOptions({
          enabled: true,
          getEngine: () => engineRef.current
        });
        setSnapshot(controllerRef.current?.getSnapshot() ?? null);
      })
      .catch((error: unknown) => {
        if (isCancelled) {
          return;
        }
        console.error("Pinyin input dictionary failed to load", error);
        engineRef.current = null;
        setInputState("error");
        controllerRef.current?.setOptions({ getEngine: () => null });
      });

    return () => {
      isCancelled = true;
    };
  }, [enabled]);

  useLayoutEffect(() => {
    if (!enabled || typeof document === "undefined") {
      return undefined;
    }

    const input = document.querySelector<HTMLInputElement>(inputSelector);
    if (!input) {
      setSnapshot(null);
      setInputRect(null);
      return undefined;
    }

    inputRef.current = input;
    const controller = new PinyinIMEController<HTMLInputElement>({
      enabled,
      getElement: () => inputRef.current,
      getEngine: () => engineRef.current,
      getValue: () => inputRef.current?.value ?? "",
      onValueChange: (value) => onValueChangeRef.current(value),
      pageSize
    });
    controllerRef.current = controller;

    const syncSnapshot = () => {
      setSnapshot(controller.getSnapshot());
      setInputRect(readInputPosition(input));
    };
    const unsubscribe = controller.subscribe(syncSnapshot);
    const handleBeforeInput = (event: Event) => controller.handleBeforeInput(event as InputEvent);
    const handleKeyDown = (event: KeyboardEvent) => controller.handleKeyDown(event);
    const handleKeyUp = (event: KeyboardEvent) => controller.handleKeyUp(event);
    const handleFocus = () => {
      setInputRect(readInputPosition(input));
    };
    const handleBlur = () => {
      controller.resetShiftGestureState();
      setInputRect(null);
    };
    const handleViewportChange = () => {
      setInputRect(readInputPosition(input));
    };

    input.addEventListener("beforeinput", handleBeforeInput, true);
    input.addEventListener("keydown", handleKeyDown, true);
    input.addEventListener("keyup", handleKeyUp, true);
    input.addEventListener("focus", handleFocus, true);
    input.addEventListener("blur", handleBlur, true);
    window.addEventListener("resize", handleViewportChange);
    window.addEventListener("scroll", handleViewportChange, true);
    syncSnapshot();

    return () => {
      unsubscribe();
      input.removeEventListener("beforeinput", handleBeforeInput, true);
      input.removeEventListener("keydown", handleKeyDown, true);
      input.removeEventListener("keyup", handleKeyUp, true);
      input.removeEventListener("focus", handleFocus, true);
      input.removeEventListener("blur", handleBlur, true);
      window.removeEventListener("resize", handleViewportChange);
      window.removeEventListener("scroll", handleViewportChange, true);
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      if (inputRef.current === input) {
        inputRef.current = null;
      }
      setSnapshot(null);
      setInputRect(null);
    };
  }, [enabled, inputSelector, pageSize]);

  const activeComposition = enabled && snapshot?.hasActiveComposition === true;
  const displayCandidates = snapshot?.displayCandidates ?? [];
  const popupStyle = buildPopupStyle(inputRect);
  const selectCandidate = (item: CandidateItem) => {
    controllerRef.current?.selectCandidate(item);
  };

  return (
    <div className="pinyin-search-input-provider" data-pinyin-state={inputState} data-pinyin-composing={activeComposition}>
      {children}
      {activeComposition ? (
        <div
          aria-label="拼音候选"
          className="pinyin-search-candidate-panel"
          role="listbox"
          style={popupStyle}
          onMouseDown={(event) => event.preventDefault()}
        >
          <div className="pinyin-search-composition" aria-label="拼音输入">
            {snapshot ? compositionText(snapshot) : null}
          </div>
          <div className="pinyin-search-candidate-list">
            {displayCandidates.length > 0 ? (
              displayCandidates.map((item, index) => {
                const globalIndex = (snapshot?.page ?? 0) * (snapshot?.pageSize ?? pageSize) + index;
                const isActive = snapshot?.highlightedCandidateIndex === globalIndex;
                return (
                  <button
                    className="pinyin-search-candidate"
                    data-active={isActive}
                    key={`${item.word}:${item.matchedLength}:${globalIndex}`}
                    role="option"
                    type="button"
                    aria-selected={isActive}
                    onClick={() => selectCandidate(item)}
                  >
                    <span>{index + 1}</span>
                    <strong>{item.word}</strong>
                  </button>
                );
              })
            ) : (
              <div className="pinyin-search-empty">{inputState === "loading" ? "候选加载中" : "无候选词"}</div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
