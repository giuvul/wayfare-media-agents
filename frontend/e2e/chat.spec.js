// Il percorso principale nel browser: domanda → ragionamento con la ricerca → risposta con citazione → pannello
// del documento sulla sezione citata. Il back end è quello vero con il modello finto (e2e/server.mjs).
import { expect, test } from "@playwright/test";

const QUESTION = "Che penale paga un cliente che cancella 10 giorni prima?";

test("domanda, ragionamento, citazione e documento citato", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Servizi operativi")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Come posso aiutarti?" })).toBeVisible();

  await page.getByRole("textbox", { name: "Messaggio" }).fill(QUESTION);
  await page.getByRole("button", { name: "Invia" }).click();

  // la conversazione ha un indirizzo e compare nella cronologia
  await expect(page).toHaveURL(/#\/c\/[0-9a-f-]{36}$/);
  await expect(page.locator(".msg-user")).toHaveText(QUESTION);
  await expect(page.locator(".history-item").filter({ hasText: "Che penale paga" })).toBeVisible();

  // risposta completa: ragionamento richiuso con un passaggio, testo con la citazione
  const answer = page.locator(".msg-assistant");
  await expect(answer.getByText("penale è del 50%")).toBeVisible();
  const reasoning = answer.getByRole("button", { name: /Ragionamento · 1 passaggio/ });
  await expect(reasoning).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Invia" })).toBeVisible(); // non più "Interrompi"

  // il ragionamento si riapre e mostra la ricerca con la fonte trovata
  await reasoning.click();
  await expect(answer.getByText("Ricerca: “penali di cancellazione”")).toBeVisible();
  await expect(answer.locator(".reasoning-body .chip", { hasText: "§4.3" })).toBeVisible();

  // la citazione apre il pannello del documento sulla sezione citata
  await answer.locator(".answer").getByRole("button", { name: /§4\.3/ }).click();
  const drawer = page.getByRole("dialog", { name: "Documento citato" });
  await expect(drawer).toBeVisible();
  await expect(drawer.locator(".drawer-kicker")).toContainText("§4.3");
  await expect(drawer.locator(".drawer-title strong")).not.toHaveText("Caricamento…");

  // Esc lo chiude; dopo un ricaricamento la conversazione arriva dal server, uguale
  await page.keyboard.press("Escape");
  await expect(drawer).toBeHidden();
  await page.reload();
  await expect(page.locator(".msg-assistant").getByText("penale è del 50%")).toBeVisible();
  await expect(page.getByText("Modello: modello-finto (Test)")).toBeVisible();
});
