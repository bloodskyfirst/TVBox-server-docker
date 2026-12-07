export type FocusKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown";

export interface NextFocusInput {
  current: number;
  total: number;
  columns: number;
  key: FocusKey;
  layout?: FocusLayoutItem[];
}

export interface FocusLayoutItem {
  index: number;
  row: number;
  column: number;
  columnSpan?: number;
}

interface NormalizedLayoutItem {
  index: number;
  row: number;
  startColumn: number;
  endColumn: number;
  centerColumn: number;
}

function clampIndex(index: number, total: number): number {
  return Math.max(0, Math.min(index, total - 1));
}

function normalizeLayout(layout: FocusLayoutItem[] | undefined, total: number): NormalizedLayoutItem[] {
  if (!layout || layout.length === 0) {
    return [];
  }

  return layout
    .map((item) => {
      const index = Math.floor(item.index);
      const row = Math.floor(item.row);
      const startColumn = Math.floor(item.column);
      const columnSpan = item.columnSpan === undefined ? 1 : Math.floor(item.columnSpan);

      if (
        !Number.isFinite(index) ||
        !Number.isFinite(row) ||
        !Number.isFinite(startColumn) ||
        !Number.isFinite(columnSpan) ||
        index < 0 ||
        index >= total ||
        row < 0 ||
        startColumn < 0 ||
        columnSpan <= 0
      ) {
        return undefined;
      }

      const endColumn = startColumn + columnSpan - 1;
      return {
        index,
        row,
        startColumn,
        endColumn,
        centerColumn: (startColumn + endColumn) / 2
      };
    })
    .filter((item): item is NormalizedLayoutItem => Boolean(item));
}

function overlapColumns(a: NormalizedLayoutItem, b: NormalizedLayoutItem): number {
  return Math.max(0, Math.min(a.endColumn, b.endColumn) - Math.max(a.startColumn, b.startColumn) + 1);
}

function nextFocusFromLayout(current: number, key: FocusKey, layout: NormalizedLayoutItem[]): number | undefined {
  const currentItem = layout.find((item) => item.index === current);
  if (!currentItem) {
    return undefined;
  }

  if (key === "ArrowLeft" || key === "ArrowRight") {
    const rowItems = layout
      .filter((item) => item.row === currentItem.row)
      .sort((a, b) => a.startColumn - b.startColumn || a.index - b.index);
    const position = rowItems.findIndex((item) => item.index === currentItem.index);
    if (position < 0) {
      return current;
    }

    const nextPosition = key === "ArrowLeft" ? position - 1 : position + 1;
    return rowItems[nextPosition]?.index ?? current;
  }

  const targetRows = layout
    .map((item) => item.row)
    .filter((row) => (key === "ArrowUp" ? row < currentItem.row : row > currentItem.row));
  if (targetRows.length === 0) {
    return current;
  }

  const targetRow = key === "ArrowUp" ? Math.max(...targetRows) : Math.min(...targetRows);
  const targetItems = layout.filter((item) => item.row === targetRow);
  targetItems.sort((a, b) => {
    const overlapDelta = overlapColumns(b, currentItem) - overlapColumns(a, currentItem);
    if (overlapDelta !== 0) {
      return overlapDelta;
    }

    const distanceDelta =
      Math.abs(a.centerColumn - currentItem.centerColumn) - Math.abs(b.centerColumn - currentItem.centerColumn);
    if (distanceDelta !== 0) {
      return distanceDelta;
    }

    return a.startColumn - b.startColumn || a.index - b.index;
  });

  return targetItems[0]?.index ?? current;
}

export function nextFocusIndex(input: NextFocusInput): number {
  const total = Math.floor(input.total);
  const columns = Math.floor(input.columns);

  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(columns) || columns <= 0) {
    return 0;
  }

  const current = clampIndex(
    Number.isFinite(input.current) ? Math.floor(input.current) : 0,
    total
  );
  const rowStart = Math.floor(current / columns) * columns;
  const rowEnd = Math.min(rowStart + columns - 1, total - 1);
  const layoutTarget = nextFocusFromLayout(current, input.key, normalizeLayout(input.layout, total));

  if (layoutTarget !== undefined) {
    return clampIndex(layoutTarget, total);
  }

  switch (input.key) {
    case "ArrowLeft":
      return clampIndex(Math.max(current - 1, rowStart), total);
    case "ArrowRight":
      return clampIndex(Math.min(current + 1, rowEnd), total);
    case "ArrowUp":
      return current - columns >= 0 ? current - columns : current;
    case "ArrowDown":
      return clampIndex(Math.min(current + columns, total - 1), total);
    default:
      return current;
  }
}
