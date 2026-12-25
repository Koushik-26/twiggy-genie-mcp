import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createApp } from "../app.js";
import { getPool, closePool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import { seedDatabase } from "../db/seed.js";
import { authenticateBearerToken } from "../services/authService.js";

describe("M4: REST API & derived order status simulator", () => {
  let server: http.Server;
  let baseUrl = "";
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    await runMigrations();
    const res = await getPool().query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM restaurants"
    );
    if (Number(res.rows[0].count) < 120) {
      await seedDatabase();
    }
    const app = createApp();
    server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await getPool().query("DELETE FROM users WHERE id = ANY($1::text[])", [
        createdUserIds,
      ]);
    }
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await closePool();
  });

  async function getToken(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<string> {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(profile),
    });
    const { token } = (await res.json()) as { token: string };
    const user = await authenticateBearerToken(token);
    createdUserIds.push(user.id);
    return token;
  }

  it("requires authentication on commerce endpoints", async () => {
    const r = await fetch(`${baseUrl}/api/restaurants`);
    expect(r.status).toBe(401);
    const c = await fetch(`${baseUrl}/api/cart`);
    expect(c.status).toBe(401);
  });

  it("supports restaurant search, menu, cart CRUD, preview, place, and timestamp-derived lifecycle", async () => {
    const token = await getToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });
    const headers = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    // Search with veg & min_rating filters
    const searchRes = await fetch(
      `${baseUrl}/api/restaurants?veg=true&min_rating=4.5&max_price=350`,
      { headers }
    );
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as {
      ok: boolean;
      restaurants: Array<{ id: string; rating: number }>;
    };
    expect(searchBody.ok).toBe(true);
    expect(searchBody.restaurants.length).toBeGreaterThan(0);
    expect(searchBody.restaurants.every((r) => r.rating >= 4.5)).toBe(true);

    // Get menu for R001
    const menuRes = await fetch(`${baseUrl}/api/restaurants/R001/menu`, { headers });
    expect(menuRes.status).toBe(200);
    const menuBody = (await menuRes.json()) as {
      ok: boolean;
      dishes: Array<{ id: string }>;
    };
    expect(menuBody.dishes.length).toBe(25);

    // Add D0001, update via PATCH, delete, re-add
    const addRes = await fetch(`${baseUrl}/api/cart/items`, {
      method: "POST",
      headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    expect(addRes.status).toBe(200);

    const patchRes = await fetch(`${baseUrl}/api/cart/items/D0001`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ quantity: 2 }),
    });
    expect(patchRes.status).toBe(200);
    const patchedCart = (await patchRes.json()) as {
      cart: { items: Array<{ quantity: number }>; total: number };
    };
    expect(patchedCart.cart.items[0].quantity).toBe(2);
    expect(patchedCart.cart.total).toBe(686);

    const delRes = await fetch(`${baseUrl}/api/cart/items/D0001`, {
      method: "DELETE",
      headers,
    });
    expect(delRes.status).toBe(200);
    const emptyCart = (await delRes.json()) as { cart: { items: unknown[] } };
    expect(emptyCart.cart.items).toHaveLength(0);

    await fetch(`${baseUrl}/api/cart/items`, {
      method: "POST",
      headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });

    // Preview & place order
    const previewRes = await fetch(`${baseUrl}/api/orders/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as { confirmation_id: string };

    const placeRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
    });
    expect(placeRes.status).toBe(201);
    const placed = (await placeRes.json()) as {
      order: { id: string; status: string; eta: { prep_minutes: number; total_minutes: number } };
    };
    const orderId = placed.order.id;
    expect(placed.order.status).toBe("PLACED");

    // Verify lifecycle derived from placed_at timestamps (restart-safe)
    const setAge = async (minutesAgo: number) => {
      await getPool().query(
        `UPDATE orders SET placed_at = NOW() - ($2 * INTERVAL '1 minute') WHERE id = $1`,
        [orderId, minutesAgo]
      );
      const trackRes = await fetch(`${baseUrl}/api/orders/${orderId}`, { headers });
      expect(trackRes.status).toBe(200);
      const body = (await trackRes.json()) as { order: { status: string } };
      return body.order.status;
    };

    expect(await setAge(0.2)).toBe("PLACED");
    expect(await setAge(1.5)).toBe("ACCEPTED");
    expect(await setAge(5)).toBe("PREPARING");

    // Cancel must fail once PREPARING
    const lateCancel = await fetch(`${baseUrl}/api/orders/${orderId}/cancel`, {
      method: "POST",
      headers,
      body: JSON.stringify({ reason: "too late" }),
    });
    expect(lateCancel.status).toBe(409);

    expect(await setAge(placed.order.eta.prep_minutes + 1)).toBe("OUT_FOR_DELIVERY");
    expect(await setAge(placed.order.eta.total_minutes + 1)).toBe("DELIVERED");

    // List orders includes the order
    const listRes = await fetch(`${baseUrl}/api/orders`, { headers });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { orders: Array<{ id: string }> };
    expect(listBody.orders.some((o) => o.id === orderId)).toBe(true);
  });

  it("allows cancelling an order while PLACED or ACCEPTED", async () => {
    const token = await getToken({ diet: "veg", allergens: [], city: "Bengaluru" });
    const headers = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    await fetch(`${baseUrl}/api/cart/items`, {
      method: "POST",
      headers,
      body: JSON.stringify({ dish_id: "D0001", quantity: 1 }),
    });
    const previewRes = await fetch(`${baseUrl}/api/orders/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    const preview = (await previewRes.json()) as { confirmation_id: string };
    const placeRes = await fetch(`${baseUrl}/api/orders`, {
      method: "POST",
      headers,
      body: JSON.stringify({ confirmation_id: preview.confirmation_id }),
    });
    const { order } = (await placeRes.json()) as { order: { id: string } };

    const cancelRes = await fetch(`${baseUrl}/api/orders/${order.id}/cancel`, {
      method: "POST",
      headers,
      body: JSON.stringify({ reason: "changed mind" }),
    });
    expect(cancelRes.status).toBe(200);
    const cancelled = (await cancelRes.json()) as { status: string; reason: string };
    expect(cancelled.status).toBe("CANCELLED");
    expect(cancelled.reason).toBe("changed mind");

    const trackRes = await fetch(`${baseUrl}/api/orders/${order.id}`, { headers });
    const tracked = (await trackRes.json()) as { order: { status: string } };
    expect(tracked.order.status).toBe("CANCELLED");
  });
});
