import { useRef, useState, type ReactNode } from "react";
import { Modal } from "../../components/Modal";
import { useLocale } from "../../locales/locale";
import { libraryMaintenance, maintenanceError, type MaintenanceAction, type MaintenanceError, type MaintenanceReport } from "../../services/maintenance";
import "./maintenance.css";

function Details({ title, rows }: { title: string; rows: [string, ReactNode][] }) {
  return <div className="maintenance__group">
    <h3>{title}</h3>
    <dl>
      {rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  </div>;
}

function Results({ report }: { report: MaintenanceReport }) {
  const { t, language, count, timestamp } = useLocale();
  const copy = t.maintenance;
  const { originals, cache, storage } = report;
  const issues = report.integrity === "issues" || report.relationships === "issues" ||
    originals.missing + originals.corrupt + originals.inconsistent + cache.corrupt > 0;
  const partial = report.integrity === "unavailable" || report.relationships === "unavailable" ||
    !report.referencesChecked || originals.unavailable + cache.unavailable > 0 ||
    report.seriesCount === null || report.contentCount === null || storage.incomplete || !report.backupsChecked;
  const status = issues ? "issues" : partial ? "unavailable" : "ok";
  const knownCount = (value: number | null) => value === null ? copy.unavailable : count(value);
  const bytes = (value: number) => {
    const units = ["B", "KiB", "MiB", "GiB", "TiB"];
    const index = value < 1024 ? 0 : Math.min(units.length - 1, Math.floor(Math.log2(value) / 10));
    return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value / 1024 ** index) + " " + units[index];
  };
  return <>
    <p className="maintenance__status" data-status={status} role="status">{copy.general[status]}</p>
    {partial && <p className="field-hint">{copy.partial}</p>}
    <div className="maintenance__groups">
      <Details title={copy.catalog} rows={[
        [copy.integrity, copy.check[report.integrity]],
        [copy.relationships, copy.check[report.relationships]],
        [copy.relationshipIssues, knownCount(report.relationshipIssues)],
        [t.insights.series, knownCount(report.seriesCount)],
        [t.insights.contents, knownCount(report.contentCount)],
      ]} />
      <Details title={copy.originals} rows={[
        [copy.valid, report.referencesChecked ? count(originals.valid) : copy.unavailable],
        [copy.missing, report.referencesChecked ? count(originals.missing) : copy.unavailable],
        [copy.corrupt, report.referencesChecked ? count(originals.corrupt) : copy.unavailable],
        [copy.inconsistent, report.referencesChecked ? count(originals.inconsistent) : copy.unavailable],
        [copy.unreadable, report.referencesChecked ? count(originals.unavailable) : copy.unavailable],
      ]} />
      <Details title={copy.cache} rows={[
        [copy.ready, report.referencesChecked ? count(cache.ready) : copy.unavailable],
        [copy.missing, report.referencesChecked ? count(cache.missing) : copy.unavailable],
        [copy.corrupt, report.referencesChecked ? count(cache.corrupt) : copy.unavailable],
        [copy.obsolete, count(cache.possiblyObsolete)],
        [copy.unreadable, report.referencesChecked ? count(cache.unavailable) : copy.unavailable],
      ]} />
      <Details title={copy.storage} rows={[
        [copy.database, bytes(storage.database)],
        [copy.originals, bytes(storage.originals)],
        [copy.optimized, bytes(storage.optimized)],
        [copy.automatic, bytes(storage.automaticBackups)],
        [copy.other, bytes(storage.other)],
        [copy.lastBackup, report.lastBackup ? <time dateTime={report.lastBackup}>{timestamp(report.lastBackup)}</time>
          : report.backupsChecked ? copy.never : copy.unavailable],
      ]} />
    </div>
    {report.referencesChecked && <p className="field-hint">{copy.cacheHint}</p>}
  </>;
}

export function useMaintenance() {
  const inFlight = useRef(false);
  const [report, setReport] = useState<MaintenanceReport | null>(null);
  const [busy, setBusy] = useState<MaintenanceAction | null>(null);
  const [error, setError] = useState<MaintenanceError | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [completed, setCompleted] = useState(false);

  async function run(action: MaintenanceAction) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(action);
    setError(null);
    setCompleted(false);
    try {
      const next = await libraryMaintenance(action);
      if (next.kind === "report") {
        setReport(next.report);
        setCompleted(action === "regenerate");
      }
    } catch (reason) {
      setError(maintenanceError(reason));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  return { report, busy, error, confirm, setConfirm, completed, run };
}

export function MaintenancePanel({ controls }: { controls: ReturnType<typeof useMaintenance> }) {
  const { t } = useLocale();
  const copy = t.maintenance;
  const { report, busy, error, confirm, setConfirm, completed, run } = controls;
  return <section className="settings__panel maintenance" aria-labelledby="maintenance-title">
    <h2 id="maintenance-title">{copy.title}</h2>
    <p className="field-hint">{copy.description}</p>
    <div className="backups__actions">
      <button type="button" className="primary" disabled={busy !== null} onClick={() => void run("inspect")}>{copy.run}</button>
      <button type="button" disabled={busy !== null} onClick={() => void run("open_folder")}>{copy.folder}</button>
    </div>
    {busy && <p role="status">{copy.working[busy]}</p>}
    {error && <p className="catalog-error" role="alert">{copy.errors[error]}</p>}
    {completed && report && <p role="status">{copy.result(report.cache.regenerated, report.cache.failed)}</p>}
    {report && <Results report={report} />}
    {report?.canRegenerate && <div className="settings-caution">
      <h3>{t.settings.cacheCare}</h3>
      <p className="field-hint">{copy.confirmDescription}</p>
      <button type="button" disabled={busy !== null} onClick={() => setConfirm(true)}>{copy.regenerate}</button>
    </div>}
    {confirm && <Modal title={copy.confirmTitle} busy={false} onCancel={() => setConfirm(false)}>
      <p>{copy.confirmDescription}</p>
      <div className="modal__actions">
        <button type="button" autoFocus onClick={() => setConfirm(false)}>{t.library.cancel}</button>
        <button type="button" className="primary" onClick={() => {
          setConfirm(false);
          void run("regenerate");
        }}>{copy.regenerate}</button>
      </div>
    </Modal>}
  </section>;
}
