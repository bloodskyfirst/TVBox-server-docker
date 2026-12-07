import { pinyin } from "pinyin-pro";
import type { TitleSuggestion, TitleSuggestionMatchedBy, TitleSuggestionResult } from "../shared/media";

export interface TitleSuggestionWord {
  source: string;
  text: string;
  weight: number;
}

export interface TitleSuggestionIndexItem extends TitleSuggestionWord {
  compact: string;
  initials: string;
  normalizedText: string;
  pinyin: string;
}

const DEFAULT_LIMIT = 9;
const MAX_LIMIT = 9;

function normalizeInput(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase()
    .replace(/ü/g, "v")
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "");
}

function titleToPinyinParts(title: string): string[] {
  return pinyin(title, { nonZh: "consecutive", toneType: "none", type: "array" })
    .map((part) => normalizeInput(part))
    .filter(Boolean);
}

function createIndexItem(word: TitleSuggestionWord): TitleSuggestionIndexItem | null {
  const text = word.text.trim().replace(/\s+/g, " ");
  if (!text) {
    return null;
  }

  const parts = titleToPinyinParts(text);
  const compact = parts.join("");
  const initials = parts.map((part) => part[0] ?? "").join("");

  return {
    ...word,
    text,
    compact,
    initials,
    normalizedText: normalizeInput(text),
    pinyin: parts.join(" ")
  };
}

export function mergeTitleSuggestionWord(wordsByText: Map<string, TitleSuggestionWord>, word: TitleSuggestionWord) {
  const text = word.text.trim().replace(/\s+/g, " ");
  if (!text) {
    return;
  }

  const current = wordsByText.get(text);
  if (!current || current.weight < word.weight) {
    wordsByText.set(text, { ...word, text });
  }
}

export function createTitleSuggestionIndex(words: TitleSuggestionWord[]): TitleSuggestionIndexItem[] {
  const wordsByText = new Map<string, TitleSuggestionWord>();

  for (const word of words) {
    mergeTitleSuggestionWord(wordsByText, word);
  }

  return [...wordsByText.values()]
    .map(createIndexItem)
    .filter((item): item is TitleSuggestionIndexItem => Boolean(item))
    .sort((left, right) => right.weight - left.weight || left.text.localeCompare(right.text, "zh-Hans-CN"));
}

function matchSuggestion(item: TitleSuggestionIndexItem, normalizedInput: string): TitleSuggestionMatchedBy | null {
  if (!normalizedInput) {
    return null;
  }
  if (item.normalizedText.includes(normalizedInput)) {
    return "text";
  }
  if (item.compact.startsWith(normalizedInput) || item.compact.includes(normalizedInput)) {
    return "compact";
  }
  if (item.initials.startsWith(normalizedInput)) {
    return "initials";
  }
  if (normalizeInput(item.pinyin).includes(normalizedInput)) {
    return "pinyin";
  }
  return null;
}

function clampLimit(limit: number | undefined): number {
  if (!Number.isFinite(limit ?? Number.NaN)) {
    return DEFAULT_LIMIT;
  }
  return Math.max(1, Math.min(MAX_LIMIT, Math.trunc(limit ?? DEFAULT_LIMIT)));
}

function clampPage(page: number | undefined): number {
  if (!Number.isFinite(page ?? Number.NaN)) {
    return 1;
  }
  return Math.max(1, Math.trunc(page ?? 1));
}

export function queryTitleSuggestionIndex(input: {
  index: TitleSuggestionIndexItem[];
  input: string;
  limit?: number;
  page?: number;
}): TitleSuggestionResult {
  const normalizedInput = normalizeInput(input.input);
  const pageSize = clampLimit(input.limit);
  const requestedPage = clampPage(input.page);
  if (!normalizedInput) {
    return {
      candidates: [],
      hasNextPage: false,
      hasPreviousPage: false,
      page: 1,
      pageCount: 1,
      pageSize,
      total: 0
    };
  }

  const matches = input.index
    .map((item) => {
      const matchedBy = matchSuggestion(item, normalizedInput);
      return matchedBy
        ? {
            input: input.input,
            matchedBy,
            source: item.source,
            text: item.text,
            weight: item.weight
          }
        : null;
    })
    .filter((item): item is TitleSuggestion => Boolean(item))
    .sort((left, right) => right.weight - left.weight || left.text.localeCompare(right.text, "zh-Hans-CN"));
  const total = matches.length;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, pageCount);
  const startIndex = (page - 1) * pageSize;

  return {
    candidates: matches.slice(startIndex, startIndex + pageSize),
    hasNextPage: page < pageCount,
    hasPreviousPage: page > 1,
    page,
    pageCount,
    pageSize,
    total
  };
}
