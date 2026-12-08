import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import type { View } from "../../components/Sidebar";
import { useLocale } from "../../locales/locale";

export function WorkTabs({ view, items, active, busy, onSelect, onClose }: {
  view: View;
  items: { id: number; title: string }[];
  active: number | null;
  busy: boolean;
  onSelect: (id: number | null) => void;
  onClose: (id: number) => void;
}) {
  const { t } = useLocale();
  const nav = useRef<HTMLElement>(null);
  const afterClose = useRef<number | null>(null);
  const copy = t.library;

  useLayoutEffect(() => {
    const current = nav.current?.querySelector<HTMLButtonElement>(".work-tab__label[aria-current]");
    if (afterClose.current !== null) {
      const next = nav.current?.querySelector<HTMLButtonElement>(`.work-tab__label[data-tab="${afterClose.current}"]`);
      (next && !next.disabled ? next : nav.current?.querySelector<HTMLButtonElement>(".work-tab__label"))?.focus();
      afterClose.current = null;
      return;
    }
    if (!current || !nav.current) return;
    const strip = nav.current.getBoundingClientRect();
    const tab = current.parentElement?.getBoundingClientRect() ?? current.getBoundingClientRect();
    if (tab.left < strip.left) nav.current.scrollLeft -= strip.left - tab.left + 8;
    if (tab.right > strip.right) nav.current.scrollLeft += tab.right - strip.right + 8;
  }, [active, items.length]);

  function close(id: number) {
    const index = items.findIndex((item) => item.id === id);
    afterClose.current = items[index + 1]?.id ?? items[index - 1]?.id ?? 0;
    onClose(id);
  }

  function navigate(event: KeyboardEvent<HTMLElement>) {
    if (!(event.target instanceof HTMLButtonElement) || event.altKey || event.ctrlKey || event.metaKey) return;
    const tab = event.target.closest<HTMLElement>(".work-tab");
    const id = Number(tab?.dataset.id);
    if (event.key === "Delete" && id > 0) {
      event.preventDefault();
      close(id);
    } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
      const labels = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>(".work-tab__label:not(:disabled)"));
      const index = labels.findIndex((label) => label.closest(".work-tab") === tab);
      const target = event.key === "Home" ? 0 : event.key === "End" ? labels.length - 1
        : (index + (event.key === "ArrowRight" ? 1 : -1) + labels.length) % labels.length;
      event.preventDefault();
      labels[target]?.focus();
    }
  }

  const title = t.navigation[view];
  return <nav ref={nav} className="workspace__bar workspace__tabs" aria-label={copy.tabs} onKeyDown={navigate}>
    <div className="work-tab work-tab--root" data-id="0">
      <button className="work-tab__label" data-tab="0" type="button" aria-current={active === null ? "page" : undefined}
        aria-label={copy.returnToView(title)} title={title} onClick={() => onSelect(null)}>
        <InterfaceIcon name={view} /><span>{title}</span>
      </button>
    </div>
    {items.map(({ id, title }) => <div className="work-tab" data-id={id} key={id}>
      <button className="work-tab__label" data-tab={id} type="button" title={title} disabled={busy}
        aria-current={id === active ? "page" : undefined} onClick={() => onSelect(id)}>
        <span>{title}</span>
      </button>
      <button className="work-tab__close" type="button" aria-label={copy.closeTab(title)}
        title={copy.closeTab(title)} onClick={() => close(id)}><InterfaceIcon name="close" /></button>
    </div>)}
  </nav>;
}
