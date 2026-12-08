import type { ComponentPropsWithoutRef } from "react";

type IconButtonProps = Omit<ComponentPropsWithoutRef<"button">, "aria-label" | "title" | "type"> & {
  label: string;
  tooltip?: string;
};

export function IconButton({ label, tooltip = label, className, ...props }: IconButtonProps) {
  return <button {...props} type="button" className={className ? `icon-button ${className}` : "icon-button"}
    aria-label={label} title={tooltip} />;
}
