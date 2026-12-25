import { Router } from "express";
import { requireAuth, type AuthenticatedRequest } from "../middleware/auth.js";
import { getMenu, searchRestaurants } from "../services/catalogService.js";
import { addToCart, viewCart } from "../services/cartService.js";
import {
  cancelOrder,
  listUserOrders,
  placeOrder,
  previewOrder,
  trackOrder,
} from "../services/orderService.js";

function parseOptionalBool(val: unknown): boolean | undefined {
  if (val === undefined) return undefined;
  if (val === "true" || val === true) return true;
  if (val === "false" || val === false) return false;
  return undefined;
}

function parseOptionalNumber(val: unknown): number | undefined {
  if (val === undefined || val === "") return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

export function createCommerceRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.get("/restaurants", async (req: AuthenticatedRequest, res, next) => {
    try {
      const q = req.query;
      const result = await searchRestaurants(req.user!, {
        query: typeof q.query === "string" ? q.query : undefined,
        city: typeof q.city === "string" ? q.city : undefined,
        cuisine: typeof q.cuisine === "string" ? q.cuisine : undefined,
        veg: parseOptionalBool(q.veg),
        max_price: parseOptionalNumber(q.max_price),
        min_rating: parseOptionalNumber(q.min_rating),
        max_eta_minutes: parseOptionalNumber(q.max_eta_minutes),
        min_spice_level: parseOptionalNumber(q.min_spice_level),
        respect_profile: parseOptionalBool(q.respect_profile),
        include_closed: parseOptionalBool(q.include_closed),
        sort_by:
          typeof q.sort_by === "string" ? q.sort_by : undefined,
        limit: parseOptionalNumber(q.limit),
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/restaurants/:id/menu", async (req: AuthenticatedRequest, res, next) => {
    try {
      const q = req.query;
      const result = await getMenu(req.user!, {
        restaurant_id: req.params.id,
        only_safe: parseOptionalBool(q.only_safe),
        veg: parseOptionalBool(q.veg),
        max_price: parseOptionalNumber(q.max_price),
        min_spice_level: parseOptionalNumber(q.min_spice_level),
        query: typeof q.query === "string" ? q.query : undefined,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/cart", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await viewCart(req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/cart/items", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await addToCart(req.user!, req.body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/cart/items/:dishId", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await addToCart(req.user!, {
        dish_id: req.params.dishId,
        quantity: req.body?.quantity,
        mode: "set",
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/cart/items/:dishId", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await addToCart(req.user!, {
        dish_id: req.params.dishId,
        quantity: 0,
        mode: "set",
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders/preview", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await previewOrder(req.user!, req.body ?? {});
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await placeOrder(req.user!, req.body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/orders", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await listUserOrders(req.user!);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/orders/:id", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await trackOrder(req.user!, { order_id: req.params.id });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/orders/:id/cancel", async (req: AuthenticatedRequest, res, next) => {
    try {
      const result = await cancelOrder(req.user!, {
        order_id: req.params.id,
        reason: req.body?.reason,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
