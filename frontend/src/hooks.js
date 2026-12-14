// Hook condivisi: ricerche con debounce (il polling dei job sul server è in queries.js, con TanStack Query).
import { useEffect, useState } from "react";

/** Il valore si aggiorna solo dopo `ms` senza modifiche (ricerche mentre si scrive). */
export function useDebouncedValue(value, ms = 250) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/**
 * Ricerca in un catalogo remoto mentre si scrive: debounce, la richiesta precedente viene annullata e un
 * errore sparisce alla prima ricerca riuscita. `search(q, signal)` deve essere stabile (es. un metodo di `api`).
 */
export function useCatalogSearch(search, query, ms = 250) {
  const q = useDebouncedValue(query.trim(), ms);
  const [state, setState] = useState({ result: null, error: null });
  useEffect(() => {
    const ctrl = new AbortController();
    search(q, ctrl.signal).then(
      (result) => setState({ result, error: null }),
      (err) => err.name !== "AbortError" && setState((s) => ({ ...s, error: err.message })),
    );
    return () => ctrl.abort();
  }, [search, q]);
  return state;
}
