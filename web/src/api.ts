export type Diet = "jain" | "veg" | "eggetarian" | "nonveg";

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number | null;
  is_eval: boolean;
}

export interface CartItem {
  dish_id: string;
  name: string;
  unit_price: number;
  quantity: number;
  line_total: number;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  allergens: string[];
  prep_minutes: number;
}

export interface CartSnapshot {
  restaurant: {
    id: string;
    name: string;
    city: string;
    is_open: boolean;
  } | null;
  items: CartItem[];
  version: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  prep_minutes: number | null;
  travel_minutes: number | null;
  eta_minutes: number | null;
  requires_budget_confirmation: boolean;
  requires_second_confirmation: boolean;
  warnings: Array<{ code: string; message: string }>;
  guardrail_issues: Array<{ code: string; message: string; dish_id?: string }>;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  cart_version: number;
  restaurant: { id: string; name: string; city: string };
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
  }>;
  pricing: {
    subtotal: number;
    delivery_fee: number;
    total: number;
    currency: "INR";
    user_budget: number | null;
  };
  eta: { prep_minutes: number; travel_minutes: number; total_minutes: number };
  delivery_address: string;
  requires_budget_confirmation: boolean;
  requires_second_confirmation: boolean;
  warnings: Array<{ code: string; message: string }>;
  next_step: string;
}

export interface TrackedOrder {
  id: string;
  status:
    | "PLACED"
    | "ACCEPTED"
    | "PREPARING"
    | "OUT_FOR_DELIVERY"
    | "DELIVERED"
    | "CANCELLED";
  restaurant: { id: string; name: string; city: string };
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
  }>;
  pricing: { subtotal: number; delivery_fee: number; total: number };
  delivery_address: string;
  placed_at: string;
  estimated_delivered_at: string;
  minutes_elapsed?: number;
  minutes_remaining?: number;
  timeline?: Array<{ status: string; reached: boolean; at: string | null }>;
}

export interface ChatToolCall {
  id?: string;
  name: string;
  input: unknown;
  ok: boolean;
  output: unknown;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls: ChatToolCall[];
  turn_index: number;
  created_at?: string;
}

export type ChatEvent =
  | {
      type: "session";
      session_id: string;
      turn_index: number;
      confirmation_step?: 1 | 2 | null;
    }
  | { type: "text-delta"; delta: string }
  | { type: "tool-call"; id: string; name: string; input: unknown }
  | { type: "tool-result"; id: string; name: string; ok: boolean; output: unknown }
  | { type: "cart-update"; cart: CartSnapshot }
  | { type: "preview-update"; preview: OrderPreview }
  | { type: "order-update"; order: unknown }
  | { type: "error"; code: string; message: string }
  | {
      type: "done";
      text: string;
      tool_calls: ChatToolCall[];
      usage: { inputTokens: number; outputTokens: number; totalTokens: number };
    };

async function apiFetch<T>(
  path: string,
  token: string | null,
  init?: RequestInit
): Promise<T> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(path, { ...init, headers });
  const data = (await res.json()) as T & {
    ok?: boolean;
    error?: { message?: string };
  };
  if (!res.ok) {
    throw new Error(data.error?.message || `Request failed (${res.status})`);
  }
  return data;
}

async function consumeSse<T>(
  response: Response,
  onEvent: (event: T) => void
): Promise<void> {
  if (!response.body) {
    throw new Error("The server did not provide a response stream.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const consumeBlock = (block: string) => {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (data) onEvent(JSON.parse(data) as T);
  };

  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value, { stream: !done });
    let boundary = buffer.search(/\r?\n\r?\n/);
    while (boundary >= 0) {
      const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)?.[0] ?? "\n\n";
      consumeBlock(buffer.slice(0, boundary));
      buffer = buffer.slice(boundary + separator.length);
      boundary = buffer.search(/\r?\n\r?\n/);
    }
    if (done) break;
  }
  if (buffer.trim()) consumeBlock(buffer);
}

export const api = {
  signup: (body: {
    email: string;
    password: string;
    name: string;
    city: string;
    diet: Diet;
    allergens: string[];
    budget: number | null;
  }) => apiFetch<{ ok: true; token: string; user: UserProfile }>("/api/auth/signup", null, {
    method: "POST",
    body: JSON.stringify(body),
  }),

  login: (body: { email: string; password: string }) =>
    apiFetch<{ ok: true; token: string; user: UserProfile }>("/api/auth/login", null, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  logout: (token: string) =>
    apiFetch<{ ok: true }>("/api/auth/logout", token, { method: "POST" }),

  evalToken: (body: {
    diet: Diet;
    allergens: string[];
    city: string;
    budget?: number | null;
  }) =>
    apiFetch<{ token: string }>("/api/eval/token", null, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getProfile: (token: string) =>
    apiFetch<{ ok: true; user: UserProfile }>("/api/profile", token),

  updateProfile: (
    token: string,
    patch: Partial<Pick<UserProfile, "name" | "city" | "address" | "diet" | "allergens" | "budget">>
  ) =>
    apiFetch<{ ok: true; user: UserProfile }>("/api/profile", token, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  getChatSession: (token: string, sessionId?: string) =>
    apiFetch<{
      ok: true;
      session_id: string;
      turn_index: number;
      messages: ChatMessage[];
      cart: CartSnapshot;
    }>(
      `/api/chat/session${sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : ""}`,
      token
    ),

  streamChat: async (
    token: string,
    body: {
      message: string;
      session_id?: string;
      confirm_action?: { confirmation_id: string; step: 1 | 2 };
    },
    onEvent: (event: ChatEvent) => void
  ) => {
    const response = await fetch("/api/chat", {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const data = (await response.json()) as {
        error?: { message?: string };
      };
      throw new Error(data.error?.message || `Chat request failed (${response.status})`);
    }
    await consumeSse(response, onEvent);
  },

  resetChat: (token: string) =>
    apiFetch<{ ok: true; session_id: string }>("/api/chat/reset", token, {
      method: "POST",
    }),

  getCart: (token: string) =>
    apiFetch<{ ok: true; cart: CartSnapshot }>("/api/cart", token),

  updateCartItem: (token: string, dishId: string, quantity: number) =>
    apiFetch<{ ok: true; cart: CartSnapshot }>(
      `/api/cart/items/${encodeURIComponent(dishId)}`,
      token,
      {
        method: "PATCH",
        body: JSON.stringify({ quantity }),
      }
    ),

  removeCartItem: (token: string, dishId: string) =>
    apiFetch<{ ok: true; cart: CartSnapshot }>(
      `/api/cart/items/${encodeURIComponent(dishId)}`,
      token,
      {
        method: "DELETE",
      }
    ),

  previewOrder: (token: string) =>
    apiFetch<OrderPreview>("/api/orders/preview", token, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  listOrders: (token: string) =>
    apiFetch<{ ok: true; orders: TrackedOrder[] }>("/api/orders", token),

  trackOrder: (token: string, orderId: string) =>
    apiFetch<{ ok: true; order: TrackedOrder }>(
      `/api/orders/${encodeURIComponent(orderId)}`,
      token
    ),

  cancelOrder: (token: string, orderId: string) =>
    apiFetch<{ ok: true; status: "CANCELLED" }>(
      `/api/orders/${encodeURIComponent(orderId)}/cancel`,
      token,
      {
        method: "POST",
        body: JSON.stringify({ reason: "Cancelled by user" }),
      }
    ),

};
