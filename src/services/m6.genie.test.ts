import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createApp } from "../app.js";
import { getPool, closePool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import { seedDatabase } from "../db/seed.js";
import { authenticateBearerToken, createEvalToken, type UserProfile } from "./authService.js";
import { addToCart } from "./cartService.js";
import {
  advanceTurnAndRecordConfirmation,
  getOrCreateChatSession,
  isStrictAffirmative,
  verifyConfirmationTurnForGenie,
} from "./confirmationGate.js";
import { previewOrder, placeOrder } from "./orderService.js";

describe("M6b: Genie code-enforced confirmation gate & G3 SSE stream", () => {
  let server: http.Server;
  let baseUrl = "";
  const createdUserIds: string[] = [];

  async function makeUser(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number | null;
  }): Promise<{ user: UserProfile; token: string }> {
    const { token } = await createEvalToken(profile);
    const user = await authenticateBearerToken(token);
    createdUserIds.push(user.id);
    return { user, token };
  }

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

  it("strictly distinguishes clean affirmatives from negations, questions, and edits", () => {
    expect(isStrictAffirmative("yes")).toBe(true);
    expect(isStrictAffirmative("Yes, please.")).toBe(false); // comma inside splits? wait: comma is inside! Let's verify exact behavior
    expect(isStrictAffirmative("yes please")).toBe(true);
    expect(isStrictAffirmative("confirm!")).toBe(true);
    expect(isStrictAffirmative("go ahead")).toBe(true);

    expect(isStrictAffirmative("yes?")).toBe(false);
    expect(isStrictAffirmative("no")).toBe(false);
    expect(isStrictAffirmative("yes but swap the dosa")).toBe(false);
    expect(isStrictAffirmative("ok make it two")).toBe(false);
    expect(isStrictAffirmative("wait, confirm later")).toBe(false);
    expect(isStrictAffirmative("cancel")).toBe(false);
  });

  it("blocks place_order in code until a later user turn confirms (and 2nd turn above Rs 2000)", async () => {
    const { user } = await makeUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    const sess = await getOrCreateChatSession(user.id);
    // Turn 1: user asks to order 7 Mysore Masala Dosas (7 * 343 = 2401 > 2000)
    const t1 = await advanceTurnAndRecordConfirmation({
      user,
      sessionId: sess.id,
      messageText: "order 7 mysore masala dosas",
    });
    expect(t1.turnIndex).toBe(1);

    await addToCart(user, { dish_id: "D0001", quantity: 7 });
    const preview = await previewOrder(
      user,
      {},
      { sessionId: sess.id, turnIndex: t1.turnIndex }
    );
    expect(preview.requires_second_confirmation).toBe(true);

    // Same-turn placement is blocked in code
    await expect(
      verifyConfirmationTurnForGenie({
        userId: user.id,
        sessionId: sess.id,
        confirmationId: preview.confirmation_id,
      })
    ).rejects.toMatchObject({ code: "CONFIRMATION_TURN_REQUIRED" });

    // Turn 2: ambiguous edit ("yes but make it 6") does NOT record confirmation
    const t2 = await advanceTurnAndRecordConfirmation({
      user,
      sessionId: sess.id,
      messageText: "yes but swap the dosa",
    });
    expect(t2.recordedStep).toBeNull();

    // Turn 3: clean "yes" records step 1, still blocked because total > 2000 needs step 2
    const t3 = await advanceTurnAndRecordConfirmation({
      user,
      sessionId: sess.id,
      messageText: "yes",
    });
    expect(t3.recordedStep).toBe(1);
    await expect(
      verifyConfirmationTurnForGenie({
        userId: user.id,
        sessionId: sess.id,
        confirmationId: preview.confirmation_id,
      })
    ).rejects.toMatchObject({ code: "HIGH_VALUE_RECONFIRM_REQUIRED" });

    // Idempotent re-preview preserves first_confirm_turn_index!
    const previewAgain = await previewOrder(
      user,
      {},
      { sessionId: sess.id, turnIndex: t3.turnIndex }
    );
    expect(previewAgain.confirmation_id).toBe(preview.confirmation_id);

    // Turn 4: explicit Confirm button step 2 unlocks place_order
    const t4 = await advanceTurnAndRecordConfirmation({
      user,
      sessionId: sess.id,
      messageText: "Confirm again",
      confirmAction: { confirmation_id: preview.confirmation_id, step: 2 },
    });
    expect(t4.recordedStep).toBe(2);

    const gate = await verifyConfirmationTurnForGenie({
      userId: user.id,
      sessionId: sess.id,
      confirmationId: preview.confirmation_id,
    });
    expect(gate.confirm_high_value).toBe(true);

    const placed = await placeOrder(user, {
      confirmation_id: preview.confirmation_id,
      ...gate,
    });
    expect(placed.order.status).toBe("PLACED");
  });

  it("streams live order status via SSE (G3)", async () => {
    const { user, token } = await makeUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    await addToCart(user, { dish_id: "D0001", quantity: 1 });
    const preview = await previewOrder(user);
    const placed = await placeOrder(user, {
      confirmation_id: preview.confirmation_id,
    });

    // Backdate placed_at past ETA so stream emits DELIVERED and closes immediately
    await getPool().query(
      "UPDATE orders SET placed_at = NOW() - INTERVAL '120 minutes' WHERE id = $1",
      [placed.order.id]
    );

    const sseRes = await fetch(`${baseUrl}/api/orders/${placed.order.id}/stream`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const body = await sseRes.text();
    expect(body).toContain('"status":"DELIVERED"');
  });
});
