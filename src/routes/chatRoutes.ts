import { Router } from "express";
import { z } from "zod";
import { getEnv } from "../config/env.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { createNewChatSession } from "../services/confirmationGate.js";
import { getChatHistory, runGenieTurn } from "../services/genieService.js";
import { trackOrder } from "../services/orderService.js";

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  session_id: z.string().trim().optional(),
  confirm_action: z
    .object({
      confirmation_id: z.string().trim().min(1),
      step: z.union([z.literal(1), z.literal(2)]),
    })
    .optional(),
});

export function createChatRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/chat/session", async (req: AuthenticatedRequest, res, next) => {
    try {
      const sessionId =
        typeof req.query.session_id === "string" ? req.query.session_id : undefined;
      const history = await getChatHistory(req.user!, sessionId);
      res.status(200).json(history);
    } catch (err) {
      next(err);
    }
  });

  router.post("/chat/reset", async (req: AuthenticatedRequest, res, next) => {
    try {
      const sessionId = await createNewChatSession(req.user!.id);
      res.status(201).json({ ok: true, session_id: sessionId });
    } catch (err) {
      next(err);
    }
  });

  router.post("/chat", async (req: AuthenticatedRequest, res, next) => {
    let parsed: z.infer<typeof ChatRequestSchema>;
    try {
      parsed = ChatRequestSchema.parse(req.body);
    } catch (err) {
      next(err);
      return;
    }

    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendSse = (event: unknown) => {
      if (!res.writableEnded) {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
      }
    };

    try {
      await runGenieTurn({
        user: req.user!,
        message: parsed.message,
        sessionId: parsed.session_id,
        confirmAction: parsed.confirm_action,
        onEvent: sendSse,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to process chat turn.";
      sendSse({ type: "error", code: "CHAT_ERROR", message });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // G3: Live order tracking pushed into the chat via SSE
  router.get("/orders/:id/stream", async (req: AuthenticatedRequest, res, next) => {
    try {
      // Verify ownership and existence before opening SSE stream
      const initial = await trackOrder(req.user!, { order_id: req.params.id });

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      let closed = false;
      req.on("close", () => {
        closed = true;
      });

      const sendStatus = (payload: Awaited<ReturnType<typeof trackOrder>>) => {
        if (!closed && !res.writableEnded) {
          res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
      };

      sendStatus(initial);
      let lastStatus = initial.order.status;

      if (lastStatus === "DELIVERED" || lastStatus === "CANCELLED") {
        res.end();
        return;
      }

      const scale = getEnv().ORDER_TIME_SCALE;
      const pollMs = Math.max(500, Math.min(3000, Math.round(15000 / Math.max(1, scale))));

      const timer = setInterval(async () => {
        if (closed || res.writableEnded) {
          clearInterval(timer);
          return;
        }
        try {
          const nextState = await trackOrder(req.user!, {
            order_id: req.params.id,
          });
          if (nextState.order.status !== lastStatus) {
            lastStatus = nextState.order.status;
            sendStatus(nextState);
          }
          if (lastStatus === "DELIVERED" || lastStatus === "CANCELLED") {
            clearInterval(timer);
            if (!res.writableEnded) res.end();
          }
        } catch {
          clearInterval(timer);
          if (!res.writableEnded) res.end();
        }
      }, pollMs);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
