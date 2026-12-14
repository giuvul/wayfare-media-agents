import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import "@fontsource-variable/figtree"; // titoli (grottesco, come il logotipo)
import "@fontsource-variable/inter"; // interfaccia e testi
import { QueryClientProvider } from "@tanstack/react-query";

import App from "./App.jsx";
import { createQueryClient } from "./queries.js";
import { ToastProvider } from "./toasts.jsx";
import "./styles.css";

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <QueryClientProvider client={createQueryClient()}>
      <ToastProvider>
        <App />
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
