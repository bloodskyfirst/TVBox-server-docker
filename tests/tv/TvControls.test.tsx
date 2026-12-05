import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterField, FocusableButton, TvSelect } from "../../src/tv/components/TvControls";

describe("TV 基础控件", () => {
  it("统一管理按钮的遥控焦点属性，同时允许普通网页按钮保留原 tabIndex", () => {
    const buttonRef = createRef<HTMLButtonElement>();
    const { rerender } = render(
      <FocusableButton focused ref={buttonRef}>
        保存
      </FocusableButton>
    );

    const button = screen.getByRole("button", { name: "保存" });
    expect(button).toHaveAttribute("data-focused", "true");
    expect(button).toHaveAttribute("tabindex", "0");
    expect(buttonRef.current).toBe(button);

    rerender(<FocusableButton focused={false}>保存</FocusableButton>);
    expect(button).toHaveAttribute("data-focused", "false");
    expect(button).toHaveAttribute("tabindex", "-1");

    rerender(<FocusableButton tabIndex={3}>保存</FocusableButton>);
    expect(button).not.toHaveAttribute("data-focused");
    expect(button).toHaveAttribute("tabindex", "3");
  });

  it("统一选择框的标签、样式入口和遥控焦点行为", () => {
    const selectRef = createRef<HTMLSelectElement>();
    const onChange = vi.fn();
    render(
      <TvSelect aria-label="协议筛选" fieldClassName="source-filter-select" focused label="协议" ref={selectRef} value="all" onChange={onChange}>
        <option value="all">全部协议</option>
        <option value="tvbox2">TVBox2</option>
      </TvSelect>
    );

    const select = screen.getByRole("combobox", { name: "协议筛选" });
    expect(screen.getByText("协议")).toHaveClass("tv-filter-field-label");
    expect(select.closest("label")).toHaveClass("tv-filter-field", "source-filter-select");
    expect(select).toHaveAttribute("data-focused", "true");
    expect(select).toHaveAttribute("tabindex", "0");
    expect(selectRef.current).toBe(select);

    fireEvent.change(select, { target: { value: "tvbox2" } });
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("允许筛选字段作为无障碍分组容器复用", () => {
    render(
      <FilterField ariaLabel="状态筛选" as="div" className="source-filter-group" label="状态">
        <button type="button">全部</button>
      </FilterField>
    );

    const group = screen.getByLabelText("状态筛选");
    expect(group.tagName).toBe("DIV");
    expect(group).toHaveClass("tv-filter-field", "source-filter-group");
    expect(screen.getByText("状态")).toHaveClass("tv-filter-field-label");
  });
});
