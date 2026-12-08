import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { Sidebar, type View } from "./components/Sidebar";
import { StorageStatus } from "./components/StorageStatus";
import { Library } from "./features/library/Library";
import { useCatalogPreferences } from "./features/library/useCatalogPreferences";
import { useAutomaticBackup } from "./features/settings/useAutomaticBackup";
import { LocaleContext, locales } from "./locales/locale";
import "./styles/app.css";
import "./styles/navigation.css";
import "./styles/motion.css";

export default function App() {
  const [revision, setRevision] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  const narrow = useSyncExternalStore(subscribeToNarrow, isNarrow);
  return <Workspace key={revision} restored={revision > 0} onRestored={() => setRevision((value) => value + 1)}
    compact={narrow ? !narrowExpanded : collapsed} narrow={narrow}
    onToggleSidebar={() => narrow ? setNarrowExpanded((value) => !value) : setCollapsed((value) => !value)}
    onNavigateSidebar={() => { if (narrow) setNarrowExpanded(false); }} />;
}

const compactQuery = "(max-width: 780px)";
const isNarrow = () => window.matchMedia?.(compactQuery).matches ?? false;
function subscribeToNarrow(notify: () => void) {
  const query = window.matchMedia?.(compactQuery);
  query?.addEventListener("change", notify);
  return () => query?.removeEventListener("change", notify);
}

function Workspace({ restored, onRestored, compact, narrow, onToggleSidebar, onNavigateSidebar }: {
  restored: boolean;
  onRestored: () => void;
  compact: boolean;
  narrow: boolean;
  onToggleSidebar: () => void;
  onNavigateSidebar: () => void;
}) {
  const [view, setView] = useState<View>(restored ? "settings" : "library");
  const [activeSeries, setActiveSeries] = useState<number | null>(null);
  const settings = useCatalogPreferences();
  const automatic = useAutomaticBackup();
  function navigate(next: View) {
    setView(next);
    setActiveSeries(null);
  }
  const language = settings.preferences?.language ?? "es";
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = "dark";
    document.documentElement.lang = language;
  }, [language]);
  return (
    <LocaleContext.Provider value={locales[language]}>
    <div className="app" data-cover-size={settings.preferences?.coverSize ?? "medium"}
      data-sidebar={compact ? "compact" : "expanded"} data-narrow={narrow} onDragOver={(event) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    }} onDrop={(event) => event.preventDefault()}>
      <Sidebar view={view} compact={compact} onToggle={onToggleSidebar} onNavigate={(next) => {
        onNavigateSidebar();
        navigate(next);
      }} />
      <div className="workspace">
        <Library view={view} activeSeries={activeSeries} settings={settings} onNavigate={navigate}
          backups={{ automatic, beforeRestore: settings.beforeRestore, onRestored, restored }} onActiveSeries={(id) => {
          if (id !== null && view === "settings") setView("library");
          setActiveSeries(id);
        }} />
        <StorageStatus />
      </div>
    </div>
    </LocaleContext.Provider>
  );
}
