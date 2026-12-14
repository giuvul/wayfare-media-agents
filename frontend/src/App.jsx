// Composizione delle viste. La logica sta altrove: la chat nello store (chat/store.js), i dati dal server nelle
// query (queries.js), la demo pubblica in demo.js. App non si ridisegna durante lo streaming delle risposte.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { api, streamChat } from "./api.js";
import { createChatStore } from "./chat/store.js";
import { ChatStoreContext } from "./chat/useChat.js";
import ChatScreen from "./components/ChatScreen.jsx";
import DocDrawer from "./components/DocDrawer.jsx";
import { IconMenu } from "./components/Icons.jsx";
import KnowledgeBase from "./components/kb/KnowledgeBase.jsx";
import Settings from "./components/Settings.jsx";
import Sidebar from "./components/Sidebar.jsx";
import { BusyIds } from "./components/BusyIds.jsx";
import { DemoContext, forgetConversation, turnstileToken } from "./demo.js";
import { keys, useDemoInfo, useHealth, useHistory } from "./queries.js";
import { navigate, useRoute } from "./router.js";
import { useToast } from "./toast.js";

const NO_DEMO = { enabled: false, turnstileSiteKey: null };

/** Menu su mobile: Esc lo chiude; il focus entra nel menu all'apertura e torna al pulsante alla chiusura. */
function useMobileMenu() {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    if (open) {
      document.querySelector("#sidebar a, #sidebar button")?.focus();
      const onKey = (e) => e.key === "Escape" && setOpen(false);
      window.addEventListener("keydown", onKey);
      wasOpen.current = true;
      return () => window.removeEventListener("keydown", onKey);
    }
    if (wasOpen.current) button.current?.focus();
    wasOpen.current = false;
    return undefined;
  }, [open]);
  return { open, setOpen, button };
}

/** Pass anti-bot (Turnstile) per la chat della demo: riusato finché è valido, altrimenti nuova verifica. */
function useDemoPass(demo) {
  const pass = useRef(null);
  const latest = useRef(demo);
  useEffect(() => {
    latest.current = demo;
  }, [demo]);
  return useCallback(async (renew = false) => {
    const siteKey = latest.current?.turnstileSiteKey;
    if (!siteKey) return null;
    const p = pass.current;
    if (!renew && p && p.expiresAt - Date.now() > 60_000) return p.pass;
    pass.current = await api.verifyDemo(await turnstileToken(siteKey));
    return pass.current.pass;
  }, []);
}

export default function App() {
  const route = useRoute();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data: demo } = useDemoInfo(); // undefined finché il server non risponde
  const { data: health, refetch: refreshHealth } = useHealth();
  const historyQuery = useHistory(demo);
  const history = historyQuery.isError ? [] : (historyQuery.data ?? null); // null: in caricamento
  const demoPass = useDemoPass(demo);
  const [store] = useState(() => createChatStore({ streamChat, demoPass }));
  const { open: menuOpen, setOpen: setMenuOpen, button: menuButton } = useMobileMenu();
  const [docTarget, setDocTarget] = useState(null); // { source, section } del documento aperto nel pannello

  const currentId = route.view === "chat" ? route.id : null;

  const remove = useCallback(async (id) => {
    try {
      await api.deleteConversation(id);
    } catch (err) {
      toast.error(err.message);
      return;
    }
    forgetConversation(id);
    store.drop(id);
    queryClient.removeQueries({ queryKey: keys.conversation(id) });
    if (currentId === id) navigate("/");
    queryClient.invalidateQueries({ queryKey: keys.history, exact: true });
  }, [currentId, store, queryClient, toast]);

  // il pannello del documento appartiene alla pagina da cui è stato aperto: cambiando pagina non si vede più
  const routeKey = `${route.view}/${route.id ?? route.tab ?? ""}`;
  const openDoc = useCallback((source, section) => setDocTarget({ source, section, routeKey }), [routeKey]);
  const drawer = docTarget?.routeKey === routeKey ? docTarget : null;
  const title = currentId ? history?.find((c) => c.id === currentId)?.title : null;
  const demoValue = useMemo(() => demo ?? NO_DEMO, [demo]);

  return (
    <ChatStoreContext.Provider value={store}>
    <DemoContext.Provider value={demoValue}>
    <div className="app" inert={drawer ? true : undefined}>
      <BusyIds>
        {(busy) => (
          <Sidebar route={route} history={history} busy={busy} health={health} onDelete={remove}
            open={menuOpen} onClose={() => setMenuOpen(false)} />
        )}
      </BusyIds>
      <div className="main">
        <button type="button" className="icon-btn menu-btn" onClick={() => setMenuOpen(true)} aria-label="Apri il menu"
          aria-expanded={menuOpen} aria-controls="sidebar" ref={menuButton}>
          <IconMenu />
        </button>
        {route.view === "chat" && (
          <ChatScreen id={currentId} title={title} demoEnabled={Boolean(demo?.enabled)} onOpenDoc={openDoc} />
        )}
        {route.view === "kb" && <KnowledgeBase route={route} onChanged={refreshHealth} />}
        {route.view === "settings" && <Settings onChanged={refreshHealth} />}
      </div>
    </div>
    {drawer && <DocDrawer target={drawer} onClose={() => setDocTarget(null)} />}
    {/* widget di Cloudflare Turnstile: visibile solo se la verifica chiede un'interazione */}
    <div id="turnstile" className="turnstile-host" />
    </DemoContext.Provider>
    </ChatStoreContext.Provider>
  );
}
