import express from "express";
import { getPool } from "./db/pool.js";
import { getEnv } from "./config/env.js";

export function createApp() {
  const app = express();
  app.use(express.json());

  app.get("/api/health", async (_req, res) => {
    try {
      await getPool().query("SELECT 1");
      res.status(200).json({ ok: true, db: "connected" });
    } catch {
      res.status(503).json({ ok: false, db: "disconnected" });
    }
  });

  return app;
}

const env = getEnv();
const app = createApp();

app.listen(env.PORT, () => {
  console.log(`Twiggy Genie server listening on port ${env.PORT}`);
});
