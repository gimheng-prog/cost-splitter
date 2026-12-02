import { useCallback, useEffect, useState } from 'react';
import { api } from './api';

export interface ApiState<T> {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
}

/**
 * Loads `url` with GET. It refetches when `url` changes, when any value in `deps` changes
 * (for example a parent's refresh counter), or when `reload()` is called. Pass `null` to skip the request.
 *
 * - Each request clears the previous error when it starts.
 * - A response from a superseded request is ignored, so an older response cannot overwrite a newer one.
 * - Keep the number of `deps` the same on every render of a given call site.
 */
export function useApi<T>(url: string | null, deps: unknown[] = []): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const reload = useCallback(() => setReloadCount((n) => n + 1), []);

  useEffect(() => {
    if (url === null) {
      setData(null);
      setError('');
      setLoading(false);
      return;
    }
    let stale = false;
    setError('');
    setLoading(true);
    api
      .get<T>(url)
      .then((res) => {
        if (!stale) setData(res);
      })
      .catch((err: unknown) => {
        if (!stale) setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
    // The caller controls `deps`, so they are spread into the dependency list on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, reloadCount, ...deps]);

  return { data, error, loading, reload };
}
