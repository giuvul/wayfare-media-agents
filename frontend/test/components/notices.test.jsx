// Notifiche al posto di window.alert, e Impostazioni in caricamento, in errore e nella demo.
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import Settings from "../../src/components/Settings.jsx";
import { useToast } from "../../src/toast.js";
import { mockFetch, renderApp } from "./render.jsx";

function Fails() {
  const toast = useToast();
  return <button type="button" onClick={() => toast.error("Conversazione con una risposta in corso.")}>Elimina</button>;
}

describe("notifiche", () => {
  it("un errore compare nell'interfaccia, senza window.alert, e si chiude", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    renderApp(<Fails />);
    await userEvent.click(screen.getByRole("button", { name: "Elimina" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Conversazione con una risposta in corso.");
    expect(alert).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Chiudi la notifica" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("Impostazioni", () => {
  it("caricamento, poi l'errore del server", async () => {
    let fail;
    mockFetch({ "/api/settings": () => new Promise((resolve) => { fail = () => resolve(new Response(JSON.stringify({ error: "Impostazioni non leggibili." }), { status: 500 })); }) });
    renderApp(<Settings onChanged={() => {}} />);
    expect(screen.getByText("Caricamento…")).toBeInTheDocument();
    fail();
    expect(await screen.findByText("Impostazioni non leggibili.")).toHaveClass("notice-error");
  });

  it("demo pubblica: sola lettura, senza la scheda della chiave API", async () => {
    mockFetch({
      "/api/settings": { model: { id: "nvidia/nemotron", source: "env", default: "nvidia/nemotron" }, fallbackModels: [], apiKey: { source: "env", masked: "sk-…", valid: true, info: null } },
      "/api/embeddings": { current: { provider: "openrouter", model: "nvidia/embed", key: "nvidia/embed", name: "nvidia/embed", minSimilarity: 0.2, thresholdSource: "env", source: "env" }, default: { provider: "openrouter", model: "nvidia/embed", key: "nvidia/embed", name: "nvidia/embed", minSimilarity: 0.2, thresholdSource: "env", source: "env" }, job: { status: "idle" } },
      "/api/models": { models: [] },
      "/api/embeddings/remote": { models: [] },
      "/api/embeddings/local": { models: [] },
    });
    renderApp(<Settings onChanged={() => {}} />, { demo: { enabled: true } });
    expect(screen.getByText(/Nella demo pubblica le impostazioni sono in sola lettura/)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Modello" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Chiave API/ })).not.toBeInTheDocument();
  });
});
