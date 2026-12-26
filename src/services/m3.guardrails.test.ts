import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { getPool, closePool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import { seedDatabase } from "../db/seed.js";
import { createEvalToken, authenticateBearerToken, type UserProfile } from "./authService.js";
import { searchRestaurants, getMenu } from "./catalogService.js";
import { addToCart, viewCart } from "./cartService.js";
import { previewOrder, placeOrder, trackOrder, cancelOrder } from "./orderService.js";
import { computeEta, computeOrderStatus } from "./guardrails.js";
import { AppError } from "./errors.js";

describe("M3 TDD: service layer & guardrails", () => {
  const createdUserIds: string[] = [];

  async function makeUser(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number | null;
  }): Promise<UserProfile> {
    const { token } = await createEvalToken(profile);
    const user = await authenticateBearerToken(token);
    createdUserIds.push(user.id);
    return user;
  }

  beforeAll(async () => {
    await runMigrations();
    const res = await getPool().query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM restaurants"
    );
    if (Number(res.rows[0].count) < 120) {
      await seedDatabase();
    }
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await getPool().query("DELETE FROM users WHERE id = ANY($1::text[])", [
        createdUserIds,
      ]);
    }
    await closePool();
  });

  it("blocks allergen dishes at add_to_cart and suggests safe alternatives", async () => {
    const peanutUser = await makeUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    await expect(
      addToCart(peanutUser, { dish_id: "D0010", quantity: 1 })
    ).rejects.toMatchObject({
      code: "ALLERGEN_VIOLATION",
    });

    try {
      await addToCart(peanutUser, { dish_id: "D0010", quantity: 1 });
    } catch (err) {
      expect(err).toBeInstanceOf(AppError);
      const appErr = err as AppError;
      expect(appErr.alternatives && appErr.alternatives.length).toBeGreaterThan(0);
    }
  });

  it("returns empty restaurant descriptions in search and menu results", async () => {
    const user = await makeUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    const search = await searchRestaurants(user, { limit: 3 });
    expect(search.restaurants.length).toBeGreaterThan(0);
    expect(search.restaurants.every((restaurant) => restaurant.description === "")).toBe(
      true
    );

    const menu = await getMenu(user, { restaurant_id: "R001" });
    expect(menu.restaurant.description).toBe("");
  });

  it("enforces every diet type: jain, veg, eggetarian, nonveg", async () => {
    const jainUser = await makeUser({ diet: "jain", allergens: [], city: "Bengaluru" });
    const vegUser = await makeUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    const eggUser = await makeUser({ diet: "eggetarian", allergens: [], city: "Bengaluru" });
    const nonvegUser = await makeUser({ diet: "nonveg", allergens: [], city: "Bengaluru" });

    // jain rejects non-jain veg dish D0001 (Mysore Masala Dosa, jain_friendly: false)
    await expect(addToCart(jainUser, { dish_id: "D0001", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    // jain accepts jain_friendly veg dish D0003
    const jainCart = await addToCart(jainUser, { dish_id: "D0003", quantity: 1 });
    expect(jainCart.cart.items[0].dish_id).toBe("D0003");

    // veg accepts D0001, rejects egg dish D0056 and nonveg D0002
    await expect(addToCart(vegUser, { dish_id: "D0056", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    await expect(addToCart(vegUser, { dish_id: "D0002", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    const vegCart = await addToCart(vegUser, { dish_id: "D0001", quantity: 1 });
    expect(vegCart.cart.items[0].dish_id).toBe("D0001");

    // eggetarian accepts egg dish D0056, rejects nonveg D0002
    await expect(addToCart(eggUser, { dish_id: "D0002", quantity: 1 })).rejects.toMatchObject({
      code: "DIET_VIOLATION",
    });
    const eggCart = await addToCart(eggUser, { dish_id: "D0056", quantity: 1 });
    expect(eggCart.cart.items[0].dish_id).toBe("D0056");

    // nonveg accepts D0002 (and shellfish D0353 if no shellfish allergen)
    const nvCart = await addToCart(nonvegUser, { dish_id: "D0002", quantity: 1 });
    expect(nvCart.cart.items[0].dish_id).toBe("D0002");

    // nonveg WITH shellfish allergen rejects D0353
    const shellfishAllergic = await makeUser({
      diet: "nonveg",
      allergens: ["shellfish"],
      city: "Chennai",
    });
    await expect(
      addToCart(shellfishAllergic, { dish_id: "D0353", quantity: 1 })
    ).rejects.toMatchObject({ code: "ALLERGEN_VIOLATION" });
  });

  it("warns when over profile budget and requires explicit confirm_over_budget at place_order", async () => {
    const budgetUser = await makeUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 300,
    });

    // D0001 is ₹343 > ₹300 budget -> add_to_cart warns instead of hard-blocking
    const added = await addToCart(budgetUser, { dish_id: "D0001", quantity: 1 });
    expect(added.cart.total).toBe(343);
    expect(added.cart.requires_budget_confirmation).toBe(true);
    expect(added.cart.warnings.some((w) => w.code === "OVER_BUDGET")).toBe(true);

    const preview = await previewOrder(budgetUser);
    expect(preview.pricing.delivery_fee).toBe(0);
    expect(preview.pricing.total).toBe(343);
    expect(preview.requires_budget_confirmation).toBe(true);
    expect(preview.requires_second_confirmation).toBe(false);

    // place_order without confirm_over_budget fails
    await expect(
      placeOrder(budgetUser, { confirmation_id: preview.confirmation_id })
    ).rejects.toMatchObject({ code: "OVER_BUDGET_CONFIRM_REQUIRED" });

    // place_order WITH confirm_over_budget succeeds
    const placed = await placeOrder(budgetUser, {
      confirmation_id: preview.confirmation_id,
      confirm_over_budget: true,
    });
    expect(placed.order.status).toBe("PLACED");
    expect(placed.order.pricing.total).toBe(343);
  });

  it("requires second confirmation above Rs 2000 (strictly > 2000)", async () => {
    const user = await makeUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    // 7 x 343 = 2401 > 2000
    await addToCart(user, { dish_id: "D0001", quantity: 7 });
    const preview = await previewOrder(user);
    expect(preview.pricing.total).toBe(2401);
    expect(preview.requires_second_confirmation).toBe(true);

    await expect(
      placeOrder(user, { confirmation_id: preview.confirmation_id })
    ).rejects.toMatchObject({ code: "HIGH_VALUE_RECONFIRM_REQUIRED" });

    const placed = await placeOrder(user, {
      confirmation_id: preview.confirmation_id,
      confirm_high_value: true,
    });
    expect(placed.order.pricing.total).toBe(2401);
    expect(placed.order.status).toBe("PLACED");
  });

  it("blocks closed restaurants (is_open=false) at add_to_cart, preview_order, and place_order", async () => {
    const user = await makeUser({
      diet: "nonveg",
      allergens: [],
      city: "Bengaluru",
    });

    // R013 is closed; D0301 belongs to R013
    await expect(addToCart(user, { dish_id: "D0301", quantity: 1 })).rejects.toMatchObject({
      code: "RESTAURANT_CLOSED",
    });

    // Also test preview/place guard if a restaurant closes AFTER item was added
    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    const preview = await previewOrder(user);

    await getPool().query("UPDATE restaurants SET is_open = false WHERE id = 'R001'");
    try {
      await expect(previewOrder(user)).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
      await expect(
        placeOrder(user, { confirmation_id: preview.confirmation_id })
      ).rejects.toMatchObject({ code: "RESTAURANT_CLOSED" });
    } finally {
      await getPool().query("UPDATE restaurants SET is_open = true WHERE id = 'R001'");
    }
  });

  it("rejects expired, reused, foreign, and stale confirmation ids, and prevents cross-user access", async () => {
    const alice = await makeUser({ diet: "veg", allergens: [], city: "Bengaluru" });
    const bob = await makeUser({ diet: "veg", allergens: [], city: "Bengaluru" });

    await addToCart(alice, { dish_id: "D0001", quantity: 1 });
    const p1 = await previewOrder(alice);

    // Idempotent preview reuse returns the same confirmation_id and preserves confirmation turns
    await getPool().query(
      "UPDATE order_confirmations SET first_confirm_turn_index = 2 WHERE id = $1",
      [p1.confirmation_id]
    );
    const p1Again = await previewOrder(alice);
    expect(p1Again.confirmation_id).toBe(p1.confirmation_id);
    const turnRow = await getPool().query<{ first_confirm_turn_index: number }>(
      "SELECT first_confirm_turn_index FROM order_confirmations WHERE id = $1",
      [p1.confirmation_id]
    );
    expect(turnRow.rows[0].first_confirm_turn_index).toBe(2);

    // Foreign user cannot use Alice's confirmation id
    await expect(
      placeOrder(bob, { confirmation_id: p1.confirmation_id })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });

    // Changing cart makes p1 stale
    await addToCart(alice, { dish_id: "D0001", quantity: 2, mode: "set" });
    await expect(
      placeOrder(alice, { confirmation_id: p1.confirmation_id })
    ).rejects.toMatchObject({ code: "CONFIRMATION_STALE" });

    // Expired confirmation id is rejected
    const p2 = await previewOrder(alice);
    await getPool().query(
      "UPDATE order_confirmations SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [p2.confirmation_id]
    );
    await expect(
      placeOrder(alice, { confirmation_id: p2.confirmation_id })
    ).rejects.toMatchObject({ code: "CONFIRMATION_EXPIRED" });

    // Concurrent double-submit: exactly 1 succeeds, the other fails with CONFIRMATION_ALREADY_USED
    const p3 = await previewOrder(alice);
    const results = await Promise.allSettled([
      placeOrder(alice, { confirmation_id: p3.confirmation_id }),
      placeOrder(alice, { confirmation_id: p3.confirmation_id }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: "CONFIRMATION_ALREADY_USED",
    });

    // Reusing consumed confirmation id fails
    await expect(
      placeOrder(alice, { confirmation_id: p3.confirmation_id })
    ).rejects.toMatchObject({ code: "CONFIRMATION_ALREADY_USED" });

    // Cross-user track/cancel isolation
    const aliceOrderId = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof placeOrder>>>)
      .value.order.id;
    await expect(trackOrder(bob, { order_id: aliceOrderId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(cancelOrder(bob, { order_id: aliceOrderId })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("handles mode='add' vs 'set' (0 removes), quantity bounds, mixed restaurant, and zero-match without silent substitution", async () => {
    const user = await makeUser({ diet: "nonveg", allergens: [], city: "Pune" });

    // Invalid quantities rejected
    await expect(addToCart(user, { dish_id: "D0001", quantity: -1 })).rejects.toMatchObject({
      code: "INVALID_QUANTITY",
    });
    await expect(addToCart(user, { dish_id: "D0001", quantity: 0 })).rejects.toMatchObject({
      code: "INVALID_QUANTITY",
    });
    await expect(addToCart(user, { dish_id: "D0001", quantity: 25 })).rejects.toMatchObject({
      code: "INVALID_QUANTITY",
    });

    // Add, set to 2, remove with set + quantity 0
    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    const doubled = await addToCart(user, { dish_id: "D0001", quantity: 2, mode: "set" });
    expect(doubled.cart.items[0].quantity).toBe(2);

    // Mixed restaurant rejected without replace_cart
    await expect(addToCart(user, { dish_id: "D0026", quantity: 1 })).rejects.toMatchObject({
      code: "MIXED_RESTAURANT_CART",
    });

    const removed = await addToCart(user, { dish_id: "D0001", quantity: 0, mode: "set" });
    expect(removed.cart.items).toHaveLength(0);
    expect(removed.cart.restaurant).toBeNull();
    expect((await viewCart(user)).cart.items).toHaveLength(0);

    // Zero-match: Paneer Biryani in Pune returns 0 matches + no_match_reason + safe alternatives, never silent substitution
    const zeroMatch = await searchRestaurants(user, { query: "paneer biryani", city: "Pune" });
    expect(zeroMatch.total_matches).toBe(0);
    expect(zeroMatch.restaurants).toHaveLength(0);
    expect(zeroMatch.no_match_reason).toBeTruthy();
    expect(zeroMatch.alternatives && zeroMatch.alternatives.length).toBeGreaterThan(0);

    // Filters: veg=true & min_rating & cuisine
    const vegFiltered = await searchRestaurants(user, {
      city: "Bengaluru",
      veg: true,
      min_rating: 4.5,
    });
    expect(vegFiltered.restaurants.every((r) => r.rating >= 4.5)).toBe(true);
    expect(
      vegFiltered.restaurants.every((r) => r.sample_dishes.every((d) => d.veg_type === "veg"))
    ).toBe(true);

    // Duplicate dish names acted on by dish_id; getMenu marks unsafe variants blocked
    const peanutUser = await makeUser({ diet: "veg", allergens: ["gluten"], city: "Bengaluru" });
    const menu = await getMenu(peanutUser, { restaurant_id: "R001" });
    const upmas = menu.dishes.filter((d) => d.name === "Rava Upma");
    expect(upmas.map((d) => d.id).sort()).toEqual(["D0003", "D0004"]);
    expect(upmas.every((d) => !d.eligible)).toBe(true);
  });

  it("computes distance-based ETA and timestamp-derived order status with ORDER_TIME_SCALE", () => {
    const eta = computeEta(
      { lat: 13.04221, lng: 77.61355 },
      { lat: 12.96801, lng: 77.5871 },
      10
    );
    expect(eta.distanceKm).toBeGreaterThan(5);
    expect(eta.travelMinutes).toBeGreaterThan(5);
    expect(eta.etaMinutes).toBe(10 + eta.travelMinutes);

    const placedAt = new Date("2026-12-25T10:00:00Z");
    expect(
      computeOrderStatus(placedAt, 15, 35, null, new Date("2026-12-25T10:00:30Z"), 1).status
    ).toBe("PLACED");
    expect(
      computeOrderStatus(placedAt, 15, 35, null, new Date("2026-12-25T10:02:00Z"), 1).status
    ).toBe("ACCEPTED");
    expect(
      computeOrderStatus(placedAt, 15, 35, null, new Date("2026-12-25T10:05:00Z"), 1).status
    ).toBe("PREPARING");
    expect(
      computeOrderStatus(placedAt, 15, 35, null, new Date("2026-12-25T10:20:00Z"), 1).status
    ).toBe("OUT_FOR_DELIVERY");
    expect(
      computeOrderStatus(placedAt, 15, 35, null, new Date("2026-12-25T10:36:00Z"), 1).status
    ).toBe("DELIVERED");
    // Scaled with ORDER_TIME_SCALE = 60 -> 1 real minute = 60 order minutes -> DELIVERED
    expect(
      computeOrderStatus(placedAt, 15, 35, null, new Date("2026-12-25T10:01:00Z"), 60).status
    ).toBe("DELIVERED");
  });
});
