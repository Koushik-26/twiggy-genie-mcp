import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Request, type Response, type NextFunction } from "express";
import { ZodError } from "zod";
import { getPool } from "./db/pool.js";
import { createAuthRouter } from "./routes/authRoutes.js";
import { createCommerceRouter } from "./routes/commerceRoutes.js";
import { createChatRouter } from "./routes/chatRoutes.js";
import { createMcpRouter } from "./mcp/mcpRouter.js";
import { AppError } from "./services/errors.js";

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

  app.use("/api", createAuthRouter());
  app.use("/api", createCommerceRouter());
  app.use("/api", createChatRouter());
  app.use(createMcpRouter());

  const clientDirectory = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../dist/client"
  );
  if (existsSync(clientDirectory)) {
    app.use(express.static(clientDirectory, { index: false }));
    app.get("*", (req, res, next) => {
      if (
        req.path === "/api" ||
        req.path.startsWith("/api/") ||
        req.path === "/mcp" ||
        req.path.startsWith("/mcp/")
      ) {
        next();
        return;
      }
      res.sendFile(path.join(clientDirectory, "index.html"), (err) => {
        if (err) next(err);
      });
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json(err.toPayload());
      return;
    }
    if (err instanceof ZodError) {
      res.status(400).json({
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: err.issues
            .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
            .join("; "),
        },
      });
      return;
    }
    if (
      typeof err === "object" &&
      err !== null &&
      "type" in err &&
      (err as { type?: string }).type === "entity.parse.failed"
    ) {
      res.status(400).json({
        ok: false,
        error: { code: "VALIDATION_ERROR", message: "Malformed JSON request body." },
      });
      return;
    }
    console.error("Unhandled server error:", err instanceof Error ? err.message : err);
    res.status(500).json({
      ok: false,
      error: { code: "INTERNAL_ERROR", message: "Internal server error." },
    });
  });

  return app;
}
