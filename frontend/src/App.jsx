import { useCallback, useEffect, useRef, useState } from "react";

import { api, streamChat } from "./api.js";
import ChatView from "./components/ChatView.jsx";
import DocDrawer from "./components/DocDrawer.jsx";
import { IconMenu } from "./components/Icons.jsx";
import KnowledgeBase from "./components/kb/KnowledgeBase.jsx";
import Settings from "./components/Settings.jsx";
import Sidebar from "./components/Sidebar.jsx";
import { DemoContext, forgetConversation, myConversations, rememberConversation, turnstileToken } from "./demo.js";
import { navigate, useRoute } from "./router.js";

const LOADING_THREAD = { messages: [], loading: true };
const NO_DEMO = { enabled: false, turnstileSiteKey: null };

export default function App() {
  const route = useRoute();
  const [threads, setThreads] = useState({}); // id conversazione -> { messages, loading, error }
  const [busyIds, setBusyIds] = useState(() => new Set());
  const [history, setHistory] = useState(null);
  const [health, setHealth] = useState(null);
  const [demo, setDemo] = useState(null); // demo pubblica: null finché il server non risponde
  const demoPassRef = useRef(null); // { pass, expiresAt } rilasciato dopo la verifica anti-bot
  const [docTarget, setDocTarget] = useState(null); // { source, section } del documento aperto nel pannello
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef(null);
  // menu su mobile: Esc lo chiude; il focus entra nel menu all'apertura e torna al pulsante alla chiusura
  const menuWasOpen = useRef(false);
  useEffect(() => {
    if (menuOpen) {
      document.querySelector("#sidebar a, #sidebar button")?.focus();
      const onKey = (e) => e.key === "Escape" && setMenuOpen(false);
      window.addEventListener("keydown", onKey);
      menuWasOpen.current = true;
      return () => window.removeEventListener("keydown", onKey);
    }
    if (menuWasOpen.current) menuButton.current?.focus();
    menuWasOpen.current = false;
    return undefined;
  }, [menuOpen]);
  const controllers = useRef(new Map());

  const refreshHistory = useCallback(() => {
    if (!demo) return;
    api.conversations(demo.enabled ? myConversations() : undefined).then((r) => setHistory(r.conversations)).catch(() => setHistory([]));
  }, [demo]);
  const refreshHealth = useCallback(() => api.health().then(setHealth), []);
  const refreshDemo = useCallback(() => api.demo().then(setDemo), []);

  useEffect(() => {
    refreshDemo();
    refreshHealth();
    const timer = setInterval(refreshHealth, 30_000);
    return () => clearInterval(timer);
  }, [refreshDemo, refreshHealth]);
  useEffect(() => refreshHistory(), [refreshHistory]);

  /** Pass per la chat se la demo usa Turnstile: riusato finché è valido, altrimenti nuova verifica. */
  const demoPass = useCallback(async (renew = false) => {
    if (!demo?.turnstileSiteKey) return null;
    const p = demoPassRef.current;
    if (!renew && p && p.expiresAt - Date.now() > 60_000) return p.pass;
    demoPassRef.current = await api.verifyDemo(await turnstileToken(demo.turnstileSiteKey));
    return demoPassRef.current.pass;
  }, [demo]);

  // apertura di una conversazione salvata: i messaggi arrivano dal server
  const currentId = route.view === "chat" ? route.id : null;
  useEffect(() => {
    if (!currentId || threads[currentId]) return;
    setThreads((t) => ({ ...t, [currentId]: { messages: [], loading: true } }));
    api
      .conversation(currentId)
      // se nel frattempo la conversazione ha messaggi locali (o è stata eliminata), la risposta è superata
      .then((c) => setThreads((t) => (t[currentId]?.loading ? { ...t, [currentId]: { messages: c.messages } } : t)))
      .catch((err) => setThreads((t) => (t[currentId]?.loading ? { ...t, [currentId]: { messages: [], error: err.message } } : t)));
  }, [currentId, threads]);

  const update = useCallback((id, fn) => {
    setThreads((t) => {
      const msgs = t[id].messages;
      return { ...t, [id]: { ...t[id], messages: [...msgs.slice(0, -1), fn(msgs[msgs.length - 1])] } };
    });
  }, []);

  const send = useCallback(
    async (text) => {
      const message = text.trim();
      let id = currentId;
      if (!message || (id && busyIds.has(id))) return;
      if (!id) {
        id = crypto.randomUUID();
        setThreads((t) => ({ ...t, [id]: { messages: [] } }));
        navigate(`/c/${id}`, { replace: true });
        if (demo?.enabled) rememberConversation(id);
      }
      const controller = new AbortController();
      controllers.current.set(id, controller);
      setBusyIds((s) => new Set(s).add(id));
      setThreads((t) => ({
        ...t,
        [id]: {
          messages: [
            ...(t[id]?.messages ?? []),
            { id: crypto.randomUUID(), role: "user", text: message },
            { id: crypto.randomUUID(), role: "assistant", text: "", steps: [], status: "streaming", startedAt: Date.now() },
          ],
        },
      }));

      const onEvent = (event, data) => {
        if (event === "status") refreshHistory(); // la conversazione esiste: compare subito nella cronologia
        else if (event === "tool_start") update(id, (m) => ({ ...m, text: "", steps: [...m.steps, { ...data, running: true }] }));
        else if (event === "tool_end") update(id, (m) => ({ ...m, steps: m.steps.map((s) => (s.id === data.id ? { ...s, ...data, running: false } : s)) }));
        else if (event === "token") update(id, (m) => ({ ...m, text: m.text + data.text }));
        else if (event === "final") {
          update(id, (m) => ({
            ...m, text: data.answer, steps: data.steps, status: "done", durationMs: Date.now() - m.startedAt,
            generations: data.generations, requestedModel: data.requestedModel,
          }));
        }
        else if (event === "error") update(id, (m) => ({ ...m, status: "error", error: data.message, steps: m.steps.map((s) => ({ ...s, running: false })) }));
      };

      try {
        const chat = async (renew) => streamChat({ message, sessionId: id, signal: controller.signal, onEvent, demoPass: await demoPass(renew) });
        try {
          await chat(false);
        } catch (err) {
          if (err.code !== "verifica") throw err;
          await chat(true); // pass scaduto o server riavviato: una nuova verifica e un solo nuovo tentativo
        }
        update(id, (m) => (m.status === "streaming" ? { ...m, status: "error", error: "La risposta si è interrotta. Riprova." } : m));
      } catch (err) {
        const stopped = controller.signal.aborted;
        update(id, (m) => ({
          ...m,
          status: stopped ? "stopped" : "error",
          steps: m.steps.map((s) => ({ ...s, running: false })),
          error: stopped
            ? "Risposta interrotta."
            : err.name === "TimeoutError"
              ? "Nessuna risposta in tempo utile. Riprova tra poco."
              : err.message || "Impossibile contattare il server.",
        }));
      } finally {
        controllers.current.delete(id);
        setBusyIds((s) => {
          const next = new Set(s);
          next.delete(id);
          return next;
        });
        refreshHistory();
        if (demo?.enabled) refreshDemo(); // domande rimaste
      }
    },
    [currentId, busyIds, update, refreshHistory, demo, demoPass, refreshDemo],
  );

  const remove = useCallback(
    async (id) => {
      try {
        await api.deleteConversation(id);
      } catch (err) {
        window.alert(err.message);
        return;
      }
      forgetConversation(id);
      setThreads(({ [id]: _removed, ...rest }) => rest);
      if (currentId === id) navigate("/");
      refreshHistory();
    },
    [currentId, refreshHistory],
  );

  // il pannello del documento appartiene alla pagina da cui è stato aperto: cambiando pagina non si vede più
  const routeKey = `${route.view}/${route.id ?? route.tab ?? ""}`;
  const openDoc = useCallback((source, section) => setDocTarget({ source, section, routeKey }), [routeKey]);
  const drawer = docTarget?.routeKey === routeKey ? docTarget : null;
  const title = currentId ? history?.find((c) => c.id === currentId)?.title : null;

  return (
    <DemoContext.Provider value={demo ?? NO_DEMO}>
    <div className="app" inert={drawer ? true : undefined}>
      <Sidebar route={route} history={history} busyIds={busyIds} health={health} onDelete={remove}
        open={menuOpen} onClose={() => setMenuOpen(false)} />
      <div className="main">
        <button type="button" className="icon-btn menu-btn" onClick={() => setMenuOpen(true)} aria-label="Apri il menu"
          aria-expanded={menuOpen} aria-controls="sidebar" ref={menuButton}>
          <IconMenu />
        </button>
        {route.view === "chat" && (
          // una conversazione salvata non ancora caricata è già "in caricamento" dal primo render: niente benvenuto
          <ChatView key={currentId ?? "new"} thread={currentId ? (threads[currentId] ?? LOADING_THREAD) : null} title={title}
            busy={currentId ? busyIds.has(currentId) : false} onSend={send}
            onStop={() => controllers.current.get(currentId)?.abort()} onOpenDoc={openDoc} />
        )}
        {route.view === "kb" && <KnowledgeBase route={route} onChanged={refreshHealth} />}
        {route.view === "settings" && <Settings onChanged={refreshHealth} />}
      </div>
    </div>
    {drawer && <DocDrawer target={drawer} onClose={() => setDocTarget(null)} />}
    {/* widget di Cloudflare Turnstile: visibile solo se la verifica chiede un'interazione */}
    <div id="turnstile" className="turnstile-host" />
    </DemoContext.Provider>
  );
}
