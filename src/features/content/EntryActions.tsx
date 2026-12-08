import type { ReactNode } from "react";
import { InterfaceIcon } from "../../components/InterfaceIcon";

export function EntryActions({ label, group, children, iconOnly = false, onOpen }: {
  label: string;
  group: string;
  children: ReactNode;
  iconOnly?: boolean;
  onOpen?: () => void;
}) {
  return (
    <details className="entry-actions" name={group} onToggle={onOpen && ((event) => {
      if (event.currentTarget.open) onOpen();
    })} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary")?.focus();
    }}>
      <summary aria-label={iconOnly ? label : undefined} title={iconOnly ? label : undefined}>
        <InterfaceIcon name="more" />{!iconOnly && ` ${label}`}
      </summary>
      <div className="entry-actions__items">{children}</div>
    </details>
  );
}
