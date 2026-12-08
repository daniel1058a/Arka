import { useId, useRef, useState, type ReactNode } from "react";
import { IconButton } from "../../components/IconButton";
import { InterfaceIcon } from "../../components/InterfaceIcon";
import { useLocale } from "../../locales/locale";
import { catalogError, type CatalogError } from "../../services/catalog";
import { openMediaLink, type MediaLink } from "../../services/mediaLinks";

export function OpenMediaLink({ link, direct = false }: { link: MediaLink; direct?: boolean }) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CatalogError | null>(null);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);

  async function open() {
    setBusy(true);
    setError(null);
    setHistoryUnavailable(false);
    try {
      setHistoryUnavailable(await openMediaLink(link.id) === "history_unavailable");
    } catch (reason) {
      setError(catalogError(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="media-link-open">
      <button type="button" disabled={busy}
        aria-label={direct ? t.mediaLinks.openCategory(link.categoryName, link.name) : t.mediaLinks.openName(link.name)}
        onClick={() => void open()}>
        <span aria-hidden="true">↗</span> {direct ? link.categoryName : t.mediaLinks.open}
      </button>
      {error && <p role="alert" className="catalog-error">{t.library.errors[error]}</p>}
      {historyUnavailable && <p role="status" className="field-hint">{t.linkLibrary.historyUnavailable}</p>}
    </div>
  );
}

export function MediaLinkLabel({ link }: { link: MediaLink }) {
  return <div className="term-list__label"><strong>{link.name}</strong><small>{link.categoryName}</small></div>;
}

export function LinkHeart({ link, disabled, onToggle }: { link: MediaLink; disabled: boolean; onToggle: () => void }) {
  const { t } = useLocale();
  const label = link.favorite ? t.linkLibrary.unfavorite(link.name) : t.linkLibrary.favorite(link.name);
  return <IconButton className="media-link-heart" aria-pressed={Boolean(link.favorite)} label={label}
    disabled={disabled} onClick={onToggle}>{link.favorite ? "♥" : "♡"}</IconButton>;
}

export function EntryLinkRow({ link, busy, onFavorite, secondary }: {
  link: MediaLink;
  busy: boolean;
  onFavorite: () => void;
  secondary?: ReactNode;
}) {
  return (
    <li className="entry-link">
      <span className="entry-link__icon"><InterfaceIcon name="links" /></span>
      <MediaLinkLabel link={link} />
      <div className="media-link-list__actions">
        {secondary}
        <div className="media-link-primary-actions">
          <LinkHeart link={link} disabled={busy} onToggle={onFavorite} />
          <OpenMediaLink link={link} />
        </div>
      </div>
    </li>
  );
}

function useLinkFavorite(onFavorite: (link: MediaLink) => Promise<void>) {
  const [error, setError] = useState<CatalogError | null>(null);
  const [pending, setPending] = useState(false);
  async function toggle(link: MediaLink) {
    setError(null);
    setPending(true);
    try { await onFavorite(link); }
    catch (reason) { setError(catalogError(reason)); }
    finally { setPending(false); }
  }
  return { error, pending, toggle };
}

type MediaActionsProps = {
  links: MediaLink[];
  busy: boolean;
  onFavorite: (link: MediaLink) => Promise<void>;
};

export function SeriesCardMedia({ links, busy, onFavorite, expanded, onExpanded, children }: MediaActionsProps & {
  expanded: boolean;
  onExpanded: (value: boolean) => void;
  children: (trigger: ReactNode) => ReactNode;
}) {
  const { t, count } = useLocale();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const { error, pending, toggle } = useLinkFavorite(onFavorite);

  function collapse() {
    if (expanded) {
      onExpanded(false);
      trigger.current?.focus();
    }
  }

  if (links.length < 2) return children(<MediaLinkActions links={links} busy={busy} onFavorite={onFavorite} />);
  return (
    <>
      {children(<button ref={trigger} type="button" className="content-card__links-toggle" aria-expanded={expanded}
        aria-controls={id} onClick={() => onExpanded(!expanded)} onKeyDown={(event) => {
          if (event.key === "Escape") collapse();
        }}>
        <InterfaceIcon name="links" /> {t.mediaLinks.count(count(links.length))}
      </button>)}
      <div id={id} className="content-card__links" hidden={!expanded} onKeyDown={(event) => {
        if (event.key === "Escape") collapse();
      }}>
        {expanded && <>
          <ul className="media-link-list">
            {links.map((link) => <EntryLinkRow key={link.id} link={link} busy={busy || pending}
              onFavorite={() => void toggle(link)} />)}
          </ul>
          {error && <p role="alert" className="catalog-error">{t.library.errors[error]}</p>}
        </>}
      </div>
    </>
  );
}

export function MediaLinkActions({ links, busy, onFavorite }: MediaActionsProps) {
  const { t, count } = useLocale();
  const { error, pending, toggle } = useLinkFavorite(onFavorite);
  const heart = (link: MediaLink) =>
    <LinkHeart link={link} disabled={busy || pending} onToggle={() => void toggle(link)} />;
  const notice = error && <p role="alert" className="catalog-error">{t.library.errors[error]}</p>;
  if (links.length === 0) return null;
  if (links.length === 1) return <div className="media-link-quick">
    <OpenMediaLink link={links[0]} direct />{heart(links[0])}{notice}
  </div>;
  return (
    <details className="media-link-disclosure" name="content-actions">
      <summary>{t.mediaLinks.count(count(links.length))}</summary>
      <ul className="media-link-list">
        {links.map((link) => <li key={link.id}>
          <MediaLinkLabel link={link} />
          <div className="media-link-primary-actions">
            {heart(link)}
            <OpenMediaLink link={link} />
          </div>
        </li>)}
      </ul>
      {notice}
    </details>
  );
}
