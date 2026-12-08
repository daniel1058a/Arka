/* global window, IntersectionObserver */
import { useEffect, useRef, useState } from "react";

const observers = new Map();

function preloader(margin) {
  if (!observers.has(margin)) {
    const pending = new Map();
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        pending.get(target)?.();
        observer.unobserve(target);
        pending.delete(target);
      }
    }, { rootMargin: margin + "px 0px" });
    observers.set(margin, {
      observe(image, activate) {
        pending.set(image, activate);
        observer.observe(image);
        return () => {
          pending.delete(image);
          observer.unobserve(image);
        };
      },
    });
  }
  return observers.get(margin);
}

export function useTrialImage(src, eager) {
  const mode = window.myListPerformanceMode;
  const margin = !eager && mode?.startsWith("io") ? Number(mode.slice(2)) : 0;
  const ref = useRef(null);
  const [activated, setActivated] = useState(false);
  useEffect(() => {
    if (margin && !activated && src && ref.current) {
      return preloader(margin).observe(ref.current, () => setActivated(true));
    }
  }, [activated, margin, src]);

  return {
    ref,
    src: margin && !activated ? undefined : src,
    loading: !eager && mode === "native" ? "lazy" : "eager",
  };
}
