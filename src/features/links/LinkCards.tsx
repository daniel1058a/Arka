import { memo, useEffect, useRef, useState, type DragEvent } from "react";
import { Cover } from "../../components/Cover";
import { IconButton } from "../../components/IconButton";
import { useLocale } from "../../locales/locale";
import type { Placement } from "../../services/content";
import type { LinkedEntry } from "../../services/mediaLinks";
import { LinkHeart } from "../content/MediaLinkActions";

const dragType = "application/x-mylist-link";
type MoveLink = (id: number, target: number, placement: Placement) => void;

export type LinkCardActions = {
  open: (link: LinkedEntry) => void;
  navigate: (seriesId: number, contentId?: number) => void;
  favorite: (link: LinkedEntry) => void;
  copy: (link: LinkedEntry) => void;
  edit: (link: LinkedEntry) => void;
  remove: (link: LinkedEntry) => void;
};

const LinkCard = memo(function LinkCard({ link, actions, unavailable, onMove, before, after, opened, onForget }: {
  link: LinkedEntry;
  actions: LinkCardActions;
  unavailable: boolean;
  onMove?: MoveLink;
  before?: number;
  after?: number;
  opened?: { dateTime: string; label: string };
  onForget?: (id: number) => void;
}) {
  const { t } = useLocale();
  const copy = t.linkLibrary;
  const [menuOpen, setMenuOpen] = useState(false);
  const sameTitle = link.seriesTitle === link.contentTitle;
  const open = () => actions.open(link);

  return <li className="link-card" data-link-id={link.id}>
    <button type="button" className="link-card__art" onClick={open} tabIndex={-1} aria-label={t.mediaLinks.openName(link.name)}>
      <Cover coverKey={link.contentCoverKey} fallbackKey={link.seriesCoverKey} />
    </button>
    <div className="link-card__body">
      <button type="button" className="link-card__title text-button" onClick={open}>{link.name}</button>
      <div className="link-card__meta">
        <span className="link-card__category">{link.categoryName}</span>
        {opened && <time className="link-card__opened" dateTime={opened.dateTime}>{opened.label}</time>}
      </div>
      <div className="link-card__source">
        {!sameTitle && <button type="button" className="text-button" disabled={unavailable} title={link.seriesTitle}
          onClick={() => actions.navigate(link.seriesId)}>{link.seriesTitle}</button>}
        <button type="button" className="text-button" disabled={unavailable} title={link.contentTitle}
          onClick={() => actions.navigate(link.seriesId, link.contentId)}>{link.contentTitle}</button>
      </div>
      <div className="link-card__actions">
        {onMove && <span aria-hidden="true" className="content-card__drag" title={t.content.drag}
          data-link-drag draggable={!unavailable}>⠿</span>}
        <details className="link-card__menu" name="link-actions"
          onToggle={(event) => setMenuOpen(event.currentTarget.open)}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || !event.currentTarget.open) return;
            event.preventDefault();
            event.currentTarget.open = false;
            event.currentTarget.querySelector("summary")?.focus();
          }}>
          <summary aria-label={copy.actions(link.name)} title={copy.actions(link.name)} />
          {menuOpen && <div className="link-card__menu-actions">
            {sameTitle && <button type="button" disabled={unavailable}
              onClick={() => actions.navigate(link.seriesId)}>{t.library.open}</button>}
            <button type="button" disabled={unavailable} onClick={() => actions.edit(link)}>{t.mediaLinks.edit}</button>
            <button type="button" onClick={() => actions.copy(link)}>{copy.copy}</button>
            {onForget && <button type="button" disabled={unavailable} onClick={() => onForget(link.id)}>{copy.forgetRecent}</button>}
            {onMove && <>
              <button type="button" disabled={unavailable || before === undefined}
                onClick={() => { if (before !== undefined) onMove(link.id, before, "before"); }}>{t.content.up}</button>
              <button type="button" disabled={unavailable || after === undefined}
                onClick={() => { if (after !== undefined) onMove(link.id, after, "after"); }}>{t.content.down}</button>
            </>}
            <button type="button" className="danger" disabled={unavailable}
              onClick={() => actions.remove(link)}>{t.mediaLinks.remove}</button>
          </div>}
        </details>
        <div className="media-link-primary-actions">
          <LinkHeart link={link} disabled={unavailable} onToggle={() => actions.favorite(link)} />
          <IconButton className="link-card__open" onClick={open} label={t.mediaLinks.openName(link.name)} tooltip={t.mediaLinks.open} />
        </div>
      </div>
    </div>
  </li>;
});

function cardAt(event: DragEvent<HTMLUListElement>) {
  return event.target instanceof Element ? event.target.closest<HTMLLIElement>(".link-card") : null;
}

function placement(card: HTMLElement, pointerY: number): Placement {
  const bounds = card.getBoundingClientRect();
  return pointerY < bounds.top + bounds.height / 2 ? "before" : "after";
}

export const LinkGrid = memo(function LinkGrid({ links, actions, unavailable, onMove, dates, onForget }: {
  links: LinkedEntry[];
  actions: LinkCardActions;
  unavailable: boolean;
  onMove?: MoveLink;
  dates?: Map<number, { dateTime: string; label: string }>;
  onForget?: (id: number) => void;
}) {
  const dragged = useRef<number | null>(null);
  const marker = useRef<HTMLElement | null>(null);

  useEffect(() => () => {
    marker.current?.removeAttribute("data-drop");
    marker.current = null;
    dragged.current = null;
  }, [onMove]);

  function mark(card: HTMLElement | null, where?: Placement) {
    if (marker.current !== card) marker.current?.removeAttribute("data-drop");
    marker.current = card;
    if (card && where && card.dataset.drop !== where) card.dataset.drop = where;
  }

  function clearDrag() {
    dragged.current = null;
    mark(null);
  }

  if (links.length === 0) return null;
  return <ul className="links-grid" data-large={links.length > 1000 ? "true" : undefined}
    onDragStart={onMove && ((event) => {
      if (unavailable || !(event.target instanceof Element) || !event.target.closest("[data-link-drag]")) return;
      const card = cardAt(event);
      if (!card) return;
      dragged.current = Number(card.dataset.linkId);
      event.dataTransfer.setData(dragType, String(dragged.current));
      event.dataTransfer.effectAllowed = "move";
    })}
    onDragOver={onMove && ((event) => {
      if (unavailable || dragged.current === null || !event.dataTransfer.types.includes(dragType)) return;
      const card = cardAt(event);
      if (!card || Number(card.dataset.linkId) === dragged.current) {
        mark(null);
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      mark(card, placement(card, event.clientY));
    })}
    onDragLeave={onMove && ((event) => {
      if (marker.current && !(event.relatedTarget instanceof Node && marker.current.contains(event.relatedTarget))) mark(null);
    })}
    onDrop={onMove && ((event) => {
      const card = cardAt(event);
      if (!event.dataTransfer.types.includes(dragType)) return;
      event.preventDefault();
      const id = dragged.current;
      if (!unavailable && card && id !== null && event.dataTransfer.getData(dragType) === String(id)) {
        const target = Number(card.dataset.linkId);
        if (target !== id) onMove(id, target, placement(card, event.clientY));
      }
      clearDrag();
    })}
    onDragEnd={onMove && clearDrag}>
    {links.map((link, position) => <LinkCard key={link.id} link={link} actions={actions} unavailable={unavailable}
      onMove={onMove} before={onMove ? links[position - 1]?.id : undefined} after={onMove ? links[position + 1]?.id : undefined}
      opened={dates?.get(link.id)} onForget={onForget} />)}
  </ul>;
});
