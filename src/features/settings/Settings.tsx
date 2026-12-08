import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale } from "../../locales/locale";
import { catalogError, type CatalogError } from "../../services/catalog";
import type { Preferences, VisualPreferences } from "../../services/preferences";
import { accessTaxonomy, type Taxonomy, type Term, type TermGroup } from "../../services/taxonomy";
import { TermDialog, type TermAction } from "./TermDialog";
import { BackupsPanel, useBackupSettings, type BackupSettings } from "./BackupsPanel";
import { useMaintenance } from "./MaintenancePanel";
import "./settings.css";

const categories = ["general", "appearance", "taxonomy", "storage"] as const;
type Category = typeof categories[number];

export function Settings({ preferences, onVisualChange, onTaxonomyChange, notice, backups }: {
  preferences: Preferences | null;
  onVisualChange: (value: Partial<VisualPreferences>) => void;
  onTaxonomyChange: (data: Taxonomy) => void;
  notice: ReactNode;
  backups: BackupSettings;
}) {
  const { t } = useLocale();
  const copy = t.settings;
  const [category, setCategory] = useState<Category>(backups.restored ? "storage" : "general");
  const backup = useBackupSettings(backups);
  const maintenance = useMaintenance();
  const [requestedTaxonomy, setRequestedTaxonomy] = useState(false);
  const [data, setData] = useState<Taxonomy | null>(null);
  const [error, setError] = useState<CatalogError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [dialog, setDialog] = useState<TermAction | null>(null);
  const [deleteExpanded, setDeleteExpanded] = useState(false);
  const dangerHeading = useRef<HTMLElement>(null);
  const settingsNav = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!requestedTaxonomy) return;
    let active = true;
    void accessTaxonomy(null).then((next) => {
      if (active) setData(next);
    }).catch((reason: unknown) => {
      if (active) setError(catalogError(reason));
    });
    return () => { active = false; };
  }, [attempt, requestedTaxonomy]);

  const labels = { general: copy.general, appearance: copy.appearance, taxonomy: copy.management, storage: copy.storage };
  const termGroups = data ? [
    { group: "genre", title: copy.genres, terms: data.genres },
    { group: "category", title: copy.categories, terms: data.categories },
    { group: "media_link_category", title: t.mediaLinks.categories, terms: data.mediaLinkCategories },
  ] as const : [];

  function navigate(next: Category) {
    if (next === "taxonomy") setRequestedTaxonomy(true);
    setCategory(next);
    if (next !== category && window.scrollY > 0) {
      requestAnimationFrame(() => settingsNav.current?.parentElement?.scrollIntoView?.({ block: "start" }));
    }
  }

  return (
    <main className="library settings" aria-labelledby="settings-title">
      <header className="library__header"><div>
        <h1 id="settings-title">{t.navigation.settings}</h1>
        <p>{copy.description}</p>
      </div></header>
      {notice}
      <div className="settings__layout">
        <nav ref={settingsNav} className="settings__nav" aria-label={copy.navigation}>
          {categories.map((value) => <button key={value} type="button" data-settings-category={value}
            aria-current={category === value ? "true" : undefined}
            onClick={() => navigate(value)}>{labels[value]}</button>)}
        </nav>
        <div className="settings__content">
          {category === "general" && <section className="settings__panel" aria-labelledby="settings-general-title">
            <h2 id="settings-general-title">{copy.general}</h2>
            {preferences && <label className="settings__row">
              <span>{copy.language}</span>
              <select value={preferences.language ?? "es"}
                onChange={(event) => onVisualChange({ language: event.target.value === "en" ? "en" : "es" })}>
                <option value="es" lang="es">Español</option>
                <option value="en" lang="en">English</option>
              </select>
            </label>}
          </section>}
          {category === "appearance" && <section className="settings__panel" aria-labelledby="appearance-title">
            <h2 id="appearance-title">{copy.appearance}</h2>
            {preferences && <>
              <label className="settings__row">
                <span>{copy.coverSize}</span>
                <select value={preferences.coverSize}
                  onChange={(event) => onVisualChange({ coverSize: event.target.value as VisualPreferences["coverSize"] })}>
                  {Object.entries(copy.sizes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </>}
          </section>}
          {category === "taxonomy" && <section className="settings__management" aria-labelledby="management-title">
            <h2 id="management-title">{copy.management}</h2>
            {!data && !error && <p role="status">{copy.loading}</p>}
            {error && <div className="catalog-notice">
              <p role="alert" className="catalog-error">{t.library.errors[error]}</p>
              <button type="button" onClick={() => {
                setError(null);
                setAttempt((value) => value + 1);
              }}>{t.storage.retry}</button>
            </div>}
            {data && <div className="settings__groups">
              {termGroups.map(({ group, terms }) => <TermList key={group} group={group} terms={terms} onAction={setDialog} />)}
            </div>}
            {termGroups.some(({ terms }) => terms.length > 0) &&
              <details className="settings-danger" open={deleteExpanded} onToggle={(event) => setDeleteExpanded(event.currentTarget.open)}>
                <summary ref={dangerHeading}>{copy.removeTerms}</summary>
                {deleteExpanded && <>
                  <p className="field-hint">{copy.removeTermsHint}</p>
                  {termGroups.filter(({ terms }) => terms.length > 0).map(({ group, title, terms }) => <div key={group}>
                    <h3>{title}</h3>
                    <ul className="term-list">{terms.map((term) => <li key={term.id} className="term-list__item">
                      <span>{term.name}</span>
                      <button type="button" className="danger" aria-label={copy.remove + " " + term.name}
                        onClick={() => setDialog({ kind: "delete", group, term })}>{copy.remove}</button>
                    </li>)}</ul>
                  </div>)}
                </>}
              </details>}
          </section>}
          {category === "storage" && <div className="settings__storage">
            <BackupsPanel backup={backup} maintenance={maintenance} />
          </div>}
        </div>
      </div>
      {dialog && data && <TermDialog action={dialog}
        categories={dialog.group === "media_link_category" ? data.mediaLinkCategories : data.categories}
        onCancel={() => setDialog(null)}
        onSave={(next) => {
          setData(next);
          onTaxonomyChange(next);
          setDialog(null);
          if (dialog.kind === "delete") requestAnimationFrame(() => {
            if (document.activeElement === document.body) {
              (dangerHeading.current ?? settingsNav.current?.querySelector<HTMLElement>("button[aria-current]"))?.focus();
            }
          });
        }} />}
    </main>
  );
}

function TermList({ group, terms, onAction }: {
  group: TermGroup;
  terms: Term[];
  onAction: (action: TermAction) => void;
}) {
  const { t } = useLocale();
  const copy = t.settings;
  const heading = "settings-" + group;
  const labels = {
    genre: { title: copy.genres, add: copy.addGenre, empty: copy.noGenres, usage: copy.genreUsage },
    category: { title: copy.categories, add: copy.addCategory, empty: copy.noCategories, usage: copy.categoryUsage },
    media_link_category: { title: t.mediaLinks.categories, add: t.mediaLinks.addCategory, empty: t.mediaLinks.noCategories, usage: t.mediaLinks.usage },
  }[group];
  return (
    <section className="settings__panel" aria-labelledby={heading}>
      <header className="settings__panel-header">
        <h3 id={heading}>{labels.title}</h3>
        <button type="button" className="primary" onClick={() => onAction({ kind: "save", group, term: null })}>
          {labels.add}
        </button>
      </header>
      {terms.length === 0 ? <p className="field-hint">{labels.empty}</p> :
        <ul className="term-list">
          {terms.map((term) => <li className="term-list__item" key={term.id}>
            <div className="term-list__label"><strong>{term.name}</strong><small>{labels.usage(term.usage)}</small></div>
            <div className="term-list__actions">
              <button type="button" aria-label={copy.rename + " " + term.name}
                onClick={() => onAction({ kind: "save", group, term })}>{copy.rename}</button>
            </div>
          </li>)}
        </ul>}
    </section>
  );
}
