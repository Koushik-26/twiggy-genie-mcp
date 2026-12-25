import { Router } from "express";
import {
  createEvalToken,
  getProfile,
  login,
  revokeBearerToken,
  signup,
  updateProfile,
} from "../services/authService.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/auth/signup", async (req, res, next) => {
    try {
      const result = await signup(req.body);
      res.status(201).json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/login", async (req, res, next) => {
    try {
      const result = await login(req.body);
      res.status(200).json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  router.post("/auth/logout", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.bearerToken) {
        await revokeBearerToken(req.bearerToken);
      }
      res.status(200).json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/profile", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = await getProfile(req.user!.id);
      res.status(200).json({ ok: true, user });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/profile", requireAuth, async (req: AuthenticatedRequest, res, next) => {
    try {
      const user = await updateProfile(req.user!.id, req.body);
      res.status(200).json({ ok: true, user });
    } catch (err) {
      next(err);
    }
  });

  // Exact contract required by BRIEF.md: returns {"token": "..."}
  router.post("/eval/token", async (req, res, next) => {
    try {
      const result = await createEvalToken(req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
