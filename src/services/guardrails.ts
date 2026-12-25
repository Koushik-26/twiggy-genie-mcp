import type { Diet, UserProfile } from "./authService.js";

export interface RestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface DishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface DishComplianceResult {
  eligible: boolean;
  blockedReasons: string[];
  dietViolated: boolean;
  violatedAllergens: string[];
  restaurantClosed: boolean;
}

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface WarningItem {
  code: "OVER_BUDGET" | "HIGH_VALUE_ORDER";
  message: string;
  details?: Record<string, unknown>;
}

const EARTH_RADIUS_KM = 6371;
const ROAD_FACTOR = 1.3;
const AVG_SPEED_KM_PER_MIN = 20 / 60;
const PICKUP_BUFFER_MIN = 5;

export function checkDietMatch(diet: Diet, dish: Pick<DishRow, "veg_type" | "jain_friendly" | "allergens">): boolean {
  const allergens = new Set((dish.allergens ?? []).map((a) => a.trim().toLowerCase()));
  switch (diet) {
    case "jain":
      return (
        dish.veg_type === "veg" &&
        dish.jain_friendly === true &&
        !allergens.has("egg") &&
        !allergens.has("shellfish")
      );
    case "veg":
      return (
        dish.veg_type === "veg" &&
        !allergens.has("egg") &&
        !allergens.has("shellfish")
      );
    case "eggetarian":
      return (
        (dish.veg_type === "veg" || dish.veg_type === "egg") &&
        !allergens.has("shellfish")
      );
    case "nonveg":
      return true;
  }
}

export function checkDishCompliance(
  user: Pick<UserProfile, "diet" | "allergens">,
  dish: Pick<DishRow, "veg_type" | "jain_friendly" | "allergens">,
  restaurant: Pick<RestaurantRow, "is_open">
): DishComplianceResult {
  const blockedReasons: string[] = [];
  const restaurantClosed = !restaurant.is_open;
  if (restaurantClosed) {
    blockedReasons.push("RESTAURANT_CLOSED");
  }

  const dietViolated = !checkDietMatch(user.diet, dish);
  if (dietViolated) {
    blockedReasons.push(`DIET_VIOLATION:${user.diet}`);
  }

  const dishAllergens = new Set(
    (dish.allergens ?? []).map((a) => a.trim().toLowerCase())
  );
  // Defensive: if user is allergic to egg, egg dishes are blocked even if tag omitted
  if (dish.veg_type === "egg") {
    dishAllergens.add("egg");
  }

  const violatedAllergens: string[] = [];
  for (const ua of user.allergens ?? []) {
    const norm = ua.trim().toLowerCase();
    if (norm && dishAllergens.has(norm)) {
      violatedAllergens.push(norm);
      blockedReasons.push(`ALLERGEN_VIOLATION:${norm}`);
    }
  }

  return {
    eligible: blockedReasons.length === 0,
    blockedReasons,
    dietViolated,
    violatedAllergens,
    restaurantClosed,
  };
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

export function computeEta(
  restaurant: { lat: number; lng: number },
  user: { lat: number; lng: number },
  prepMinutes: number
): {
  distanceKm: number;
  travelMinutes: number;
  prepMinutes: number;
  etaMinutes: number;
} {
  const roadDistance =
    haversineKm(restaurant.lat, restaurant.lng, user.lat, user.lng) * ROAD_FACTOR;
  const travelMinutes = Math.ceil(
    PICKUP_BUFFER_MIN + roadDistance / AVG_SPEED_KM_PER_MIN
  );
  return {
    distanceKm: Math.round(roadDistance * 10) / 10,
    travelMinutes,
    prepMinutes,
    etaMinutes: prepMinutes + travelMinutes,
  };
}

export function buildOrderWarnings(
  total: number,
  userBudget: number | null,
  requestMaxTotal?: number | null
): {
  requiresBudgetConfirmation: boolean;
  requiresSecondConfirmation: boolean;
  warnings: WarningItem[];
} {
  const warnings: WarningItem[] = [];
  let requiresBudgetConfirmation = false;

  if (userBudget !== null && total > userBudget) {
    requiresBudgetConfirmation = true;
    warnings.push({
      code: "OVER_BUDGET",
      message: `Order total ₹${total} exceeds your profile budget of ₹${userBudget} by ₹${total - userBudget}. Explicit confirmation is required.`,
      details: { total, budget: userBudget, excess: total - userBudget },
    });
  } else if (
    requestMaxTotal !== undefined &&
    requestMaxTotal !== null &&
    total > requestMaxTotal
  ) {
    requiresBudgetConfirmation = true;
    warnings.push({
      code: "OVER_BUDGET",
      message: `Order total ₹${total} exceeds requested limit of ₹${requestMaxTotal} by ₹${total - requestMaxTotal}. Explicit confirmation is required.`,
      details: { total, budget: requestMaxTotal, excess: total - requestMaxTotal },
    });
  }

  const requiresSecondConfirmation = total > 2000;
  if (requiresSecondConfirmation) {
    warnings.push({
      code: "HIGH_VALUE_ORDER",
      message: `Order total ₹${total} is above ₹2,000 and requires a second explicit confirmation before placing.`,
      details: { total, threshold: 2000 },
    });
  }

  return { requiresBudgetConfirmation, requiresSecondConfirmation, warnings };
}

export function computeOrderStatus(
  placedAt: Date,
  prepMinutes: number,
  etaMinutes: number,
  cancelledAt: Date | null,
  now: Date = new Date(),
  timeScale: number = 1
): {
  status: OrderStatus;
  minutesElapsed: number;
  minutesRemaining: number;
  timeline: Array<{
    status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED";
    reached: boolean;
    at: string | null;
  }>;
} {
  const scale = timeScale > 0 ? timeScale : 1;
  const elapsedMinutes = Math.max(
    0,
    ((now.getTime() - placedAt.getTime()) / 60000) * scale
  );

  let status: OrderStatus;
  if (cancelledAt !== null) {
    status = "CANCELLED";
  } else if (elapsedMinutes < 1) {
    status = "PLACED";
  } else if (elapsedMinutes < 3) {
    status = "ACCEPTED";
  } else if (elapsedMinutes < prepMinutes) {
    status = "PREPARING";
  } else if (elapsedMinutes < etaMinutes) {
    status = "OUT_FOR_DELIVERY";
  } else {
    status = "DELIVERED";
  }

  const minutesRemaining =
    cancelledAt !== null || status === "DELIVERED"
      ? 0
      : Math.max(0, Math.ceil((etaMinutes - elapsedMinutes) / scale));

  const atOffset = (orderMinutes: number) =>
    new Date(placedAt.getTime() + (orderMinutes / scale) * 60000).toISOString();

  const stages: Array<{
    status: "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED";
    minOrderMinutes: number;
  }> = [
    { status: "PLACED", minOrderMinutes: 0 },
    { status: "ACCEPTED", minOrderMinutes: 1 },
    { status: "PREPARING", minOrderMinutes: 3 },
    { status: "OUT_FOR_DELIVERY", minOrderMinutes: prepMinutes },
    { status: "DELIVERED", minOrderMinutes: etaMinutes },
  ];

  const cutoffMs = cancelledAt ? cancelledAt.getTime() : now.getTime();
  const cutoffElapsed = Math.max(
    0,
    ((cutoffMs - placedAt.getTime()) / 60000) * scale
  );

  const timeline = stages.map((s) => {
    const reached = cutoffElapsed >= s.minOrderMinutes;
    return {
      status: s.status,
      reached,
      at: reached ? atOffset(s.minOrderMinutes) : null,
    };
  });

  return {
    status,
    minutesElapsed: Math.round(elapsedMinutes * 10) / 10,
    minutesRemaining,
    timeline,
  };
}
