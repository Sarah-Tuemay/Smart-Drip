import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

/** Loads `path` and reloads it every `everyMs` (0 = load once). */
export function usePoll<T>(path: string | null, everyMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api.get<T>(path));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [path]);

  useEffect(() => {
    reload();
    if (!everyMs) return;
    const id = setInterval(reload, everyMs);
    return () => clearInterval(id);
  }, [reload, everyMs]);

  return { data, error, reload };
}
