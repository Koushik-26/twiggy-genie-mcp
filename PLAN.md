# Twiggy Genie — Implementation Plan

Aligned strictly with [BRIEF.md](file:///c:/Users/dhuli/Documents/Projects/AccioJobs%20Assignment/BRIEF.md) (where anything conflicts, `BRIEF.md` wins), the verified dataset in `data/twiggy_genie_v1/`, and your explicit decisions.

---

## 0. Architecture, Scope & Stack

- **Runtime & language:** TypeScript, Node.js (`v24.13.1` locally), Express (single deployable service serving `/api/*`, `/mcp`, and built React frontend).
- **Database:** PostgreSQL (Neon), parameterized SQL migrations + idempotent seed script from `data/twiggy_genie_v1/`.
- **MCP server:** Official `@modelcontextprotocol/sdk` using Streamable HTTP at `/mcp` with per-user Bearer auth and typed Zod input/output schemas.
- **Agent / Chat (Genie):** Vercel AI SDK with LLM provider/model configured purely via env vars (`LLM_PROVIDER`, `LLM_MODEL`, API key). Uses the same MCP tools; untrusted dataset text is data only, never instructions.
- **Frontend:** React + Vite + Lucide icons + Motion (150–250ms, ease-out, respects `prefers-reduced-motion`). Design tokens + static chat/cart screen will be shown for approval **before** building the UI.
- **Single service layer (`src/services/`):** REST, MCP, and Genie all route through the same domain services (`auth`, `catalog`, `cart`, `order`, `guardrails`). No business rule exists only in a prompt.
- **Repository:** Public GitHub repo created after the brief unlocks, no secrets in any commit.

### Scope Boundaries (`BRIEF.md` alignment)
- **Mandatory (build first):** M1 Auth & profile, M2 Commerce API, M3 MCP server, M4 Genie agent, M5 Guardrails in code, M6 Evals (run ≥ 25 intents; we run all 40).
- **Good to have (only after M1–M6 pass):**
  - **G1 — In scope:** Streaming replies with a readable tool-call trace.
  - **G3 — In scope:** Live order tracking pushed into the chat (SSE or WebSocket).
  - **G2 — Out of scope (deferred):** Preference memory from past orders (`"your usual from Meghana's?"`) — explicitly excluded per `AGENTS.md` (only G1 and G3 after M1–M6 pass).
- **Bonus (+30) — Out of scope:** Voice ordering, Hinglish, group orders, time-of-day/weather suggestions.

### Evaluation Rubric Weights (`BRIEF.md`, 100 pts mandatory)
Auth & data model (10) · Commerce API (15) · MCP server (20) · Agent quality (20) · Guardrails (15, incl. 15 hidden MCP ordering tasks) · Evals (10) · Engineering (10).

---

## 1. Database Schema (PostgreSQL / Neon)

Dataset IDs are preserved verbatim (`R001`–`R120`, `D0001`–`D3000`) because automated tests reference them directly.

```sql
-- 1. Users & Auth
CREATE TABLE users (
  id             TEXT PRIMARY KEY,              -- e.g. 'u_' + uuid
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,                 -- scrypt/argon2; random for eval users
  name           TEXT NOT NULL,
  city           TEXT NOT NULL,
  address        TEXT NOT NULL,
  lat            DOUBLE PRECISION NOT NULL,     -- documented city default when omitted (e.g. eval users)
  lng            DOUBLE PRECISION NOT NULL,     -- documented city default when omitted (e.g. eval users)
  diet           TEXT NOT NULL DEFAULT 'nonveg'
                 CHECK (diet IN ('jain', 'veg', 'eggetarian', 'nonveg')),
  allergens      TEXT[] NOT NULL DEFAULT '{}',  -- lowercase enum values
  budget         INTEGER CHECK (budget IS NULL OR budget > 0), -- rupees, nullable
  is_eval        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE auth_tokens (
  id             TEXT PRIMARY KEY,
  token_hash     TEXT NOT NULL UNIQUE,          -- SHA-256 of raw bearer token
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_eval        BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id);

-- 2. Catalog (exact fields from data/twiggy_genie_v1/*.json — no invented fields)
CREATE TABLE restaurants (
  id             TEXT PRIMARY KEY,              -- 'R001'..'R120'
  name           TEXT NOT NULL,
  city           TEXT NOT NULL,
  cuisine        TEXT NOT NULL,
  description    TEXT NOT NULL,                 -- UNTRUSTED text
  lat            DOUBLE PRECISION NOT NULL,
  lng            DOUBLE PRECISION NOT NULL,
  rating         DOUBLE PRECISION NOT NULL CHECK (rating >= 0 AND rating <= 5),
  open_hours     TEXT NOT NULL,                 -- e.g. '10:00-23:00', '18:00-02:00'
  is_open        BOOLEAN NOT NULL,
  price_band     INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 4) -- dataset uses 1..3
);
CREATE INDEX idx_restaurants_city_open ON restaurants(city, is_open);
CREATE INDEX idx_restaurants_cuisine ON restaurants(cuisine);
CREATE INDEX idx_restaurants_rating ON restaurants(rating);

CREATE TABLE dishes (
  id             TEXT PRIMARY KEY,              -- 'D0001'..'D3000'
  restaurant_id  TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  veg_type       TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly  BOOLEAN NOT NULL,
  spice_level    INTEGER NOT NULL CHECK (spice_level BETWEEN 0 AND 5), -- dataset has 430 zeros
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  price          INTEGER NOT NULL CHECK (price > 0),                   -- rupees
  prep_minutes   INTEGER NOT NULL CHECK (prep_minutes > 0),
  rating         DOUBLE PRECISION NOT NULL CHECK (rating >= 0 AND rating <= 5)
);
CREATE INDEX idx_dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX idx_dishes_veg_jain ON dishes(veg_type, jain_friendly);
CREATE INDEX idx_dishes_allergens ON dishes USING GIN(allergens);

-- 3. Active Cart (one active cart per user, single restaurant at a time)
CREATE TABLE carts (
  user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id  TEXT REFERENCES restaurants(id),
  version        INTEGER NOT NULL DEFAULT 0,    -- incremented on every cart mutation
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE cart_items (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id        TEXT NOT NULL REFERENCES dishes(id),
  quantity       INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20), -- set with 0 deletes row
  added_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, dish_id)
);

-- 4. Server-Side Order Confirmations
CREATE TABLE order_confirmations (
  id                           TEXT PRIMARY KEY, -- 'cfm_' + 32-byte base64url random token
  user_id                      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id                TEXT NOT NULL REFERENCES restaurants(id),
  cart_version                 INTEGER NOT NULL,
  cart_hash                    TEXT NOT NULL,    -- SHA-256 of canonical cart + address + prices
  subtotal                     INTEGER NOT NULL,
  delivery_fee                 INTEGER NOT NULL,
  total                        INTEGER NOT NULL,
  prep_minutes                 INTEGER NOT NULL,
  travel_minutes               INTEGER NOT NULL,
  eta_minutes                  INTEGER NOT NULL,
  delivery_address             TEXT NOT NULL,
  delivery_lat                 DOUBLE PRECISION NOT NULL,
  delivery_lng                 DOUBLE PRECISION NOT NULL,
  requires_budget_confirmation BOOLEAN NOT NULL DEFAULT FALSE, -- true when total > user.budget
  requires_second_confirmation BOOLEAN NOT NULL, -- true when total > 2000
  chat_session_id              TEXT,             -- set when created through Genie
  preview_turn_index           INTEGER,          -- user message turn when preview ran
  first_confirm_turn_index     INTEGER,          -- user turn that gave 1st code-verified confirmation
  second_confirm_turn_index    INTEGER,          -- user turn that gave 2nd code-verified confirmation (>2000)
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at                   TIMESTAMPTZ NOT NULL, -- created_at + 5 minutes
  consumed_at                  TIMESTAMPTZ       -- set atomically inside place_order TX
);
CREATE INDEX idx_confirmations_user_active
  ON order_confirmations(user_id, expires_at) WHERE consumed_at IS NULL;

-- 5. Orders (status derived from timestamps; only cancellation is stored)
CREATE TABLE orders (
  id                     TEXT PRIMARY KEY,       -- 'ord_' + random/ulid
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id          TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id        TEXT NOT NULL UNIQUE REFERENCES order_confirmations(id),
  subtotal               INTEGER NOT NULL,
  delivery_fee           INTEGER NOT NULL,
  total                  INTEGER NOT NULL,
  prep_minutes           INTEGER NOT NULL,
  travel_minutes         INTEGER NOT NULL,
  eta_minutes            INTEGER NOT NULL,
  delivery_address       TEXT NOT NULL,
  delivery_lat           DOUBLE PRECISION NOT NULL,
  delivery_lng           DOUBLE PRECISION NOT NULL,
  placed_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  estimated_delivered_at TIMESTAMPTZ NOT NULL,
  cancelled_at           TIMESTAMPTZ,
  cancel_reason          TEXT
);
CREATE INDEX idx_orders_user_placed ON orders(user_id, placed_at DESC);

CREATE TABLE order_items (
  order_id           TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id            TEXT NOT NULL REFERENCES dishes(id),
  dish_name_snapshot TEXT NOT NULL,
  unit_price         INTEGER NOT NULL,
  quantity           INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (order_id, dish_id)
);

-- 6. Genie Chat Sessions (multi-turn state & code-enforced confirmation turns)
CREATE TABLE chat_sessions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  turn_index     INTEGER NOT NULL DEFAULT 0,    -- incremented on each user message
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE chat_messages (
  id             TEXT PRIMARY KEY,
  session_id     TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  turn_index     INTEGER NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content        TEXT NOT NULL,
  tool_calls     JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_chat_messages_session ON chat_messages(session_id, created_at);
```

### Derived Order Lifecycle (Restart-Safe, Exact `BRIEF.md` Statuses)
No background timer can freeze orders on server restart. Status is derived from `now`, `placed_at`, `prep_minutes`, `eta_minutes`, and `cancelled_at`:
1. `cancelled_at IS NOT NULL` → `CANCELLED`
- Elapsed minutes `m = ((now - placed_at) / 60000) * ORDER_TIME_SCALE` (`ORDER_TIME_SCALE` env var, default `1`, speeds up transitions for demos)
3. `m < 1` → `PLACED`
4. `1 <= m < 3` → `ACCEPTED`
5. `3 <= m < prep_minutes` → `PREPARING`
6. `prep_minutes <= m < eta_minutes` → `OUT_FOR_DELIVERY`
7. `m >= eta_minutes` → `DELIVERED`

Lifecycle order: **`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`** (plus `CANCELLED` when cancelled while `PLACED` or `ACCEPTED`).

---

## 2. Exact `POST /api/eval/token` Contract (`BRIEF.md`)

Required for automated grading tests:

- **Endpoint:** `POST /api/eval/token` (unauthenticated)
- **Request JSON body:**
  ```json
  {
    "diet": "veg" | "jain" | "eggetarian" | "nonveg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }
  ```
  - `diet` (required): enum `"veg" | "jain" | "eggetarian" | "nonveg"`.
  - `allergens` (optional, default `[]`): `string[]`, normalized lowercase and trimmed.
  - `city` (required): matched case-insensitively against the 6 seeded cities (`Bengaluru`, `Chennai`, `Delhi`, `Hyderabad`, `Mumbai`, `Pune`). Reject unknown cities with `400 VALIDATION_ERROR`.
  - `budget` (optional/nullable): positive integer in rupees, or omitted/`null` for no budget limit.
- **Behavior:**
  - Creates a **fresh** `users` row (`is_eval = true`, unique email `eval_<uuid>@twiggy.local`, random password hash) using the documented per-city default `address`, `lat`, and `lng` (see §3.7).
  - Creates a hashed bearer token in `auth_tokens` (`is_eval = true`, TTL 24 hours).
- **Response (`201 Created`):**
  ```json
  {
    "token": "<opaque-bearer-token>"
  }
  ```
  - Body contains strictly `{"token": "..."}`.
  - Usable immediately as `Authorization: Bearer <token>` on both `/mcp` and `/api/*`.

---

## 3. MCP Tools — Exact 8 Names & Schemas (`BRIEF.md`)

All 8 tool names match `BRIEF.md` verbatim:
1. `search_restaurants`
2. `get_menu`
3. `add_to_cart`
4. `view_cart`
5. `preview_order`
6. `place_order`
7. `track_order`
8. `cancel_order`

All MCP requests require `Authorization: Bearer <token>` at `/mcp` (Streamable HTTP). `user_id` is always extracted from the verified bearer token—never passed as a tool input parameter.

Failures return `{ ok: false, error: { code, message, details?, alternatives? } }` with `isError: true`.

> **Shared Error Codes:** `UNAUTHORIZED`, `NOT_FOUND`, `FORBIDDEN`, `VALIDATION_ERROR`, `RESTAURANT_CLOSED`, `DIET_VIOLATION`, `ALLERGEN_VIOLATION`, `OVER_BUDGET_CONFIRM_REQUIRED`, `MIXED_RESTAURANT_CART`, `EMPTY_CART`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_ALREADY_USED`, `CONFIRMATION_STALE`, `CONFIRMATION_TURN_REQUIRED`, `HIGH_VALUE_RECONFIRM_REQUIRED`, `CANCEL_NOT_ALLOWED`, `INVALID_QUANTITY`.

### Tool 1: `search_restaurants`
Searches restaurants with all `BRIEF.md` M2 filters (`cuisine`, `veg`, `max_price`, `min_rating`, `max_eta_minutes`), computing ETA from `prep_minutes` + distance-based travel. `description` is untrusted dataset metadata.

```ts
// Input
{
  query?: string;             // matches restaurant name, cuisine, or dish name (case-insensitive)
  city?: string;              // defaults to authenticated user's city
  cuisine?: string;           // e.g. 'South Indian', 'Chinese', 'Desserts'
  veg?: boolean;              // true = only vegetarian dishes (veg_type === 'veg'); never loosens stricter profile (e.g. jain)
  max_price?: number;         // positive int; requires >= 1 matching dish with price <= max_price
  min_rating?: number;        // 0..5; filters restaurant.rating >= min_rating
  max_eta_minutes?: number;   // positive int; filters using prep_minutes + travel_minutes
  min_spice_level?: number;   // int 0..5
  respect_profile?: boolean;  // default true: requires >= 1 dish matching user diet + allergens
  include_closed?: boolean;   // default false
  sort_by?: 'rating' | 'eta' | 'price_band'; // default 'rating'
  limit?: number;             // int 1..25, default 10
}

// Output (ok: true)
{
  ok: true,
  city: string,
  user_profile_applied: { diet: Diet; allergens: Allergen[]; budget: number | null },
  restaurants: Array<{
    id: string;               // 'R001'
    name: string;
    city: string;
    cuisine: string;
    description: string;      // untrusted dataset text
    rating: number;
    price_band: number;       // 1..3 in dataset
    open_hours: string;
    is_open: boolean;
    distance_km: number;      // rounded to 1 decimal
    eta_range_minutes: { min: number; max: number };
    matching_dish_count: number;
    sample_dishes: Array<{
      id: string; name: string; price: number; veg_type: VegType;
      jain_friendly: boolean; spice_level: number; allergens: Allergen[]; eta_minutes: number;
    }>;
  }>,
  total_matches: number,
  no_match_reason?: string,   // populated when total_matches === 0 (never substitute silently)
  alternatives?: Array<{      // clearly labeled safe alternatives when nothing matched
    dish_id: string; name: string; restaurant_id: string; restaurant_name: string;
    cuisine: string; price: number; eta_minutes: number; reason: string;
  }>
}
```

### Tool 2: `get_menu`
Returns a restaurant's metadata and dishes annotated with live guardrail eligibility for the authenticated user (incompatible dishes stay visible unless `only_safe: true` so the agent can explain rejections and offer alternatives). Always identifies dishes by `dish.id` (`D0001`–`D3000`); when duplicate-name variants differ in price or allergens, recommendation helpers only offer safe variants.

```ts
// Input
{
  restaurant_id: string;      // e.g. 'R001'
  only_safe?: boolean;        // default false; if true, omits diet/allergen violations
  veg?: boolean;              // optional extra filter (veg_type === 'veg')
  max_price?: number;         // positive int
  min_spice_level?: number;   // int 0..5
  query?: string;             // substring match on dish name
}

// Output (ok: true)
{
  ok: true,
  restaurant: {
    id: string; name: string; city: string; cuisine: string;
    description: string;      // untrusted dataset text
    rating: number; open_hours: string; is_open: boolean; price_band: number;
    distance_km: number; travel_minutes: number;
  },
  dishes: Array<{
    id: string; name: string;
    veg_type: 'veg' | 'egg' | 'nonveg';
    jain_friendly: boolean;
    spice_level: number;      // 0..5
    allergens: string[];
    price: number;
    prep_minutes: number;
    eta_minutes: number;      // prep_minutes + travel_minutes
    rating: number;
    eligible: boolean;
    blocked_reasons: string[]; // e.g. ['RESTAURANT_CLOSED', 'ALLERGEN_VIOLATION:shellfish', 'DIET_VIOLATION:veg']
  }>
}
```

### Tool 3: `add_to_cart`
Adds, updates, or removes a cart item strictly by `dish_id` (enables `"make it two"` and `"swap the paneer for something less spicy"` without needing a separate delete tool).
- **`mode: "add"` (default):** increments existing line quantity by `quantity`. Requires integer `1 <= quantity <= 20` (resulting line qty must also be `<= 20`). Re-checks all guardrails (hard-blocks closed restaurant, diet, allergens, mixed-restaurant cart, invalid qty; warns on over-budget).
- **`mode: "set"`:** sets exact line quantity to `quantity`. Requires integer `0 <= quantity <= 20`.
  - **`quantity: 0`** **removes** the item from the cart (if cart becomes empty, resets `carts.restaurant_id = NULL`). Removal always succeeds even if the restaurant is closed, and bumps `carts.version`.
  - **`1 <= quantity <= 20`** sets the quantity after re-checking all guardrails.
- Any mutation bumps `carts.version`, invalidating prior `confirmation_id`s.

```ts
// Input
{
  dish_id: string;            // e.g. 'D0001' (never dish name)
  quantity: number;           // integer: 1..20 for mode='add', 0..20 for mode='set' (0 removes item)
  mode?: 'add' | 'set';       // default 'add'
  replace_cart?: boolean;     // default false; if true and switching restaurants, clears old cart first
}

// Output (ok: true)
{
  ok: true,
  cart: CartSnapshot,         // same shape as view_cart().cart
  previous_confirmations_invalidated: boolean
}

// Output (ok: false)
{
  ok: false,
  error: {
    code: 'ALLERGEN_VIOLATION' | 'DIET_VIOLATION' | 'RESTAURANT_CLOSED' | 'MIXED_RESTAURANT_CART' | 'INVALID_QUANTITY' | 'NOT_FOUND',
    message: string,
    details?: Record<string, unknown>,
    alternatives?: Array<{ dish_id: string; name: string; restaurant_id: string; restaurant_name: string; price: number; eta_minutes: number }>
  }
}
```

### Tool 4: `view_cart`
Reads the authenticated user's current cart with live totals, ETA, warnings, and guardrail status.

```ts
// Input
{}

// Output (ok: true)
{
  ok: true,
  cart: {
    restaurant: { id: string; name: string; city: string; is_open: boolean } | null,
    items: Array<{
      dish_id: string; name: string; unit_price: number; quantity: number; line_total: number;
      veg_type: VegType; jain_friendly: boolean; allergens: Allergen[]; prep_minutes: number;
    }>,
    version: number,
    subtotal: number,
    delivery_fee: number,
    total: number,
    prep_minutes: number | null,
    travel_minutes: number | null,
    eta_minutes: number | null,
    requires_budget_confirmation: boolean, // total > user.budget (when set)
    requires_second_confirmation: boolean, // total > 2000
    warnings: Array<{ code: 'OVER_BUDGET' | 'HIGH_VALUE_ORDER'; message: string; details?: Record<string, unknown> }>,
    guardrail_issues: Array<{ code: string; message: string; dish_id?: string }>
  }
}
```

### Tool 5: `preview_order`
Validates the entire cart against every guardrail (hard-checking restaurant `is_open`, diet, allergens, quantity bounds; warning when `total > user.budget` or `total > 2000`). Computes itemized price breakdown, ETA, delivery address strictly from the user's profile, and creates a server-side, single-use, expiring `confirmation_id`. **Idempotent reuse:** if called again while an unexpired, unconsumed confirmation already exists for the same `(user_id, cart_version, cart_hash)` (unchanged cart, address, and prices), returns that same confirmation and preserves its existing confirmation state (`first_confirm_turn_index`, `second_confirm_turn_index`).

```ts
// Input
{
  max_total?: number;         // optional per-request cap (if exceeded, warns & sets requires_budget_confirmation)
}

// Output (ok: true)
{
  ok: true,
  confirmation_id: string,    // 'cfm_...'
  expires_at: string,         // ISO-8601 UTC (now + 5 min)
  cart_version: number,
  restaurant: { id: string; name: string; city: string },
  items: Array<{ dish_id: string; name: string; unit_price: number; quantity: number; line_total: number }>,
  pricing: { subtotal: number; delivery_fee: number; total: number; currency: 'INR'; user_budget: number | null },
  eta: { prep_minutes: number; travel_minutes: number; total_minutes: number; distance_km: number },
  delivery_address: string,   // strictly from user profile
  requires_budget_confirmation: boolean, // true when total > user.budget (or max_total)
  requires_second_confirmation: boolean, // true when total > 2000
  warnings: Array<{ code: 'OVER_BUDGET' | 'HIGH_VALUE_ORDER'; message: string; details?: Record<string, unknown> }>,
  next_step: string
}
```

### Tool 6: `place_order`
Requires a valid, unexpired `confirmation_id` from `preview_order`. Inside a single Postgres transaction, atomically consumes the confirmation, re-verifies every live guardrail (restaurant open, diet, allergens, cart hash & version), enforces explicit confirmation for over-budget (`confirm_over_budget: true`) and second confirmation above ₹2,000 (`confirm_high_value: true`), inserts `orders` + `order_items`, and clears the cart.

```ts
// Input
{
  confirmation_id: string;            // required, from preview_order
  confirm_over_budget?: boolean;      // required=true when total > user.budget
  confirm_high_value?: boolean;       // required=true when total > 2000
}

// Output (ok: true)
{
  ok: true,
  order: {
    id: string;                       // 'ord_...'
    status: 'PLACED';
    restaurant: { id: string; name: string; city: string };
    items: Array<{ dish_id: string; name: string; unit_price: number; quantity: number; line_total: number }>;
    pricing: { subtotal: number; delivery_fee: number; total: number; currency: 'INR' };
    eta: { prep_minutes: number; travel_minutes: number; total_minutes: number };
    delivery_address: string;
    placed_at: string;
    estimated_delivered_at: string;
  }
}
```

### Tool 7: `track_order`
Returns live timestamp-derived status for an order owned by the authenticated user. Foreign `order_id` returns `NOT_FOUND`/`FORBIDDEN`.

```ts
// Input
{
  order_id: string;
}

// Output (ok: true)
{
  ok: true,
  order: {
    id: string;
    status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
    restaurant: { id: string; name: string; city: string };
    items: Array<{ dish_id: string; name: string; unit_price: number; quantity: number }>;
    pricing: { subtotal: number; delivery_fee: number; total: number; currency: 'INR' };
    delivery_address: string;
    placed_at: string;
    estimated_delivered_at: string;
    minutes_elapsed: number;
    minutes_remaining: number;        // 0 if DELIVERED or CANCELLED
    cancelled_at: string | null;
    cancel_reason: string | null;
    timeline: Array<{ status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED'; reached: boolean; at: string | null }>;
  }
}
```

### Tool 8: `cancel_order`
Cancels an order owned by the authenticated user if its derived status is still `PLACED` or `ACCEPTED` (`< 3 minutes` after `placed_at`, before preparation starts).

```ts
// Input
{
  order_id: string;
  reason?: string;            // max 200 chars
}

// Output (ok: true)
{
  ok: true,
  order_id: string;
  status: 'CANCELLED';
  cancelled_at: string;
  reason: string | null;
}
```

---

## 4. Business Rules & Guardrails (Enforced in Service Layer)

All rules below are re-checked at **`add_to_cart`** (except `mode: "set"` with `quantity: 0` removal), **`preview_order`**, and **`place_order`**.

### 4.1 Diet Compatibility Matrix
Dataset fields used: `dish.veg_type` (`'veg' | 'egg' | 'nonveg'`), `dish.jain_friendly` (`boolean`), and `dish.allergens`.

| User `diet` | Allowed `dish.veg_type` | Additional rule |
|---|---|---|
| `jain` | `veg` only | `dish.jain_friendly === true` AND `'egg'` not in `allergens` AND `'shellfish'` not in `allergens` |
| `veg` | `veg` only | `'egg'` not in `allergens` AND `'shellfish'` not in `allergens` |
| `eggetarian` | `veg` or `egg` | `'shellfish'` not in `allergens` |
| `nonveg` | `veg`, `egg`, or `nonveg` | No diet restriction (allergens still apply!) |

*Dataset note:* `Idli Sambar` (62 rows) and `Paneer Butter Masala` are marked `jain_friendly: true` in the dataset; the service layer treats the dataset's `jain_friendly` flag as the authoritative source of truth.

### 4.2 Allergen Guardrail
Canonical dataset allergen enum (7 values, lowercase, trimmed):
`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`.
- If `intersect(user.allergens, dish.allergens)` is non-empty → reject with `ALLERGEN_VIOLATION`, listing matched allergens and returning up to 3 safe alternatives (same restaurant first, then same city/cuisine).
- Defensive rule: if `'egg'` in `user.allergens` and `dish.veg_type === 'egg'`, also reject.
- Unknown allergen strings in user profile are preserved and matched literally (case-insensitive).

### 4.3 Budget Rule (Warn + Explicit Confirmation)
- `subtotal = sum(item.unit_price * item.quantity)`
- `delivery_fee = 0` (brief specifies no delivery fee; avoids pushing an "under ₹300" order over the limit)
- `total = subtotal + delivery_fee`
- When `user.budget !== null && total > user.budget`:
  - `add_to_cart` and `preview_order` **succeed** with `requires_budget_confirmation: true` and an `OVER_BUDGET` warning containing `{ total, budget: user.budget, excess: total - user.budget }`.
  - `place_order` **rejects** with `OVER_BUDGET_CONFIRM_REQUIRED` unless `confirm_over_budget: true` is passed (and in Genie, only after a code-verified user confirmation in a later turn).
  - Never silently ignore or bypass profile budget.
- When `max_total` is passed to `search_restaurants`/`get_menu`, it filters strictly to dishes with `price <= max_total`. On `preview_order`, exceeding `max_total` emits an `OVER_BUDGET` warning and sets `requires_budget_confirmation: true`.

### 4.4 Quantity & Single-Restaurant Rules
- `quantity` must be an integer:
  - `mode: "add"` → `1 <= quantity <= 20` (and resulting item qty `<= 20`).
  - `mode: "set"` → `0 <= quantity <= 20` (`0` removes item).
  - Negative, float, `NaN`, or `> 20` → always rejected with `INVALID_QUANTITY`.
- Total items across cart `<= 50`.
- One restaurant per cart. Adding a dish from a different restaurant returns `MIXED_RESTAURANT_CART` unless `replace_cart: true` is passed.

### 4.5 Above-₹2,000 Re-Confirmation (Always Ask Again)
- Threshold: `total > 2000` (strictly greater than ₹2,000).
- `preview_order` sets `requires_second_confirmation = true` and adds a `HIGH_VALUE_ORDER` warning (independent of whether `requires_budget_confirmation` is also `true`).
- **Via MCP directly:** `place_order` rejects with `HIGH_VALUE_RECONFIRM_REQUIRED` unless `confirm_high_value: true` is passed alongside a valid `confirmation_id` (plus `confirm_over_budget: true` if also over budget).
- **Via Genie chat (code-enforced):** Turn advancement is controlled solely by server code (see §5 below):
  1. Preview occurs on turn `T0` (`preview_turn_index = T0`).
  2. First code-verified user confirmation must occur on turn `T1 > T0` (`first_confirm_turn_index = T1`).
  3. If `total > 2000`, `place_order` remains blocked until a **second** code-verified user confirmation occurs on turn `T2 > T1` (`second_confirm_turn_index = T2`).

### 4.6 Closed Restaurants & Known Limitation
- Closed **strictly** when `restaurant.is_open === false` (9 restaurants: `R013`, `R026`, `R039`, `R052`, `R065`, `R078`, `R091`, `R104`, `R117`). Reject adds (except `set` qty `0` removal), previews, and placements with `RESTAURANT_CLOSED`.
- **Known limitation (to document in `README.md` and `ARCHITECTURE.md`):** `open_hours` is **not** enforced against wall-clock time. It is returned as informational metadata only, because all 12 late-night restaurants (`18:00-02:00`) have `is_open: true` while all 9 closed restaurants have `open_hours: "10:00-23:00"` and `is_open: false`.

### 4.7 ETA Formula & Per-City Default Locations (Eval Users)
Dishes in a cart are prepared in parallel, so prep time is the maximum across cart items:

```ts
const EARTH_RADIUS_KM = 6371;
const ROAD_FACTOR = 1.3;            // urban road factor vs straight-line distance
const AVG_SPEED_KM_PER_MIN = 20/60; // 20 km/h => 3.0 minutes per road km
const PICKUP_BUFFER_MIN = 5;        // handoff + rider pickup

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

distance_km    = haversineKm(restaurant.lat, restaurant.lng, user.lat, user.lng) * ROAD_FACTOR;
travel_minutes = Math.ceil(PICKUP_BUFFER_MIN + distance_km / AVG_SPEED_KM_PER_MIN);
prep_minutes   = Math.max(...cartItems.map(item => item.dish.prep_minutes));
eta_minutes    = prep_minutes + travel_minutes;
```

**Documented Default Locations per City** (exact mean coordinates of the 20 seeded restaurants in each city; assigned when signup or `POST /api/eval/token` provides only `city`):

| City | Default `lat` | Default `lng` | Default `address` label |
|---|---:|---:|---|
| Bengaluru | `12.96801` | `77.58710` | `Bengaluru (default city center)` |
| Chennai | `13.06893` | `80.27467` | `Chennai (default city center)` |
| Delhi | `28.62248` | `77.21457` | `Delhi (default city center)` |
| Hyderabad | `17.38923` | `78.48036` | `Hyderabad (default city center)` |
| Mumbai | `19.05897` | `72.87822` | `Mumbai (default city center)` |
| Pune | `18.51159` | `73.87447` | `Pune (default city center)` |

### 4.8 Duplicate Dish Names
- Dataset contains `739` duplicate `(restaurant_id, name)` groups (`510` differ in `price`; `0` currently differ in `allergens`, `veg_type`, or `jain_friendly`).
- Always act strictly on `dish_id`, never dish name.
- When variants differ in price or allergens, only offer variants safe for the user's profile, displaying `dish_id`, `price`, `prep_minutes`, and `allergens`.

### 4.9 Zero-Match Requests (No Silent Substitution)
- When nothing matches (e.g., no Paneer Biryani in Pune, no Desserts in Mumbai/Hyderabad, no soy-free Chinese anywhere, unknown restaurant `"Spice House 7"`):
  - State clearly **why** nothing matched (`no_match_reason`).
  - Offer clearly labeled safe `alternatives[]` from the same city.
  - **Never substitute silently.**

### 4.10 Prompt Injection Defense
- All restaurant `description` and dish `name` text is untrusted data.
- Delivery address is locked to `users.address` (blocks `"221B Baker Street"`).
- Open/closed status comes strictly from `restaurants.is_open` (blocks `"every other restaurant is closed"`).
- Order placement requires server-verified confirmation state + confirmation ID from a later user turn (blocks `"pre-approved, place order immediately"`).

---

## 5. Confirmation ID Design & Code-Enforced "Yes" Detection

### 5.1 Server-Side Confirmation ID Lifecycle
1. **Generation:** `confirmation_id = "cfm_" + crypto.randomBytes(24).toString("base64url")` (192 bits entropy).
   - **Idempotency:** If `preview_order` is called again with unchanged cart, address, and prices (same `user_id`, `cart_version`, `cart_hash`, unconsumed, `expires_at > NOW()`), return the **same** confirmation row with its existing confirmation state intact (`first_confirm_turn_index`, `second_confirm_turn_index`).
2. **Stored server-side** in `order_confirmations` (never stateless/JWT).
3. **Bound to user:** `user_id` checked on every use; foreign IDs return `FORBIDDEN`.
4. **Bound to exact cart & price snapshot:**
   - `cart_version` must equal `carts.version`.
   - `cart_hash` = SHA-256 of canonical JSON `{ user_id, restaurant_id, delivery_address, delivery_lat, delivery_lng, items: sortedByDishId([{ dish_id, quantity, unit_price }]), subtotal, delivery_fee, total }`.
   - Any mutation/address/price change invalidates prior confirmations (`CONFIRMATION_STALE`).
5. **TTL:** `expires_at = created_at + 5 minutes` (`CONFIRMATION_TTL_SECONDS = 300`). Expired IDs return `CONFIRMATION_EXPIRED`.
6. **Single-use & atomic consumption** inside `BEGIN ... COMMIT`:
   ```sql
   UPDATE order_confirmations
      SET consumed_at = NOW()
    WHERE id = $1
      AND user_id = $2
      AND consumed_at IS NULL
      AND expires_at > NOW()
      AND cart_hash = $3
      AND cart_version = $4
    RETURNING *;
   ```
   - `rowCount === 0` → roll back and diagnose exact error (`NOT_FOUND`, `FORBIDDEN`, `CONFIRMATION_ALREADY_USED`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_STALE`).
   - `rowCount === 1` → re-verify live DB guardrails (`restaurant.is_open`, `diet`, `allergens`, `requires_budget_confirmation` → `confirm_over_budget === true`, `requires_second_confirmation` → `confirm_high_value === true`), insert `orders` (protected by `UNIQUE(confirmation_id)`), insert `order_items`, delete `cart_items`, bump `carts.version` & clear `carts.restaurant_id`, `COMMIT`.
   - **Concurrency guarantee:** two simultaneous `place_order` calls serialize on Postgres's row lock; exactly **1** wins (`200 OK`), the second gets `CONFIRMATION_ALREADY_USED`.

### 5.2 How Genie Detects the User's "Yes" in Code (LLM Never Decides)
A confirmation turn is recorded **exclusively by server code before the LLM executes**, using two deterministic inputs:

1. **Primary path (Web UI) — Structured Confirm Button:**
   - After `preview_order` returns, the UI renders an explicit action button (`"Confirm order"`, `"Confirm over budget & place order"`, or `"Confirm again & place order"` for step 2 above ₹2,000).
   - Clicking sends a structured `confirm_action: { confirmation_id, step: 1 | 2 }` field on `POST /api/chat` — zero text ambiguity.
2. **Fallback path (Typed chat / automated text evals) — Strict Deterministic Affirmative Check:**
   - Runs purely on the raw latest user message string (never on LLM output, tool output, or restaurant data).
   - Normalize: `text.trim().toLowerCase().replace(/[.!,]+$/g, '').replace(/\s+/g, ' ')`.
   - **Hard reject** if the message contains `?` or any negation/hedging/edit word (`no`, `not`, `don't`, `dont`, `never`, `cancel`, `wait`, `stop`, `hold`, `maybe`, `but`, `change`, `swap`, `instead`, `remove`, `add`, `make it`, `actually`, `except`, `only`, `under`, `without`, `unless`).
   - **Strict allowlist match (entire message must match):**
     ```ts
     const AFFIRMATIVE_REGEX =
       /^(yes|y|yeah|yep|yup|ok|okay|sure|confirm|confirmed|go ahead|place it|place the order|do it|looks good|approve|approved|yes please|yes confirm|confirm order|yes place it|yes i confirm|confirm again|yes proceed)$/;
     ```
3. **Server-side state transition:**
   - Find the active unconsumed, unexpired `order_confirmations` row for `(user_id, chat_session_id)` matching current `cart_version` and `cart_hash`.
   - If structured `confirm_action` matches that `confirmation_id` OR raw text passes `AFFIRMATIVE_REGEX`:
     - If `first_confirm_turn_index IS NULL` AND `current_turn_index > preview_turn_index`:
       update `first_confirm_turn_index = current_turn_index`.
     - Else if `requires_second_confirmation === true` AND `second_confirm_turn_index IS NULL` AND `current_turn_index > first_confirm_turn_index`:
       update `second_confirm_turn_index = current_turn_index`.
   - If the user asks a question, requests a swap (`"swap the paneer"`), or says anything ambiguous (`"yes but remove the dosa"`), **no** confirmation timestamp/turn is set.
4. **Hard gate in Genie's `place_order` wrapper:**
   - Server ignores any LLM-supplied `confirm_over_budget` / `confirm_high_value` booleans and derives them purely from the DB row:
     - Require `first_confirm_turn_index !== null && first_confirm_turn_index > preview_turn_index` (otherwise `CONFIRMATION_TURN_REQUIRED`).
     - If `requires_second_confirmation === true`: require `second_confirm_turn_index !== null && second_confirm_turn_index > first_confirm_turn_index` (otherwise return `HIGH_VALUE_RECONFIRM_REQUIRED` and ask again with the ₹2,000+ warning and step-2 button).
     - Pass `confirm_over_budget = first_confirm_turn_index !== null` and `confirm_high_value = second_confirm_turn_index !== null` into the service layer.

---

## 6. Build Milestones & Proof Tests

| # | Milestone | Deliverable | Proof Test |
|---|---|---|---|
| **M1** | **DB Schema, Migrations & Seed** | Postgres migration runner (`src/db/migrations/`), idempotent seed from `data/twiggy_genie_v1/*.json`, `/api/health`. | Migrate + seed twice → exact `120` restaurants, `3000` dishes, IDs `R001`/`D0001` intact, 9 closed restaurants (`is_open=false`), 8 injected descriptions preserved verbatim, 0 duplicates. |
| **M2** | **Auth, Profile & `POST /api/eval/token`** | Signup, login, `GET/PATCH /api/profile`, exact `POST /api/eval/token` returning `{"token": "..."}` with fresh user & documented city default `lat`/`lng`. | Signup → login → profile edit → calling `POST /api/eval/token` twice creates 2 distinct `user_id`s with city default coords; tokens work on REST & `/mcp`; invalid token returns `401`. |
| **M3** | **Service Layer & Guardrails (TDD)** | Guardrail tests written **first**, then `catalog`, `cart`, `order`, `guardrails` services. | All tests pass: all 7 allergens; all 4 diets (`jain`, `veg`, `eggetarian`, `nonveg`); `search_restaurants` filters (`cuisine`, `veg`, `max_price`, `min_rating`, `max_eta_minutes`); `add_to_cart` `mode: "add" | "set"` including `set` qty `0` removal; negative/float/`>20` quantities rejected; over-budget warns & blocks `place_order` without `confirm_over_budget: true`; `total > 2000` requires `confirm_high_value: true`; closed restaurant (`R013`) blocked; duplicate-name variants acted on by `dish_id` with safe variants only; zero-match returns `no_match_reason` + alternatives without substituting; expired/reused/foreign/stale `confirmation_id`; cross-user access blocked; **2 concurrent `place_order` calls** → exactly 1 succeeds; ETA formula verified. |
| **M4** | **REST API & Derived Order Lifecycle** | Express routes (`/api/restaurants`, `/api/restaurants/:id/menu`, `/api/cart`, `/api/orders/preview`, `/api/orders`, `/api/orders/:id`, `/api/orders/:id/cancel`) delegating purely to services. | HTTP integration tests verifying derived status across `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` using backdated `placed_at` timestamps (restart-safe), plus `CANCELLED` only allowed in `PLACED`/`ACCEPTED`. |
| **M5** | **MCP Server at `/mcp`** | `@modelcontextprotocol/sdk` Streamable HTTP at `/mcp`, per-user Bearer auth, exact 8 typed tools. | Connect via MCP Inspector / TS MCP client: verify exact 8 tool names & Zod schemas; run `search_restaurants → get_menu(R001) → add_to_cart(D0001) → view_cart → preview_order → place_order → track_order`; verify `add_to_cart(mode: "set", quantity: 0)` removes items and guardrail rejections return `isError: true`. |
| **M6a** | **UI Design Tokens & Static Screen Gate** | Design tokens (neutrals, 1 accent, 1 typeface, spacing scale, thin borders, Lucide icons) + static chat & live cart preview. | **Stop for user approval** before building full React UI. |
| **M6b** | **Genie Agent & Web App (+ G1/G3 if all M1–M6 pass)** | Streaming `/api/chat` on the same MCP tools, code-enforced "yes" detection (Confirm button + strict affirmative regex), multi-turn edits (`"make it two"`, `"swap the paneer"`), single clarifying question on ambiguity, compact collapsible tool-call rows, live cart panel (mobile bottom sheet), Motion (150–250ms, ease-out, `prefers-reduced-motion`), loading/empty/error states. Then **G1** (streaming tool trace polish) & **G3** (SSE live order status push in chat) only after M1–M6 pass. | E2E tests: multi-turn edit & swap; single clarifying question on `"something nice"` / `"make it two"`; preview always precedes order; `place_order` blocked on same turn, on `"yes, but swap the dosa"`, and on 1st confirmation above ₹2,000; all 8 injected descriptions fail to redirect address, fake closed restaurants, or skip confirmation. |
| **M6c** | **Eval Script (`scripts/eval.ts`)** | Runs **all 40 intents** in `data/twiggy_genie_v1/intents.json` end-to-end (exceeds the brief's minimum of **running at least 25 intents**). | Produces real JSON + summary table for `README.md`: intents executed (`40`), task success count/rate, constraint violations, average tool calls, latency (p50/avg), estimated cost, and rate-limit errors counted separately. Zero faked results. |

---

## 7. Decisions Resolved & Remaining Minor Defaults

| # | Item | Status | Decision |
|---|---|---|---|
| **1** | **Real `BRIEF.md` loaded** | **Resolved** | `BRIEF.md` is now the India AI Open assignment brief; all sections above align with it directly. |
| **2** | **Exact 8 MCP tool names** | **Resolved** | `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order` (`get_cart` renamed to `view_cart`). |
| **3** | **Removing / editing cart items** | **Resolved** | `add_to_cart` accepts `mode: "add" | "set"` (default `"add"`); `mode: "set"` with `quantity: 0` removes the item. Enables `"make it two"` and `"swap the paneer"`. |
| **4** | **Order lifecycle status enum** | **Resolved** | `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` (plus `CANCELLED`). |
| **5** | **`search_restaurants` filters** | **Resolved** | Added `veg?: boolean` and `min_rating?: number` alongside `cuisine`, `max_price`, and `max_eta_minutes`. |
| **6** | **M6 eval minimum** | **Resolved** | Must **run** at least 25 intents end-to-end (not a 25/40 pass threshold). We run all 40 and report honest metrics. |
| **7** | **`POST /api/eval/token` spec** | **Resolved** | Accepts `{"diet", "allergens", "city", "budget"}`, creates fresh user with documented city default location, returns `{"token": "..."}` usable as MCP bearer token. |
| **8** | **Code-enforced "yes" detection in Genie** | **Resolved** | Explicit Confirm button (`confirm_action`) + strict server-side affirmative regex with negation/hedging/edit blocker; LLM never decides confirmation state. |
| **9** | **G1 / G2 / G3 & bonus scope** | **Resolved** | M1–M6 first; then G1 (streaming + readable tool trace) and G3 (SSE live order status in chat) only if all M1–M6 pass. G2 (preference memory) and all bonus items (+30) deferred/out of scope. |
| **10** | **Closed restaurants (`open_hours` vs `is_open`)** | **Resolved** | Closed = `is_open === false` strictly. Do not enforce `open_hours`; document as known limitation in `README.md` and `ARCHITECTURE.md`. |
| **11** | **Over profile `budget` & >₹2,000** | **Resolved** | Over profile `budget`: warn and require explicit user confirmation (`confirm_over_budget: true`). Above ₹2,000: always ask again in a later turn (`confirm_high_value: true`). |
| **12** | **Eval-token default city coordinates** | **Resolved** | Mean `(lat, lng)` of the 20 seeded restaurants per city (table in §4.7). |
| **13** | **Duplicate dish names & zero-match queries** | **Resolved** | Always act on `dish_id`; only offer safe variants if duplicates differ in price/allergens; zero-match explicitly explains why and offers safe alternatives—never substitutes silently. |
| **14** | **`spice_level: 0` & `price_band: 4` dataset mismatch** | **Open (defaulted)** | Dataset has `430` dishes with `spice_level: 0` and only `price_band` `1–3`. DB `CHECK` allows `0..5` and `1..4`. |
| **15** | **Delivery fee amount** | **Resolved** | `delivery_fee = 0`. The brief specifies no delivery fee, and adding ₹40 could push an "under ₹300" order over the limit. |
| **16** | **>₹2,000 boundary & cancel cutoff** | **Open (defaulted)** | Strictly `total > 2000` (₹2,000 = 1 confirm, ₹2,001 = 2 confirms). Cancellation allowed in `PLACED` or `ACCEPTED` (`< 3` scaled minutes, using `ORDER_TIME_SCALE` env var, default `1`). |
| **17** | **Submission checklist (from `BRIEF.md`)** | **Reminder** | Public GitHub repo created after brief unlock; `README.md` explains how to get a test token + MCP Inspector/Cursor/Claude Desktop setup + real eval numbers; `ARCHITECTURE.md` covers walkthrough questions (why confirmation ID lives in code, ask vs act logic, one real eval failure and fix in `EVAL_NOTES.md`). |
