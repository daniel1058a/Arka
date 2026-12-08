import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Modal } from "../../components/Modal";
import type { View } from "../../components/Sidebar";
import { selectionLabel, useLocale } from "../../locales/locale";
import { catalogError, deleteSeries, listCatalog, setFavorite, type Catalog, type CatalogError, type Series } from "../../services/catalog";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import { SeriesContents } from "../content/SeriesContents";
import { defaultCatalogFilters, defaultContentFilters, defaultLinkPreferences, defaultLinkViews, type CatalogFilters, type ContentFilters } from "../../services/preferences";
import { CatalogFilterBar } from "./CatalogFilterBar";
import { CatalogCard } from "./CatalogCard";
import { WorkTabs } from "./WorkTabs";
import { filterCatalog, indexCatalog } from "./catalogFilters";
import type { useCatalogPreferences } from "./useCatalogPreferences";
import { SeriesForm } from "./SeriesForm";
import { HomeBannerCarousel } from "./HomeBannerCarousel";
import { Settings } from "../settings/Settings";
import type { BackupSettings } from "../settings/BackupsPanel";
import type { Taxonomy } from "../../services/taxonomy";
import { ContinueWatching } from "../insights/ContinueWatching";
import { StatisticsView } from "../insights/StatisticsView";
import type { ContinueItem, DashboardSelection } from "../../services/insights";
import type { SeriesContents as Contents } from "../../services/content";
import { updateWatch } from "../../services/watch";
import { changeMediaLink, reorderMediaLinks, type LinkedEntry, type MediaLinkChange } from "../../services/mediaLinks";
import type { Placement } from "../../services/content";
import { LinksView, emptyLinkQueries, type LinkTab } from "../links/LinksView";
import "./catalog.css";

type Dialog = { kind: "edit"; series: Series | null } | { kind: "delete"; series: Series };

export function Library({ view, activeSeries, onActiveSeries, onNavigate, settings, backups }: {
  view: View;
  activeSeries: number | null;
  onActiveSeries: (id: number | null) => void;
  onNavigate: (view: View) => void;
  settings: ReturnType<typeof useCatalogPreferences>;
  backups: BackupSettings;
}) {
  const locale = useLocale();
  const { t, language } = locale;
  const copy = t.library;
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<CatalogError | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [tabs, setTabs] = useState<number[]>([]);
  const [entryContent, setEntryContent] = useState<number | null>(null);
  const [linkQueries, setLinkQueries] = useState(emptyLinkQueries);
  const [stepError, setStepError] = useState<CatalogError | null>(null);
  const [exploration, setExploration] = useState<{ selection: DashboardSelection; filters: CatalogFilters } | null>(null);
  const [scopedContents, setScopedContents] = useState<{ seriesId: number; filters: ContentFilters } | null>(null);
  const focusTitle = useRef<"library" | "series" | null>(null);
  const catalogMain = useRef<HTMLElement>(null);
  const catalogScroll = useRef<Partial<Record<View, number>>>({});
  const favorites = view === "favorites";
  const { preferences, error: preferenceError, update: updatePreferences, retry: retryPreferences } = settings;

  useEffect(() => {
    let active = true;
    void listCatalog().then((next) => {
      if (active) setCatalog(next);
    }).catch((reason: unknown) => {
      if (active) setError(catalogError(reason));
    });
    return () => { active = false; };
  }, [attempt]);

  async function change(action: () => Promise<Catalog>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await action();
      setCatalog(next);
      const ids = new Set(next.series.map((series) => series.id));
      setTabs((current) => current.filter((id) => ids.has(id)));
      if (activeSeries !== null && !ids.has(activeSeries)) onActiveSeries(null);
      setDialog(null);
    } catch (reason) {
      setError(catalogError(reason));
    } finally {
      setBusy(false);
    }
  }

  const index = useMemo(() => indexCatalog(catalog?.series ?? []), [catalog]);
  const seriesBanners = useMemo(() => new Map(
    catalog?.series.flatMap((series) => series.banner ? [[series.id, series.banner] as const] : []),
  ), [catalog]);
  const exploring = view === "library" ? exploration : null;
  const catalogFilters = exploring?.filters ?? preferences;
  const items = catalog && catalogFilters && (view === "library" || favorites) && activeSeries === null
    ? filterCatalog(index, catalogFilters, favorites, exploring?.selection, language) : null;
  const filteredEmpty = catalog?.series.some((series) => !favorites || series.favorite);
  const genreNames = useMemo(() => new Map(catalog?.genres.map((genre) => [genre.id, genre.name])), [catalog?.genres]);
  const byId = new Map(catalog?.series.map((series) => [series.id, series]));
  const opened = activeSeries === null ? undefined : byId.get(activeSeries);
  const catalogView = !opened && (view === "library" || favorites);
  const contentSelection = exploring && opened && scopedContents?.seriesId === opened.id && exploring.selection.kind !== "genre"
    ? exploring.selection : undefined;
  const favoriteCount = favorites ? catalog?.series.filter((series) => series.favorite).length : undefined;

  useLayoutEffect(() => {
    if (!catalogView || !catalog || !catalogFilters) return;
    const position = catalogScroll.current[view];
    if (position !== undefined) {
      delete catalogScroll.current[view];
      if (window.scrollY !== position) window.scrollTo(0, position);
    }
  }, [view, catalogView, catalog, catalogFilters]);

  useLayoutEffect(() => {
    const target = focusTitle.current;
    if (target && (target === "library" ? view === "library" && !opened : !!opened)) {
      if (target === "library") catalogMain.current?.focus();
      else document.getElementById("series-title")?.focus();
      focusTitle.current = null;
    }
  }, [view, opened, exploration]);

  function explore(selection: DashboardSelection) {
    setExploration({ selection, filters: defaultCatalogFilters });
    setScopedContents(null);
    focusTitle.current = "library";
    onNavigate("library");
  }

  const openSeries = useCallback((id: number, contentId: number | null = null, fromCatalog = false) => {
    if (catalogView) catalogScroll.current[view] = window.scrollY;
    setScopedContents(fromCatalog && exploring && exploring.selection.kind !== "genre" ? {
      seriesId: id, filters: { ...defaultContentFilters, status: exploring.filters.status },
    } : null);
    setEntryContent(contentId);
    setTabs((current) => current.includes(id) ? current : [...current, id]);
    onActiveSeries(id);
  }, [catalogView, exploring, onActiveSeries, view]);

  function selectTab(id: number | null) {
    if (id !== null && catalogView) catalogScroll.current[view] = window.scrollY;
    if (id !== null) {
      if (activeSeries !== id) setScopedContents(null);
      setEntryContent(null);
    }
    onActiveSeries(id);
  }

  function closeTab(id: number) {
    const index = tabs.indexOf(id);
    setTabs((current) => current.filter((value) => value !== id));
    if (activeSeries === id) {
      setEntryContent(null);
      onActiveSeries(tabs[index + 1] ?? tabs[index - 1] ?? null);
    }
  }

  const openLinked = useCallback((id: number, contentId?: number) => {
    if (contentId === undefined) focusTitle.current = "series";
    openSeries(id, contentId);
  }, [openSeries]);

  const applyContents = useCallback((seriesId: number, { ratingAverage, updatedAt, items }: Contents) => {
    setCatalog((current) => current && ({
      ...current,
      series: current.series.map((item) => item.id === seriesId ? {
        ...item, ratingAverage, updatedAt,
        contents: items.map((content) => ({
          title: content.title, status: content.watch.session.status,
          categoryId: content.categoryId, ratingTenths: content.watch.ratingTenths,
        })),
      } : item),
    }));
  }, []);

  const updateLink = useCallback(async (seriesId: number, contentId: number, action: MediaLinkChange) => {
    setBusy(true);
    try {
      applyContents(seriesId, await changeMediaLink(seriesId, contentId, action));
    } finally {
      setBusy(false);
    }
  }, [applyContents]);

  const changeLinked = useCallback((link: LinkedEntry, action: MediaLinkChange) =>
    updateLink(link.seriesId, link.contentId, action), [updateLink]);

  const updateLinkQuery = useCallback((tab: LinkTab, query: string) => {
    setLinkQueries((previous) => ({ ...previous, [tab]: query }));
  }, []);

  const moveLink = useCallback(async (id: number, target: number, placement: Placement) => {
    setBusy(true);
    try {
      await reorderMediaLinks(id, target, placement);
      setCatalog((current) => current && { ...current });
    } finally {
      setBusy(false);
    }
  }, []);

  async function step(item: ContinueItem, delta: -1 | 1) {
    if (busy) return;
    setBusy(true);
    setStepError(null);
    try {
      applyContents(item.seriesId, await updateWatch(item.seriesId, item.id, item.sessionId, { kind: "step", delta }));
    } catch (reason) {
      setStepError(catalogError(reason));
      setCatalog((current) => current && { ...current });
    } finally {
      setBusy(false);
    }
  }
  function taxonomyChanged(next: Taxonomy) {
    if (next.catalog) setCatalog(next.catalog);
    if (!preferences) return;
    const genreIds = preferences.genreIds.filter((id) => next.genres.some((term) => term.id === id));
    const contentFilters = { ...preferences.contentFilters };
    const categoryIds = new Set(next.categories.map((term) => term.id));
    let changed = genreIds.length !== preferences.genreIds.length;
    for (const [seriesId, filters] of Object.entries(contentFilters)) {
      if (filters.categoryId !== null && !categoryIds.has(filters.categoryId)) {
        if (filters.status === null) delete contentFilters[seriesId];
        else contentFilters[seriesId] = { ...filters, categoryId: null };
        changed = true;
      }
    }
    if (changed) updatePreferences({ ...preferences, genreIds, contentFilters });
  }
  const preferenceNotice = preferenceError && <div className="catalog-notice preference-notice">
    <p role="alert" className="catalog-error">{preferenceError === "read" ? t.filters.readError : t.filters.writeError}</p>
    <button type="button" onClick={retryPreferences}>{t.storage.retry}</button>
  </div>;
  const addSeries = !favorites && catalog && <button className="primary" type="button" disabled={busy}
    onClick={() => { setError(null); setDialog({ kind: "edit", series: null }); }}>
    <InterfaceIcon name="plus" /> {copy.add}
  </button>;

  return (
    <>
    <WorkTabs view={view} items={tabs.flatMap((id) => byId.get(id) ?? [])} active={opened?.id ?? null}
      busy={busy} onSelect={selectTab} onClose={closeTab} />
    {opened ? <SeriesContents key={opened.id} series={opened} initialContentId={entryContent}
      genreNames={opened.genreIds.flatMap((id) => genreNames.get(id) ?? [])}
      filters={contentSelection ? (scopedContents?.filters ?? defaultContentFilters)
        : (preferences?.contentFilters[opened.id] ?? defaultContentFilters)}
      selection={contentSelection}
      onClearSelection={() => setScopedContents(null)}
      preferenceNotice={preferenceNotice}
      seriesBusy={busy} seriesError={error}
      onSeriesEdit={() => { setError(null); setDialog({ kind: "edit", series: opened }); }}
      onFavorite={() => void change(() => setFavorite(opened.id, !opened.favorite))}
      onFilterChange={(filters) => {
        if (contentSelection) setScopedContents({ seriesId: opened.id, filters });
        else if (preferences) {
          const contentFilters = { ...preferences.contentFilters };
          if (filters.categoryId === null && filters.status === null) delete contentFilters[opened.id];
          else contentFilters[opened.id] = filters;
          updatePreferences({ ...preferences, contentFilters });
        }
      }}
      onContentsChange={(contents) => applyContents(opened.id, contents)} /> : view === "statistics" ? (
      <StatisticsView revision={catalog} onExplore={explore} canOpenSeries={!!catalog && !busy}
        onOpenSeries={(id) => {
          focusTitle.current = "series";
          openSeries(id);
        }} />
    ) : view === "continueWatching" ? (
      <ContinueWatching revision={catalog} busy={busy} writeError={stepError}
        onOpen={(item) => openSeries(item.seriesId, item.id)} onStep={(item, delta) => void step(item, delta)}
        onFavorite={(item, link) => updateLink(item.seriesId, item.id, { kind: "favorite", id: link.id, favorite: !link.favorite })} />
    ) : view === "links" ? (
      <LinksView revision={catalog} catalogLoading={!catalog && !error} busy={busy} queries={linkQueries} onQuery={updateLinkQuery}
        seriesBanners={seriesBanners}
        preferences={{ links: preferences?.links ?? defaultLinkPreferences, linkViews: preferences?.linkViews ?? defaultLinkViews }}
        preferenceNotice={preferenceNotice}
        onPreferences={(filters) => { if (preferences) updatePreferences({ ...preferences, ...filters }); }}
        onOpen={openLinked} onChange={changeLinked} onMove={moveLink} />
    ) : view === "settings" ? (
      <Settings preferences={preferences} notice={preferenceNotice} onTaxonomyChange={taxonomyChanged}
        backups={backups}
        onVisualChange={(value) => {
          if (preferences) updatePreferences({ ...preferences, ...value });
        }} />
    ) : null}
    <main ref={catalogMain} className="library catalog-page" data-favorites-view={favorites}
      aria-label={favorites ? undefined : t.navigation.library} aria-labelledby={favorites ? "favorites-title" : undefined}
      tabIndex={favorites ? undefined : -1} hidden={!catalogView}>
      {catalogView && <header className="catalog-page__header">
        <h1 id={favorites ? "favorites-title" : undefined}>{t.navigation[favorites ? "favorites" : "library"]}</h1>
        {favoriteCount !== undefined && <p>{copy.favoriteCount(favoriteCount)}</p>}
      </header>}
      <HomeBannerCarousel series={catalog?.series} genreNames={genreNames} visible={catalogView && !favorites}
        suspended={busy || dialog !== null} onOpen={(id) => {
          focusTitle.current = "series";
          openSeries(id);
        }} />
      {catalogView && <>
      {exploring && <div className="insight-filter">
        <span>{t.insights.filteredBy(selectionLabel(exploring.selection, locale))}</span>
        <button type="button" onClick={() => setExploration(null)}>{t.insights.clearFilter}</button>
      </div>}
      {catalog && catalogFilters && <CatalogFilterBar filters={catalogFilters} genres={catalog.genres}
        favoritesView={favorites} resultCount={items?.length ?? 0} action={addSeries}
        onChange={(filters) => {
          if (exploring) setExploration({ ...exploring, filters });
          else if (preferences) updatePreferences({ ...preferences, ...filters });
        }}
        onReset={() => {
          if (exploring) setExploration(null);
          else if (preferences) updatePreferences({ ...preferences, ...defaultCatalogFilters });
        }} />}
      {!catalogFilters && addSeries}
      {preferenceNotice}
      {error && !dialog && (
        <div className="catalog-notice">
          <p role="alert" className="catalog-error">{copy.errors[error]}</p>
          <button type="button" onClick={() => {
            setCatalog(null);
            setError(null);
            setAttempt((current) => current + 1);
          }}>{t.storage.retry}</button>
        </div>
      )}
      {(!catalog || !catalogFilters) && !error && <p className="catalog-notice" role="status">{copy.loading}</p>}
      {items?.length === 0 && (
        <section className="library__empty catalog-page__empty" aria-labelledby="empty-title">
          <div className="film-frame" aria-hidden="true"><span /><span /><span /></div>
          <h2 id="empty-title">{filteredEmpty ? t.filters.empty : favorites ? copy.favoritesEmpty : copy.emptyTitle}</h2>
          <p>{filteredEmpty ? t.filters.emptyHint : favorites ? copy.favoritesHint : copy.emptyDescription}</p>
        </section>
      )}
      {items && items.length > 0 && (
        <ul className="catalog-grid catalog-page__grid" data-large={items.length > 1000 ? "true" : undefined}>
          {items.map((series) => <CatalogCard key={series.id} series={series} busy={busy}
            genres={series.genreIds.flatMap((id) => genreNames.get(id) ?? []).join(" · ")}
            onOpen={() => openSeries(series.id, null, true)}
            onEdit={() => { setError(null); setDialog({ kind: "edit", series }); }}
            onDelete={() => { setError(null); setDialog({ kind: "delete", series }); }} />)}
        </ul>
      )}
      </>}
    </main>
      {dialog?.kind === "edit" && catalog && (
        <SeriesForm series={dialog.series} catalog={catalog}
          onCancel={() => setDialog(null)}
          onSaved={(next) => { setCatalog(next); setDialog(null); }} />
      )}
      {dialog?.kind === "delete" && (
        <Modal title={copy.remove} busy={busy} onCancel={() => { setDialog(null); setError(null); }}>
          <p>{copy.confirmDelete(dialog.series.title)}</p>
          {error && <p role="alert" className="catalog-error">{copy.errors[error]}</p>}
          <div className="modal__actions">
            <button autoFocus type="button" disabled={busy}
              onClick={() => { setDialog(null); setError(null); }}>{copy.cancel}</button>
            <button type="button" className="danger" disabled={busy}
              onClick={() => void change(() => deleteSeries(dialog.series.id))}>{copy.remove}</button>
          </div>
        </Modal>
      )}
    </>
  );
}
