import appIcon from "../../src-tauri/icons/64x64.png?no-inline";
import { useLocale } from "../locales/locale";
import { InterfaceIcon } from "./InterfaceIcon";

export type View = "library" | "favorites" | "continueWatching" | "links" | "statistics" | "settings";

const sections: View[] = ["library", "favorites", "continueWatching", "links", "statistics", "settings"];

export function Sidebar({ view, compact, onToggle, onNavigate }: {
  view: View;
  compact: boolean;
  onToggle: () => void;
  onNavigate: (view: View) => void;
}) {
  const { t } = useLocale();
  const { navigation } = t;
  const toggle = compact ? navigation.expand : navigation.collapse;
  return (
    <aside className="sidebar" onKeyDown={(event) => {
      if (event.key === "Escape" && !compact) {
        event.currentTarget.querySelector<HTMLButtonElement>(".sidebar__toggle")?.focus();
        onToggle();
      }
    }}>
      <div className="brand">
        <img className="brand__mark" src={appIcon} alt="" />
        <span className="brand__name">{t.appName}</span>
      </div>
      <button className="sidebar__toggle" type="button" aria-controls="primary-navigation" aria-expanded={!compact}
        aria-label={toggle} title={toggle} onClick={onToggle}>
        <InterfaceIcon name="panel" />
      </button>
      <nav id="primary-navigation" aria-label={navigation.label}>
        <ul className="sidebar__list">
          {sections.map((item) => (
            <li className="sidebar__link" key={item}>
              <button type="button" aria-current={item === view ? "page" : undefined}
                aria-label={navigation[item]}
                onClick={() => onNavigate(item)}>
                <InterfaceIcon name={item} />
                <span className="sidebar__label">{navigation[item]}</span>
                {compact && <span className="sidebar__tooltip" aria-hidden="true">{navigation[item]}</span>}
              </button>
            </li>
          ))}
        </ul>
      </nav>
    </aside>
  );
}
