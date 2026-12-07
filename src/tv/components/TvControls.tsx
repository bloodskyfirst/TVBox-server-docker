import { forwardRef, type ButtonHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";

function joinClassNames(...values: Array<string | undefined>): string {
  return values.filter(Boolean).join(" ");
}

interface FilterFieldProps {
  ariaLabel?: string;
  as?: "div" | "label";
  children: ReactNode;
  className?: string;
  label: ReactNode;
  labelClassName?: string;
}

/**
 * 统一筛选控件的标签和纵向间距。分段按钮使用 div，单一表单控件默认使用 label。
 */
export function FilterField(props: FilterFieldProps) {
  const className = joinClassNames("tv-filter-field", props.className);
  const label = <span className={joinClassNames("tv-filter-field-label", props.labelClassName)}>{props.label}</span>;

  if (props.as === "div") {
    return (
      <div aria-label={props.ariaLabel} className={className}>
        {label}
        {props.children}
      </div>
    );
  }

  return (
    <label aria-label={props.ariaLabel} className={className}>
      {label}
      {props.children}
    </label>
  );
}

export interface FocusableButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 传入布尔值时由电视遥控焦点模型管理 tabIndex；省略时保留普通网页按钮行为。 */
  focused?: boolean;
  selected?: boolean;
}

/**
 * 电视端通用按钮，保证 data-focused 与 roving tabIndex 始终同步。
 */
export const FocusableButton = forwardRef<HTMLButtonElement, FocusableButtonProps>(function FocusableButton(
  { children, focused, selected, tabIndex, type = "button", ...buttonProps },
  ref
) {
  const managedTabIndex = focused === undefined ? tabIndex : focused ? 0 : -1;

  return (
    <button {...buttonProps} data-focused={focused} data-selected={selected} ref={ref} tabIndex={managedTabIndex} type={type}>
      {children}
    </button>
  );
});

export interface TvSelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  fieldAriaLabel?: string;
  fieldClassName?: string;
  focused?: boolean;
  footer?: ReactNode;
  label: ReactNode;
  labelClassName?: string;
}

/**
 * 电视端通用选择框；既可接入遥控焦点索引，也可在未传 focused 时保留浏览器原生焦点。
 */
export const TvSelect = forwardRef<HTMLSelectElement, TvSelectProps>(function TvSelect(
  { children, fieldAriaLabel, fieldClassName, focused, footer, label, labelClassName, tabIndex, ...selectProps },
  ref
) {
  const managedTabIndex = focused === undefined ? tabIndex : focused ? 0 : -1;

  return (
    <FilterField ariaLabel={fieldAriaLabel} className={fieldClassName} label={label} labelClassName={labelClassName}>
      <select {...selectProps} data-focused={focused} ref={ref} tabIndex={managedTabIndex}>
        {children}
      </select>
      {footer}
    </FilterField>
  );
});
