import type {
  PlaybackContentType,
  PlaybackEnginePreference,
  PlaybackPreferences,
  PlaybackSurface
} from "./settings";
import type { ResolvedPlay, SourceCapabilities } from "./media";

/** 纯 API 网关：视频解码在客户端完成，播放目标只剩浏览器。 */
export type PlaybackTarget = "browser";
export type PlayableMediaContentType = Exclude<PlaybackContentType, "live">;
export type PlaybackIntentKind = "episode" | "live" | "preview" | "queue-continuation" | "source-switch";
export type PlaybackExecutionTarget = "browser";
export type PlaybackDeliveryMode = "direct" | "proxy" | "raw" | "transcode";
export type PlaybackExecutionStatus = "failed" | "fallback" | "planned" | "started";
export type PlaybackErrorCode =
  | "browser_stream_failed"
  | "device_unavailable"
  | "empty_play_url"
  | "http_forbidden"
  | "http_not_found"
  | "playback_plan_failed"
  | "playback_status_failed"
  | "resolve_failed"
  | "source_timeout"
  | "transcode_failed";

export interface PlaybackPlan {
  contentType: PlaybackContentType;
  mode: PlaybackEnginePreference;
  surface: PlaybackSurface;
  target: PlaybackTarget;
  transcodeOnBrowserFailure: boolean;
}

export interface PlaybackIntent {
  contentType: PlaybackContentType;
  kind: PlaybackIntentKind;
  surface: PlaybackSurface;
}

export interface PlaybackExecutionPlan extends PlaybackPlan {
  deliveryOrder: PlaybackDeliveryMode[];
  executionTarget: PlaybackExecutionTarget;
  fallbackOrder: PlaybackExecutionTarget[];
  intent: PlaybackIntent;
}

export interface PlaybackExecutionResult {
  errorCode?: PlaybackErrorCode;
  message?: string;
  status: PlaybackExecutionStatus;
}

interface ResolvePlaybackPlanInput {
  contentType: PlaybackContentType;
  preferences: PlaybackPreferences;
  surface: PlaybackSurface;
}

interface ResolvePlaybackExecutionPlanInput {
  intent: PlaybackIntent;
  preferences: PlaybackPreferences;
  resolved?: ResolvedPlay;
  sourceCapabilities?: SourceCapabilities;
}

const playbackContentTypes = ["audiobook", "live", "music", "video"] as const satisfies readonly PlaybackContentType[];
const playbackDeliveryModes = ["direct", "proxy", "raw", "transcode"] as const satisfies readonly PlaybackDeliveryMode[];
const playbackEnginePreferences = ["auto", "browser"] as const satisfies readonly PlaybackEnginePreference[];
const playbackExecutionStatuses = ["failed", "fallback", "planned", "started"] as const satisfies readonly PlaybackExecutionStatus[];
const playbackExecutionTargets = ["browser"] as const satisfies readonly PlaybackExecutionTarget[];
const playbackErrorCodes = [
  "browser_stream_failed",
  "device_unavailable",
  "empty_play_url",
  "http_forbidden",
  "http_not_found",
  "playback_plan_failed",
  "playback_status_failed",
  "resolve_failed",
  "source_timeout",
  "transcode_failed"
] as const satisfies readonly PlaybackErrorCode[];
const playbackIntentKinds = [
  "episode",
  "live",
  "preview",
  "queue-continuation",
  "source-switch"
] as const satisfies readonly PlaybackIntentKind[];
const playbackSurfaces = ["console", "display"] as const satisfies readonly PlaybackSurface[];
const playbackTargets = ["browser"] as const satisfies readonly PlaybackTarget[];

export const PLAYBACK_FALLBACK_MATRIX = {
  audiobook: ["direct", "proxy", "transcode"],
  live: ["direct", "proxy", "transcode"],
  music: ["direct", "proxy", "transcode"],
  video: ["direct", "proxy", "transcode"]
} satisfies Record<PlaybackContentType, PlaybackDeliveryMode[]>;

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function isPlaybackContentType(value: unknown): value is PlaybackContentType {
  return isOneOf(value, playbackContentTypes);
}

export function isPlaybackDeliveryMode(value: unknown): value is PlaybackDeliveryMode {
  return isOneOf(value, playbackDeliveryModes);
}

export function isPlaybackEnginePreference(value: unknown): value is PlaybackEnginePreference {
  return isOneOf(value, playbackEnginePreferences);
}

export function isPlaybackExecutionStatus(value: unknown): value is PlaybackExecutionStatus {
  return isOneOf(value, playbackExecutionStatuses);
}

export function isPlaybackExecutionTarget(value: unknown): value is PlaybackExecutionTarget {
  return isOneOf(value, playbackExecutionTargets);
}

export function isPlaybackErrorCode(value: unknown): value is PlaybackErrorCode {
  return isOneOf(value, playbackErrorCodes);
}

export function isPlaybackIntentKind(value: unknown): value is PlaybackIntentKind {
  return isOneOf(value, playbackIntentKinds);
}

export function isPlaybackSurface(value: unknown): value is PlaybackSurface {
  return isOneOf(value, playbackSurfaces);
}

export function isPlaybackTarget(value: unknown): value is PlaybackTarget {
  return isOneOf(value, playbackTargets);
}

export function isPlaybackIntent(value: unknown): value is PlaybackIntent {
  if (!value || typeof value !== "object") {
    return false;
  }

  const intent = value as Partial<PlaybackIntent> & { target?: unknown };
  return (
    isPlaybackContentType(intent.contentType) &&
    isPlaybackIntentKind(intent.kind) &&
    isPlaybackSurface(intent.surface) &&
    intent.target === undefined
  );
}

function isPlaybackDeliveryOrder(value: unknown): value is PlaybackDeliveryMode[] {
  return Array.isArray(value) && value.every(isPlaybackDeliveryMode);
}

function isPlaybackFallbackOrder(value: unknown): value is PlaybackExecutionTarget[] {
  return Array.isArray(value) && value.every(isPlaybackExecutionTarget);
}

export function isPlaybackExecutionPlan(value: unknown): value is PlaybackExecutionPlan {
  if (!value || typeof value !== "object") {
    return false;
  }

  const plan = value as Partial<PlaybackExecutionPlan>;
  return (
    isPlaybackContentType(plan.contentType) &&
    isPlaybackDeliveryOrder(plan.deliveryOrder) &&
    isPlaybackExecutionTarget(plan.executionTarget) &&
    isPlaybackFallbackOrder(plan.fallbackOrder) &&
    isPlaybackIntent(plan.intent) &&
    isPlaybackEnginePreference(plan.mode) &&
    isPlaybackSurface(plan.surface) &&
    isPlaybackTarget(plan.target) &&
    typeof plan.transcodeOnBrowserFailure === "boolean"
  );
}

export function isPlaybackExecutionResult(value: unknown): value is PlaybackExecutionResult {
  if (!value || typeof value !== "object") {
    return false;
  }

  const result = value as Partial<PlaybackExecutionResult>;
  return (
    isPlaybackExecutionStatus(result.status) &&
    (result.errorCode === undefined || isPlaybackErrorCode(result.errorCode)) &&
    (result.message === undefined || typeof result.message === "string")
  );
}

function includesAnyKeyword(value: string, keywords: string[]): boolean {
  const lowerValue = value.toLowerCase();
  return keywords.some((keyword) => lowerValue.includes(keyword));
}

export function inferPlaybackContentType(input: { subtitle?: string; tags?: string[]; title?: string }): PlayableMediaContentType {
  const text = [input.title, input.subtitle, ...(input.tags ?? [])].filter(Boolean).join(" ");
  if (includesAnyKeyword(text, ["听书", "有声", "评书", "广播剧", "小说", "fm", "电台"])) {
    return "audiobook";
  }
  if (includesAnyKeyword(text, ["音乐", "歌曲", "歌单", "dj", "mv"])) {
    return "music";
  }

  return "video";
}

function resolvePlaybackTarget(
  contentType: PlaybackContentType,
  preferences: PlaybackPreferences,
  surface: PlaybackSurface
): PlaybackPlan {
  // display 表面已退役；旧意图里的 display 一律按控制台偏好解析，目标恒为浏览器。
  const mode = preferences.console[contentType];

  return {
    contentType,
    mode,
    surface,
    target: "browser",
    transcodeOnBrowserFailure: preferences.transcodeOnBrowserFailure
  };
}

function uniqueDeliveryOrder(order: PlaybackDeliveryMode[]): PlaybackDeliveryMode[] {
  return [...new Set(order)];
}

function resolveDeliveryOrder(plan: PlaybackPlan, input: ResolvePlaybackExecutionPlanInput): PlaybackDeliveryMode[] {
  let order = [...PLAYBACK_FALLBACK_MATRIX[plan.contentType]];
  if (!plan.transcodeOnBrowserFailure) {
    order = order.filter((delivery) => delivery !== "transcode");
  }

  const hasPlaybackHeaders = Boolean(input.resolved?.headers && Object.keys(input.resolved.headers).length > 0);
  const requiresProxy = input.sourceCapabilities?.requiresProxy === true || hasPlaybackHeaders;
  if (requiresProxy) {
    order = order.filter((delivery) => delivery !== "direct");
  }

  return uniqueDeliveryOrder(order);
}

export function resolvePlaybackExecutionPlan(input: ResolvePlaybackExecutionPlanInput): PlaybackExecutionPlan {
  const basePlan = resolvePlaybackTarget(input.intent.contentType, input.preferences, input.intent.surface);
  const plan =
    input.intent.kind === "preview"
      ? {
          ...basePlan,
          mode: "browser" as const,
          target: "browser" as const
        }
      : basePlan;

  return {
    ...plan,
    deliveryOrder: resolveDeliveryOrder(plan, input),
    executionTarget: "browser",
    // 唯一执行目标是浏览器，没有可回退的替代目标。
    fallbackOrder: [],
    intent: input.intent
  };
}

export function resolvePlaybackPlan(input: ResolvePlaybackPlanInput): PlaybackPlan {
  const plan = resolvePlaybackExecutionPlan({
    intent: {
      contentType: input.contentType,
      kind: input.contentType === "live" ? "live" : "episode",
      surface: input.surface
    },
    preferences: input.preferences
  });

  return {
    contentType: plan.contentType,
    mode: plan.mode,
    surface: plan.surface,
    target: plan.target,
    transcodeOnBrowserFailure: plan.transcodeOnBrowserFailure
  };
}