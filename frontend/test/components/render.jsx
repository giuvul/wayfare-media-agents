// Render con i provider dell'app (dati dal server, notifiche, demo, store della chat), configurabili per test.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";

import { ChatStoreContext } from "../../src/chat/useChat.js";
import { DemoContext } from "../../src/demo.js";
import { ToastProvider } from "../../src/toasts.jsx";

export function renderApp(ui, { demo = { enabled: false, turnstileSiteKey: null }, store = null } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }) => (
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ChatStoreContext.Provider value={store}>
          <DemoContext.Provider value={demo}>{children}</DemoContext.Provider>
        </ChatStoreContext.Provider>
      </ToastProvider>
    </QueryClientProvider>
  );
  return { client, ...render(ui, { wrapper }) };
}

/** fetch finto: `routes` associa un percorso ("/api/settings") a un corpo JSON o a una funzione che restituisce una Response. */
export function mockFetch(routes) {
  const fn = async (url) => {
    const path = new URL(url, "http://test").pathname;
    const route = routes[path];
    if (route === undefined) return new Response(JSON.stringify({ error: `non previsto: ${path}` }), { status: 404 });
    if (typeof route === "function") return route(url);
    return new Response(JSON.stringify(route), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  globalThis.fetch = fn;
  return fn;
}
