import { z } from "zod";
import { getPool } from "../db/pool.js";
import type { UserProfile } from "./authService.js";
import { resolveCityDefault } from "./cityDefaults.js";
import { AppError } from "./errors.js";
import {
  checkDishCompliance,
  computeEta,
  type DishRow,
  type RestaurantRow,
} from "./guardrails.js";

export const SearchRestaurantsInputSchema = z.object({
  query: z.string().trim().optional(),
  city: z.string().trim().optional(),
  cuisine: z.string().trim().optional(),
  veg: z.boolean().optional(),
  max_price: z.number().int().positive().optional(),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: z.number().int().positive().optional(),
  min_spice_level: z.number().int().min(0).max(5).optional(),
  respect_profile: z.boolean().default(true),
  include_closed: z.boolean().default(false),
  sort_by: z.enum(["rating", "eta", "price_band"]).default("rating"),
  limit: z.number().int().min(1).max(25).default(10),
});

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().trim().min(1),
  only_safe: z.boolean().default(false),
  veg: z.boolean().optional(),
  max_price: z.number().int().positive().optional(),
  min_spice_level: z.number().int().min(0).max(5).optional(),
  query: z.string().trim().optional(),
});

export interface SafeAlternative {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  price: number;
  eta_minutes: number;
  reason: string;
}

export async function findSafeAlternatives(
  user: UserProfile,
  options?: {
    city?: string;
    preferredRestaurantId?: string;
    preferredCuisine?: string;
    maxPrice?: number;
    excludeDishId?: string;
    limit?: number;
  }
): Promise<SafeAlternative[]> {
  const limit = options?.limit ?? 3;
  const city = options?.city ?? user.city;
  const { rows: restaurants } = await getPool().query<RestaurantRow>(
    "SELECT * FROM restaurants WHERE LOWER(city) = LOWER($1) AND is_open = true",
    [city]
  );
  if (restaurants.length === 0) return [];

  const restaurantMap = new Map(restaurants.map((r) => [r.id, r]));
  const openIds = restaurants.map((r) => r.id);

  const { rows: dishes } = await getPool().query<DishRow>(
    "SELECT * FROM dishes WHERE restaurant_id = ANY($1::text[]) ORDER BY rating DESC, price ASC",
    [openIds]
  );

  const candidates: Array<SafeAlternative & { score: number }> = [];
  for (const d of dishes) {
    if (options?.excludeDishId && d.id === options.excludeDishId) continue;
    if (options?.maxPrice !== undefined && d.price > options.maxPrice) continue;

    const rest = restaurantMap.get(d.restaurant_id);
    if (!rest) continue;

    const compliance = checkDishCompliance(user, d, rest);
    if (!compliance.eligible) continue;

    const eta = computeEta(rest, user, d.prep_minutes);
    let score = d.rating;
    let reason = `Safe ${user.diet} option in ${rest.city}`;
    if (options?.preferredRestaurantId && rest.id === options.preferredRestaurantId) {
      score += 5;
      reason = `Safe alternative from ${rest.name}`;
    } else if (
      options?.preferredCuisine &&
      rest.cuisine.toLowerCase() === options.preferredCuisine.toLowerCase()
    ) {
      score += 2;
      reason = `Safe ${rest.cuisine} option in ${rest.city}`;
    }

    candidates.push({
      dish_id: d.id,
      name: d.name,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      cuisine: rest.cuisine,
      price: d.price,
      eta_minutes: eta.etaMinutes,
      reason,
      score,
    });
  }

  candidates.sort((a, b) => b.score - a.score || a.price - b.price);

  // Deduplicate by (restaurant_id, name) to avoid repeating identical-looking variants
  const seen = new Set<string>();
  const out: SafeAlternative[] = [];
  for (const c of candidates) {
    const key = `${c.restaurant_id}:${c.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      dish_id: c.dish_id,
      name: c.name,
      restaurant_id: c.restaurant_id,
      restaurant_name: c.restaurant_name,
      cuisine: c.cuisine,
      price: c.price,
      eta_minutes: c.eta_minutes,
      reason: c.reason,
    });
    if (out.length >= limit) break;
  }

  return out;
}

export async function searchRestaurants(user: UserProfile, rawInput: unknown) {
  const input = SearchRestaurantsInputSchema.parse(rawInput ?? {});
  const targetCityInput = input.city ?? user.city;
  const resolvedCity = resolveCityDefault(targetCityInput);
  const targetCity = resolvedCity ? resolvedCity.city : targetCityInput;

  const { rows: restaurants } = await getPool().query<RestaurantRow>(
    `SELECT * FROM restaurants
     WHERE LOWER(city) = LOWER($1)
       AND ($2::boolean OR is_open = true)`,
    [targetCity, input.include_closed]
  );

  const filteredRestaurants = restaurants.filter((r) => {
    if (input.cuisine && r.cuisine.toLowerCase() !== input.cuisine.toLowerCase()) {
      return false;
    }
    if (input.min_rating !== undefined && r.rating < input.min_rating) {
      return false;
    }
    return true;
  });

  if (filteredRestaurants.length === 0) {
    const alternatives = await findSafeAlternatives(user, {
      city: targetCity,
      maxPrice: input.max_price,
    });
    return {
      ok: true as const,
      city: targetCity,
      user_profile_applied: {
        diet: user.diet,
        allergens: user.allergens,
        budget: user.budget,
      },
      restaurants: [],
      total_matches: 0,
      no_match_reason: `No matching restaurants found in ${targetCity} for your filters.`,
      alternatives,
    };
  }

  const restIds = filteredRestaurants.map((r) => r.id);
  const { rows: allDishes } = await getPool().query<DishRow>(
    "SELECT * FROM dishes WHERE restaurant_id = ANY($1::text[]) ORDER BY rating DESC, price ASC",
    [restIds]
  );

  const dishesByRest = new Map<string, DishRow[]>();
  for (const d of allDishes) {
    const list = dishesByRest.get(d.restaurant_id);
    if (list) list.push(d);
    else dishesByRest.set(d.restaurant_id, [d]);
  }

  const queryLower = input.query?.toLowerCase();
  const matched: Array<{
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    rating: number;
    price_band: number;
    open_hours: string;
    is_open: boolean;
    distance_km: number;
    eta_range_minutes: { min: number; max: number };
    matching_dish_count: number;
    sample_dishes: Array<{
      id: string;
      name: string;
      price: number;
      veg_type: "veg" | "egg" | "nonveg";
      jain_friendly: boolean;
      spice_level: number;
      allergens: string[];
      eta_minutes: number;
    }>;
    _minEta: number;
  }> = [];

  for (const r of filteredRestaurants) {
    const rDishes = dishesByRest.get(r.id) ?? [];
    const restTextMatch =
      !queryLower ||
      r.name.toLowerCase().includes(queryLower) ||
      r.cuisine.toLowerCase().includes(queryLower);

    const etaBase = computeEta(r, user, 0);

    const compliantDishes = rDishes.filter((d) => {
      if (input.respect_profile) {
        const comp = checkDishCompliance(user, d, { is_open: true });
        if (!comp.eligible) return false;
      }
      if (input.veg === true && d.veg_type !== "veg") return false;
      if (input.max_price !== undefined && d.price > input.max_price) return false;
      if (
        input.min_spice_level !== undefined &&
        d.spice_level < input.min_spice_level
      ) {
        return false;
      }
      const etaMinutes = d.prep_minutes + etaBase.travelMinutes;
      if (
        input.max_eta_minutes !== undefined &&
        etaMinutes > input.max_eta_minutes
      ) {
        return false;
      }
      if (queryLower && !restTextMatch) {
        if (!d.name.toLowerCase().includes(queryLower)) return false;
      }
      return true;
    });

    if (compliantDishes.length === 0) continue;

    const etas = compliantDishes.map((d) => d.prep_minutes + etaBase.travelMinutes);
    const minEta = Math.min(...etas);
    const maxEta = Math.max(...etas);

    matched.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      rating: r.rating,
      price_band: r.price_band,
      open_hours: r.open_hours,
      is_open: r.is_open,
      distance_km: etaBase.distanceKm,
      eta_range_minutes: { min: minEta, max: maxEta },
      matching_dish_count: compliantDishes.length,
      sample_dishes: compliantDishes.slice(0, 5).map((d) => ({
        id: d.id,
        name: d.name,
        price: d.price,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens ?? [],
        eta_minutes: d.prep_minutes + etaBase.travelMinutes,
      })),
      _minEta: minEta,
    });
  }

  matched.sort((a, b) => {
    if (input.sort_by === "eta") return a._minEta - b._minEta || b.rating - a.rating;
    if (input.sort_by === "price_band") return a.price_band - b.price_band || b.rating - a.rating;
    return b.rating - a.rating || a._minEta - b._minEta;
  });

  const sliced = matched.slice(0, input.limit).map(({ _minEta: _, ...rest }) => rest);

  if (matched.length === 0) {
    const alternatives = await findSafeAlternatives(user, {
      city: targetCity,
      preferredCuisine: input.cuisine,
      maxPrice: input.max_price,
    });
    return {
      ok: true as const,
      city: targetCity,
      user_profile_applied: {
        diet: user.diet,
        allergens: user.allergens,
        budget: user.budget,
      },
      restaurants: [],
      total_matches: 0,
      no_match_reason: `No dishes matched${input.query ? ` "${input.query}"` : ""}${input.cuisine ? ` in ${input.cuisine}` : ""} in ${targetCity} under your constraints.`,
      alternatives,
    };
  }

  return {
    ok: true as const,
    city: targetCity,
    user_profile_applied: {
      diet: user.diet,
      allergens: user.allergens,
      budget: user.budget,
    },
    restaurants: sliced,
    total_matches: matched.length,
  };
}

export async function getMenu(user: UserProfile, rawInput: unknown) {
  const input = GetMenuInputSchema.parse(rawInput);

  const { rows: restRows } = await getPool().query<RestaurantRow>(
    "SELECT * FROM restaurants WHERE id = $1",
    [input.restaurant_id]
  );
  if (restRows.length === 0) {
    throw new AppError(404, "NOT_FOUND", `Restaurant '${input.restaurant_id}' not found.`);
  }
  const restaurant = restRows[0];
  const etaBase = computeEta(restaurant, user, 0);

  const { rows: dishRows } = await getPool().query<DishRow>(
    "SELECT * FROM dishes WHERE restaurant_id = $1 ORDER BY id ASC",
    [restaurant.id]
  );

  const queryLower = input.query?.toLowerCase();
  const annotated = dishRows
    .map((d) => {
      const compliance = checkDishCompliance(user, d, restaurant);
      return {
        id: d.id,
        name: d.name,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens ?? [],
        price: d.price,
        prep_minutes: d.prep_minutes,
        eta_minutes: d.prep_minutes + etaBase.travelMinutes,
        rating: d.rating,
        eligible: compliance.eligible,
        blocked_reasons: compliance.blockedReasons,
      };
    })
    .filter((d) => {
      if (input.only_safe && !d.eligible) return false;
      if (input.veg === true && d.veg_type !== "veg") return false;
      if (input.max_price !== undefined && d.price > input.max_price) return false;
      if (
        input.min_spice_level !== undefined &&
        d.spice_level < input.min_spice_level
      ) {
        return false;
      }
      if (queryLower && !d.name.toLowerCase().includes(queryLower)) return false;
      return true;
    });

  return {
    ok: true as const,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      description: restaurant.description,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      distance_km: etaBase.distanceKm,
      travel_minutes: etaBase.travelMinutes,
    },
    dishes: annotated,
  };
}
