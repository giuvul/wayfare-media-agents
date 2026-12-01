// Demo pubblica: stato per il frontend e verifica anti-bot (Cloudflare Turnstile) che rilascia il pass per la chat.
import express from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";

const Verify = z.object({ token: z.string().min(1).max(2048) }).strict();

export function demoRouter({ demo }) {
  const router = express.Router();

  router.get("/demo", (req, res) => res.json(demo.info(req.ip)));

  router.post(
    "/demo/verify",
    rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false }),
    express.json({ limit: "4kb" }),
    async (req, res) => {
      if (!demo.turnstile) return res.status(404).json({ error: "Verifica anti-bot non attiva." });
      const parsed = Verify.safeParse(req.body);
      if (!parsed.success) return res.status(400).json({ error: "Richiesta non valida." });
      const pass = await demo.verify(parsed.data.token, req.ip);
      if (!pass) return res.status(403).json({ error: "Verifica anti-bot non superata: ricarica la pagina e riprova.", code: "verifica" });
      res.json(pass);
    },
  );

  return router;
}
