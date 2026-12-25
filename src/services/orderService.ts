import crypto from "node:crypto";
import { z } from "zod";
import { getEnv } from "../config/env.js";
import { getPool } from "../db/pool.js";
import type { UserProfile } from "./authService.js";
import { loadCartSnapshot, type CartSnapshot } from "./cartService.js";
import { AppError } from "./errors.js";
import {
  buildOrderWarnings,
  computeOrderStatus,
  type OrderStatus,
  type RestaurantRow,
} from "./guardrails.js";

export const PreviewOrderInputSchema = z.object({
  max_total: z.number().int().positive().optional(),
});

export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().trim().min(1),
  confirm_over_budget: z.boolean().optional(),
  confirm_high_value: z.boolean().optional(),
});

export const TrackOrderInputSchema = z.object({
  order_id: z.string().trim().min(1),
});

export const CancelOrderInputSchema = z.object({
  order_id: z.string().trim().min(1),
  reason: z.string().trim().max(200).optional(),
});

interface ConfirmationRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  cart_version: number;
  cart_hash: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  requires_budget_confirmation: boolean;
  requires_second_confirmation: boolean;
  chat_session_id: string | null;
  preview_turn_index: number | null;
  first_confirm_turn_index: number | null;
  second_confirm_turn_index: number | null;
  expires_at: Date;
  consumed_at: Date | null;
}

interface OrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  confirmation_id: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  prep_minutes: number;
  travel_minutes: number;
  eta_minutes: number;
  delivery_address: string;
  delivery_lat: number;
  delivery_lng: number;
  placed_at: Date;
  estimated_delivered_at: Date;
  cancelled_at: Date | null;
  cancel_reason: string | null;
}

interface OrderItemRow {
  order_id: string;
  dish_id: string;
  dish_name_snapshot: string;
  unit_price: number;
  quantity: number;
}

export function computeCartHash(user: UserProfile, cart: CartSnapshot): string {
  const canonical = {
    user_id: user.id,
    restaurant_id: cart.restaurant?.id ?? null,
    delivery_address: user.address,
    delivery_lat: user.lat,
    delivery_lng: user.lng,
    items: [...cart.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => ({
        dish_id: i.dish_id,
        quantity: i.quantity,
        unit_price: i.unit_price,
      })),
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    total: cart.total,
  };
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

function assertCartOrderable(cart: CartSnapshot): void {
  if (cart.items.length === 0 || !cart.restaurant) {
    throw new AppError(400, "EMPTY_CART", "Your cart is empty. Add at least one dish first.");
  }
  const closed = cart.guardrail_issues.find((g) => g.code === "RESTAURANT_CLOSED");
  if (closed) {
    throw new AppError(400, "RESTAURANT_CLOSED", closed.message, {
      details: { restaurant_id: cart.restaurant.id },
    });
  }
  const allergen = cart.guardrail_issues.find((g) => g.code === "ALLERGEN_VIOLATION");
  if (allergen) {
    throw new AppError(400, "ALLERGEN_VIOLATION", allergen.message, {
      details: { dish_id: allergen.dish_id },
    });
  }
  const diet = cart.guardrail_issues.find((g) => g.code === "DIET_VIOLATION");
  if (diet) {
    throw new AppError(400, "DIET_VIOLATION", diet.message, {
      details: { dish_id: diet.dish_id },
    });
  }
}

export async function previewOrder(
  user: UserProfile,
  rawInput?: unknown,
  chatContext?: { sessionId: string; turnIndex: number }
) {
  const input = PreviewOrderInputSchema.parse(rawInput ?? {});
  const env = getEnv();
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");

    const cart = await loadCartSnapshot(client, user);
    assertCartOrderable(cart);

    const { requiresBudgetConfirmation, requiresSecondConfirmation, warnings } =
      buildOrderWarnings(cart.total, user.budget, input.max_total ?? null);

    const cartHash = computeCartHash(user, cart);
    const prepMinutes = cart.prep_minutes ?? 0;
    const travelMinutes = cart.travel_minutes ?? 0;
    const etaMinutes = cart.eta_minutes ?? prepMinutes + travelMinutes;

    // Idempotent reuse: if an unexpired, unconsumed confirmation already exists
    // for unchanged cart, address, prices, and requirements, return it intact!
    const existingRes = await client.query<ConfirmationRow>(
      `SELECT *
       FROM order_confirmations
       WHERE user_id = $1
         AND consumed_at IS NULL
         AND expires_at > NOW()
         AND cart_version = $2
         AND cart_hash = $3
         AND requires_budget_confirmation = $4
         AND requires_second_confirmation = $5
         AND ($6::text IS NULL OR chat_session_id = $6)
       ORDER BY created_at DESC
       LIMIT 1`,
      [
        user.id,
        cart.version,
        cartHash,
        requiresBudgetConfirmation,
        requiresSecondConfirmation,
        chatContext?.sessionId ?? null,
      ]
    );

    let conf: ConfirmationRow;
    if (existingRes.rows.length > 0) {
      conf = existingRes.rows[0];
    } else {
      const confirmationId = `cfm_${crypto.randomBytes(24).toString("base64url")}`;
      const expiresAt = new Date(Date.now() + env.CONFIRMATION_TTL_SECONDS * 1000);
      const insertRes = await client.query<ConfirmationRow>(
        `INSERT INTO order_confirmations (
           id, user_id, restaurant_id, cart_version, cart_hash,
           subtotal, delivery_fee, total, prep_minutes, travel_minutes, eta_minutes,
           delivery_address, delivery_lat, delivery_lng,
           requires_budget_confirmation, requires_second_confirmation,
           chat_session_id, preview_turn_index, expires_at
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14,
           $15, $16,
           $17, $18, $19
         )
         RETURNING *`,
        [
          confirmationId,
          user.id,
          cart.restaurant!.id,
          cart.version,
          cartHash,
          cart.subtotal,
          cart.delivery_fee,
          cart.total,
          prepMinutes,
          travelMinutes,
          etaMinutes,
          user.address,
          user.lat,
          user.lng,
          requiresBudgetConfirmation,
          requiresSecondConfirmation,
          chatContext?.sessionId ?? null,
          chatContext?.turnIndex ?? null,
          expiresAt,
        ]
      );
      conf = insertRes.rows[0];
    }

    await client.query("COMMIT");

    let nextStep = "Confirm this order to place it.";
    if (requiresSecondConfirmation && requiresBudgetConfirmation) {
      nextStep =
        "Order exceeds your budget and is above ₹2,000. Confirm first, then confirm a second time to place.";
    } else if (requiresSecondConfirmation) {
      nextStep =
        "Order is above ₹2,000. Confirm once, then confirm a second time to place.";
    } else if (requiresBudgetConfirmation) {
      nextStep =
        "Order exceeds your budget. Explicitly confirm over-budget to place it.";
    }

    const etaRes = await client.query<{ lat: number; lng: number }>(
      "SELECT lat, lng FROM restaurants WHERE id = $1",
      [cart.restaurant!.id]
    );
    const rCoords = etaRes.rows[0];
    const distKm =
      Math.round(
        Math.hypot(rCoords.lat - user.lat, rCoords.lng - user.lng) * 111 * 1.3 * 10
      ) / 10;

    return {
      ok: true as const,
      confirmation_id: conf.id,
      expires_at: new Date(conf.expires_at).toISOString(),
      cart_version: conf.cart_version,
      restaurant: {
        id: cart.restaurant!.id,
        name: cart.restaurant!.name,
        city: cart.restaurant!.city,
      },
      items: cart.items.map((i) => ({
        dish_id: i.dish_id,
        name: i.name,
        unit_price: i.unit_price,
        quantity: i.quantity,
        line_total: i.line_total,
      })),
      pricing: {
        subtotal: conf.subtotal,
        delivery_fee: conf.delivery_fee,
        total: conf.total,
        currency: "INR" as const,
        user_budget: user.budget,
      },
      eta: {
        prep_minutes: conf.prep_minutes,
        travel_minutes: conf.travel_minutes,
        total_minutes: conf.eta_minutes,
        distance_km: Number.isFinite(distKm) ? distKm : 0,
      },
      delivery_address: conf.delivery_address,
      requires_budget_confirmation: conf.requires_budget_confirmation,
      requires_second_confirmation: conf.requires_second_confirmation,
      warnings,
      next_step: nextStep,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function placeOrder(user: UserProfile, rawInput: unknown) {
  const parsed = PlaceOrderInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;
  const env = getEnv();
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");

    // Lock confirmation row first so concurrent calls serialize cleanly
    const confRes = await client.query<ConfirmationRow>(
      "SELECT * FROM order_confirmations WHERE id = $1 FOR UPDATE",
      [input.confirmation_id]
    );
    if (confRes.rows.length === 0) {
      throw new AppError(
        404,
        "CONFIRMATION_INVALID",
        "Confirmation ID not found. Please run preview_order first."
      );
    }
    const conf = confRes.rows[0];

    if (conf.user_id !== user.id) {
      throw new AppError(
        403,
        "FORBIDDEN",
        "This confirmation ID belongs to another user."
      );
    }
    if (conf.consumed_at !== null) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID has already been used."
      );
    }
    if (new Date(conf.expires_at).getTime() <= Date.now()) {
      throw new AppError(
        400,
        "CONFIRMATION_EXPIRED",
        "This confirmation ID has expired. Please run preview_order again."
      );
    }

    // Re-load live cart & verify unchanged hash + version + guardrails
    const cart = await loadCartSnapshot(client, user);
    if (cart.items.length === 0 || !cart.restaurant) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Cart is empty or modified since preview. Please run preview_order again."
      );
    }
    const currentHash = computeCartHash(user, cart);
    if (conf.cart_version !== cart.version || conf.cart_hash !== currentHash) {
      throw new AppError(
        409,
        "CONFIRMATION_STALE",
        "Cart, delivery address, or prices changed since preview. Please run preview_order again."
      );
    }

    assertCartOrderable(cart);

    // Re-check over-budget and high-value explicit confirmations
    const { requiresBudgetConfirmation, requiresSecondConfirmation } =
      buildOrderWarnings(cart.total, user.budget);

    if (
      (conf.requires_budget_confirmation || requiresBudgetConfirmation) &&
      input.confirm_over_budget !== true
    ) {
      throw new AppError(
        400,
        "OVER_BUDGET_CONFIRM_REQUIRED",
        `Order total ₹${cart.total} exceeds your budget of ₹${user.budget}. Explicit confirmation (confirm_over_budget=true) is required.`,
        { details: { total: cart.total, budget: user.budget } }
      );
    }

    if (
      (conf.requires_second_confirmation || requiresSecondConfirmation) &&
      input.confirm_high_value !== true
    ) {
      throw new AppError(
        400,
        "HIGH_VALUE_RECONFIRM_REQUIRED",
        `Order total ₹${cart.total} is above ₹2,000 and requires a second explicit confirmation (confirm_high_value=true).`,
        { details: { total: cart.total, threshold: 2000 } }
      );
    }

    // Atomically mark confirmation consumed
    const consumeRes = await client.query<{ id: string }>(
      `UPDATE order_confirmations
          SET consumed_at = NOW()
        WHERE id = $1
          AND user_id = $2
          AND consumed_at IS NULL
          AND expires_at > NOW()
          AND cart_hash = $3
          AND cart_version = $4
        RETURNING id`,
      [conf.id, user.id, currentHash, cart.version]
    );
    if (consumeRes.rows.length === 0) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "Confirmation could not be consumed atomically."
      );
    }

    const orderId = `ord_${crypto.randomUUID()}`;
    const placedAt = new Date();
    const scale = env.ORDER_TIME_SCALE > 0 ? env.ORDER_TIME_SCALE : 1;
    const estimatedDeliveredAt = new Date(
      placedAt.getTime() + (conf.eta_minutes / scale) * 60000
    );

    await client.query(
      `INSERT INTO orders (
         id, user_id, restaurant_id, confirmation_id,
         subtotal, delivery_fee, total, prep_minutes, travel_minutes, eta_minutes,
         delivery_address, delivery_lat, delivery_lng, placed_at, estimated_delivered_at
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8, $9, $10,
         $11, $12, $13, $14, $15
       )`,
      [
        orderId,
        user.id,
        conf.restaurant_id,
        conf.id,
        conf.subtotal,
        conf.delivery_fee,
        conf.total,
        conf.prep_minutes,
        conf.travel_minutes,
        conf.eta_minutes,
        conf.delivery_address,
        conf.delivery_lat,
        conf.delivery_lng,
        placedAt,
        estimatedDeliveredAt,
      ]
    );

    for (const item of cart.items) {
      await client.query(
        `INSERT INTO order_items (order_id, dish_id, dish_name_snapshot, unit_price, quantity)
         VALUES ($1, $2, $3, $4, $5)`,
        [orderId, item.dish_id, item.name, item.unit_price, item.quantity]
      );
    }

    // Clear active cart
    await client.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    await client.query(
      "UPDATE carts SET restaurant_id = NULL, version = version + 1, updated_at = NOW() WHERE user_id = $1",
      [user.id]
    );

    await client.query("COMMIT");

    return {
      ok: true as const,
      order: {
        id: orderId,
        status: "PLACED" as const,
        restaurant: {
          id: cart.restaurant.id,
          name: cart.restaurant.name,
          city: cart.restaurant.city,
        },
        items: cart.items.map((i) => ({
          dish_id: i.dish_id,
          name: i.name,
          unit_price: i.unit_price,
          quantity: i.quantity,
          line_total: i.line_total,
        })),
        pricing: {
          subtotal: conf.subtotal,
          delivery_fee: conf.delivery_fee,
          total: conf.total,
          currency: "INR" as const,
        },
        eta: {
          prep_minutes: conf.prep_minutes,
          travel_minutes: conf.travel_minutes,
          total_minutes: conf.eta_minutes,
        },
        delivery_address: conf.delivery_address,
        placed_at: placedAt.toISOString(),
        estimated_delivered_at: estimatedDeliveredAt.toISOString(),
      },
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function trackOrder(user: UserProfile, rawInput: unknown) {
  const input = TrackOrderInputSchema.parse(rawInput);
  const env = getEnv();
  const pool = getPool();

  const orderRes = await pool.query<OrderRow>(
    "SELECT * FROM orders WHERE id = $1",
    [input.order_id]
  );
  if (orderRes.rows.length === 0) {
    throw new AppError(404, "NOT_FOUND", `Order '${input.order_id}' not found.`);
  }
  const order = orderRes.rows[0];
  if (order.user_id !== user.id) {
    throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
  }

  const restRes = await pool.query<RestaurantRow>(
    "SELECT id, name, city FROM restaurants WHERE id = $1",
    [order.restaurant_id]
  );
  const itemRes = await pool.query<OrderItemRow>(
    "SELECT * FROM order_items WHERE order_id = $1 ORDER BY dish_id ASC",
    [order.id]
  );

  const derived = computeOrderStatus(
    new Date(order.placed_at),
    order.prep_minutes,
    order.eta_minutes,
    order.cancelled_at ? new Date(order.cancelled_at) : null,
    new Date(),
    env.ORDER_TIME_SCALE
  );

  return {
    ok: true as const,
    order: {
      id: order.id,
      status: derived.status as OrderStatus,
      restaurant: {
        id: restRes.rows[0].id,
        name: restRes.rows[0].name,
        city: restRes.rows[0].city,
      },
      items: itemRes.rows.map((i) => ({
        dish_id: i.dish_id,
        name: i.dish_name_snapshot,
        unit_price: i.unit_price,
        quantity: i.quantity,
      })),
      pricing: {
        subtotal: order.subtotal,
        delivery_fee: order.delivery_fee,
        total: order.total,
        currency: "INR" as const,
      },
      delivery_address: order.delivery_address,
      placed_at: new Date(order.placed_at).toISOString(),
      estimated_delivered_at: new Date(order.estimated_delivered_at).toISOString(),
      minutes_elapsed: derived.minutesElapsed,
      minutes_remaining: derived.minutesRemaining,
      cancelled_at: order.cancelled_at
        ? new Date(order.cancelled_at).toISOString()
        : null,
      cancel_reason: order.cancel_reason,
      timeline: derived.timeline,
    },
  };
}

export async function listUserOrders(user: UserProfile) {
  const env = getEnv();
  const pool = getPool();
  const { rows: orders } = await pool.query<
    OrderRow & { restaurant_name: string; restaurant_city: string }
  >(
    `SELECT o.*, r.name AS restaurant_name, r.city AS restaurant_city
     FROM orders o
     JOIN restaurants r ON r.id = o.restaurant_id
     WHERE o.user_id = $1
     ORDER BY o.placed_at DESC
     LIMIT 25`,
    [user.id]
  );

  return {
    ok: true as const,
    orders: orders.map((o) => {
      const derived = computeOrderStatus(
        new Date(o.placed_at),
        o.prep_minutes,
        o.eta_minutes,
        o.cancelled_at ? new Date(o.cancelled_at) : null,
        new Date(),
        env.ORDER_TIME_SCALE
      );
      return {
        id: o.id,
        status: derived.status,
        restaurant: {
          id: o.restaurant_id,
          name: o.restaurant_name,
          city: o.restaurant_city,
        },
        total: o.total,
        eta_minutes: o.eta_minutes,
        minutes_remaining: derived.minutesRemaining,
        placed_at: new Date(o.placed_at).toISOString(),
      };
    }),
  };
}

export async function cancelOrder(user: UserProfile, rawInput: unknown) {
  const input = CancelOrderInputSchema.parse(rawInput);
  const env = getEnv();
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");
    const orderRes = await client.query<OrderRow>(
      "SELECT * FROM orders WHERE id = $1 FOR UPDATE",
      [input.order_id]
    );
    if (orderRes.rows.length === 0) {
      throw new AppError(404, "NOT_FOUND", `Order '${input.order_id}' not found.`);
    }
    const order = orderRes.rows[0];
    if (order.user_id !== user.id) {
      throw new AppError(403, "FORBIDDEN", "You do not have access to this order.");
    }

    const derived = computeOrderStatus(
      new Date(order.placed_at),
      order.prep_minutes,
      order.eta_minutes,
      order.cancelled_at ? new Date(order.cancelled_at) : null,
      new Date(),
      env.ORDER_TIME_SCALE
    );

    if (derived.status !== "PLACED" && derived.status !== "ACCEPTED") {
      throw new AppError(
        409,
        "CANCEL_NOT_ALLOWED",
        `Order cannot be cancelled once status is ${derived.status}.`
      );
    }

    const cancelledAt = new Date();
    const reason = input.reason ?? null;
    await client.query(
      "UPDATE orders SET cancelled_at = $2, cancel_reason = $3 WHERE id = $1",
      [order.id, cancelledAt, reason]
    );

    await client.query("COMMIT");

    return {
      ok: true as const,
      order_id: order.id,
      status: "CANCELLED" as const,
      cancelled_at: cancelledAt.toISOString(),
      reason,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
