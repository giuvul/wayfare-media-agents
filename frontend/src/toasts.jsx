// Notifiche dentro l'interfaccia, al posto di window.alert: non bloccano la pagina, seguono il design system e
// vengono lette dai lettori di schermo (aria-live). Si chiudono da sole dopo qualche secondo o con il pulsante.
import { useCallback, useMemo, useRef, useState } from "react";

import { IconClose } from "./components/Icons.jsx";
import { ToastContext } from "./toast.js";

const DURATION_MS = 6_000;

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const nextId = useRef(0);
  const dismiss = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback((tone, text) => {
    const id = ++nextId.current;
    setToasts((t) => [...t.slice(-2), { id, tone, text }]); // al massimo tre alla volta
    setTimeout(() => dismiss(id), DURATION_MS);
  }, [dismiss]);
  const value = useMemo(() => ({ error: (text) => push("error", text), info: (text) => push("info", text) }), [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.tone}`} role={t.tone === "error" ? "alert" : undefined}>
            <span>{t.text}</span>
            <button type="button" className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Chiudi la notifica">
              <IconClose size={14} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
