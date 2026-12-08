import { useId, useRef, useState, type ReactNode } from "react";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import { StatusFilter } from "../../components/StatusFilter";
import { useLocale } from "../../locales/locale";
import type { Genre } from "../../services/catalog";
import type { CatalogFilters } from "../../services/preferences";

export function CatalogFilterBar({ filters, genres, favoritesView, resultCount, action, onChange, onReset }: {
  filters: CatalogFilters;
  genres: Genre[];
  favoritesView: boolean;
  resultCount: number;
  action?: ReactNode;
  onChange: (filters: CatalogFilters) => void;
  onReset: () => void;
}) {
  const { t } = useLocale();
  const copy = t.filters;
  const [expanded, setExpanded] = useState(false);
  const panel = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const active = filters.genreIds.length + Number(Boolean(filters.query.trim())) +
    Number(filters.status !== null) + Number(!favoritesView && filters.favoriteOnly);
  return (
    <section className="catalog-toolbar" aria-label={copy.label} onKeyDown={(event) => {
      if (event.key === "Escape" && expanded) {
        event.preventDefault();
        setExpanded(false);
        toggle.current?.focus();
      }
    }}>
      <div className="catalog-toolbar__controls">
        <label className="catalog-toolbar__search">
          <span className="visually-hidden">{copy.search}</span>
          <InterfaceIcon name="search" />
          <input type="search" placeholder={copy.searchHint} maxLength={200} value={filters.query}
            onChange={(event) => onChange({ ...filters, query: event.target.value })} />
        </label>
        <button ref={toggle} type="button" className="catalog-toolbar__filter" aria-expanded={expanded}
          aria-label={active > 0 ? copy.advanced + " · " + copy.active(active) : copy.advanced}
          aria-controls={panel} onClick={() => setExpanded(!expanded)}>
          <InterfaceIcon name="filters" /> {copy.advanced}
          {active > 0 && <span aria-hidden="true" className="catalog-toolbar__badge">{active}</span>}
        </button>
        <label className="catalog-toolbar__sort"><span>{copy.sortBy}</span>
          <select aria-label={copy.sortBy} value={filters.sortBy} onChange={(event) => onChange({ ...filters, sortBy: event.target.value as CatalogFilters["sortBy"] })}>
            {Object.entries(copy.sorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="catalog-toolbar__direction"><span className="visually-hidden">{copy.direction}</span>
          <select aria-label={copy.direction} value={filters.direction} onChange={(event) => onChange({ ...filters, direction: event.target.value as CatalogFilters["direction"] })}>
            <option value="asc">{copy.asc}</option>
            <option value="desc">{copy.desc}</option>
          </select>
        </label>
        {action}
      </div>
      <div className="catalog-toolbar__advanced" id={panel} hidden={!expanded}>
        {expanded && <>
          {genres.length > 0 && <fieldset className="catalog-toolbar__genres">
            <legend>{copy.genres}</legend>
            <div className="filter-bar__choices">
              {genres.map((genre) => <label className="genre-choice" key={genre.id}>
                <input type="checkbox" checked={filters.genreIds.includes(genre.id)} onChange={(event) => {
                  const genreIds = event.target.checked ? [...filters.genreIds, genre.id] : filters.genreIds.filter((id) => id !== genre.id);
                  onChange({ ...filters, genreIds });
                }} />{genre.name}
              </label>)}
            </div>
            <label className="field">{copy.genreMode}
              <select value={filters.genreMode} onChange={(event) => onChange({ ...filters, genreMode: event.target.value as CatalogFilters["genreMode"] })}>
                <option value="all">{copy.allGenres}</option>
                <option value="any">{copy.anyGenre}</option>
              </select>
            </label>
          </fieldset>}
          <div className="catalog-toolbar__constraints">
            <StatusFilter value={filters.status} onChange={(status) => onChange({ ...filters, status })} />
            {!favoritesView && <label className="genre-choice">
              <input type="checkbox" checked={filters.favoriteOnly}
                onChange={(event) => onChange({ ...filters, favoriteOnly: event.target.checked })} />{copy.favorites}
            </label>}
          </div>
        </>}
      </div>
      <div className="catalog-toolbar__results">
        <p role="status">{copy.results(resultCount)}</p>
        <button type="button" className="text-button" onClick={onReset}><InterfaceIcon name="reset" /> {copy.reset}</button>
      </div>
    </section>
  );
}
