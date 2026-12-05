import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isBrowsableMediaSource, isSearchableMediaSource, type MediaCategory, type MediaItem, type Source } from "../shared/media";
import { createTitleSuggestionIndex, queryTitleSuggestionIndex, type TitleSuggestionIndexItem, type TitleSuggestionWord } from "./titleSuggestions";

interface TitleSuggestionSourceAdapter {
  listCategories(sourceId: string): Promise<MediaCategory[]>;
  listMedia(input: { categoryId?: string; page?: number; sourceId: string }): Promise<MediaItem[]>;
  listSources(): Promise<Source[]>;
  searchMedia(input: { keyword: string; sourceId?: string }): Promise<MediaItem[]>;
}

type FetchImplementation = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface TitleSuggestionSyncConfig {
  maxRemoteWords: number;
  omniboxMaxCategoriesPerSource: number;
  omniboxMaxPagesPerCategory: number;
  omniboxMaxSources: number;
}

export interface TitleSuggestionSyncSourceReport {
  error?: string;
  id: string;
  label: string;
  status: "error" | "ok" | "skipped";
  wordCount: number;
}

export interface TitleSuggestionSyncReport {
  sources: TitleSuggestionSyncSourceReport[];
  total: number;
  updatedAt: string;
}

export interface QueryTitleSuggestionsInput {
  input: string;
  limit?: number;
  page?: number;
}

export interface TitleSuggestionService {
  close?(): void;
  querySuggestions(input: QueryTitleSuggestionsInput): Promise<ReturnType<typeof queryTitleSuggestionIndex>>;
  refreshNow(): Promise<TitleSuggestionSyncReport>;
  start?(): Promise<void>;
}

export interface TitleSuggestionSyncServiceOptions {
  appStore?: unknown;
  dataDir: string;
  fetchImpl?: FetchImplementation;
  logger?: Pick<Console, "error" | "info" | "warn">;
  now?: () => string;
  resolveAdapter?: () => Promise<TitleSuggestionSourceAdapter | undefined>;
  titleSuggestions?: Partial<TitleSuggestionSyncConfig>;
}

interface TitleSuggestionSnapshot {
  items?: TitleSuggestionIndexItem[];
  sources?: TitleSuggestionSyncSourceReport[];
  updatedAt?: string;
  version?: number;
}

const TITLE_SUGGESTION_DICT_DIR_NAME = "ime-dicts";
const TITLE_SUGGESTION_INDEX_FILE = "baotvbox_candidates.json";
const OMNIBOX_TITLE_SOURCE = "OmniBox片名";
const OMNIBOX_CANDIDATE_SEARCH_TIMEOUT_MS = 2500;
const OMNIBOX_TITLE_WORD_WEIGHT = 80000;

export const DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG: TitleSuggestionSyncConfig = {
  maxRemoteWords: 20_000,
  omniboxMaxCategoriesPerSource: 6,
  omniboxMaxPagesPerCategory: 1,
  omniboxMaxSources: 8
};

function dictionaryDir(dataDir: string): string {
  return join(dataDir, TITLE_SUGGESTION_DICT_DIR_NAME);
}

function dictionaryIndexPath(dataDir: string): string {
  return join(dictionaryDir(dataDir), TITLE_SUGGESTION_INDEX_FILE);
}

function normalizeConfig(input: Partial<TitleSuggestionSyncConfig> | undefined): TitleSuggestionSyncConfig {
  const merged = { ...DEFAULT_TITLE_SUGGESTION_SYNC_CONFIG, ...input };
  return {
    ...merged,
    maxRemoteWords: Math.max(1, Math.trunc(merged.maxRemoteWords)),
    omniboxMaxCategoriesPerSource: Math.max(0, Math.trunc(merged.omniboxMaxCategoriesPerSource)),
    omniboxMaxPagesPerCategory: Math.max(0, Math.trunc(merged.omniboxMaxPagesPerCategory)),
    omniboxMaxSources: Math.max(0, Math.trunc(merged.omniboxMaxSources))
  };
}

function readErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timeoutId = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      })
    ]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

function mergeWords(words: TitleSuggestionWord[]): TitleSuggestionWord[] {
  const wordsByText = new Map<string, TitleSuggestionWord>();
  for (const word of words) {
    const text = word.text.trim().replace(/\s+/g, " ");
    if (!text) {
      continue;
    }
    const current = wordsByText.get(text);
    if (!current || current.weight < word.weight) {
      wordsByText.set(text, { ...word, text });
    }
  }
  return [...wordsByText.values()];
}

export class TitleSuggestionSyncService implements TitleSuggestionService {
  private readonly config: TitleSuggestionSyncConfig;
  private readonly now: () => string;
  private readonly logger?: Pick<Console, "error" | "info" | "warn">;
  private index: TitleSuggestionIndexItem[] = [];
  private isLoaded = false;
  private remoteWords: TitleSuggestionWord[] = [];
  private refreshPromise: Promise<TitleSuggestionSyncReport> | null = null;

  constructor(private readonly options: TitleSuggestionSyncServiceOptions) {
    this.config = normalizeConfig(options.titleSuggestions);
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async start(): Promise<void> {
    await this.loadPersistedIndex();
  }

  close(): void {
    // 候选词不再启动后台定时同步，这里保留空实现用于路由统一关闭资源。
  }

  async querySuggestions(input: QueryTitleSuggestionsInput): Promise<ReturnType<typeof queryTitleSuggestionIndex>> {
    await this.loadPersistedIndex();
    // 输入候选是高频接口：用户每按一个键都会请求一次。
    // 只要本地已经有 OmniBox 片名索引，就不能再实时打远程搜索，否则慢源会把输入路径拖到秒级。
    // 只有首次安装且索引为空时，才用实时搜索兜底，避免完全没有候选。
    const liveWords = this.index.length === 0 ? await this.collectOmniboxSearchWords(input.input) : [];
    const index = liveWords.length > 0 ? createTitleSuggestionIndex([...this.remoteWords, ...liveWords]) : this.index;

    return queryTitleSuggestionIndex({
      index,
      input: input.input,
      limit: input.limit,
      page: input.page
    });
  }

  async refreshNow(): Promise<TitleSuggestionSyncReport> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.refreshNowInner().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  private async refreshNowInner(): Promise<TitleSuggestionSyncReport> {
    await this.loadPersistedIndex();
    const omniboxWords = await this.collectOmniboxWords();
    this.remoteWords = mergeWords(this.remoteWordsForResult(omniboxWords));
    this.rebuildIndex();

    const report: TitleSuggestionSyncReport = {
      sources: [omniboxWords.report],
      total: this.index.length,
      updatedAt: this.now()
    };
    await this.persistSnapshot(report);
    this.logger?.info?.({ total: report.total }, "Title suggestion OmniBox index refreshed");
    return report;
  }

  private async collectOmniboxWords(): Promise<{ report: TitleSuggestionSyncSourceReport; words: TitleSuggestionWord[] }> {
    if (!this.options.resolveAdapter || this.config.omniboxMaxSources === 0) {
      return {
        report: { id: "omnibox", label: OMNIBOX_TITLE_SOURCE, status: "skipped", wordCount: 0 },
        words: []
      };
    }

    const adapter = await this.options.resolveAdapter();
    if (!adapter) {
      return {
        report: { id: "omnibox", label: OMNIBOX_TITLE_SOURCE, status: "skipped", wordCount: 0 },
        words: []
      };
    }

    const wordsByText = new Map<string, TitleSuggestionWord>();
    const errors: string[] = [];
    let sources: Source[] = [];
    try {
      sources = (await adapter.listSources()).filter(isBrowsableMediaSource).slice(0, this.config.omniboxMaxSources);
    } catch (error) {
      return {
        report: { id: "omnibox", label: OMNIBOX_TITLE_SOURCE, status: "error", wordCount: 0, error: readErrorMessage(error) },
        words: []
      };
    }

    for (const source of sources) {
      try {
        if (source.indexable === false) {
          continue;
        }
        const categories = (await adapter.listCategories(source.id)).slice(0, this.config.omniboxMaxCategoriesPerSource);
        for (const category of categories) {
          for (let page = 1; page <= this.config.omniboxMaxPagesPerCategory; page += 1) {
            const items = await adapter.listMedia({ sourceId: source.id, categoryId: category.id, page });
            for (const item of items) {
              const text = item.title.trim();
              if (!text) {
                continue;
              }
              const current = wordsByText.get(text);
              if (!current || current.weight < OMNIBOX_TITLE_WORD_WEIGHT) {
                wordsByText.set(text, {
                  source: OMNIBOX_TITLE_SOURCE,
                  text,
                  weight: OMNIBOX_TITLE_WORD_WEIGHT
                });
              }
            }
          }
        }
      } catch (error) {
        errors.push(readErrorMessage(error));
      }
    }

    const words = [...wordsByText.values()].slice(0, this.config.maxRemoteWords);
    return {
      report: {
        id: "omnibox",
        label: OMNIBOX_TITLE_SOURCE,
        status: words.length > 0 ? "ok" : errors.length > 0 ? "error" : "ok",
        wordCount: words.length,
        ...(errors.length > 0 ? { error: errors[0] } : {})
      },
      words
    };
  }

  private async collectOmniboxSearchWords(input: string): Promise<TitleSuggestionWord[]> {
    const keyword = input.trim();
    if (!keyword || !this.options.resolveAdapter || this.config.omniboxMaxSources === 0) {
      return [];
    }

    const adapter = await this.options.resolveAdapter();
    if (!adapter) {
      return [];
    }

    let sources: Source[] = [];
    try {
      sources = (await withTimeout(adapter.listSources(), OMNIBOX_CANDIDATE_SEARCH_TIMEOUT_MS, "OmniBox source list timed out"))
        .filter(isSearchableMediaSource)
        .slice(0, this.config.omniboxMaxSources);
    } catch (error) {
      this.logger?.warn?.({ error: readErrorMessage(error) }, "Title suggestion OmniBox source list failed");
      return [];
    }

    const results = await Promise.all(
      sources.map(async (source) => {
        try {
          return await withTimeout(adapter.searchMedia({ sourceId: source.id, keyword }), OMNIBOX_CANDIDATE_SEARCH_TIMEOUT_MS, "OmniBox search timed out");
        } catch {
          // 输入候选会随每次按键请求；单源搜索失败不刷日志，避免电视端正常输入时产生大量噪声。
          return [];
        }
      })
    );

    return mergeWords(
      results
        .flat()
        .map((item) => ({
          source: OMNIBOX_TITLE_SOURCE,
          text: item.title,
          weight: OMNIBOX_TITLE_WORD_WEIGHT
        }))
        .slice(0, this.config.maxRemoteWords)
    );
  }

  private remoteWordsForResult(result: { report: TitleSuggestionSyncSourceReport; words: TitleSuggestionWord[] }): TitleSuggestionWord[] {
    if (result.report.status === "error" && result.words.length === 0) {
      return this.remoteWords.filter((word) => word.source === OMNIBOX_TITLE_SOURCE);
    }
    return result.words;
  }

  private rebuildIndex(): void {
    this.index = createTitleSuggestionIndex(this.remoteWords);
  }

  private async loadPersistedIndex(): Promise<void> {
    if (this.isLoaded) {
      return;
    }
    this.isLoaded = true;

    try {
      const snapshot = JSON.parse(await readFile(dictionaryIndexPath(this.options.dataDir), "utf8")) as TitleSuggestionSnapshot;
      this.remoteWords = (snapshot.items ?? [])
        .filter((item) => item.source === OMNIBOX_TITLE_SOURCE)
        .map((item) => ({ source: item.source, text: item.text, weight: item.weight }));
      this.rebuildIndex();
    } catch {
      // 没有可用索引时保持空索引，首次查询或手动同步会按需从 OmniBox 重建。
    }
  }

  private async persistSnapshot(report: TitleSuggestionSyncReport): Promise<void> {
    await mkdir(dictionaryDir(this.options.dataDir), { recursive: true });
    const snapshot: TitleSuggestionSnapshot = {
      items: this.index,
      sources: report.sources,
      updatedAt: report.updatedAt,
      version: 2
    };
    await writeFile(dictionaryIndexPath(this.options.dataDir), `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  }
}
