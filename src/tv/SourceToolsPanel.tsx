import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type MutableRefObject } from "react";
import {
  buildSourceScopeKey,
  type MediaCategory,
  type MediaItem,
  type Source,
  type SourceActionInteractionCommand,
  type SourceActionResult
} from "../shared/media";
import { executeSourceAction, fetchCategories, fetchSourceActions, interactSourceAction } from "./api";
import { FocusableButton, TvSelect } from "./components/TvControls";
import type { FocusLayoutItem } from "./focus";
import type { SettingsFocusArea } from "./navigation";
import { readSourceLoginKind, SourceLoginDialog, type SourceLoginKind } from "./SourceLoginDialog";

interface SourceToolsApi {
  executeSourceAction(sourceId: string, action: string, subscriptionId?: string): Promise<SourceActionResult>;
  fetchCategories(sourceId: string, subscriptionId?: string): Promise<MediaCategory[]>;
  fetchSourceActions(sourceId: string, categoryId?: string, subscriptionId?: string): Promise<MediaItem[]>;
  interactSourceAction?(sourceId: string, sessionId: string, command: SourceActionInteractionCommand, subscriptionId?: string): Promise<SourceActionResult>;
}

interface SourceToolsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLElement | null>>;
  api?: SourceToolsApi;
  focusArea: SettingsFocusArea;
  sources: Source[];
  onActionCountChange(count: number, layout: FocusLayoutItem[]): void;
}

const DEFAULT_API: SourceToolsApi = {
  executeSourceAction,
  fetchCategories,
  fetchSourceActions,
  interactSourceAction
};

function actionKey(item: MediaItem): string {
  return `${item.id}\n${item.action ?? ""}`;
}

function actionWarning(item: MediaItem): string {
  if (/(?:清除|删除|重置|注销|解绑|移除)/.test(item.title)) {
    return `“${item.title}”可能清除已有配置或登录状态。再次按确认键才会执行。`;
  }
  if (/(?:登录|登入|授权|扫码|推送|配置|设置|排序|切换)/.test(item.title)) {
    return `“${item.title}”会调用第三方 TVBox 规则并修改其配置或授权状态。再次按确认键才会执行。`;
  }
  return `即将执行第三方 TVBox 动作“${item.title}”。再次按确认键继续。`;
}

export function SourceToolsPanel(props: SourceToolsPanelProps) {
  const api = props.api ?? DEFAULT_API;
  const toolSources = useMemo(() => props.sources.filter((source) => source.enabled && source.contentKind === "utility"), [props.sources]);
  const [selectedSourceKey, setSelectedSourceKey] = useState("");
  const [categories, setCategories] = useState<MediaCategory[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [actions, setActions] = useState<MediaItem[]>([]);
  const [pendingActionKey, setPendingActionKey] = useState("");
  const [executingActionKey, setExecutingActionKey] = useState("");
  const [interaction, setInteraction] = useState<SourceActionResult["interaction"]>();
  const [interactionBusy, setInteractionBusy] = useState(false);
  const [interactionError, setInteractionError] = useState<string>();
  const [interactionTitle, setInteractionTitle] = useState("网盘登录");
  const [interactionCompletion, setInteractionCompletion] = useState<{ kind: SourceLoginKind; message: string; title: string }>();
  const [interactionText, setInteractionText] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const interactionKind = interaction ? readSourceLoginKind(interaction) : undefined;
  const requestGenerationRef = useRef(0);
  const interactionRequestInFlightRef = useRef(false);
  const selectedSource = useMemo(
    () => toolSources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === selectedSourceKey) ?? toolSources[0],
    [selectedSourceKey, toolSources]
  );

  useEffect(() => {
    const nextKey = selectedSource ? buildSourceScopeKey(selectedSource.id, selectedSource.subscriptionId) : "";
    if (nextKey !== selectedSourceKey) setSelectedSourceKey(nextKey);
  }, [selectedSource, selectedSourceKey]);

  useEffect(() => {
    const generation = ++requestGenerationRef.current;
    const isCurrentRequest = () => requestGenerationRef.current === generation;
    if (!selectedSource) {
      setCategories([]);
      setSelectedCategoryId("");
      setActions([]);
      setPendingActionKey("");
      setExecutingActionKey("");
      setInteraction(undefined);
      setInteractionBusy(false);
      setInteractionError(undefined);
      setInteractionCompletion(undefined);
      setInteractionText("");
      setMessage(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setPendingActionKey("");
    setExecutingActionKey("");
    setInteraction(undefined);
    setInteractionBusy(false);
    setInteractionError(undefined);
    setInteractionCompletion(undefined);
    setInteractionText("");
    setMessage("正在读取 TVBox 源工具…");
    void (async () => {
      try {
        const nextCategories = await api.fetchCategories(selectedSource.id, selectedSource.subscriptionId);
        if (cancelled || !isCurrentRequest()) return;
        const nextCategoryId = nextCategories[0]?.id ?? "";
        const nextActions = await api.fetchSourceActions(selectedSource.id, nextCategoryId || undefined, selectedSource.subscriptionId);
        if (cancelled || !isCurrentRequest()) return;
        setCategories(nextCategories);
        setSelectedCategoryId(nextCategoryId);
        setActions(nextActions);
        setMessage(nextActions.length > 0 ? null : "这个工具源当前没有返回可执行动作");
      } catch (error: unknown) {
        if (cancelled || !isCurrentRequest()) return;
        setCategories([]);
        setSelectedCategoryId("");
        setActions([]);
        setMessage(error instanceof Error ? error.message : "源工具加载失败");
      } finally {
        if (!cancelled && isCurrentRequest()) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      if (isCurrentRequest()) requestGenerationRef.current += 1;
    };
  }, [api, reloadVersion, selectedSource]);

  const loadCategory = useCallback(
    async (categoryId: string) => {
      if (!selectedSource) return;
      const generation = ++requestGenerationRef.current;
      const isCurrentRequest = () => requestGenerationRef.current === generation;
      setSelectedCategoryId(categoryId);
      setPendingActionKey("");
      setExecutingActionKey("");
      setInteraction(undefined);
      setInteractionBusy(false);
      setInteractionError(undefined);
      setInteractionCompletion(undefined);
      setInteractionText("");
      setIsLoading(true);
      setMessage("正在读取 TVBox 源工具…");
      try {
        const nextActions = await api.fetchSourceActions(selectedSource.id, categoryId || undefined, selectedSource.subscriptionId);
        if (!isCurrentRequest()) return;
        setActions(nextActions);
        setMessage(nextActions.length > 0 ? null : "这个分类当前没有返回可执行动作");
      } catch (error: unknown) {
        if (!isCurrentRequest()) return;
        setActions([]);
        setMessage(error instanceof Error ? error.message : "源工具加载失败");
      } finally {
        if (isCurrentRequest()) setIsLoading(false);
      }
    },
    [api, selectedSource]
  );

  const executeAction = useCallback(
    async (item: MediaItem) => {
      if (!selectedSource || !item.action || executingActionKey) return;
      const key = actionKey(item);
      if (pendingActionKey !== key) {
        setPendingActionKey(key);
        setMessage(actionWarning(item));
        return;
      }

      const generation = requestGenerationRef.current;
      const isCurrentRequest = () => requestGenerationRef.current === generation;
      setExecutingActionKey(key);
      setInteractionError(undefined);
      setInteractionCompletion(undefined);
      setInteractionTitle(item.title);
      setMessage(`正在执行“${item.title}”…`);
      try {
        const result = await api.executeSourceAction(selectedSource.id, item.action, selectedSource.subscriptionId);
        if (!isCurrentRequest()) return;
        setPendingActionKey("");
        setInteraction(result.interaction);
        setInteractionText("");
        setMessage(result.message);
        if (result.interaction) return;
        setInteractionTitle("网盘登录");
        try {
          const nextActions = await api.fetchSourceActions(selectedSource.id, selectedCategoryId || undefined, selectedSource.subscriptionId);
          if (!isCurrentRequest()) return;
          setActions(nextActions);
        } catch {
          if (!isCurrentRequest()) return;
          // 动作已经成功时，后续列表刷新失败不能反过来误报为“执行失败”。用户仍可手动刷新。
          setMessage(`${result.message}；动作列表刷新失败，可稍后手动刷新`);
        }
      } catch (error: unknown) {
        if (!isCurrentRequest()) return;
        setPendingActionKey("");
        setMessage(error instanceof Error ? error.message : "TVBox 源动作执行失败");
      } finally {
        if (isCurrentRequest()) setExecutingActionKey("");
      }
    },
    [api, executingActionKey, pendingActionKey, selectedCategoryId, selectedSource]
  );

  const continueInteraction = useCallback(
    async (command: SourceActionInteractionCommand, options?: { silent?: boolean }) => {
      if (!selectedSource || !interaction || interactionRequestInFlightRef.current) return;
      if (!api.interactSourceAction) {
        setMessage("当前页面版本不支持 Android 登录交互");
        return;
      }
      const generation = requestGenerationRef.current;
      const isCurrentRequest = () => requestGenerationRef.current === generation;
      const silent = options?.silent === true;
      interactionRequestInFlightRef.current = true;
      if (!silent) {
        setInteractionBusy(true);
        setInteractionError(undefined);
        setMessage("正在同步 Android 登录画面…");
      }
      try {
        const result = await api.interactSourceAction(selectedSource.id, interaction.sessionId, command, selectedSource.subscriptionId);
        if (!isCurrentRequest()) return;
        const completedKind = readSourceLoginKind(interaction);
        setInteraction(result.interaction);
        setInteractionError(undefined);
        setMessage(result.message);
        if (command.type === "text") setInteractionText("");
        if (!result.interaction) {
          setInteractionCompletion({ kind: completedKind, message: result.message, title: interactionTitle });
          try {
            const nextActions = await api.fetchSourceActions(selectedSource.id, selectedCategoryId || undefined, selectedSource.subscriptionId);
            if (!isCurrentRequest()) return;
            setActions(nextActions);
          } catch {
            if (!isCurrentRequest()) return;
            setMessage(`${result.message}；动作列表刷新失败，可稍后手动刷新`);
          }
        }
      } catch (error: unknown) {
        if (!isCurrentRequest()) return;
        const nextError = error instanceof Error ? error.message : "Android 登录交互失败";
        setInteractionError(nextError);
        setMessage(nextError);
      } finally {
        interactionRequestInFlightRef.current = false;
        if (!silent && isCurrentRequest()) setInteractionBusy(false);
      }
    },
    [api, interaction, interactionTitle, selectedCategoryId, selectedSource]
  );

  const closeInteraction = useCallback(() => {
    requestGenerationRef.current += 1;
    setInteraction(undefined);
    setInteractionBusy(false);
    setInteractionError(undefined);
    setInteractionCompletion(undefined);
    setInteractionText("");
    setMessage("登录窗口已关闭");
  }, []);

  useEffect(() => {
    if (interactionKind !== "qr") return;
    // BaoTvBox 自己生成的网盘二维码不需要遥控器点 Android 画面；每两秒确认一次扫码状态，
    // 自动轮询不切换按钮忙碌态、不替换提示文字，避免浏览器因控件失焦或布局变化而移动页面。
    // 使用定时器持续轮询，单次请求尚未返回时由 in-flight 标记跳过，防止请求重叠。
    const timer = window.setInterval(() => {
      void continueInteraction({ type: "refresh" }, { silent: true });
    }, 2_000);
    return () => window.clearInterval(timer);
  }, [continueInteraction, interactionKind]);

  useEffect(() => {
    if (!interactionCompletion) return;
    const timer = window.setTimeout(() => setInteractionCompletion(undefined), 1_200);
    return () => window.clearTimeout(timer);
  }, [interactionCompletion]);

  const focusLayout = useMemo<FocusLayoutItem[]>(() => {
    if (toolSources.length === 0) return [];
    const toolbar: FocusLayoutItem[] = [
      { column: 0, columnSpan: 2, index: 0, row: 0 },
      { column: 2, columnSpan: 2, index: 1, row: 0 },
      { column: 4, index: 2, row: 0 }
    ];
    return [
      ...toolbar,
      ...actions.map((_, actionIndex) => ({
        column: actionIndex % 3,
        columnSpan: 1,
        index: actionIndex + toolbar.length,
        row: Math.floor(actionIndex / 3) + 1
      }))
    ];
  }, [actions, toolSources.length]);

  useLayoutEffect(() => {
    props.actionRefs.current.length = focusLayout.length;
    props.onActionCountChange(focusLayout.length, focusLayout);
  }, [focusLayout, props.actionRefs, props.onActionCountChange]);

  const isFocused = (index: number) => props.focusArea === "sourceTools" && props.actionFocusIndex === index;
  const setActionRef = (index: number, element: HTMLElement | null) => {
    props.actionRefs.current[index] = element;
  };

  if (toolSources.length === 0) {
    return (
      <section className="settings-card source-tools-panel" aria-label="源工具">
        <div className="panel-heading">
          <span>源工具</span>
          <strong>0 个工具源</strong>
        </div>
        <p className="empty-text">没有已启用的工具源。导入包含 TVBox action 的配置后，会在这里显示。</p>
      </section>
    );
  }

  return (
    <section className="settings-card source-tools-panel" aria-label="源工具">
      <div className="panel-heading">
        <span>源工具</span>
        <strong>{toolSources.length} 个工具源</strong>
      </div>
      <p className="settings-hint">工具动作可能登录账号、修改排序或清除 Cookie。首次确认只展示风险，再次确认才执行。</p>
      <div className="source-tools-toolbar">
        <TvSelect
          aria-label="工具源"
          focused={isFocused(0)}
          label="工具源"
          ref={(element) => setActionRef(0, element)}
          value={selectedSource ? buildSourceScopeKey(selectedSource.id, selectedSource.subscriptionId) : ""}
          onChange={(event: ChangeEvent<HTMLSelectElement>) => {
            requestGenerationRef.current += 1;
            setSelectedSourceKey(event.target.value);
            setPendingActionKey("");
          }}
        >
          {toolSources.map((source) => (
            <option key={buildSourceScopeKey(source.id, source.subscriptionId)} value={buildSourceScopeKey(source.id, source.subscriptionId)}>
              {source.name}
            </option>
          ))}
        </TvSelect>
        <TvSelect
          aria-label="工具分类"
          disabled={categories.length === 0 || isLoading}
          focused={isFocused(1)}
          label="分类"
          ref={(element) => setActionRef(1, element)}
          value={selectedCategoryId}
          onChange={(event) => void loadCategory(event.target.value)}
        >
          {categories.length === 0 ? <option value="">首页动作</option> : null}
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </TvSelect>
        <FocusableButton
          className="ghost-button source-tools-refresh"
          disabled={isLoading}
          focused={isFocused(2)}
          ref={(element) => setActionRef(2, element)}
          onClick={() => {
            requestGenerationRef.current += 1;
            setReloadVersion((current) => current + 1);
          }}
        >
          {isLoading ? "加载中" : "刷新"}
        </FocusableButton>
      </div>
      {message ? (
        <p className="source-tools-message" role="status">
          {interaction || interactionCompletion ? "登录窗口已打开" : message}
        </p>
      ) : null}
      {interaction && interactionKind ? (
        <SourceLoginDialog
          busy={interactionBusy}
          credentialValue={interactionText}
          error={interactionError}
          interaction={interaction}
          kind={interactionKind}
          message={message ?? "请完成登录"}
          title={interactionTitle}
          onAndroidBack={() => void continueInteraction({ key: "back", type: "key" })}
          onAndroidConfirm={() => void continueInteraction({ key: "enter", type: "key" })}
          onAndroidTextSubmit={() => void continueInteraction({ text: interactionText, type: "text" })}
          onClose={closeInteraction}
          onCredentialChange={(value) => setInteractionText(value.slice(0, interactionKind === "credential" ? 16_384 : 4_096))}
          onCredentialSubmit={() => void continueInteraction({ text: interactionText, type: "text" })}
          onRefresh={() => void continueInteraction({ type: "refresh" })}
          onScreenTap={(x, y) => void continueInteraction({ type: "tap", x, y })}
        />
      ) : interactionCompletion ? (
        <SourceLoginDialog
          kind={interactionCompletion.kind}
          message={interactionCompletion.message}
          success
          title={interactionCompletion.title}
          onClose={() => setInteractionCompletion(undefined)}
        />
      ) : null}
      <div className="source-tools-actions" aria-label="可执行源工具">
        {actions.map((item, index) => {
          const key = actionKey(item);
          const isPending = pendingActionKey === key;
          const isExecuting = executingActionKey === key;
          const actionIndex = index + 3;
          return (
            <FocusableButton
              aria-label={`${isPending ? "确认执行" : "执行"} ${item.title}`}
              className="source-tool-action"
              data-danger={/(?:清除|删除|重置|注销|解绑|移除)/.test(item.title)}
              disabled={Boolean(executingActionKey)}
              focused={isFocused(actionIndex)}
              key={key}
              ref={(element) => setActionRef(actionIndex, element)}
              selected={isPending}
              onClick={() => void executeAction(item)}
            >
              <strong>{isExecuting ? "执行中…" : isPending ? `再次确认：${item.title}` : item.title}</strong>
              {item.subtitle ? <span>{item.subtitle}</span> : null}
            </FocusableButton>
          );
        })}
      </div>
    </section>
  );
}
