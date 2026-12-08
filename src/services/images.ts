import { convertFileSrc, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useSyncExternalStore } from "react";

export type ImageVariant = "thumbnail" | "detail" | "panorama" | "home";
type ImageReady = { key: string; variant: ImageVariant };
type Subscription = { ready: boolean; listeners: Set<() => void> };
const subscriptions = new Map<string, Subscription>();

if (isTauri()) {
  void listen<ImageReady>("image-variant-ready", ({ payload: { key, variant } }) => {
    const subscription = subscriptions.get(key + ":" + variant);
    if (!subscription) return;
    subscription.ready = true;
    for (const notify of subscription.listeners) notify();
  }).catch(() => undefined);
}

export function useImageSource(key: string | null | undefined, variant: ImageVariant) {
  const id = key && key + ":" + variant;
  const ready = useSyncExternalStore(
    useCallback((notify: () => void) => {
      if (!id) return () => {};
      const subscription = subscriptions.get(id) ?? { ready: false, listeners: new Set<() => void>() };
      subscription.listeners.add(notify);
      subscriptions.set(id, subscription);
      return () => {
        subscription.listeners.delete(notify);
        if (!subscription.listeners.size) subscriptions.delete(id);
      };
    }, [id]),
    () => Boolean(id && subscriptions.get(id)?.ready),
  );
  if (!key) return undefined;
  const source = convertFileSrc(key, "mylist-cover");
  if (variant === "thumbnail" && !ready) return source;
  return source + "?variant=" + variant + (ready ? "&ready=1" : "");
}
