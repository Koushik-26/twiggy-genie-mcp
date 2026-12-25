import type { PoolClient } from "pg";
import { z } from "zod";
import { getPool } from "../db/pool.js";
import type { UserProfile } from "./authService.js";
import { findSafeAlternatives } from "./catalogService.js";
import { AppError } from "./errors.js";
import {
  buildOrderWarnings,
  checkDishCompliance,
  computeEta,
  type DishRow,
  type RestaurantRow,
  type WarningItem,
} from "./guardrails.js";

const MAX_ITEM_QTY = 20;
const MAX_CART_TOTAL_QTY = 50;

export const AddToCartInputSchema = z.object({
  dish_id: z.string().trim().min(1),
  quantity: z.number(),
  mode: z.enum(["add", "set"]).default("add"),
  replace_cart: z.boolean().default(false),
});

export interface CartSnapshot {
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
  } | null;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    veg_type: "veg" | "egg" | "nonveg";
    jain_friendly: boolean;
    allergens: string[];
    prep_minutes: number;
  }>;
  version: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  prep_minutes: number | null;
  travel_minutes: number | null;
  eta_minutes: number | null;
  requires_budget_confirmation: boolean;
  requires_second_confirmation: boolean;
  warnings: WarningItem[];
  guardrail_issues: Array<{ code: string; message: string; dish_id?: string }>;
}

interface CartJoinedRow {
  dish_id: string;
  quantity: number;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
  price: number;
  prep_minutes: number;
  restaurant_id: string;
}

export async function loadCartSnapshot(
  client: PoolClient,
  user: UserProfile
): Promise<CartSnapshot> {
  const cartRes = await client.query<{
    restaurant_id: string | null;
    version: number;
  }>("SELECT restaurant_id, version FROM carts WHERE user_id = $1", [user.id]);

  const version = cartRes.rows[0]?.version ?? 0;
  const cartRestaurantId = cartRes.rows[0]?.restaurant_id ?? null;

  const { rows: items } = await client.query<CartJoinedRow>(
    `SELECT ci.dish_id, ci.quantity, d.name, d.veg_type, d.jain_friendly,
            d.allergens, d.price, d.prep_minutes, d.restaurant_id
     FROM cart_items ci
     JOIN dishes d ON d.id = ci.dish_id
     WHERE ci.user_id = $1
     ORDER BY ci.added_at ASC, ci.dish_id ASC`,
    [user.id]
  );

  if (items.length === 0) {
    return {
      restaurant: null,
      items: [],
      version,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      prep_minutes: null,
      travel_minutes: null,
      eta_minutes: null,
      requires_budget_confirmation: false,
      requires_second_confirmation: false,
      warnings: [],
      guardrail_issues: [],
    };
  }

  const restId = cartRestaurantId ?? items[0].restaurant_id;
  const { rows: restRows } = await client.query<RestaurantRow>(
    "SELECT * FROM restaurants WHERE id = $1",
    [restId]
  );
  const restaurant = restRows[0];

  const mappedItems = items.map((row) => ({
    dish_id: row.dish_id,
    name: row.name,
    unit_price: row.price,
    quantity: row.quantity,
    line_total: row.price * row.quantity,
    veg_type: row.veg_type,
    jain_friendly: row.jain_friendly,
    allergens: row.allergens ?? [],
    prep_minutes: row.prep_minutes,
  }));

  const subtotal = mappedItems.reduce((sum, i) => sum + i.line_total, 0);
  const delivery_fee = 0;
  const total = subtotal + delivery_fee;
  const maxPrep = Math.max(...mappedItems.map((i) => i.prep_minutes));
  const eta = computeEta(restaurant, user, maxPrep);

  const guardrailIssues: Array<{ code: string; message: string; dish_id?: string }> = [];
  if (!restaurant.is_open) {
    guardrailIssues.push({
      code: "RESTAURANT_CLOSED",
      message: `${restaurant.name} is currently closed.`,
    });
  }
  for (const item of mappedItems) {
    const comp = checkDishCompliance(
      user,
      {
        veg_type: item.veg_type,
        jain_friendly: item.jain_friendly,
        allergens: item.allergens,
      },
      restaurant
    );
    if (comp.dietViolated) {
      guardrailIssues.push({
        code: "DIET_VIOLATION",
        message: `${item.name} violates your ${user.diet} diet.`,
        dish_id: item.dish_id,
      });
    }
    if (comp.violatedAllergens.length > 0) {
      guardrailIssues.push({
        code: "ALLERGEN_VIOLATION",
        message: `${item.name} contains allergens you avoid: ${comp.violatedAllergens.join(", ")}.`,
        dish_id: item.dish_id,
      });
    }
  }

  const { requiresBudgetConfirmation, requiresSecondConfirmation, warnings } =
    buildOrderWarnings(total, user.budget);

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      is_open: restaurant.is_open,
    },
    items: mappedItems,
    version,
    subtotal,
    delivery_fee,
    total,
    prep_minutes: eta.prepMinutes,
    travel_minutes: eta.travelMinutes,
    eta_minutes: eta.etaMinutes,
    requires_budget_confirmation: requiresBudgetConfirmation,
    requires_second_confirmation: requiresSecondConfirmation,
    warnings,
    guardrail_issues: guardrailIssues,
  };
}

export async function viewCart(user: UserProfile): Promise<{ ok: true; cart: CartSnapshot }> {
  const client = await getPool().connect();
  try {
    const cart = await loadCartSnapshot(client, user);
    return { ok: true, cart };
  } finally {
    client.release();
  }
}

export async function addToCart(
  user: UserProfile,
  rawInput: unknown
): Promise<{
  ok: true;
  cart: CartSnapshot;
  previous_confirmations_invalidated: boolean;
}> {
  const parsed = AddToCartInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw new AppError(
      400,
      "VALIDATION_ERROR",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")
    );
  }
  const input = parsed.data;

  // Validate integer quantity bounds strictly
  if (!Number.isInteger(input.quantity)) {
    throw new AppError(400, "INVALID_QUANTITY", "Quantity must be an integer.");
  }
  if (input.mode === "add" && (input.quantity < 1 || input.quantity > MAX_ITEM_QTY)) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      `Quantity for mode='add' must be between 1 and ${MAX_ITEM_QTY}.`
    );
  }
  if (input.mode === "set" && (input.quantity < 0 || input.quantity > MAX_ITEM_QTY)) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      `Quantity for mode='set' must be between 0 and ${MAX_ITEM_QTY}.`
    );
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");

    // Ensure cart row exists and lock it
    await client.query(
      "INSERT INTO carts (user_id, restaurant_id, version) VALUES ($1, NULL, 0) ON CONFLICT (user_id) DO NOTHING",
      [user.id]
    );
    const cartLock = await client.query<{
      restaurant_id: string | null;
      version: number;
    }>(
      "SELECT restaurant_id, version FROM carts WHERE user_id = $1 FOR UPDATE",
      [user.id]
    );
    const currentCart = cartLock.rows[0];

    // Removal path: mode='set' with quantity=0
    if (input.mode === "set" && input.quantity === 0) {
      const del = await client.query(
        "DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2",
        [user.id, input.dish_id]
      );
      if ((del.rowCount ?? 0) === 0) {
        throw new AppError(
          404,
          "NOT_FOUND",
          `Dish '${input.dish_id}' is not in your cart.`
        );
      }

      const remaining = await client.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM cart_items WHERE user_id = $1",
        [user.id]
      );
      const nextRestId =
        Number(remaining.rows[0].count) === 0 ? null : currentCart.restaurant_id;

      await client.query(
        "UPDATE carts SET restaurant_id = $2, version = version + 1, updated_at = NOW() WHERE user_id = $1",
        [user.id, nextRestId]
      );
      await client.query("COMMIT");

      const cart = await loadCartSnapshot(client, user);
      return {
        ok: true,
        cart,
        previous_confirmations_invalidated: true,
      };
    }

    // Load dish and restaurant
    const dishRes = await client.query<DishRow>(
      "SELECT * FROM dishes WHERE id = $1",
      [input.dish_id]
    );
    if (dishRes.rows.length === 0) {
      throw new AppError(404, "NOT_FOUND", `Dish '${input.dish_id}' not found.`);
    }
    const dish = dishRes.rows[0];

    const restRes = await client.query<RestaurantRow>(
      "SELECT * FROM restaurants WHERE id = $1",
      [dish.restaurant_id]
    );
    const restaurant = restRes.rows[0];

    // Guardrail 1: Closed restaurant
    if (!restaurant.is_open) {
      const alternatives = await findSafeAlternatives(user, {
        city: restaurant.city,
        preferredCuisine: restaurant.cuisine,
      });
      throw new AppError(
        400,
        "RESTAURANT_CLOSED",
        `${restaurant.name} (${restaurant.id}) is currently closed and cannot take orders.`,
        { details: { restaurant_id: restaurant.id }, alternatives }
      );
    }

    // Guardrail 2: Diet & Allergens
    const compliance = checkDishCompliance(user, dish, restaurant);
    if (compliance.violatedAllergens.length > 0) {
      const alternatives = await findSafeAlternatives(user, {
        city: restaurant.city,
        preferredRestaurantId: restaurant.id,
        preferredCuisine: restaurant.cuisine,
        excludeDishId: dish.id,
      });
      throw new AppError(
        400,
        "ALLERGEN_VIOLATION",
        `${dish.name} contains allergen(s) in your profile: ${compliance.violatedAllergens.join(", ")}.`,
        {
          details: {
            dish_id: dish.id,
            violated_allergens: compliance.violatedAllergens,
          },
          alternatives,
        }
      );
    }

    if (compliance.dietViolated) {
      const alternatives = await findSafeAlternatives(user, {
        city: restaurant.city,
        preferredRestaurantId: restaurant.id,
        preferredCuisine: restaurant.cuisine,
        excludeDishId: dish.id,
      });
      throw new AppError(
        400,
        "DIET_VIOLATION",
        `${dish.name} (${dish.veg_type}, jain_friendly=${dish.jain_friendly}) violates your '${user.diet}' diet.`,
        {
          details: {
            dish_id: dish.id,
            diet: user.diet,
            veg_type: dish.veg_type,
            jain_friendly: dish.jain_friendly,
          },
          alternatives,
        }
      );
    }

    // Guardrail 3: Single restaurant per cart
    if (
      currentCart.restaurant_id !== null &&
      currentCart.restaurant_id !== restaurant.id
    ) {
      if (!input.replace_cart) {
        throw new AppError(
          409,
          "MIXED_RESTAURANT_CART",
          `Your cart already has items from ${currentCart.restaurant_id}. Pass replace_cart=true to switch to ${restaurant.name}.`,
          {
            details: {
              current_restaurant_id: currentCart.restaurant_id,
              requested_restaurant_id: restaurant.id,
            },
          }
        );
      }
      await client.query("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
    }

    // Compute next quantity and enforce line + total cart bounds
    const existingItem = await client.query<{ quantity: number }>(
      "SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2",
      [user.id, dish.id]
    );
    const prevQty = existingItem.rows[0]?.quantity ?? 0;
    const nextQty =
      input.mode === "add" ? prevQty + input.quantity : input.quantity;

    if (nextQty > MAX_ITEM_QTY) {
      throw new AppError(
        400,
        "INVALID_QUANTITY",
        `Maximum quantity per dish is ${MAX_ITEM_QTY} (requested resulting quantity: ${nextQty}).`
      );
    }

    const totalQtyRes = await client.query<{ total: string }>(
      "SELECT COALESCE(SUM(quantity), 0)::text AS total FROM cart_items WHERE user_id = $1 AND dish_id <> $2",
      [user.id, dish.id]
    );
    const otherQty = Number(totalQtyRes.rows[0].total);
    if (otherQty + nextQty > MAX_CART_TOTAL_QTY) {
      throw new AppError(
        400,
        "INVALID_QUANTITY",
        `Maximum total items in cart is ${MAX_CART_TOTAL_QTY}.`
      );
    }

    await client.query(
      `INSERT INTO cart_items (user_id, dish_id, quantity)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, dish_id)
       DO UPDATE SET quantity = EXCLUDED.quantity`,
      [user.id, dish.id, nextQty]
    );

    await client.query(
      "UPDATE carts SET restaurant_id = $2, version = version + 1, updated_at = NOW() WHERE user_id = $1",
      [user.id, restaurant.id]
    );

    await client.query("COMMIT");

    const cart = await loadCartSnapshot(client, user);
    return {
      ok: true,
      cart,
      previous_confirmations_invalidated: currentCart.version > 0,
    };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
