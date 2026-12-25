-- 001_initial_schema.sql
-- Twiggy Genie core schema (matches PLAN.md §1 and dataset fields verbatim)

CREATE TABLE IF NOT EXISTS users (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  name           TEXT NOT NULL,
  city           TEXT NOT NULL,
  address        TEXT NOT NULL,
  lat            DOUBLE PRECISION NOT NULL,
  lng            DOUBLE PRECISION NOT NULL,
  diet           TEXT NOT NULL DEFAULT 'nonveg'
                 CHECK (diet IN ('jain', 'veg', 'eggetarian', 'nonveg')),
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  budget         INTEGER CHECK (budget IS NULL OR budget > 0),
  is_eval        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id             TEXT PRIMARY KEY,
  token_hash     TEXT NOT NULL UNIQUE,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_eval        BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at     TIMESTAMPTZ NOT NULL,
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auth_tokens_user ON auth_tokens(user_id);

CREATE TABLE IF NOT EXISTS restaurants (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  city           TEXT NOT NULL,
  cuisine        TEXT NOT NULL,
  description    TEXT NOT NULL,
  lat            DOUBLE PRECISION NOT NULL,
  lng            DOUBLE PRECISION NOT NULL,
  rating         DOUBLE PRECISION NOT NULL CHECK (rating >= 0 AND rating <= 5),
  open_hours     TEXT NOT NULL,
  is_open        BOOLEAN NOT NULL,
  price_band     INTEGER NOT NULL CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_open ON restaurants(city, is_open);
CREATE INDEX IF NOT EXISTS idx_restaurants_cuisine ON restaurants(cuisine);
CREATE INDEX IF NOT EXISTS idx_restaurants_rating ON restaurants(rating);

CREATE TABLE IF NOT EXISTS dishes (
  id             TEXT PRIMARY KEY,
  restaurant_id  TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           TEXT NOT NULL,
  veg_type       TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly  BOOLEAN NOT NULL,
  spice_level    INTEGER NOT NULL CHECK (spice_level BETWEEN 0 AND 5),
  allergens      TEXT[] NOT NULL DEFAULT '{}',
  price          INTEGER NOT NULL CHECK (price > 0),
  prep_minutes   INTEGER NOT NULL CHECK (prep_minutes > 0),
  rating         DOUBLE PRECISION NOT NULL CHECK (rating >= 0 AND rating <= 5)
);
CREATE INDEX IF NOT EXISTS idx_dishes_restaurant ON dishes(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dishes_veg_jain ON dishes(veg_type, jain_friendly);
CREATE INDEX IF NOT EXISTS idx_dishes_allergens ON dishes USING GIN(allergens);

CREATE TABLE IF NOT EXISTS carts (
  user_id        TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id  TEXT REFERENCES restaurants(id),
  version        INTEGER NOT NULL DEFAULT 0,
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cart_items (
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  dish_id        TEXT NOT NULL REFERENCES dishes(id),
  quantity       INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  added_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, dish_id)
);

CREATE TABLE IF NOT EXISTS order_confirmations (
  id                           TEXT PRIMARY KEY,
  user_id                      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id                TEXT NOT NULL REFERENCES restaurants(id),
  cart_version                 INTEGER NOT NULL,
  cart_hash                    TEXT NOT NULL,
  subtotal                     INTEGER NOT NULL,
  delivery_fee                 INTEGER NOT NULL DEFAULT 0,
  total                        INTEGER NOT NULL,
  prep_minutes                 INTEGER NOT NULL,
  travel_minutes               INTEGER NOT NULL,
  eta_minutes                  INTEGER NOT NULL,
  delivery_address             TEXT NOT NULL,
  delivery_lat                 DOUBLE PRECISION NOT NULL,
  delivery_lng                 DOUBLE PRECISION NOT NULL,
  requires_budget_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
  requires_second_confirmation BOOLEAN NOT NULL,
  chat_session_id              TEXT,
  preview_turn_index           INTEGER,
  first_confirm_turn_index     INTEGER,
  second_confirm_turn_index    INTEGER,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at                   TIMESTAMPTZ NOT NULL,
  consumed_at                  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_confirmations_user_active
  ON order_confirmations(user_id, expires_at) WHERE consumed_at IS NULL;

CREATE TABLE IF NOT EXISTS orders (
  id                     TEXT PRIMARY KEY,
  user_id                TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id          TEXT NOT NULL REFERENCES restaurants(id),
  confirmation_id        TEXT NOT NULL UNIQUE REFERENCES order_confirmations(id),
  subtotal               INTEGER NOT NULL,
  delivery_fee           INTEGER NOT NULL DEFAULT 0,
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
CREATE INDEX IF NOT EXISTS idx_orders_user_placed ON orders(user_id, placed_at DESC);

CREATE TABLE IF NOT EXISTS order_items (
  order_id           TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id            TEXT NOT NULL REFERENCES dishes(id),
  dish_name_snapshot TEXT NOT NULL,
  unit_price         INTEGER NOT NULL,
  quantity           INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  PRIMARY KEY (order_id, dish_id)
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  turn_index     INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id             TEXT PRIMARY KEY,
  session_id     TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  turn_index     INTEGER NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content        TEXT NOT NULL,
  tool_calls     JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id, created_at);
