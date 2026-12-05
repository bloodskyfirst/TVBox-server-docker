import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import {
  buildSourceScopeKey,
  DEFAULT_HOME_SHELF_ID,
  DEFAULT_HOME_SHELF_NAME,
  isBrowsableMediaSource,
  type HomeShelf,
  type MediaCategory,
  type MediaItem,
  type Source
} from "../shared/media";
import { fetchCategories, fetchHomeShelves, fetchSettings, fetchSources, saveHomeSourceSetting } from "./api";
import { createMediaItemsRequestCache } from "./mediaItemsRequestCache";
import { firstEnabledSource } from "./navigation";

export const HOME_SHELF_ITEM_LIMIT = 60;

export interface HomeShelfContent {
  categoryId: string;
  categoryName: string;
  error: string | null;
  id: string;
  isConfigured: boolean;
  isDefault: boolean;
  isLoading: boolean;
  items: MediaItem[];
  name: string;
  sourceId: string;
  subscriptionId?: string;
}

export interface LibraryFolderEntry {
  id: string;
  name: string;
}

function initialCategoryFilters(category?: MediaCategory): Record<string, string> {
  return Object.fromEntries(
    (category?.filters ?? []).map((filter) => [filter.key, filter.initialValue ?? filter.options[0]?.value ?? ""] as const).filter(([key]) => Boolean(key))
  );
}

function resolveHomeSourceKey(sources: Source[], currentSourceKey: string, savedSourceId: string, savedSubscriptionId?: string): string {
  if (currentSourceKey && sources.some((source) => buildSourceScopeKey(source.id, source.subscriptionId) === currentSourceKey && source.enabled)) {
    return currentSourceKey;
  }

  const savedSource = sources.find(
    (source) => source.id === savedSourceId && source.enabled && (!savedSubscriptionId || source.subscriptionId === savedSubscriptionId)
  );
  if (savedSource) {
    return buildSourceScopeKey(savedSource.id, savedSource.subscriptionId);
  }

  const fallback = firstEnabledSource(sources);
  return fallback ? buildSourceScopeKey(fallback.id, fallback.subscriptionId) : "";
}

function limitHomeShelfItems(items: MediaItem[]): MediaItem[] {
  return items.slice(0, HOME_SHELF_ITEM_LIMIT);
}

export function useMediaCatalog(selectedHomeShelfIndex = 0) {
  const [sources, setSources] = useState<Source[]>([]);
  const [categories, setCategories] = useState<MediaCategory[]>([]);
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [selectedSourceKey, setSelectedSourceKey] = useState("");
  const [selectedCategoryId, setSelectedCategoryIdState] = useState<string | undefined>();
  const [selectedCategoryFilters, setSelectedCategoryFilters] = useState<Record<string, string>>({});
  const [libraryFolderStack, setLibraryFolderStack] = useState<LibraryFolderEntry[]>([]);
  const [settingsHomeCategoryId, setSettingsHomeCategoryId] = useState("");
  const [libraryPage, setLibraryPage] = useState(1);
  const [sourceReloadKey, setSourceReloadKey] = useState(0);
  const [homeShelfReloadKey, setHomeShelfReloadKey] = useState(0);
  const [configuredHomeShelves, setConfiguredHomeShelves] = useState<HomeShelf[]>([]);
  const [homeShelves, setHomeShelves] = useState<HomeShelfContent[]>([]);
  const [isLoadingSources, setIsLoadingSources] = useState(true);
  const [isLoadingLibrary, setIsLoadingLibrary] = useState(false);
  const [isLoadingHomeShelves, setIsLoadingHomeShelves] = useState(false);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [homeShelfError, setHomeShelfError] = useState<string | null>(null);
  const loadedCategorySourceIdRef = useRef("");
  const homeShelvesRef = useRef<HomeShelfContent[]>([]);
  const selectedCategoryIdRef = useRef<string | undefined>(undefined);
  const mediaItemsRequestCacheRef = useRef(createMediaItemsRequestCache());
  const catalogSources = useMemo(() => sources.filter(isBrowsableMediaSource), [sources]);
  const selectedSource = useMemo(
    () => catalogSources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === selectedSourceKey),
    [catalogSources, selectedSourceKey]
  );
  const selectedSourceId = selectedSource?.id ?? "";
  const selectedSubscriptionId = selectedSource?.subscriptionId;
  const activeBrowseCategoryId = libraryFolderStack.at(-1)?.id ?? selectedCategoryId;

  const fetchCachedMediaItems = useCallback(
    (sourceId: string, categoryId: string | undefined, page: number, subscriptionId?: string, filters?: Record<string, string>) => {
      return mediaItemsRequestCacheRef.current.fetch(sourceId, categoryId, page, subscriptionId, filters);
    },
    []
  );

  const invalidateSourceMediaItems = useCallback((sourceId: string, subscriptionId?: string) => {
    mediaItemsRequestCacheRef.current.invalidateSource(sourceId, subscriptionId);
  }, []);

  useEffect(() => {
    selectedCategoryIdRef.current = selectedCategoryId;
  }, [selectedCategoryId]);

  useEffect(() => {
    homeShelvesRef.current = homeShelves;
  }, [homeShelves]);

  useEffect(() => {
    let isMounted = true;
    setIsLoadingSources(true);
    Promise.all([fetchSources(), fetchSettings()])
      .then(([items, settings]) => {
        if (!isMounted) {
          return;
        }
        setSources(items);
        setSettingsHomeCategoryId(settings.homeCategoryId);
        setSelectedSourceKey((current) =>
          resolveHomeSourceKey(items.filter(isBrowsableMediaSource), current, settings.homeSourceId, settings.homeSubscriptionId)
        );
        setSourceError(null);
      })
      .catch((error: unknown) => {
        if (!isMounted) {
          return;
        }
        setSources([]);
        setSourceError(error instanceof Error ? error.message : "源列表加载失败");
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingSources(false);
        }
      });
    return () => {
      isMounted = false;
    };
  }, [sourceReloadKey]);

  useEffect(() => {
    if (!selectedSource) {
      loadedCategorySourceIdRef.current = "";
      setCategories([]);
      setMediaItems([]);
      setLibraryFolderStack([]);
      setSelectedCategoryFilters({});
      return;
    }
    let isMounted = true;
    loadedCategorySourceIdRef.current = "";
    setCategories([]);
    setMediaItems([]);
    setLibraryFolderStack([]);
    setSelectedCategoryFilters({});
    setIsLoadingLibrary(true);
    setLibraryError(null);
    const loadSourceCatalog = async () => {
      let nextCategoryId: string | undefined;
      let nextCategories: MediaCategory[] = [];
      try {
        const items = await fetchCategories(selectedSource.id, selectedSource.subscriptionId);
        if (!isMounted) {
          return;
        }
        const currentCategoryId = selectedCategoryIdRef.current;
        nextCategories = items;
        nextCategoryId = items.some((category) => category.id === currentCategoryId)
          ? currentCategoryId
          : items.some((category) => category.id === settingsHomeCategoryId)
            ? settingsHomeCategoryId
            : items[0]?.id;
        loadedCategorySourceIdRef.current = selectedSourceKey;
        setCategories(items);
        const nextCategory = nextCategories.find((category) => category.id === nextCategoryId);
        setSelectedCategoryIdState(nextCategoryId);
        setSelectedCategoryFilters(initialCategoryFilters(nextCategory));
        setLibraryPage(1);
      } catch (error: unknown) {
        if (!isMounted) {
          return;
        }
        loadedCategorySourceIdRef.current = "";
        setCategories([]);
        setSelectedCategoryIdState(undefined);
        setSelectedCategoryFilters({});
        setLibraryError(error instanceof Error ? error.message : "分类加载失败");
        return;
      } finally {
        if (isMounted) {
          setIsLoadingLibrary(false);
        }
      }

      try {
        setIsLoadingLibrary(true);
        const nextCategory = nextCategories.find((category) => category.id === nextCategoryId);
        const nextItems = await fetchCachedMediaItems(
          selectedSource.id,
          nextCategoryId,
          1,
          selectedSource.subscriptionId,
          initialCategoryFilters(nextCategory)
        );
        if (!isMounted) {
          return;
        }
        setMediaItems(nextItems);
      } catch (error: unknown) {
        if (!isMounted) {
          return;
        }
        setMediaItems([]);
        setLibraryError(error instanceof Error ? error.message : "影片列表加载失败");
      } finally {
        if (isMounted) {
          setIsLoadingLibrary(false);
        }
      }
    };
    void loadSourceCatalog();
    return () => {
      isMounted = false;
    };
  }, [fetchCachedMediaItems, selectedSource, selectedSourceKey, settingsHomeCategoryId]);

  useEffect(() => {
    let isMounted = true;
    fetchHomeShelves()
      .then((items) => {
        if (!isMounted) {
          return;
        }
        setConfiguredHomeShelves(items);
        setHomeShelfError(null);
      })
      .catch((error: unknown) => {
        if (!isMounted) {
          return;
        }
        setConfiguredHomeShelves([]);
        setHomeShelfError(error instanceof Error ? error.message : "首页分类加载失败");
      });

    return () => {
      isMounted = false;
    };
  }, [homeShelfReloadKey, sourceReloadKey]);

  useEffect(() => {
    if (!selectedSource) {
      return;
    }
    if (loadedCategorySourceIdRef.current !== selectedSourceKey) {
      return;
    }
    let isMounted = true;
    setIsLoadingLibrary(true);
    setLibraryError(null);
    fetchCachedMediaItems(
      selectedSource.id,
      activeBrowseCategoryId,
      libraryPage,
      selectedSource.subscriptionId,
      libraryFolderStack.length === 0 ? selectedCategoryFilters : undefined
    )
      .then((items) => {
        if (!isMounted) {
          return;
        }
        setMediaItems(items);
      })
      .catch((error: unknown) => {
        if (!isMounted) {
          return;
        }
        setMediaItems([]);
        setLibraryError(error instanceof Error ? error.message : "影片列表加载失败");
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingLibrary(false);
        }
      });
    return () => {
      isMounted = false;
    };
  }, [activeBrowseCategoryId, fetchCachedMediaItems, libraryFolderStack.length, libraryPage, selectedCategoryFilters, selectedSource, selectedSourceKey]);

  const activeHomeShelfConfigs = useMemo(() => {
    const browsableSourceKeys = new Set(catalogSources.map((source) => buildSourceScopeKey(source.id, source.subscriptionId)));
    const configuredConfigs = configuredHomeShelves
      .filter((shelf) => shelf.enabled && browsableSourceKeys.has(buildSourceScopeKey(shelf.sourceId, shelf.subscriptionId)))
      .map((shelf) => {
        return {
          categoryId: shelf.categoryId,
          categoryName: shelf.categoryName,
          id: shelf.id,
          isConfigured: true,
          isDefault: false,
          name: shelf.name,
          sourceId: shelf.sourceId,
          subscriptionId: shelf.subscriptionId
        };
      });

    if (!selectedSource) {
      return [];
    }

    const selectedCategory =
      categories.find((category) => category.id === selectedCategoryId) ??
      categories.find((category) => category.id === settingsHomeCategoryId) ??
      categories[0];

    return [
      {
        categoryId: selectedCategory?.id ?? selectedCategoryId ?? "",
        categoryName: selectedCategory?.name ?? "推荐",
        id: DEFAULT_HOME_SHELF_ID,
        isConfigured: false,
        isDefault: true,
        name: DEFAULT_HOME_SHELF_NAME,
        sourceId: selectedSource.id,
        subscriptionId: selectedSource.subscriptionId
      },
      ...configuredConfigs
    ];
  }, [catalogSources, categories, configuredHomeShelves, selectedCategoryId, selectedSource, settingsHomeCategoryId]);

  useEffect(() => {
    if (activeHomeShelfConfigs.length === 0) {
      setHomeShelves([]);
      setIsLoadingHomeShelves(false);
      return;
    }

    let isMounted = true;
    const isDefaultSourceCatalogReady = loadedCategorySourceIdRef.current === selectedSourceKey;
    const activeShelfIndex = Math.max(0, Math.min(selectedHomeShelfIndex, activeHomeShelfConfigs.length - 1));
    const activeShelfConfig = activeHomeShelfConfigs[activeShelfIndex];
    setIsLoadingHomeShelves(true);
    setHomeShelves((currentShelves) =>
      activeHomeShelfConfigs.map((shelf, index) => {
        const matchingShelf = currentShelves.find(
          (current) =>
            current.id === shelf.id &&
            current.sourceId === shelf.sourceId &&
            current.subscriptionId === shelf.subscriptionId &&
            current.categoryId === shelf.categoryId
        );
        return {
          ...shelf,
          error: matchingShelf?.error ?? null,
          isLoading: index === activeShelfIndex,
          items: matchingShelf?.items ?? []
        };
      })
    );

    const loadActiveShelf = async () => {
      try {
        if (activeShelfConfig.isDefault && !isDefaultSourceCatalogReady) {
          return {
            ...activeShelfConfig,
            error: null,
            isLoading: true,
            items: []
          };
        }

        const items = await fetchCachedMediaItems(activeShelfConfig.sourceId, activeShelfConfig.categoryId || undefined, 1, activeShelfConfig.subscriptionId);
        return {
          ...activeShelfConfig,
          error: null,
          isLoading: false,
          items: limitHomeShelfItems(items)
        };
      } catch (error: unknown) {
        return {
          ...activeShelfConfig,
          error: error instanceof Error ? error.message : "分类加载失败",
          isLoading: false,
          items: []
        };
      }
    };

    void loadActiveShelf()
      .then((loadedShelf) => {
        if (!isMounted) {
          return;
        }
        setHomeShelves((currentShelves) =>
          currentShelves.map((shelf, index) =>
            index === activeShelfIndex &&
            shelf.id === loadedShelf.id &&
            shelf.sourceId === loadedShelf.sourceId &&
            shelf.subscriptionId === loadedShelf.subscriptionId &&
            shelf.categoryId === loadedShelf.categoryId
              ? loadedShelf
              : shelf
          )
        );
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingHomeShelves(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [activeHomeShelfConfigs, fetchCachedMediaItems, selectedHomeShelfIndex, selectedSourceKey]);

  const reloadSources = useCallback(() => {
    setSourceReloadKey((current) => current + 1);
  }, []);

  const reloadHomeShelves = useCallback(() => {
    setHomeShelfReloadKey((current) => current + 1);
  }, []);

  const replaceConfiguredHomeShelves = useCallback((items: HomeShelf[]) => {
    setConfiguredHomeShelves(items);
    setHomeShelfError(null);
  }, []);

  const selectHomeSource = useCallback(async (sourceId: string, categoryId = "", subscriptionId?: string) => {
    const settings = await saveHomeSourceSetting(sourceId, categoryId, subscriptionId);
    setSettingsHomeCategoryId(settings.homeCategoryId);
    setSelectedSourceKey(buildSourceScopeKey(sourceId, subscriptionId));
    setSelectedCategoryIdState(categoryId || undefined);
    setSelectedCategoryFilters({});
    setLibraryFolderStack([]);
    setLibraryPage(1);
  }, []);

  const browseHomeSource = useCallback((sourceId: string, subscriptionId?: string) => {
    setSettingsHomeCategoryId("");
    setSelectedSourceKey(buildSourceScopeKey(sourceId, subscriptionId));
    setSelectedCategoryIdState(undefined);
    setSelectedCategoryFilters({});
    setLibraryFolderStack([]);
    setLibraryPage(1);
  }, []);

  const setSelectedSourceId = useCallback(
    (value: SetStateAction<string>) => {
      setSelectedSourceKey((currentKey) => {
        const currentSource = sources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === currentKey);
        const nextSourceId = typeof value === "function" ? value(currentSource?.id ?? "") : value;
        const nextSource =
          sources.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === nextSourceId) ??
          sources.find((source) => source.id === nextSourceId && source.subscriptionId === currentSource?.subscriptionId) ??
          sources.find((source) => source.id === nextSourceId);
        return nextSource ? buildSourceScopeKey(nextSource.id, nextSource.subscriptionId) : "";
      });
    },
    [sources]
  );

  const setSelectedCategoryId = useCallback(
    (value: SetStateAction<string | undefined>) => {
      const nextCategoryId = typeof value === "function" ? value(selectedCategoryIdRef.current) : value;
      selectedCategoryIdRef.current = nextCategoryId;
      setSelectedCategoryIdState(nextCategoryId);
      setSelectedCategoryFilters(initialCategoryFilters(categories.find((category) => category.id === nextCategoryId)));
      setLibraryFolderStack([]);
    },
    [categories]
  );

  const setCategoryFilter = useCallback((key: string, value: string) => {
    setSelectedCategoryFilters((current) => ({ ...current, [key]: value }));
    setLibraryPage(1);
  }, []);

  const openLibraryFolder = useCallback((item: MediaItem) => {
    if (item.kind !== "folder") return false;
    setLibraryFolderStack((current) => [...current, { id: item.id, name: item.title }]);
    setLibraryPage(1);
    return true;
  }, []);

  const closeLibraryFolder = useCallback(() => {
    let closed = false;
    setLibraryFolderStack((current) => {
      if (current.length === 0) return current;
      closed = true;
      return current.slice(0, -1);
    });
    if (libraryFolderStack.length > 0) {
      setLibraryPage(1);
      return true;
    }
    return closed;
  }, [libraryFolderStack.length]);

  return {
    categories,
    configuredHomeShelves,
    enabledSources: catalogSources.length,
    homeRecommendations: homeShelves.flatMap((shelf) => shelf.items).slice(0, 8),
    homeShelfError,
    homeShelves,
    isLoadingLibrary,
    isLoadingHomeShelves,
    isLoadingSources,
    invalidateSourceMediaItems,
    libraryError,
    libraryFolderStack,
    libraryPage,
    mediaItems,
    openLibraryFolder,
    closeLibraryFolder,
    browseHomeSource,
    selectedCategoryId,
    selectedCategoryFilters,
    selectedSource,
    selectedSourceId,
    selectedSubscriptionId,
    reloadSources,
    reloadHomeShelves,
    replaceConfiguredHomeShelves,
    selectHomeSource,
    setLibraryError,
    setIsLoadingLibrary,
    setLibraryPage,
    setCategoryFilter,
    setSelectedCategoryId,
    setSelectedSourceId,
    sourceError,
    sources,
    visibleSources: catalogSources
  };
}
