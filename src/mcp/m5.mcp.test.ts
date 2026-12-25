import http from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createApp } from "../app.js";
import { getPool, closePool } from "../db/pool.js";
import { runMigrations } from "../db/migrate.js";
import { seedDatabase } from "../db/seed.js";
import { authenticateBearerToken } from "../services/authService.js";

describe("M5: /mcp Streamable HTTP server with per-user bearer auth", () => {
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

  async function connectMcp(profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number;
  }): Promise<Client> {
    const res = await fetch(`${baseUrl}/api/eval/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(profile),
    });
    const { token } = (await res.json()) as { token: string };
    const user = await authenticateBearerToken(token);
    createdUserIds.push(user.id);

    const client = new Client({ name: "m5-test-client", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          authorization: `Bearer ${token}`,
        },
      },
    });
    await client.connect(transport);
    return client;
  }

  it("rejects unauthenticated requests to /mcp with 401", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(res.status).toBe(401);
  });

  it("exposes exact 8 tools with typed schemas and executes full ordering + guardrail flow", async () => {
    const client = await connectMcp({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    try {
      const { tools } = await client.listTools();
      const toolNames = tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);

      for (const t of tools) {
        expect(t.inputSchema).toBeDefined();
        expect(t.outputSchema).toBeDefined();
      }

      // 1. search_restaurants
      const search = await client.callTool({
        name: "search_restaurants",
        arguments: { veg: true, max_price: 350 },
      });
      expect(search.isError).toBeFalsy();
      const searchData = search.structuredContent as {
        ok: boolean;
        restaurants: Array<{ id: string }>;
      };
      expect(searchData.ok).toBe(true);
      expect(searchData.restaurants.length).toBeGreaterThan(0);

      // 2. get_menu on R001
      const menu = await client.callTool({
        name: "get_menu",
        arguments: { restaurant_id: "R001" },
      });
      expect(menu.isError).toBeFalsy();
      const menuData = menu.structuredContent as { dishes: Array<{ id: string }> };
      expect(menuData.dishes).toHaveLength(25);

      // 3. Guardrail rejections via MCP return isError: true
      const peanutReject = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0010", quantity: 1 },
      });
      expect(peanutReject.isError).toBe(true);
      expect((peanutReject.content[0] as { text: string }).text).toContain(
        "ALLERGEN_VIOLATION"
      );

      const closedReject = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0301", quantity: 1 },
      });
      expect(closedReject.isError).toBe(true);
      expect((closedReject.content[0] as { text: string }).text).toContain(
        "RESTAURANT_CLOSED"
      );

      // 4. add_to_cart D0001, view_cart, remove via mode='set' qty 0, re-add
      const add1 = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      });
      expect(add1.isError).toBeFalsy();

      const view = await client.callTool({ name: "view_cart", arguments: {} });
      expect((view.structuredContent as { cart: { total: number } }).cart.total).toBe(343);

      const removed = await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 0, mode: "set" },
      });
      expect(
        (removed.structuredContent as { cart: { items: unknown[] } }).cart.items
      ).toHaveLength(0);

      await client.callTool({
        name: "add_to_cart",
        arguments: { dish_id: "D0001", quantity: 1 },
      });

      // 5. place_order with bogus confirmation_id fails
      const badPlace = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id: "cfm_invalid" },
      });
      expect(badPlace.isError).toBe(true);
      expect((badPlace.content[0] as { text: string }).text).toContain(
        "CONFIRMATION_INVALID"
      );

      // 6. preview_order -> place_order -> track_order -> cancel_order
      const preview = await client.callTool({
        name: "preview_order",
        arguments: {},
      });
      expect(preview.isError).toBeFalsy();
      const { confirmation_id } = preview.structuredContent as {
        confirmation_id: string;
      };

      const placed = await client.callTool({
        name: "place_order",
        arguments: { confirmation_id },
      });
      expect(placed.isError).toBeFalsy();
      const { order } = placed.structuredContent as {
        order: { id: string; status: string };
      };
      expect(order.status).toBe("PLACED");

      const tracked = await client.callTool({
        name: "track_order",
        arguments: { order_id: order.id },
      });
      expect(tracked.isError).toBeFalsy();
      expect(
        (tracked.structuredContent as { order: { status: string } }).order.status
      ).toBe("PLACED");

      const cancelled = await client.callTool({
        name: "cancel_order",
        arguments: { order_id: order.id, reason: "MCP test cancel" },
      });
      expect(cancelled.isError).toBeFalsy();
      expect(
        (cancelled.structuredContent as { status: string }).status
      ).toBe("CANCELLED");
    } finally {
      await client.close();
    }
  });
});
