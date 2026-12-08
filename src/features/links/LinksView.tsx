import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { Modal } from "../../components/Modal";
import { useLocale } from "../../locales/locale";
import { catalogError, type Banner, type CatalogError } from "../../services/catalog";
import type { Placement } from "../../services/content";
import { changeLinkRecency, getRecencyRevision, listLinkRecency, listMediaLinks, openMediaLink, subscribeRecency,
  type LinkedEntry, type LinkRecency, type MediaLinkChange } from "../../services/mediaLinks";
import type { LinkPreferences, LinkSeriesSort, LinkViewPreferences } from "../../services/preferences";
import { MediaLinkDialog } from "../content/MediaLinksPanel";
import { useInsights } from "../insights/useInsights";
import { LinkGrid, type LinkCardActions } from "./LinkCards";
import { RecentLinks } from "./RecentLinks";
import { SeriesLinks } from "./SeriesLinks";
import { filterLinks, groupLinks, indexLinks, matchingLinks, projectRecency, reconcileLinkLibrary } from "./linkFilters";
import "./links.css";

const tabs = ["favorites", "recent", "series", "all"] as const;
export type LinkTab = typeof tabs[number];
export const emptyLinkQueries: Record<LinkTab, string> = { favorites: "", recent: "", series: "", all: "" };
const empty: LinkedEntry[] = [];
const emptyRecency: LinkRecency[] = [];

type ViewPreferences = { links: LinkPreferences; linkViews: LinkViewPreferences };

export function LinksView({ queries, preferences, onQuery, onPreferences, preferenceNotice, revision, catalogLoading, seriesBanners, busy, onOpen, onChange, onMove }: {
  queries: Record<LinkTab, string>;
  preferences: ViewPreferences;
  onQuery: (tab: LinkTab, value: string) => void;
  onPreferences: (value: ViewPreferences) => void;
  preferenceNotice: ReactNode;
  revision: object | null;
  catalogLoading: boolean;
  seriesBanners: ReadonlyMap<number, Banner>;
  busy: boolean;
  onOpen: (seriesId: number, contentId?: number) => void;
  onChange: (entry: LinkedEntry, change: MediaLinkChange) => Promise<void>;
  onMove: (id: number, target: number, placement: Placement) => Promise<void>;
}) {
  const { t, language } = useLocale();
  const copy = t.linkLibrary;
  const { data, error, ready, retry } = useInsights(catalogLoading ? null : listMediaLinks, revision, reconcileLinkLibrary);
  const historyVersion = useSyncExternalStore(subscribeRecency, getRecencyRevision);
  const historyRevision = useMemo(() => ({ historyVersion }), [historyVersion]);
  const readHistory = useCallback(async () => ({ library: data, rows: await listLinkRecency() }), [data]);
  const history = useInsights(data && data.recencyRevision !== historyVersion ? readHistory : null, historyRevision);
  const rows = (history.data?.library === data ? history.data?.rows : data?.recency) ?? emptyRecency;
  const links = data?.links ?? empty;
  const index = useMemo(() => indexLinks(links), [links]);
  const groups = useMemo(() => groupLinks(links), [links]);
  const { recent, seriesDates } = useMemo(() => projectRecency(links, rows), [links, rows]);
  const categories = useMemo(() => {
    const used = new Set(links.map((link) => link.categoryId));
    return data?.categories.filter((category) => used.has(category.id)) ?? [];
  }, [data, links]);

  const [{ tab, alternate }, setPanel] = useState<{ tab: LinkTab; alternate: boolean }>({ tab: "favorites", alternate: false });
  const [selectedSeries, setSelectedSeries] = useState<number | null>(null);
  const [dialog, setDialog] = useState<{ kind: "save" | "delete"; link: LinkedEntry } | null>(null);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState<CatalogError | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const favoriteFocus = useRef<{ removed: number; neighbor?: string } | null>(null);
  const { links: all, linkViews } = preferences;
  const query = queries[tab];
  const categoryIds = tab === "all" ? all.categoryIds : linkViews[tab].categoryIds;
  const favoriteOnly = tab === "all" && all.favoriteOnly;
  const sortBy = tab === "favorites" ? linkViews.favorites.sortBy : all.sortBy;
  const direction = tab === "favorites" ? linkViews.favorites.direction : all.direction;
  const manual = tab === "all" && sortBy === "manual";
  const filtered = Boolean(query.trim() || categoryIds.length || favoriteOnly);
  const editableOrder = manual && !filtered && ready && !error && links.length > 1;
  const unavailable = busy || !ready || Boolean(error);
  const seriesDetail = tab === "series" && selectedSeries !== null && groups.has(selectedSeries);

  useEffect(() => {
    if (!ready || error) return;
    const valid = new Set(categories.map((category) => category.id));
    const retained = (ids: number[]) => ids.filter((id) => valid.has(id));
    const allIds = retained(all.categoryIds);
    const favoriteIds = retained(linkViews.favorites.categoryIds);
    const recentIds = retained(linkViews.recent.categoryIds);
    const seriesIds = retained(linkViews.series.categoryIds);
    if (allIds.length === all.categoryIds.length && favoriteIds.length === linkViews.favorites.categoryIds.length
      && recentIds.length === linkViews.recent.categoryIds.length && seriesIds.length === linkViews.series.categoryIds.length) return;
    onPreferences({
      links: { ...all, categoryIds: allIds },
      linkViews: {
        favorites: { ...linkViews.favorites, categoryIds: favoriteIds },
        recent: { categoryIds: recentIds },
        series: { ...linkViews.series, categoryIds: seriesIds },
      },
    });
  }, [ready, error, all, linkViews, categories, onPreferences]);

  const shown = useMemo(() => tab === "favorites" || tab === "all"
    ? filterLinks(index, query, { categoryIds, sortBy, direction, favoriteOnly: tab === "favorites" || favoriteOnly }, language)
    : empty, [tab, index, query, categoryIds, sortBy, direction, favoriteOnly, language]);
  useLayoutEffect(() => {
    const pending = favoriteFocus.current;
    if (!pending || !ready || tab !== "favorites" || shown.some((link) => link.id === pending.removed)) return;
    favoriteFocus.current = null;
    if (document.activeElement !== document.body) return;
    const neighbor = document.querySelector<HTMLButtonElement>(
      `#links-panel-favorites [data-link-id="${pending.neighbor}"] .media-link-heart`,
    );
    (neighbor ?? document.getElementById("links-tab-favorites"))?.focus({ preventScroll: true });
  }, [ready, shown, tab]);
  const matchedSeries = useMemo(() => new Set(tab === "series"
    ? matchingLinks(index, query, categoryIds).map((link) => link.seriesId) : []), [tab, index, query, categoryIds]);

  const run = useCallback(async (action: () => Promise<unknown>, message = "") => {
    setFailure(null);
    setNotice("");
    try {
      const result = await action();
      setNotice(message);
      return result;
    } catch (reason) {
      setFailure(catalogError(reason));
    }
  }, []);

  const actions = useMemo<LinkCardActions>(() => ({
    open: (link) => void run(() => openMediaLink(link.id)).then((outcome) => {
      if (outcome === "history_unavailable") setNotice(copy.historyUnavailable);
    }),
    navigate: onOpen,
    favorite: (link) => {
      const card = document.activeElement?.closest<HTMLElement>("#links-panel-favorites .link-card");
      if (link.favorite && card?.dataset.linkId === String(link.id)) {
        const neighbor = (card.nextElementSibling ?? card.previousElementSibling) as HTMLElement | null;
        favoriteFocus.current = { removed: link.id, neighbor: neighbor?.dataset.linkId };
      }
      void run(() => onChange(link, { kind: "favorite", id: link.id, favorite: !link.favorite }));
    },
    copy: (link) => {
      setFailure(null);
      setNotice("");
      void Promise.resolve().then(() => navigator.clipboard.writeText(link.url))
        .then(() => setNotice(copy.copied)).catch(() => setNotice(copy.copyFailed));
    },
    edit: (link) => setDialog({ kind: "save", link }),
    remove: (link) => setDialog({ kind: "delete", link }),
  }), [onOpen, onChange, run, copy.copied, copy.copyFailed, copy.historyUnavailable]);

  function updateHistory(change: Parameters<typeof changeLinkRecency>[0]) {
    if (historyBusy) return;
    setHistoryBusy(true);
    void run(async () => {
      await changeLinkRecency(change);
      setConfirmClear(false);
    }).finally(() => setHistoryBusy(false));
  }

  function selectTab(next: LinkTab) {
    favoriteFocus.current = null;
    setPanel((current) => (current.tab === next ? current : { tab: next, alternate: !current.alternate }));
    if (next !== tab) setSelectedSeries(null);
    setNotice("");
    setFailure(null);
  }

  function tabKey(event: KeyboardEvent<HTMLButtonElement>, position: number) {
    const last = tabs.length - 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? last
      : event.key === "ArrowRight" ? (position + 1) % tabs.length
      : event.key === "ArrowLeft" ? (position + last) % tabs.length : -1;
    if (next === -1) return;
    event.preventDefault();
    selectTab(tabs[next]);
    document.getElementById(`links-tab-${tabs[next]}`)?.focus();
  }

  function setCategories(next: number[], clearFavorite = false) {
    if (tab === "all") {
      onPreferences({ links: { ...all, categoryIds: next, favoriteOnly: !clearFavorite && all.favoriteOnly }, linkViews });
    } else {
      onPreferences({ links: all, linkViews: { ...linkViews, [tab]: { ...linkViews[tab], categoryIds: next } } });
    }
  }

  function setSort(value: LinkPreferences["sortBy"]) {
    if (tab === "all") onPreferences({ links: { ...all, sortBy: value }, linkViews });
    if (tab === "favorites" && value !== "manual") {
      onPreferences({ links: all, linkViews: { ...linkViews, favorites: { ...linkViews.favorites, sortBy: value } } });
    }
  }

  function setDirection(value: LinkPreferences["direction"]) {
    if (tab === "all") onPreferences({ links: { ...all, direction: value }, linkViews });
    if (tab === "favorites") {
      onPreferences({ links: all, linkViews: { ...linkViews, favorites: { ...linkViews.favorites, direction: value } } });
    }
  }

  const move = useCallback((id: number, reference: number, where: Placement) => {
    void run(() => onMove(id, reference, where), copy.orderSaved);
  }, [onMove, run, copy.orderSaved]);

  const noFavorites = !links.some((link) => link.favorite);

  return <main className="library links-view" aria-labelledby="links-title">
    <header className="library__header"><h1 id="links-title">{t.navigation.links}</h1></header>
    <div className="links-tabs" role="tablist" aria-label={copy.tabsLabel}>
      {tabs.map((view, index) => <button key={view} type="button" role="tab" id={`links-tab-${view}`}
        aria-selected={view === tab} aria-controls={`links-panel-${view}`} tabIndex={view === tab ? 0 : -1}
        onClick={() => selectTab(view)} onKeyDown={(event) => tabKey(event, index)}>
        {copy.tabs[view]}
      </button>)}
    </div>
    {tabs.filter((view) => view !== tab).map((view) => <div key={view} role="tabpanel"
      id={`links-panel-${view}`} aria-labelledby={`links-tab-${view}`} hidden />)}
    <div role="tabpanel" id={`links-panel-${tab}`} aria-labelledby={`links-tab-${tab}`} data-alternate-entrance={alternate}>
      {!seriesDetail && <div className="filter-bar links-view__filters">
        <div className="filter-bar__top">
          <label className="field filter-bar__search">{copy.search}
            <input type="search" value={query} onChange={(event) => onQuery(tab, event.target.value)} />
          </label>
          {(tab === "all" || tab === "favorites") && <label className="field">{copy.sort}
            <select value={sortBy} onChange={(event) => setSort(event.target.value as LinkPreferences["sortBy"])}>
              {Object.entries(copy.order).filter(([value]) => tab === "all" || value !== "manual")
                .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
          {(tab === "all" || tab === "favorites") && !manual && <label className="field">{t.filters.direction}
            <select value={direction} onChange={(event) => setDirection(event.target.value as LinkPreferences["direction"])}>
              <option value="asc">{sortBy === "created" || sortBy === "updated" ? copy.oldest : t.filters.asc}</option>
              <option value="desc">{sortBy === "created" || sortBy === "updated" ? copy.newest : t.filters.desc}</option>
            </select>
          </label>}
          {tab === "series" && <label className="field">{copy.seriesSort}
            <select value={linkViews.series.sortBy} onChange={(event) => {
              const sortBy = event.target.value as LinkSeriesSort;
              onPreferences({ links: all, linkViews: { ...linkViews, series: { ...linkViews.series, sortBy } } });
            }}>
              {Object.entries(copy.seriesOrder).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>}
        </div>
        <div className="filter-bar__row">
          {categories.length > 0 && <details key={tab} className="filter-bar__genres">
            <summary>{t.mediaLinks.categories}{categoryIds.length > 0 && " (" + categoryIds.length + ")"}</summary>
            <div className="filter-bar__choices">
              <button type="button" aria-pressed={categoryIds.length === 0} onClick={() => setCategories([])}>{copy.all}</button>
              {categories.map((category) => {
                const checked = categoryIds.includes(category.id);
                return <label key={category.id} className="genre-choice"><input type="checkbox" checked={checked}
                  onChange={() => setCategories(checked
                    ? categoryIds.filter((id) => category.id !== id) : [...categoryIds, category.id])} />
                  {category.name}</label>;
              })}
            </div>
          </details>}
          {tab === "all" && <label className="genre-choice"><input type="checkbox" checked={all.favoriteOnly}
            onChange={(event) => onPreferences({ links: { ...all, favoriteOnly: event.target.checked }, linkViews })} />{copy.favoriteOnly}</label>}
          {filtered && <button type="button" onClick={() => { onQuery(tab, ""); setCategories([], true); }}>{copy.clear}</button>}
        </div>
      </div>}
      {preferenceNotice}
      {manual && filtered && <p className="field-hint">{copy.dragDisabled}</p>}
      {error && <div className="catalog-notice"><p role="alert" className="catalog-error">{t.library.errors[error]}</p>
        <button type="button" onClick={retry}>{t.storage.retry}</button></div>}
      {history.error && (tab === "recent" || tab === "series") && <div className="catalog-notice">
        <p role="status" className="catalog-error">{copy.historyReadFailed}</p>
        <button type="button" onClick={history.retry}>{t.storage.retry}</button>
      </div>}
      {failure && !confirmClear && <p role="alert" className="catalog-error">{t.library.errors[failure]}</p>}
      {notice && <p role="status" className="links-view__notice">{notice}</p>}
      {!data && !error && <p className="links-state" role="status">{copy.loading}</p>}
      {tab === "recent" && data && <RecentLinks history={recent} query={query} categoryIds={categoryIds}
        actions={actions} unavailable={unavailable || historyBusy} historyActions={{
          forget: (id) => updateHistory({ kind: "forget", id }),
          clear: () => { setFailure(null); setConfirmClear(true); },
        }} />}
      {tab === "series" && data && <SeriesLinks groups={groups} matches={matchedSeries}
        sortBy={linkViews.series.sortBy} seriesDates={seriesDates} selected={selectedSeries} onSelected={setSelectedSeries}
        banner={selectedSeries === null ? undefined : seriesBanners.get(selectedSeries)}
        actions={actions} unavailable={unavailable} />}
      {(tab === "favorites" || tab === "all") && data && <>
        {shown.length === 0 && <section className="library__empty">
          <h2>{tab === "favorites" && noFavorites ? copy.noFavorites
            : links.length === 0 ? copy.empty : favoriteOnly && noFavorites ? copy.noFavorites : copy.noMatches}</h2>
          {tab === "favorites" && noFavorites && <>
            <p>{copy.favoritesHint}</p>
            <button type="button" onClick={() => {
              selectTab("all");
              document.getElementById("links-tab-all")?.focus();
            }}>{copy.goToAll}</button>
          </>}
        </section>}
        <LinkGrid links={shown} actions={actions} unavailable={unavailable} onMove={editableOrder ? move : undefined} />
      </>}
    </div>
    {dialog && data && <MediaLinkDialog dialog={dialog} source={dialog.link} categories={data.categories}
      busy={busy} onChange={(change) => onChange(dialog.link, change)} onClose={() => setDialog(null)} />}
    {confirmClear && <Modal title={copy.clearHistory} busy={historyBusy} onCancel={() => setConfirmClear(false)}>
      <p>{copy.confirmClearHistory}</p>
      {failure && <p role="alert" className="catalog-error">{t.library.errors[failure]}</p>}
      <div className="modal__actions">
        <button type="button" autoFocus disabled={historyBusy} onClick={() => setConfirmClear(false)}>{t.library.cancel}</button>
        <button type="button" className="danger" disabled={historyBusy}
          onClick={() => updateHistory({ kind: "clear" })}>{copy.clearHistory}</button>
      </div>
    </Modal>}
  </main>;
}
