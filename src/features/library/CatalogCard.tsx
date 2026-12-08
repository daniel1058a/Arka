import { useId, useState, type MouseEvent } from "react";
import { CompactRating } from "../../components/CompactRating";
import { Cover } from "../../components/Cover";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import { useLocale } from "../../locales/locale";
import type { Series } from "../../services/catalog";

export function CatalogCard({ series, genres, busy, onOpen, onEdit, onDelete }: {
  series: Series;
  genres: string;
  busy: boolean;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useLocale();
  const copy = t.library;
  const title = useId();
  const [menu, setMenu] = useState(false);

  function choose(event: MouseEvent<HTMLButtonElement>, action: () => void) {
    const disclosure = event.currentTarget.closest<HTMLDetailsElement>("details");
    disclosure?.querySelector("summary")?.focus({ preventScroll: true });
    if (disclosure) disclosure.open = false;
    action();
  }

  return <li className="series-card catalog-card">
    <div className="catalog-card__art">
      <Cover coverKey={series.coverKey} />
      <button className="catalog-card__open" type="button" disabled={busy} onClick={onOpen}
        aria-label={copy.open} aria-describedby={title} title={series.title} />
      {series.favorite ? <span className="catalog-card__favorite" role="img" aria-label={copy.favoriteStatus}>
        <InterfaceIcon name="favoriteFilled" />
      </span> : null}
    </div>
    <div className="catalog-card__info">
      <h2 id={title}><button className="catalog-card__title" type="button" disabled={busy} onClick={onOpen}
        title={series.title}>{series.title}</button></h2>
      <div className="catalog-card__metadata">
        {series.ratingAverage !== null && <CompactRating value={series.ratingAverage} average />}
        {genres && <p title={genres}>{genres}</p>}
      </div>
      <details name="catalog-card-menu" className="catalog-card__menu" onToggle={(event) => setMenu(event.currentTarget.open)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.open) return;
          event.preventDefault();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }}>
        <summary title={copy.actions(series.title)} aria-label={copy.actions(series.title)}>
          <InterfaceIcon name="more" />
        </summary>
        {menu && <div className="catalog-card__menu-actions">
          <button type="button" disabled={busy} onClick={(event) => choose(event, onEdit)}><InterfaceIcon name="edit" /> {copy.edit}</button>
          <button type="button" className="danger" disabled={busy} onClick={(event) => choose(event, onDelete)}><InterfaceIcon name="delete" /> {copy.remove}</button>
        </div>}
      </details>
    </div>
  </li>;
}
