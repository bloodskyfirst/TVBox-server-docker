import type { MutableRefObject } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LibraryView } from "../../src/tv/LibraryView";

describe("LibraryView TVBox compatibility", () => {
  it("renders category filters and identifies folder entries", () => {
    const onSelectFilter = vi.fn();
    const categoryRefs = { current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>;
    const filterRefs = { current: [] } as MutableRefObject<Array<HTMLSelectElement | null>>;
    const itemRefs = { current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>;
    const pagerRefs = { current: [] } as MutableRefObject<Array<HTMLButtonElement | null>>;
    render(
      <LibraryView
        categories={[
          {
            filters: [
              {
                key: "year",
                name: "年份",
                options: [
                  { label: "全部", value: "" },
                  { label: "2026", value: "2026" }
                ]
              }
            ],
            id: "1",
            name: "电影",
            sourceId: "demo"
          }
        ]}
        categoryFocusIndex={0}
        categoryRefs={categoryRefs}
        error={null}
        filterFocusIndex={0}
        filterRefs={filterRefs}
        focusIndex={0}
        folderStack={[]}
        isCategoryFocusActive={false}
        isFilterFocusActive
        isLoading={false}
        isMediaFocusActive={false}
        isPagerFocusActive={false}
        itemRefs={itemRefs}
        items={[{ id: "folder", kind: "folder", sourceId: "demo", tags: [], title: "云盘目录" }]}
        page={1}
        pagerFocusIndex={0}
        pagerRefs={pagerRefs}
        selectedCategoryId="1"
        selectedFilters={{ year: "2026" }}
        selectedSource={{ enabled: true, id: "demo", name: "演示", type: "tvbox2" }}
        onBack={vi.fn()}
        onNextPage={vi.fn()}
        onOpenDetail={vi.fn()}
        onOpenSearch={vi.fn()}
        onPreviousPage={vi.fn()}
        onSelectCategory={vi.fn()}
        onSelectFilter={onSelectFilter}
      />
    );

    expect(screen.getByText("打开目录")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "" } });
    expect(onSelectFilter).toHaveBeenCalledWith("year", "", 0);
  });
});
