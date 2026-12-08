import { useEffect, useState } from "react";
import { catalogError, type CatalogError } from "../../services/catalog";

export function useInsights<T>(read: (() => Promise<T>) | null, revision: object | null, reconcile?: (previous: T, next: T) => T) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ data: T; revision: object | null } | null>(null);
  const [error, setError] = useState<CatalogError | null>(null);
  useEffect(() => {
    if (!read) return;
    let active = true;
    void read().then((data) => {
      if (active) {
        setResult((previous) => ({ data: previous && reconcile ? reconcile(previous.data, data) : data, revision }));
        setError(null);
      }
    }).catch((reason: unknown) => {
      if (active) setError(catalogError(reason));
    });
    return () => { active = false; };
  }, [read, revision, attempt, reconcile]);
  return { data: result?.data, ready: !!result && result.revision === revision, error, retry: () => {
    setError(null);
    setAttempt((previous) => previous + 1);
  } };
}
