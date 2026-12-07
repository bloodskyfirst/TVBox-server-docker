export type TileTone = "hero" | "green" | "amber" | "slate";
export type TileKind = "default" | "search";

export interface HomeTile {
  id: string;
  title: string;
  body: string;
  action: string;
  kind?: TileKind;
  tone: TileTone;
  onSelect?: () => Promise<void> | void;
}

interface CreateHomeTilesInput {
  onOpenMovies(): void;
  onOpenSearch(): void;
  onOpenLive(): void;
  onOpenHistory(): void;
  onOpenQueue(): void;
  onOpenSettings(): void;
}

export function createHomeTiles(input: CreateHomeTilesInput): HomeTile[] {
  return [
    {
      id: "search",
      title: "搜索",
      body: "按片名、热词和历史记录快速找片。",
      action: "打开搜索",
      kind: "search",
      tone: "slate",
      onSelect: input.onOpenSearch
    },
    {
      id: "movies",
      title: "影视",
      body: "浏览首页影视推荐和分类内容。",
      action: "进入影视",
      tone: "hero",
      onSelect: input.onOpenMovies
    },
    {
      id: "live",
      title: "直播",
      body: "央视、卫视和体育直播统一入口。",
      action: "打开直播",
      tone: "green",
      onSelect: input.onOpenLive
    },
    {
      id: "history",
      title: "历史",
      body: "查看和清理播放记录。",
      action: "管理历史",
      tone: "amber",
      onSelect: input.onOpenHistory
    },
    {
      id: "queue",
      title: "播放列表",
      body: "顺序、随机或循环播放当前列表。",
      action: "打开播放列表",
      tone: "green",
      onSelect: input.onOpenQueue
    },
    {
      id: "settings",
      title: "设置",
      body: "管理首页分类、订阅地址和播放选项。",
      action: "打开设置",
      tone: "slate",
      onSelect: input.onOpenSettings
    }
  ];
}
