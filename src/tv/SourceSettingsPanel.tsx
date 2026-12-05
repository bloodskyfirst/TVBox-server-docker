import { useEffect, useLayoutEffect, useMemo, useState, type ChangeEvent, type MutableRefObject } from "react";
import type { Source, SourceContentKind, SourcePreferenceInput } from "../shared/media";
import { DEFAULT_SUBSCRIPTION_ID, DEFAULT_SUBSCRIPTION_NAME } from "../shared/settings";
import type { Subscription, SubscriptionHealthStatus, SubscriptionType } from "../shared/settings";
import { FilterField, FocusableButton, TvSelect } from "./components/TvControls";
import type { FocusLayoutItem } from "./focus";
import type { SettingsFocusArea } from "./navigation";

type SourceFilter = "all" | "disabled" | "enabled" | "favorite" | "pinned";

interface SourceSettingsPanelProps {
  actionFocusIndex: number;
  actionRefs: MutableRefObject<Array<HTMLElement | null>>;
  focusArea: SettingsFocusArea;
  message: string | null;
  sources: Source[];
  subscriptions: Subscription[];
  onActionCountChange(count: number, layout: FocusLayoutItem[]): void;
  onChange(input: SourcePreferenceInput): void;
}

const SOURCE_FILTER_OPTIONS: Array<{ label: string; value: SourceFilter }> = [
  { label: "全部", value: "all" },
  { label: "启用", value: "enabled" },
  { label: "置顶", value: "pinned" },
  { label: "常用", value: "favorite" },
  { label: "停用", value: "disabled" }
];
const SOURCE_PAGE_SIZE = 50;
const SOURCE_CONTENT_KIND_LABELS: Record<SourceContentKind, string> = {
  cloud: "云盘",
  live: "直播",
  magnet: "磁力",
  push: "推送",
  search: "搜索",
  utility: "工具",
  vod: "影视"
};

interface SourceGroupActionIndexes {
  expander: number;
  toggle: number;
}

interface SourcePaginationActionIndexes {
  next?: number;
  previous?: number;
}

interface SourceRowActionIndexes {
  enabled: number;
  favorite: number;
  group: number;
  pinned: number;
}

function sourceScopeKey(source: Pick<Source, "id" | "subscriptionId">): string {
  return `${source.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID}\n${source.id}`;
}

function sourceSubscriptionId(source: Pick<Source, "subscriptionId">): string {
  return source.subscriptionId ?? DEFAULT_SUBSCRIPTION_ID;
}

function normalizeSourceQuery(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeGroup(value: string): string {
  return value.trim().replace(/\s+/g, " ").slice(0, 24);
}

function sourceMatchesQuery(source: Source, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true;
  }
  return source.name.toLowerCase().includes(normalizedQuery) || source.id.toLowerCase().includes(normalizedQuery);
}

function sourceMatchesFilter(source: Source, filter: SourceFilter): boolean {
  if (filter === "enabled") {
    return source.enabled;
  }
  if (filter === "disabled") {
    return !source.enabled;
  }
  if (filter === "pinned") {
    return source.pinned === true;
  }
  if (filter === "favorite") {
    return source.favorite === true;
  }
  return true;
}

function subscriptionTypeLabel(type: SubscriptionType): string {
  return type === "tvbox2" ? "TVBox2" : type;
}

function subscriptionHealthLabel(status: SubscriptionHealthStatus): string {
  if (status === "healthy") {
    return "健康";
  }
  if (status === "error") {
    return "异常";
  }
  return "未知";
}

function sourceQualityLabel(source: Source): string | null {
  if (typeof source.qualityScore !== "number" || !Number.isFinite(source.qualityScore)) {
    return null;
  }

  return `质量 ${Math.max(0, Math.min(100, Math.round(source.qualityScore)))}`;
}

function sourceResolveMetricLabel(source: Source): string | null {
  const successCount = source.resolveSuccessCount ?? 0;
  const failureCount = source.resolveFailureCount ?? 0;
  const totalCount = successCount + failureCount;
  if (totalCount <= 0) {
    return null;
  }

  return `解析 ${Math.round((successCount / totalCount) * 100)}% / 失败 ${failureCount}`;
}

function sourceRuntimeLabel(source: Source): string | null {
  if (source.runtime === "android-spider") return "Android Spider";
  if (source.runtime === "drpy") return "DRPY";
  if (source.runtime === "http") return "HTTP";
  return null;
}

function sourceContentKindLabel(source: Source): string | null {
  return source.contentKind ? SOURCE_CONTENT_KIND_LABELS[source.contentKind] : null;
}

function fallbackSubscription(id: string): Subscription {
  return {
    enabled: true,
    healthStatus: "unknown",
    id,
    kind: "single",
    lastSyncAt: "",
    name: id === DEFAULT_SUBSCRIPTION_ID ? DEFAULT_SUBSCRIPTION_NAME : id,
    type: "tvbox2",
    url: ""
  };
}

export function SourceSettingsPanel(props: SourceSettingsPanelProps) {
  const { onActionCountChange } = props;
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SourceFilter>("all");
  const [subscriptionFilter, setSubscriptionFilter] = useState("all");
  const [protocolFilter, setProtocolFilter] = useState<SubscriptionType | "all">("all");
  const [contentKindFilter, setContentKindFilter] = useState<SourceContentKind | "all">("all");
  const [groupDrafts, setGroupDrafts] = useState<Record<string, string>>({});
  const [expandedSubscriptionId, setExpandedSubscriptionId] = useState<string | null>(null);
  const [pageBySubscriptionId, setPageBySubscriptionId] = useState<Record<string, number>>({});
  const normalizedQuery = normalizeSourceQuery(query);
  const enabledCount = props.sources.filter((source) => source.enabled).length;
  const pinnedCount = props.sources.filter((source) => source.pinned).length;
  const favoriteCount = props.sources.filter((source) => source.favorite).length;
  const resolveFailureCount = props.sources.reduce((total, source) => total + (source.resolveFailureCount ?? 0), 0);
  const subscriptionById = useMemo(() => new Map(props.subscriptions.map((subscription) => [subscription.id, subscription])), [props.subscriptions]);
  const allSubscriptionOptions = useMemo(() => {
    const orderedIds = new Set(props.subscriptions.map((subscription) => subscription.id));
    for (const source of props.sources) {
      orderedIds.add(sourceSubscriptionId(source));
    }
    return Array.from(orderedIds).map((subscriptionId) => subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId));
  }, [props.sources, props.subscriptions, subscriptionById]);

  // 订阅候选项应用搜索、状态和协议条件，但忽略当前订阅条件，避免下拉框把自己锁死。
  const subscriptionFacetSources = useMemo(
    () =>
      props.sources.filter((source) => {
        if (!sourceMatchesFilter(source, filter) || !sourceMatchesQuery(source, normalizedQuery)) {
          return false;
        }
        const subscriptionId = sourceSubscriptionId(source);
        const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
        return (
          (protocolFilter === "all" || subscription.type === protocolFilter) &&
          (contentKindFilter === "all" || (source.contentKind ?? "vod") === contentKindFilter)
        );
      }),
    [contentKindFilter, filter, normalizedQuery, props.sources, protocolFilter, subscriptionById]
  );
  const subscriptionFilterOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const source of subscriptionFacetSources) {
      const subscriptionId = sourceSubscriptionId(source);
      counts.set(subscriptionId, (counts.get(subscriptionId) ?? 0) + 1);
    }
    return allSubscriptionOptions.map((subscription) => ({ count: counts.get(subscription.id) ?? 0, subscription })).filter((option) => option.count > 0);
  }, [allSubscriptionOptions, subscriptionFacetSources]);

  // 协议候选项应用搜索、状态和订阅条件，但忽略当前协议条件，与订阅下拉形成双向联动。
  const protocolFacetSources = useMemo(
    () =>
      props.sources.filter((source) => {
        if (!sourceMatchesFilter(source, filter) || !sourceMatchesQuery(source, normalizedQuery)) {
          return false;
        }
        return (
          (subscriptionFilter === "all" || sourceSubscriptionId(source) === subscriptionFilter) &&
          (contentKindFilter === "all" || (source.contentKind ?? "vod") === contentKindFilter)
        );
      }),
    [contentKindFilter, filter, normalizedQuery, props.sources, subscriptionFilter]
  );
  const protocolFilterOptions = useMemo(() => {
    const protocols = new Set<SubscriptionType>();
    for (const source of protocolFacetSources) {
      const subscriptionId = sourceSubscriptionId(source);
      const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
      protocols.add(subscription.type);
    }
    return Array.from(protocols);
  }, [protocolFacetSources, subscriptionById]);

  const contentKindFilterOptions = useMemo(() => {
    const kinds = new Set<SourceContentKind>();
    for (const source of props.sources) {
      if (!sourceMatchesFilter(source, filter) || !sourceMatchesQuery(source, normalizedQuery)) continue;
      const subscriptionId = sourceSubscriptionId(source);
      const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
      if (subscriptionFilter !== "all" && subscriptionId !== subscriptionFilter) continue;
      if (protocolFilter !== "all" && subscription.type !== protocolFilter) continue;
      kinds.add(source.contentKind ?? "vod");
    }
    return Array.from(kinds);
  }, [filter, normalizedQuery, props.sources, protocolFilter, subscriptionById, subscriptionFilter]);

  useEffect(() => {
    if (subscriptionFilter === "all" || subscriptionFilterOptions.some((option) => option.subscription.id === subscriptionFilter)) {
      return;
    }
    setSubscriptionFilter("all");
    setExpandedSubscriptionId(null);
  }, [subscriptionFilter, subscriptionFilterOptions]);

  useEffect(() => {
    if (protocolFilter === "all" || protocolFilterOptions.includes(protocolFilter)) {
      return;
    }
    setProtocolFilter("all");
  }, [protocolFilter, protocolFilterOptions]);

  useEffect(() => {
    if (contentKindFilter === "all" || contentKindFilterOptions.includes(contentKindFilter)) return;
    setContentKindFilter("all");
  }, [contentKindFilter, contentKindFilterOptions]);

  const visibleSources = useMemo(
    () =>
      props.sources.filter((source) => {
        if (!sourceMatchesFilter(source, filter) || !sourceMatchesQuery(source, normalizedQuery)) {
          return false;
        }
        const subscriptionId = sourceSubscriptionId(source);
        const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
        if (subscriptionFilter !== "all" && subscriptionId !== subscriptionFilter) {
          return false;
        }
        if (protocolFilter !== "all" && subscription.type !== protocolFilter) {
          return false;
        }
        if (contentKindFilter !== "all" && (source.contentKind ?? "vod") !== contentKindFilter) {
          return false;
        }
        return true;
      }),
    [contentKindFilter, filter, normalizedQuery, props.sources, protocolFilter, subscriptionById, subscriptionFilter]
  );
  const visibleSourceGroups = useMemo(() => {
    const sourcesBySubscriptionId = new Map<string, Source[]>();
    for (const source of visibleSources) {
      const subscriptionId = sourceSubscriptionId(source);
      const groupSources = sourcesBySubscriptionId.get(subscriptionId) ?? [];
      groupSources.push(source);
      sourcesBySubscriptionId.set(subscriptionId, groupSources);
    }

    return allSubscriptionOptions
      .map((subscription) => subscription.id)
      .map((subscriptionId) => {
        const groupSources = sourcesBySubscriptionId.get(subscriptionId) ?? [];
        const subscription = subscriptionById.get(subscriptionId) ?? fallbackSubscription(subscriptionId);
        return {
          subscription,
          sources: groupSources
        };
      })
      .filter((group) => group.sources.length > 0);
  }, [allSubscriptionOptions, subscriptionById, visibleSources]);

  useEffect(() => {
    if (!normalizedQuery) {
      return;
    }
    setExpandedSubscriptionId((current) => {
      if (current && visibleSourceGroups.some((group) => group.subscription.id === current)) {
        return current;
      }
      return visibleSourceGroups[0]?.subscription.id ?? null;
    });
  }, [normalizedQuery, visibleSourceGroups]);

  const displaySourceGroups = useMemo(
    () =>
      visibleSourceGroups.map((group) => {
        const totalPages = Math.max(1, Math.ceil(group.sources.length / SOURCE_PAGE_SIZE));
        const page = Math.max(1, Math.min(pageBySubscriptionId[group.subscription.id] ?? 1, totalPages));
        const expanded = expandedSubscriptionId === group.subscription.id;
        return {
          ...group,
          expanded,
          page,
          pageSources: expanded ? group.sources.slice((page - 1) * SOURCE_PAGE_SIZE, page * SOURCE_PAGE_SIZE) : [],
          totalPages
        };
      }),
    [expandedSubscriptionId, pageBySubscriptionId, visibleSourceGroups]
  );

  const actionLayout = useMemo(() => {
    const focusLayout: FocusLayoutItem[] = [];
    const statusFilters = new Map<SourceFilter, number>();
    const subscriptionGroups = new Map<string, SourceGroupActionIndexes>();
    const pagination = new Map<string, SourcePaginationActionIndexes>();
    const sourceRows = new Map<string, SourceRowActionIndexes>();
    let index = 0;
    let row = 0;
    const addRow = (items: Array<{ column: number; columnSpan?: number }>): number[] => {
      const indexes = items.map((item) => {
        const currentIndex = index++;
        focusLayout.push({
          column: item.column,
          columnSpan: item.columnSpan,
          index: currentIndex,
          row
        });
        return currentIndex;
      });
      row += 1;
      return indexes;
    };

    const toolbarIndexes = addRow([
      { column: 0 },
      { column: 1 },
      { column: 2 },
      { column: 3 },
      { column: 4 },
      { column: 5 },
      { column: 6 },
      { column: 7 },
      { column: 8 },
      { column: 9 }
    ]);
    const statusIndexes = toolbarIndexes.slice(0, SOURCE_FILTER_OPTIONS.length);
    SOURCE_FILTER_OPTIONS.forEach((option, optionIndex) => statusFilters.set(option.value, statusIndexes[optionIndex]));
    const subscription = toolbarIndexes[5];
    const contentKind = toolbarIndexes[6];
    const protocol = toolbarIndexes[7];
    const reset = toolbarIndexes[8];
    const search = toolbarIndexes[9];
    for (const group of displaySourceGroups) {
      const [expander, toggle] = addRow([{ column: 0, columnSpan: 8 }, { column: 9 }]);
      subscriptionGroups.set(group.subscription.id, { expander, toggle });
      for (const source of group.pageSources) {
        const [enabled, pinned, favorite, groupInput] = addRow([
          { column: 0, columnSpan: 2 },
          { column: 2, columnSpan: 2 },
          { column: 4, columnSpan: 2 },
          { column: 6, columnSpan: 4 }
        ]);
        sourceRows.set(sourceScopeKey(source), {
          enabled,
          favorite,
          group: groupInput,
          pinned
        });
      }
      if (group.expanded && group.totalPages > 1) {
        const paginationItems: Array<{ column: number; columnSpan?: number }> = [];
        const paginationIndexes: SourcePaginationActionIndexes = {};
        if (group.page > 1) {
          paginationItems.push({ column: 0, columnSpan: 2 });
        }
        if (group.page < group.totalPages) {
          paginationItems.push({ column: 8, columnSpan: 2 });
        }
        const indexes = addRow(paginationItems);
        let cursor = 0;
        if (group.page > 1) {
          paginationIndexes.previous = indexes[cursor++];
        }
        if (group.page < group.totalPages) {
          paginationIndexes.next = indexes[cursor];
        }
        pagination.set(group.subscription.id, paginationIndexes);
      }
    }

    return {
      focusLayout,
      pagination,
      protocol,
      contentKind,
      reset,
      search,
      sourceRows,
      statusFilters,
      subscription,
      subscriptionGroups
    };
  }, [displaySourceGroups]);

  useLayoutEffect(() => {
    props.actionRefs.current.length = actionLayout.focusLayout.length;
    onActionCountChange(actionLayout.focusLayout.length, actionLayout.focusLayout);
  }, [actionLayout, onActionCountChange, props.actionRefs]);

  const isActionFocused = (index: number | undefined) => index !== undefined && props.focusArea === "sources" && props.actionFocusIndex === index;
  const setActionRef = (index: number | undefined, element: HTMLElement | null) => {
    if (index !== undefined) {
      props.actionRefs.current[index] = element;
    }
  };

  const changeSourcesEnabled = (targetSources: Source[], enabled: boolean) => {
    for (const source of targetSources) {
      if (source.enabled !== enabled) {
        props.onChange({ subscriptionId: source.subscriptionId, sourceId: source.id, enabled });
      }
    }
  };

  const saveGroup = (source: Source) => {
    const key = sourceScopeKey(source);
    const group = normalizeGroup(groupDrafts[key] ?? source.group ?? "");
    if (group === (source.group ?? "")) {
      setGroupDrafts((current) => ({ ...current, [key]: group }));
      return;
    }
    props.onChange({ subscriptionId: source.subscriptionId, sourceId: source.id, group });
  };

  const changeGroup = (source: Source, event: ChangeEvent<HTMLInputElement>) => {
    setGroupDrafts((current) => ({
      ...current,
      [sourceScopeKey(source)]: event.target.value
    }));
  };

  const changeSubscriptionFilter = (event: ChangeEvent<HTMLSelectElement>) => {
    const subscriptionId = event.target.value;
    setSubscriptionFilter(subscriptionId);
    setExpandedSubscriptionId(subscriptionId === "all" ? null : subscriptionId);
    if (subscriptionId !== "all") {
      setPageBySubscriptionId((current) => ({ ...current, [subscriptionId]: 1 }));
    }
  };

  const resetFilters = () => {
    setFilter("all");
    setSubscriptionFilter("all");
    setProtocolFilter("all");
    setContentKindFilter("all");
    setQuery("");
    setExpandedSubscriptionId(null);
    setPageBySubscriptionId({});
  };

  const toggleSubscription = (subscriptionId: string) => {
    setExpandedSubscriptionId((current) => (current === subscriptionId ? null : subscriptionId));
  };

  const changeSubscriptionPage = (subscriptionId: string, page: number) => {
    setPageBySubscriptionId((current) => ({ ...current, [subscriptionId]: page }));
  };

  return (
    <section className="settings-card source-settings-panel" aria-label="内容源管理">
      <div className="panel-heading">
        <span>内容源</span>
        <strong>共 {props.sources.length} 个源</strong>
      </div>
      <div className="source-settings-toolbar" aria-label="内容源筛选工具">
        <FilterField ariaLabel="状态筛选" as="div" className="source-filter-group" label="状态" labelClassName="source-filter-group-label">
          <div className="source-filter-options">
            {SOURCE_FILTER_OPTIONS.map((option) => (
              <FocusableButton
                className="source-filter-button"
                focused={isActionFocused(actionLayout.statusFilters.get(option.value))}
                key={option.value}
                ref={(element) => setActionRef(actionLayout.statusFilters.get(option.value), element)}
                selected={filter === option.value}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
              </FocusableButton>
            ))}
          </div>
        </FilterField>
        <TvSelect
          aria-label="订阅筛选"
          fieldClassName="source-filter-select"
          focused={isActionFocused(actionLayout.subscription)}
          label="订阅"
          ref={(element) => setActionRef(actionLayout.subscription, element)}
          value={subscriptionFilter}
          onChange={changeSubscriptionFilter}
        >
          <option value="all">全部订阅（{subscriptionFacetSources.length}）</option>
          {subscriptionFilterOptions.map(({ count, subscription }) => (
            <option key={subscription.id} value={subscription.id}>
              {subscription.name}（{count}）
            </option>
          ))}
        </TvSelect>
        <TvSelect
          aria-label="用途筛选"
          fieldClassName="source-filter-select"
          focused={isActionFocused(actionLayout.contentKind)}
          label="用途"
          ref={(element) => setActionRef(actionLayout.contentKind, element)}
          value={contentKindFilter}
          onChange={(event) => setContentKindFilter(event.target.value as SourceContentKind | "all")}
        >
          <option value="all">全部用途</option>
          {contentKindFilterOptions.map((kind) => (
            <option key={kind} value={kind}>
              {SOURCE_CONTENT_KIND_LABELS[kind]}
            </option>
          ))}
        </TvSelect>
        <TvSelect
          aria-label="协议筛选"
          fieldClassName="source-filter-select"
          focused={isActionFocused(actionLayout.protocol)}
          label="协议"
          ref={(element) => setActionRef(actionLayout.protocol, element)}
          value={protocolFilter}
          onChange={(event) => setProtocolFilter(event.target.value as SubscriptionType | "all")}
        >
          <option value="all">全部协议</option>
          {protocolFilterOptions.map((protocol) => (
            <option key={protocol} value={protocol}>
              {subscriptionTypeLabel(protocol)}
            </option>
          ))}
        </TvSelect>
        <FocusableButton
          aria-label="重置内容源筛选"
          className="source-filter-button source-filter-reset"
          focused={isActionFocused(actionLayout.reset)}
          ref={(element) => setActionRef(actionLayout.reset, element)}
          onClick={resetFilters}
        >
          重置
        </FocusableButton>
        <FilterField className="source-settings-search" label="搜索">
          <input
            aria-label="搜索源"
            data-focused={isActionFocused(actionLayout.search)}
            placeholder="源名称或 ID"
            ref={(element) => setActionRef(actionLayout.search, element)}
            tabIndex={isActionFocused(actionLayout.search) ? 0 : -1}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </FilterField>
      </div>
      <div className="source-settings-stats" aria-label="源统计">
        <span>启用 {enabledCount}</span>
        <span>置顶 {pinnedCount}</span>
        <span>常用 {favoriteCount}</span>
        <span>解析失败 {resolveFailureCount}</span>
        <span>显示 {visibleSources.length}</span>
      </div>
      {props.message ? <p className="settings-message">{props.message}</p> : null}
      <div className="source-settings-list" aria-label="可滚动源列表">
        {displaySourceGroups.map(({ expanded, page, pageSources, sources, subscription, totalPages }) => (
          <div
            aria-label={`${subscription.name} ${subscriptionTypeLabel(subscription.type)} ${sources.length} 个源`}
            className="source-subscription-group"
            data-expanded={expanded}
            key={subscription.id}
            role="group"
          >
            <div className="source-subscription-heading">
              <FocusableButton
                aria-expanded={expanded}
                aria-label={`${expanded ? "收起" : "展开"}订阅 ${subscription.name}`}
                className="source-subscription-expander"
                focused={isActionFocused(actionLayout.subscriptionGroups.get(subscription.id)?.expander)}
                ref={(element) => setActionRef(actionLayout.subscriptionGroups.get(subscription.id)?.expander, element)}
                onClick={() => toggleSubscription(subscription.id)}
              >
                <span aria-hidden="true" className="source-subscription-chevron">
                  {expanded ? "▾" : "▸"}
                </span>
                <span>{subscription.name}</span>
              </FocusableButton>
              <strong>{subscriptionTypeLabel(subscription.type)}</strong>
              <em>{subscriptionHealthLabel(subscription.healthStatus)}</em>
              <em>{sources.length} 个源</em>
              <FocusableButton
                aria-label={`${sources.some((source) => source.enabled) ? "停用" : "启用"}订阅 ${subscription.name}`}
                className="source-filter-button source-subscription-toggle"
                focused={isActionFocused(actionLayout.subscriptionGroups.get(subscription.id)?.toggle)}
                ref={(element) => setActionRef(actionLayout.subscriptionGroups.get(subscription.id)?.toggle, element)}
                title={`${sources.some((source) => source.enabled) ? "停用" : "启用"}订阅 ${subscription.name}`}
                onClick={() => changeSourcesEnabled(sources, !sources.some((source) => source.enabled))}
              >
                {sources.some((source) => source.enabled) ? "停用全部" : "启用全部"}
              </FocusableButton>
            </div>
            {pageSources.map((source) => {
              const key = sourceScopeKey(source);
              const actionIndexes = actionLayout.sourceRows.get(key);
              const groupValue = groupDrafts[key] ?? source.group ?? "";
              const qualityLabel = sourceQualityLabel(source);
              const resolveMetricLabel = sourceResolveMetricLabel(source);
              const runtimeLabel = sourceRuntimeLabel(source);
              const contentKindLabel = sourceContentKindLabel(source);
              return (
                <article aria-label={`源 ${source.name}`} className="source-settings-row" data-disabled={!source.enabled} key={key}>
                  <div className="source-settings-main">
                    <strong>{source.name}</strong>
                    <span>{source.id}</span>
                    <div className="source-settings-tags">
                      {runtimeLabel ? <em>{runtimeLabel}</em> : null}
                      {contentKindLabel ? <em>{contentKindLabel}</em> : null}
                      <em>{subscriptionHealthLabel(subscription.healthStatus)}</em>
                      {qualityLabel ? <em>{qualityLabel}</em> : null}
                      {resolveMetricLabel ? <em>{resolveMetricLabel}</em> : null}
                      {source.lastResolveError ? <em>{source.lastResolveError}</em> : null}
                      <em>{source.enabled ? "启用" : "停用"}</em>
                      {source.pinned ? <em>置顶</em> : null}
                      {source.favorite ? <em>常用</em> : null}
                      {source.group ? <em>{source.group}</em> : null}
                      {source.originalEnabled === false ? <em>订阅停用</em> : null}
                    </div>
                  </div>
                  <div className="source-settings-controls">
                    <FocusableButton
                      aria-label={`${source.enabled ? "停用" : "启用"} ${source.name}`}
                      className="ghost-button"
                      focused={isActionFocused(actionIndexes?.enabled)}
                      ref={(element) => {
                        setActionRef(actionIndexes?.enabled, element);
                      }}
                      title={`${source.enabled ? "停用" : "启用"} ${source.name}`}
                      onClick={() => props.onChange({ subscriptionId: source.subscriptionId, sourceId: source.id, enabled: !source.enabled })}
                    >
                      {source.enabled ? "停用" : "启用"}
                    </FocusableButton>
                    <FocusableButton
                      aria-label={`${source.pinned ? "取消置顶" : "置顶"} ${source.name}`}
                      className="ghost-button"
                      focused={isActionFocused(actionIndexes?.pinned)}
                      ref={(element) => {
                        setActionRef(actionIndexes?.pinned, element);
                      }}
                      title={`${source.pinned ? "取消置顶" : "置顶"} ${source.name}`}
                      onClick={() => props.onChange({ subscriptionId: source.subscriptionId, sourceId: source.id, pinned: !source.pinned })}
                    >
                      {source.pinned ? "取消置顶" : "置顶"}
                    </FocusableButton>
                    <FocusableButton
                      aria-label={`${source.favorite ? "取消常用" : "设为常用"} ${source.name}`}
                      className="ghost-button"
                      focused={isActionFocused(actionIndexes?.favorite)}
                      ref={(element) => {
                        setActionRef(actionIndexes?.favorite, element);
                      }}
                      title={`${source.favorite ? "取消常用" : "设为常用"} ${source.name}`}
                      onClick={() => props.onChange({ subscriptionId: source.subscriptionId, sourceId: source.id, favorite: !source.favorite })}
                    >
                      {source.favorite ? "取消常用" : "常用"}
                    </FocusableButton>
                    <label className="source-group-field">
                      <span>分组</span>
                      <input
                        aria-label={`${source.name} 分组`}
                        data-focused={isActionFocused(actionIndexes?.group)}
                        maxLength={24}
                        placeholder="例如 儿童 / 影视 / 备用"
                        ref={(element) => setActionRef(actionIndexes?.group, element)}
                        tabIndex={isActionFocused(actionIndexes?.group) ? 0 : -1}
                        type="text"
                        value={groupValue}
                        onBlur={() => saveGroup(source)}
                        onChange={(event) => changeGroup(source, event)}
                      />
                    </label>
                  </div>
                </article>
              );
            })}
            {expanded && totalPages > 1 ? (
              <nav aria-label={`${subscription.name} 分页`} className="source-settings-pagination">
                {page > 1 ? (
                  <FocusableButton
                    aria-label={`上一页 ${subscription.name}`}
                    className="ghost-button"
                    focused={isActionFocused(actionLayout.pagination.get(subscription.id)?.previous)}
                    ref={(element) => setActionRef(actionLayout.pagination.get(subscription.id)?.previous, element)}
                    onClick={() => changeSubscriptionPage(subscription.id, page - 1)}
                  >
                    上一页
                  </FocusableButton>
                ) : (
                  <span aria-hidden="true" />
                )}
                <strong>
                  {page} / {totalPages}
                </strong>
                {page < totalPages ? (
                  <FocusableButton
                    aria-label={`下一页 ${subscription.name}`}
                    className="ghost-button"
                    focused={isActionFocused(actionLayout.pagination.get(subscription.id)?.next)}
                    ref={(element) => setActionRef(actionLayout.pagination.get(subscription.id)?.next, element)}
                    onClick={() => changeSubscriptionPage(subscription.id, page + 1)}
                  >
                    下一页
                  </FocusableButton>
                ) : (
                  <span aria-hidden="true" />
                )}
              </nav>
            ) : null}
          </div>
        ))}
      </div>
      {visibleSources.length === 0 ? <p className="empty-text">没有匹配的源</p> : null}
    </section>
  );
}
