import { useCallback, useEffect, useRef } from 'react';

/**
 * Returns a getter for an AbortSignal that aborts when the component unmounts. Async flows take the
 * signal when they start and stop once it aborts, so results from a previous session are never shown.
 */
export function useUnmountSignal(): () => AbortSignal {
  const controller = useRef<AbortController>(new AbortController());
  useEffect(() => {
    const c = new AbortController();
    controller.current = c;
    return () => c.abort();
  }, []);
  return useCallback(() => controller.current.signal, []);
}
