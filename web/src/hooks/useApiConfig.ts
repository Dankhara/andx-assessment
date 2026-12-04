import { useEffect, useState } from 'react';
import { ApiError, type Api, type ApiConfig } from '../services/api';

export function useApiConfig(api: Api): { config: ApiConfig | null; error: string | null } {
  const [config, setConfig] = useState<ApiConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    api.config().then(
      (c) => active && setConfig(c),
      (e) => active && setError(e instanceof ApiError ? e.code : 'API unreachable'),
    );
    return () => {
      active = false;
    };
  }, [api]);
  return { config, error };
}
