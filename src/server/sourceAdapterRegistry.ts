import type {
  LiveChannel,
  LiveGroup,
  MediaCategory,
  MediaDetail,
  MediaItem,
  MediaPage,
  ResolvedPlay,
  Source,
  SourceActionInteractionCommand,
  SourceActionResult,
  SourceCapabilities
} from "../shared/media";
import type { SubscriptionConfigProfile, SubscriptionKind, SubscriptionSourceTypeCounts, SubscriptionType } from "../shared/settings";
import type { ListLiveChannelsInput, ListMediaInput, ResolvePlayInput, SearchMediaInput } from "./omnibox/tvbox2";
import { parseOmniboxSubscriptionUrl, TvBox2Adapter } from "./omnibox/tvbox2";
import type { DrpyExecutor } from "./drpyExecutor";
import type { AndroidSpiderExecutor } from "./androidSpiderExecutor";
import type { CloudDriveResolver } from "./cloudDriveService";

export interface SourceProxyResponse {
  body: string;
  contentType: string;
  headers?: Record<string, string>;
  statusCode: number;
}

export interface SourceAdapter {
  readonly capabilities: SourceCapabilities;
  listLiveChannels(input?: ListLiveChannelsInput): Promise<LiveChannel[]>;
  listLiveGroups(): Promise<LiveGroup[]>;
  listSources(signal?: AbortSignal): Promise<Source[]>;
  listCategories(sourceId: string, signal?: AbortSignal): Promise<MediaCategory[]>;
  listMedia(input: ListMediaInput, signal?: AbortSignal): Promise<MediaItem[]>;
  /** 返回 TVBox page/pagecount；旧适配器不实现时路由仍按单页数组工作。 */
  listMediaPage?(input: ListMediaInput, signal?: AbortSignal): Promise<MediaPage>;
  /** TVBox 功能源的动作列表；不实现时路由会明确返回不支持。 */
  listActions?(sourceId: string, categoryId?: string, signal?: AbortSignal): Promise<MediaItem[]>;
  searchMedia(input: SearchMediaInput): Promise<MediaItem[]>;
  searchMediaPage?(input: SearchMediaInput): Promise<MediaPage>;
  getMediaDetail(sourceId: string, mediaId: string): Promise<MediaDetail | undefined>;
  resolvePlay(input: ResolvePlayInput): Promise<ResolvedPlay>;
  /** 执行 Vod.action，调用方必须先在界面完成用户确认。 */
  executeAction?(sourceId: string, action: string, signal?: AbortSignal): Promise<SourceActionResult>;
  /** 继续 Android 原生登录会话；命令已限制为截图刷新、点击、文本和少量按键。 */
  interactAction?(sourceId: string, sessionId: string, command: SourceActionInteractionCommand, signal?: AbortSignal): Promise<SourceActionResult>;
  /** 执行源规则声明的本地代理。该入口只接收解析后的参数，不允许规则自行监听宿主机端口。 */
  executeProxy?(sourceId: string, params: Record<string, string>, signal?: AbortSignal): Promise<SourceProxyResponse>;
  /** 可选的轻量订阅能力检查；没有实现的适配器仍可按旧协议工作。 */
  inspectSubscription?(signal?: AbortSignal): Promise<SourceAdapterSubscriptionInspection>;
}

export interface SourceAdapterSubscriptionInspection {
  androidSpiderSourceCount: number;
  configProfile?: SubscriptionConfigProfile;
  sourceTypes?: SubscriptionSourceTypeCounts;
}

export interface SourceAdapterFactoryInput {
  fetchImpl?: typeof fetch;
  subscriptionKind?: SubscriptionKind;
  subscriptionUrl: string;
}

export type SourceAdapterFactory = (input: SourceAdapterFactoryInput) => SourceAdapter;

export class SourceAdapterRegistry {
  constructor(private readonly factories: Partial<Record<SubscriptionType, SourceAdapterFactory>>) {}

  create(type: SubscriptionType, input: SourceAdapterFactoryInput): SourceAdapter {
    const factory = this.factories[type];
    if (!factory) {
      throw new Error("当前不支持该订阅协议");
    }
    return factory(input);
  }
}

interface CreateDefaultSourceAdapterRegistryOptions {
  androidSpiderExecutor?: AndroidSpiderExecutor;
  cloudDriveResolver?: CloudDriveResolver;
  drpyExecutor?: DrpyExecutor;
  fetchImpl?: typeof fetch;
}

export function createDefaultSourceAdapterRegistry(options: CreateDefaultSourceAdapterRegistryOptions = {}): SourceAdapterRegistry {
  return new SourceAdapterRegistry({
    tvbox2: (input) =>
      new TvBox2Adapter({
        ...parseOmniboxSubscriptionUrl(input.subscriptionUrl),
        androidSpiderExecutor: options.androidSpiderExecutor,
        cloudDriveResolver: options.cloudDriveResolver,
        drpyExecutor: options.drpyExecutor,
        fetchImpl: input.fetchImpl ?? options.fetchImpl,
        subscriptionKind: input.subscriptionKind
      })
  });
}
