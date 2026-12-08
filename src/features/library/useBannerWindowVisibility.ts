import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";

export function useBannerWindowVisibility(enabled: boolean) {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    const mainWindow = getCurrentWindow();
    let active = true;
    let revision = 0;

    function refresh() {
      const request = ++revision;
      void Promise.all([mainWindow.isVisible(), mainWindow.isMinimized()]).then(([shown, minimized]) => {
        if (active && request === revision) setVisible(shown && !minimized);
      }).catch(() => {});
    }

    // WebView2 can report a visible document while its native parent is minimized.
    const listeners = Promise.allSettled([mainWindow.onResized(refresh), mainWindow.onFocusChanged(refresh)]);
    void listeners.then(() => { if (active) refresh(); });
    return () => {
      active = false;
      void listeners.then((results) => {
        for (const result of results) {
          if (result.status === "fulfilled") result.value();
        }
      });
    };
  }, [enabled]);

  return visible;
}
