import { useId, useState } from "react";
import { Modal } from "../../components/Modal";
import { useLocale } from "../../locales/locale";
import { catalogError, type CatalogError } from "../../services/catalog";
import type { MediaLink, MediaLinkChange } from "../../services/mediaLinks";
import type { Term } from "../../services/taxonomy";
import { EntryLinkRow } from "./MediaLinkActions";
import { EntryActions } from "./EntryActions";

export type LinkDialog = { kind: "save"; link: MediaLink | null } | { kind: "delete"; link: MediaLink };
type Change = (change: MediaLinkChange) => Promise<void>;

export function MediaLinksPanel({ links, categories, busy, onChange }: {
  links: MediaLink[];
  categories: Term[];
  busy: boolean;
  onChange: Change;
}) {
  const { t } = useLocale();
  const copy = t.mediaLinks;
  const [dialog, setDialog] = useState<LinkDialog | null>(null);
  const [error, setError] = useState<CatalogError | null>(null);
  const headingId = useId();
  const close = () => setDialog(null);

  async function changeInline(change: MediaLinkChange) {
    setError(null);
    try {
      await onChange(change);
    } catch (reason) {
      setError(catalogError(reason));
    }
  }

  return (
    <section className="content-detail__media" aria-labelledby={headingId}>
      <header className="settings__panel-header">
        <h2 id={headingId}>{copy.title}</h2>
        <button type="button" disabled={busy} onClick={() => setDialog({ kind: "save", link: null })}>{copy.add}</button>
      </header>
      {links.length === 0 ? <p className="field-hint">{copy.empty}</p> : <ul className="media-link-list">
        {links.map((link, index) => <EntryLinkRow key={link.id} link={link} busy={busy}
          onFavorite={() => void changeInline({ kind: "favorite", id: link.id, favorite: !link.favorite })}
          secondary={<EntryActions label={t.linkLibrary.actions(link.name)} group="entry-link-actions" iconOnly>
              <button type="button" disabled={busy} aria-label={copy.editName(link.name)}
                onClick={() => setDialog({ kind: "save", link })}>{copy.edit}</button>
              <button type="button" disabled={busy} aria-label={copy.moveUp(link.name)} title={t.content.up}
                onClick={() => void changeInline({ kind: "move", id: link.id, targetId: links[index - 1].id, placement: "before" })}>{t.content.up}</button>
              <button type="button" disabled={busy} aria-label={copy.moveDown(link.name)} title={t.content.down}
                onClick={() => void changeInline({ kind: "move", id: link.id, targetId: links[index + 1].id, placement: "after" })}>{t.content.down}</button>
              <button type="button" className="danger" disabled={busy} aria-label={copy.removeName(link.name)}
                onClick={() => setDialog({ kind: "delete", link })}>{copy.remove}</button>
          </EntryActions>} />)}
      </ul>}
      {error && <p role="alert" className="catalog-error">{t.library.errors[error]}</p>}
      {dialog && <MediaLinkDialog dialog={dialog} categories={categories} busy={busy}
        onClose={close} onChange={onChange} />}
    </section>
  );
}

export function MediaLinkDialog({ dialog, categories, busy, onChange, onClose, source }: {
  dialog: LinkDialog;
  categories: Term[];
  busy: boolean;
  onChange: Change;
  onClose: () => void;
  source?: { seriesTitle: string; contentTitle: string };
}) {
  const { t } = useLocale();
  const copy = t.mediaLinks;
  const { link } = dialog;
  const [name, setName] = useState(link?.name ?? "");
  const [url, setUrl] = useState(link?.url ?? "");
  const [category, setCategory] = useState(link ? String(link.categoryId) : categories.length ? "" : "new");
  const [newCategory, setNewCategory] = useState("");
  const [favorite, setFavorite] = useState(link?.favorite ?? false);
  const [error, setError] = useState<CatalogError | null>(null);
  const categoryId = useId();
  const deleting = dialog.kind === "delete";

  async function submit(allowDuplicate: boolean) {
    if (busy) return;
    if (!deleting) {
      if (!name.trim()) { setError("invalid_media_link_name"); return; }
      if (!url.trim()) { setError("invalid_media_url"); return; }
      if (!category || (category === "new" && !newCategory.trim())) { setError("invalid_media_category"); return; }
    }
    setError(null);
    try {
      await onChange(deleting ? { kind: "delete", id: dialog.link.id } : {
        kind: "save", id: link?.id ?? null, name, url, favorite, allowDuplicate,
        category: category === "new" ? { kind: "new", name: newCategory } : { kind: "existing", id: Number(category) },
      });
      onClose();
    } catch (reason) {
      setError(catalogError(reason));
    }
  }

  return (
    <Modal title={deleting ? copy.removeTitle : link ? copy.editTitle : copy.add} busy={busy} onCancel={onClose}
      form={{ onSubmit: (event) => { event.preventDefault(); void submit(false); }, noValidate: true, actions: <>
          <button type="button" autoFocus={deleting} disabled={busy} onClick={onClose}>{t.library.cancel}</button>
          {error === "duplicate_media_url" ? <button type="button" disabled={busy} className="primary"
            onClick={() => void submit(true)}>{t.library.saveDuplicate}</button> :
          <button type="submit" disabled={busy} className={deleting ? "danger" : "primary"}>
            {busy ? t.library.saving : deleting ? copy.remove : t.library.save}
          </button>}
      </>, feedback: error && <p role="alert" className="catalog-error">{t.library.errors[error]}</p> }}>
      {source && <p className="field-hint">{source.seriesTitle} · {source.contentTitle}</p>}
      {deleting ? <p>{source ? t.linkLibrary.confirmDelete(dialog.link.name) : copy.confirmDelete(dialog.link.name)}</p> :
        <fieldset className="modal__fields" disabled={busy}>
          <label className="field">{copy.name}
            <input autoFocus required maxLength={200} value={name} aria-invalid={error === "invalid_media_link_name"}
              onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="field">{copy.url}
            <input type="url" required maxLength={4096} value={url} aria-invalid={error === "invalid_media_url"}
              placeholder="https://" onChange={(event) => { setUrl(event.target.value); setError(null); }} />
          </label>
          <div className="field">
            <label htmlFor={categoryId}>{copy.category}</label>
            <select id={categoryId} required value={category} aria-invalid={error === "invalid_media_category" && category !== "new"}
              onChange={(event) => setCategory(event.target.value)}>
              <option value="" disabled>{copy.chooseCategory}</option>
              {categories.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
              <option value="new">{copy.newCategory}</option>
            </select>
          </div>
          {category === "new" && <label className="field">{copy.categoryName}
            <input required maxLength={60} value={newCategory}
              aria-invalid={error === "invalid_media_category" || error === "duplicate_term"}
              onChange={(event) => setNewCategory(event.target.value)} />
          </label>}
          <label className="genre-choice">
            <input type="checkbox" checked={favorite} onChange={(event) => setFavorite(event.target.checked)} />
            {t.linkLibrary.favoriteField}
          </label>
        </fieldset>}
    </Modal>
  );
}
