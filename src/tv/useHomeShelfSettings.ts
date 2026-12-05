import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import {
  buildSourceScopeKey,
  DEFAULT_HOME_SHELF_ID,
  DEFAULT_HOME_SHELF_NAME,
  isBrowsableMediaSource,
  type HomeShelf,
  type MediaCategory,
  type Source
} from "../shared/media";
import { deleteHomeShelf, fetchCategories, moveHomeShelf, saveHomeShelf, updateHomeShelf } from "./api";
import type { SettingsFocusArea, ViewMode } from "./navigation";
import type { SettingsTab, SourceSettingsSection } from "./SettingsView";

interface UseHomeShelfSettingsInput {
  configuredHomeShelves: HomeShelf[];
  replaceConfiguredHomeShelves(items: HomeShelf[]): void;
  saveDefaultHomeShelf(sourceId: string, categoryId: string, subscriptionId?: string): Promise<void>;
  selectedCategoryId?: string;
  selectedSourceId: string;
  selectedSubscriptionId?: string;
  setSettingsActionFocusIndex: Dispatch<SetStateAction<number>>;
  setSettingsFocusArea: Dispatch<SetStateAction<SettingsFocusArea>>;
  setSettingsMessage: Dispatch<SetStateAction<string | null>>;
  sourceSettingsSection: SourceSettingsSection;
  settingsTab: SettingsTab;
  sources: Source[];
  view: ViewMode;
}

function sortHomeShelves(items: HomeShelf[]): HomeShelf[] {
  return [...items].sort((left, right) => left.sortOrder - right.sortOrder || left.createdAt.localeCompare(right.createdAt));
}

export function useHomeShelfSettings(input: UseHomeShelfSettingsInput) {
  const {
    configuredHomeShelves,
    replaceConfiguredHomeShelves,
    saveDefaultHomeShelf,
    selectedCategoryId,
    selectedSourceId,
    selectedSubscriptionId,
    setSettingsActionFocusIndex,
    setSettingsFocusArea,
    setSettingsMessage,
    sourceSettingsSection,
    settingsTab,
    sources,
    view
  } = input;
  const [selectedId, setSelectedId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [nameDraft, setNameDraft] = useState("");
  const [enabled, setEnabled] = useState(true);
  const [categories, setCategories] = useState<MediaCategory[]>([]);
  const [isLoadingCategories, setIsLoadingCategories] = useState(false);
  const [isCreatingDraft, setIsCreatingDraft] = useState(false);

  const enabledSourceOptions = useMemo(() => sources.filter(isBrowsableMediaSource), [sources]);
  const selectedSourceOption = useMemo(
    () => enabledSourceOptions.find((source) => buildSourceScopeKey(source.id, source.subscriptionId) === sourceId),
    [enabledSourceOptions, sourceId]
  );
  const isDefaultShelfSelected = selectedId === DEFAULT_HOME_SHELF_ID;
  const selectedShelf = useMemo(
    () => (isDefaultShelfSelected ? undefined : configuredHomeShelves.find((shelf) => shelf.id === selectedId)),
    [configuredHomeShelves, isDefaultShelfSelected, selectedId]
  );
  const actionCount = configuredHomeShelves.length + 6;

  useEffect(() => {
    if (isCreatingDraft) {
      return;
    }

    if (!selectedId || (selectedId !== DEFAULT_HOME_SHELF_ID && !configuredHomeShelves.some((shelf) => shelf.id === selectedId))) {
      setSelectedId(DEFAULT_HOME_SHELF_ID);
    }
  }, [configuredHomeShelves, isCreatingDraft, selectedId]);

  useEffect(() => {
    if (!isDefaultShelfSelected) {
      return;
    }

    setSourceId(
      selectedSourceId
        ? buildSourceScopeKey(selectedSourceId, selectedSubscriptionId)
        : enabledSourceOptions[0]
          ? buildSourceScopeKey(enabledSourceOptions[0].id, enabledSourceOptions[0].subscriptionId)
          : ""
    );
    setCategoryId(selectedCategoryId ?? "");
    setNameDraft(DEFAULT_HOME_SHELF_NAME);
    setEnabled(true);
  }, [enabledSourceOptions, isDefaultShelfSelected, selectedCategoryId, selectedSourceId, selectedSubscriptionId]);

  useEffect(() => {
    if (!selectedShelf) {
      return;
    }

    setSourceId(buildSourceScopeKey(selectedShelf.sourceId, selectedShelf.subscriptionId));
    setCategoryId(selectedShelf.categoryId);
    setNameDraft(selectedShelf.name);
    setEnabled(selectedShelf.enabled);
  }, [selectedShelf]);

  useEffect(() => {
    if (sourceId || enabledSourceOptions.length === 0) {
      return;
    }

    setSourceId(
      selectedSourceId
        ? buildSourceScopeKey(selectedSourceId, selectedSubscriptionId)
        : buildSourceScopeKey(enabledSourceOptions[0].id, enabledSourceOptions[0].subscriptionId)
    );
  }, [enabledSourceOptions, selectedSourceId, selectedSubscriptionId, sourceId]);

  useEffect(() => {
    if (view !== "settings" || settingsTab !== "sources" || sourceSettingsSection !== "homeShelves" || !selectedSourceOption) {
      return;
    }

    let isMounted = true;
    setIsLoadingCategories(true);
    fetchCategories(selectedSourceOption.id, selectedSourceOption.subscriptionId)
      .then((items) => {
        if (!isMounted) {
          return;
        }
        setCategories(items);
        setCategoryId((current) => (items.some((category) => category.id === current) ? current : (items[0]?.id ?? "")));
        if (!isDefaultShelfSelected) {
          setNameDraft((current) => current || items[0]?.name || "");
        }
      })
      .catch((error: unknown) => {
        if (isMounted) {
          setCategories([]);
          setCategoryId("");
          setSettingsMessage(error instanceof Error ? error.message : "首页分类源加载失败");
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingCategories(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isDefaultShelfSelected, selectedSourceOption, setSettingsMessage, settingsTab, sourceSettingsSection, view]);

  const selectShelf = (id: string, index: number) => {
    setIsCreatingDraft(false);
    setSelectedId(id);
    setSettingsFocusArea("homeShelves");
    setSettingsActionFocusIndex(index);
    setSettingsMessage(null);
  };

  const createDraft = () => {
    const nextSourceId = selectedSourceId
      ? buildSourceScopeKey(selectedSourceId, selectedSubscriptionId)
      : enabledSourceOptions[0]
        ? buildSourceScopeKey(enabledSourceOptions[0].id, enabledSourceOptions[0].subscriptionId)
        : "";
    const nextCategory = sourceId === nextSourceId ? categories[0] : undefined;
    setIsCreatingDraft(true);
    setSelectedId("");
    setSourceId(nextSourceId);
    setCategoryId(nextCategory?.id ?? "");
    setNameDraft(nextCategory?.name ?? "");
    setEnabled(true);
    setSettingsFocusArea("homeShelves");
    setSettingsActionFocusIndex(configuredHomeShelves.length + 1);
    setSettingsMessage("填写后保存为首页分类");
  };

  const changeSource = (nextSourceId: string) => {
    setSourceId(nextSourceId);
    setCategoryId("");
    setNameDraft("");
    setSettingsMessage(null);
  };

  const changeCategory = (nextCategoryId: string) => {
    const category = categories.find((item) => item.id === nextCategoryId);
    setCategoryId(nextCategoryId);
    if (category && !isDefaultShelfSelected) {
      setNameDraft(category.name);
    }
    setSettingsMessage(null);
  };

  const saveConfig = async () => {
    if (isLoadingCategories) {
      setSettingsMessage("源分类加载中，请稍后保存");
      return;
    }

    const category = categories.find((item) => item.id === categoryId);
    if (!selectedSourceOption || (!category && !isDefaultShelfSelected)) {
      setSettingsMessage("请先选择源和分类");
      return;
    }

    if (isDefaultShelfSelected) {
      try {
        await saveDefaultHomeShelf(selectedSourceOption.id, category?.id ?? "", selectedSourceOption.subscriptionId);
        setSelectedId(DEFAULT_HOME_SHELF_ID);
        setNameDraft(DEFAULT_HOME_SHELF_NAME);
        setEnabled(true);
        setSettingsMessage("影视默认展示已保存");
      } catch (error: unknown) {
        setSettingsMessage(error instanceof Error ? error.message : "影视默认展示保存失败");
      }
      return;
    }

    if (!category) {
      setSettingsMessage("请先选择源和分类");
      return;
    }

    const shelfInput = {
      categoryId: category.id,
      categoryName: category.name,
      enabled,
      name: nameDraft.trim() || category.name,
      sourceId: selectedSourceOption.id,
      subscriptionId: selectedSourceOption.subscriptionId
    };

    try {
      const savedShelf = selectedShelf ? await updateHomeShelf(selectedShelf.id, shelfInput) : await saveHomeShelf(shelfInput);
      replaceConfiguredHomeShelves(
        sortHomeShelves(
          selectedShelf ? configuredHomeShelves.map((shelf) => (shelf.id === savedShelf.id ? savedShelf : shelf)) : [...configuredHomeShelves, savedShelf]
        )
      );
      setIsCreatingDraft(false);
      setSelectedId(savedShelf.id);
      setSettingsMessage("首页分类已保存");
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "首页分类保存失败");
    }
  };

  const deleteConfig = async () => {
    if (isDefaultShelfSelected) {
      setSettingsMessage("影视是固定入口，不能删除");
      return;
    }

    if (!selectedShelf) {
      setSettingsMessage("请先选择首页分类");
      return;
    }

    try {
      await deleteHomeShelf(selectedShelf.id);
      const nextShelves = configuredHomeShelves.filter((shelf) => shelf.id !== selectedShelf.id);
      replaceConfiguredHomeShelves(sortHomeShelves(nextShelves));
      setIsCreatingDraft(false);
      setSelectedId(nextShelves[0]?.id ?? "");
      setSettingsMessage("首页分类已删除");
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "首页分类删除失败");
    }
  };

  const moveConfig = async (direction: "down" | "up") => {
    if (isDefaultShelfSelected) {
      setSettingsMessage("影视是固定入口，不能排序");
      return;
    }

    if (!selectedShelf) {
      setSettingsMessage("请先选择首页分类");
      return;
    }

    try {
      const nextShelves = await moveHomeShelf(selectedShelf.id, direction);
      replaceConfiguredHomeShelves(sortHomeShelves(nextShelves));
      setSelectedId(selectedShelf.id);
      setSettingsMessage("首页分类顺序已保存");
    } catch (error: unknown) {
      setSettingsMessage(error instanceof Error ? error.message : "首页分类排序失败");
    }
  };

  const selectAction = (index: number) => {
    if (index === 0) {
      selectShelf(DEFAULT_HOME_SHELF_ID, 0);
      return;
    }

    const shelf = configuredHomeShelves[index - 1];
    if (shelf) {
      selectShelf(shelf.id, index);
      return;
    }

    const actionIndex = index - configuredHomeShelves.length - 1;
    if (actionIndex === 0) {
      createDraft();
      return;
    }
    if (actionIndex === 1) {
      void moveConfig("up");
      return;
    }
    if (actionIndex === 2) {
      void moveConfig("down");
      return;
    }
    if (actionIndex === 3) {
      void saveConfig();
      return;
    }
    if (actionIndex === 4) {
      void deleteConfig();
    }
  };

  const ensureSource = () => {
    setSourceId(
      (current) =>
        current ||
        (selectedSourceId ? buildSourceScopeKey(selectedSourceId, selectedSubscriptionId) : "") ||
        (enabledSourceOptions[0] ? buildSourceScopeKey(enabledSourceOptions[0].id, enabledSourceOptions[0].subscriptionId) : "")
    );
  };

  return {
    actionCount,
    categories,
    categoryId,
    changeCategory,
    changeSource,
    createDraft,
    deleteConfig,
    enabled,
    ensureSource,
    isLoadingCategories,
    isDefaultShelfSelected,
    moveConfig,
    nameDraft,
    saveConfig,
    selectedId,
    selectAction,
    selectShelf,
    setEnabled,
    setNameDraft,
    sourceId
  };
}
