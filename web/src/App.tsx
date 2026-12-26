import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  AnimatePresence,
  motion,
  useReducedMotion,
} from "motion/react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  CircleHelp,
  Clock3,
  LoaderCircle,
  LogOut,
  MapPin,
  Minus,
  Plus,
  RotateCcw,
  ShoppingBag,
  Trash2,
  Utensils,
  X,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import {
  api,
  type CartSnapshot,
  type ChatEvent,
  type ChatMessage,
  type ChatToolCall,
  type OrderPreview,
  type TrackedOrder,
  type UserProfile,
} from "./api.js";
import { hideDishIds } from "./chatText.js";

const CITIES = ["Bengaluru", "Chennai", "Delhi", "Hyderabad", "Mumbai", "Pune"];

type ProfileDraft = {
  city: string;
  address: string;
  diet: UserProfile["diet"];
  allergens: string;
  budget: string;
};

function getPreviewFromHistory(messages: ChatMessage[]): OrderPreview | null {
  let latestPreview: OrderPreview | null = null;
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      const output = call.output as
        | { ok?: boolean; confirmation_id?: string; order?: TrackedOrder }
        | null;
      if (call.name === "preview_order" && output?.ok && output.confirmation_id) {
        latestPreview = output as OrderPreview;
      } else if (call.name === "place_order" && output?.ok && output.order) {
        latestPreview = null;
      }
    }
  }
  return latestPreview;
}

function normalizeTrackedOrder(value: unknown): TrackedOrder | null {
  if (!value || typeof value !== "object") return null;
  const record = value as { order?: TrackedOrder; id?: string; status?: string };
  const order = record.order ?? (record as TrackedOrder);
  return order.id && order.status ? order : null;
}

function AuthScreen({
  onAuthenticated,
  initialError = "",
}: {
  onAuthenticated: (token: string, user: UserProfile) => void;
  initialError?: string;
}) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState(CITIES[0]);
  const [diet, setDiet] = useState<UserProfile["diet"]>("veg");
  const [allergens, setAllergens] = useState("");
  const [budget, setBudget] = useState("");
  const [error, setError] = useState(initialError);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    try {
      const result =
        mode === "login"
          ? await api.login({ email, password })
          : await api.signup({
              email,
              password,
              name,
              city,
              diet,
              allergens: allergens
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean),
              budget: budget ? Number(budget) : null,
            });
      onAuthenticated(result.token, result.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not authenticate.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page">
      <section aria-labelledby="auth-title" className="auth-card">
        <div className="auth-brand">
          <span className="auth-brand-mark">
            <Utensils aria-hidden="true" size={18} />
          </span>
          <span>Twiggy Genie</span>
        </div>
        <p className="eyebrow">FOOD THAT FITS YOU</p>
        <h1 id="auth-title">
          {mode === "login" ? "Welcome back" : "Create your account"}
        </h1>
        <p className="auth-description">
          {mode === "login"
            ? "Sign in to pick up where you left off."
            : "Set your city and food preferences to get started."}
        </p>

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        <form className="auth-form" onSubmit={submit}>
          {mode === "signup" && (
            <>
              <label className="field">
                Name
                <input
                  autoComplete="name"
                  maxLength={100}
                  onChange={(event) => setName(event.target.value)}
                  required
                  value={name}
                />
              </label>
              <div className="auth-grid">
                <label className="field">
                  City
                  <select
                    onChange={(event) => setCity(event.target.value)}
                    value={city}
                  >
                    {CITIES.map((item) => (
                      <option key={item}>{item}</option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  Diet
                  <select
                    onChange={(event) =>
                      setDiet(event.target.value as UserProfile["diet"])
                    }
                    value={diet}
                  >
                    <option value="veg">Vegetarian</option>
                    <option value="jain">Jain</option>
                    <option value="eggetarian">Eggetarian</option>
                    <option value="nonveg">Non-vegetarian</option>
                  </select>
                </label>
              </div>
              <label className="field">
                Allergens
                <input
                  onChange={(event) => setAllergens(event.target.value)}
                  placeholder="For example: peanut, shellfish"
                  value={allergens}
                />
              </label>
              <label className="field">
                Default budget (₹)
                <input
                  min="1"
                  onChange={(event) => setBudget(event.target.value)}
                  placeholder="No limit"
                  type="number"
                  value={budget}
                />
              </label>
            </>
          )}
          <label className="field">
            Email
            <input
              autoComplete="email"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </label>
          <label className="field">
            Password
            <input
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={mode === "signup" ? 8 : undefined}
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </label>
          <button className="btn btn-primary auth-submit" disabled={submitting}>
            {submitting && <LoaderCircle aria-hidden="true" className="spin" size={16} />}
            {mode === "login" ? "Sign in" : "Create account"}
          </button>
        </form>

        <p className="auth-toggle">
          {mode === "login" ? "New to Twiggy?" : "Already have an account?"}{" "}
          <button
            className="text-button"
            onClick={() => {
              setMode(mode === "login" ? "signup" : "login");
              setError("");
            }}
            type="button"
          >
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </section>
    </main>
  );
}

function ToolTrace({ calls }: { calls: ChatToolCall[] }) {
  const [expanded, setExpanded] = useState(false);
  const reduceMotion = Boolean(useReducedMotion());
  if (calls.length === 0) return null;
  const failed = calls.some((call) => !call.ok);

  return (
    <div className="tool-list">
      <div className="tool-row">
        <button
          aria-expanded={expanded}
          className="tool-row-btn"
          onClick={() => setExpanded(!expanded)}
          type="button"
        >
          <span className="tool-row-left">
            <span className={`tool-dot ${failed ? "err" : "ok"}`} />
            <span>
              {calls.length} tool {calls.length === 1 ? "call" : "calls"}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={expanded ? "rotate-icon" : ""}
            size={15}
          />
        </button>
        <AnimatePresence initial={false}>
          {expanded && (
            <motion.div
              animate={{ height: "auto", opacity: 1 }}
              className="tool-trace-content"
              exit={{ height: 0, opacity: 0 }}
              initial={{ height: 0, opacity: 0 }}
              transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
            >
              {calls.map((call, index) => (
                <details className="tool-detail" key={call.id ?? `${call.name}-${index}`}>
                  <summary>
                    <span className={`tool-dot ${call.ok ? "ok" : "err"}`} />
                    <span>{call.name}</span>
                    <span className="tool-result-label">
                      {call.ok ? "Complete" : "Needs attention"}
                    </span>
                  </summary>
                  <pre>{JSON.stringify({ input: call.input, output: call.output }, null, 2)}</pre>
                </details>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function PreviewCard({
  preview,
  step,
  busy,
  reduceMotion,
  onConfirm,
}: {
  preview: OrderPreview;
  step: 1 | 2;
  busy: boolean;
  reduceMotion: boolean;
  onConfirm: (step: 1 | 2) => void;
}) {
  return (
    <motion.section
      className="preview-card"
      initial={reduceMotion ? false : { opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
      aria-label="Order preview"
    >
      <div className="preview-header">
        <span>Order preview</span>
        <span className="preview-label">
          <Check aria-hidden="true" size={13} />
          Review before placing
        </span>
      </div>
      <div className="preview-restaurant">
        <span className="restaurant-name">{preview.restaurant.name}</span>
        <span className="restaurant-meta">{preview.restaurant.city}</span>
      </div>
      {preview.items.map((item) => (
        <div className="preview-line" key={item.dish_id}>
          <span>
            {item.quantity} × {item.name}
          </span>
          <span className="tabular">₹{item.line_total}</span>
        </div>
      ))}
      <div className="preview-line muted-line">
        <span>Delivery fee</span>
        <span className="tabular">₹{preview.pricing.delivery_fee}</span>
      </div>
      <div className="preview-total">
        <span>Total</span>
        <span className="tabular">₹{preview.pricing.total}</span>
      </div>
      <div className="preview-facts">
        <span>
          <Clock3 aria-hidden="true" size={14} />
          {preview.eta.total_minutes} min estimate
        </span>
        <span>
          <MapPin aria-hidden="true" size={14} />
          {preview.delivery_address}
        </span>
      </div>
      {preview.warnings.map((warning) => (
        <div className="preview-warning" key={warning.code}>
          <CircleHelp aria-hidden="true" size={15} />
          <span>{warning.message}</span>
        </div>
      ))}
      <button
        className="btn btn-primary confirm-button"
        disabled={busy}
        onClick={() => onConfirm(step)}
        type="button"
      >
        {busy ? (
          <LoaderCircle aria-hidden="true" className="spin" size={15} />
        ) : step === 2 ? (
          "Confirm again"
        ) : preview.requires_budget_confirmation ? (
          "Confirm over budget"
        ) : (
          "Confirm order"
        )}
      </button>
      <span className="confirmation-note">
        {step === 2
          ? "This higher-value order needs your confirmation in a separate turn."
          : "Your order is not placed until you confirm."}
      </span>
    </motion.section>
  );
}

function CartPanel({
  cart,
  token,
  address,
  busy,
  onCartChange,
  onError,
  onPreview,
  mobileOpen,
  onCloseMobile,
}: {
  cart: CartSnapshot | null;
  token: string;
  address: string;
  busy: boolean;
  onCartChange: (cart: CartSnapshot) => void;
  onError: (message: string) => void;
  onPreview: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}) {
  const [pendingDish, setPendingDish] = useState<string | null>(null);
  const reduceMotion = Boolean(useReducedMotion());

  async function setQuantity(dishId: string, quantity: number) {
    setPendingDish(dishId);
    onError("");
    try {
      const result =
        quantity === 0
          ? await api.removeCartItem(token, dishId)
          : await api.updateCartItem(token, dishId, quantity);
      onCartChange(result.cart);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Could not update the cart.");
    } finally {
      setPendingDish(null);
    }
  }

  const empty = !cart || cart.items.length === 0;
  return (
    <>
      {mobileOpen && (
        <button
          aria-label="Close cart"
          className="mobile-cart-backdrop"
          onClick={onCloseMobile}
          type="button"
        />
      )}
      <aside
        aria-label="Live cart"
        className={`cart-panel${mobileOpen ? " mobile-open" : ""}`}
      >
        <div className="cart-section cart-heading">
          <div>
            <div className="cart-title">
              <ShoppingBag aria-hidden="true" size={17} />
              <h2>Your cart</h2>
            </div>
            <p>One restaurant per order</p>
          </div>
          <div className="cart-heading-actions">
            <span className="item-count">
              {cart?.items.length ?? 0} {cart?.items.length === 1 ? "item" : "items"}
            </span>
            <button
              aria-label="Close cart"
              className="icon-btn cart-close"
              onClick={onCloseMobile}
              type="button"
            >
              <X aria-hidden="true" size={15} />
            </button>
          </div>
        </div>

        {empty ? (
          <div className="cart-empty">
            <ShoppingBag aria-hidden="true" size={22} />
            <strong>Your cart is empty</strong>
            <span>Ask Genie to find a dish that fits your preferences.</span>
          </div>
        ) : (
          <>
            <div className="cart-section restaurant-section">
              <span className="section-label">FROM</span>
              <div className="cart-restaurant">
                <div className="restaurant-avatar">
                  <Utensils aria-hidden="true" size={16} />
                </div>
                <div>
                  <strong>{cart.restaurant?.name}</strong>
                  <span>{cart.restaurant?.city}</span>
                </div>
              </div>
            </div>
            <motion.div
              className="cart-section cart-items-section"
              layout
              transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
            >
              <span className="section-label">ITEMS</span>
              <AnimatePresence initial={false}>
                {cart.items.map((item) => (
                  <motion.div
                    className="cart-item"
                    key={item.dish_id}
                    layout
                    initial={reduceMotion ? false : { opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: "auto" }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: reduceMotion ? 0 : 0.18, ease: "easeOut" }}
                  >
                    <div className="cart-item-copy">
                      <strong>{item.name}</strong>
                      <span>{item.dish_id}</span>
                      <span className="cart-item-price">₹{item.line_total}</span>
                    </div>
                    <div className="qty-controls">
                      <button
                        aria-label={`Decrease ${item.name} quantity`}
                        className="icon-btn"
                        disabled={pendingDish === item.dish_id}
                        onClick={() => setQuantity(item.dish_id, item.quantity - 1)}
                        type="button"
                      >
                        {item.quantity === 1 ? (
                          <Trash2 aria-hidden="true" size={13} />
                        ) : (
                          <Minus aria-hidden="true" size={13} />
                        )}
                      </button>
                      <span className="quantity">{item.quantity}</span>
                      <button
                        aria-label={`Increase ${item.name} quantity`}
                        className="icon-btn"
                        disabled={pendingDish === item.dish_id || item.quantity >= 20}
                        onClick={() => setQuantity(item.dish_id, item.quantity + 1)}
                        type="button"
                      >
                        <Plus aria-hidden="true" size={13} />
                      </button>
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
              {cart.guardrail_issues.map((issue) => (
                <div className="error-banner compact-error" key={`${issue.code}-${issue.dish_id}`}>
                  {issue.message}
                </div>
              ))}
              {cart.warnings.map((warning) => (
                <div className="preview-warning" key={warning.code}>
                  <CircleHelp aria-hidden="true" size={14} />
                  <span>{warning.message}</span>
                </div>
              ))}
            </motion.div>
            <div className="cart-section totals-section">
              <div className="total-line">
                <span>Subtotal</span>
                <span className="tabular">₹{cart.subtotal}</span>
              </div>
              <div className="total-line muted-line">
                <span>Delivery fee</span>
                <span className="tabular">₹{cart.delivery_fee}</span>
              </div>
              <div className="total-line grand-total">
                <strong>Total</strong>
                <strong className="tabular">₹{cart.total}</strong>
              </div>
              {cart.eta_minutes !== null && (
                <div className="cart-eta">
                  <Clock3 aria-hidden="true" size={15} />
                  <span>{cart.eta_minutes} min estimated delivery</span>
                </div>
              )}
              <button
                className="btn btn-primary cart-preview-button"
                disabled={busy || cart.guardrail_issues.length > 0}
                onClick={onPreview}
                type="button"
              >
                Review order
              </button>
            </div>
            <div className="cart-section delivery-section">
              <span className="section-label">DELIVER TO</span>
              <div className="delivery-address">
                <MapPin aria-hidden="true" size={15} />
                <span>{address}</span>
              </div>
            </div>
          </>
        )}
      </aside>
    </>
  );
}

function App() {
  const [token, setToken] = useState<string | null>(() =>
    sessionStorage.getItem("twiggy_token")
  );
  const [user, setUser] = useState<UserProfile | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [confirmedStep, setConfirmedStep] = useState<1 | 2 | null>(null);
  const [trackedOrder, setTrackedOrder] = useState<TrackedOrder | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loadingSession, setLoadingSession] = useState(false);
  const [error, setError] = useState("");
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [profileEditorOpen, setProfileEditorOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<ProfileDraft>({
    city: CITIES[0],
    address: "",
    diet: "veg",
    allergens: "",
    budget: "",
  });
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileEditorError, setProfileEditorError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  const reduceMotion = Boolean(useReducedMotion());

  useEffect(() => {
    if (!token) {
      setUser(null);
      setMessages([]);
      setCart(null);
      setSessionId(undefined);
      return;
    }
    let active = true;
    setLoadingSession(true);
    Promise.all([api.getProfile(token), api.getChatSession(token)])
      .then(([profile, session]) => {
        if (!active) return;
        setUser(profile.user);
        setSessionId(session.session_id);
        setMessages(session.messages);
        setCart(session.cart);
        setPreview(getPreviewFromHistory(session.messages));
      })
      .catch((err: unknown) => {
        if (!active) return;
        sessionStorage.removeItem("twiggy_token");
        setToken(null);
        setError(err instanceof Error ? err.message : "Could not load your account.");
      })
      .finally(() => {
        if (active) setLoadingSession(false);
      });
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({
      behavior: reduceMotion ? "instant" : "smooth",
      block: "end",
    });
  }, [messages, preview, busy, reduceMotion]);

  function updateOrder(value: unknown) {
    const order = normalizeTrackedOrder(value);
    if (!order) return;
    setTrackedOrder(order);
    if (order.status === "PLACED") {
      setPreview(null);
      setConfirmedStep(null);
    }
  }

  function handleEvent(event: ChatEvent, assistantId: string, calls: ChatToolCall[]) {
    if (event.type === "session") {
      setSessionId(event.session_id);
      if (event.confirmation_step) setConfirmedStep(event.confirmation_step);
      return;
    }
    if (event.type === "text-delta") {
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId
            ? { ...message, content: message.content + event.delta }
            : message
        )
      );
      return;
    }
    if (event.type === "tool-call") {
      calls.push({
        id: event.id,
        name: event.name,
        input: event.input,
        ok: false,
        output: null,
      });
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId ? { ...message, tool_calls: [...calls] } : message
        )
      );
      return;
    }
    if (event.type === "tool-result") {
      const index = calls.findIndex((call) => call.id === event.id);
      if (index >= 0) {
        calls[index] = {
          ...calls[index],
          ok: event.ok,
          output: event.output,
        };
      }
      const output = event.output as
        | { error?: { code?: string } }
        | null;
      if (output?.error?.code === "HIGH_VALUE_RECONFIRM_REQUIRED") {
        setConfirmedStep(1);
      }
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId ? { ...message, tool_calls: [...calls] } : message
        )
      );
      return;
    }
    if (event.type === "cart-update") {
      if (cart && cart.version !== event.cart.version) setPreview(null);
      setCart(event.cart);
      return;
    }
    if (event.type === "preview-update") {
      setPreview(event.preview);
      setConfirmedStep(null);
      return;
    }
    if (event.type === "order-update") {
      updateOrder(event.order);
      return;
    }
    if (event.type === "error") {
      setError(event.message);
      return;
    }
    if (event.type === "done") {
      const completedCalls = event.tool_calls;
      calls.splice(0, calls.length, ...completedCalls);
      setMessages((current) =>
        current.map((message) =>
          message.id === assistantId
            ? { ...message, content: event.text, tool_calls: completedCalls }
            : message
        )
      );
      setBusy(false);
    }
  }

  async function sendMessage(
    text: string,
    confirmAction?: { confirmation_id: string; step: 1 | 2 }
  ) {
    if (!token || !text.trim() || busy) return;
    const content = text.trim();
    const userMessage: ChatMessage = {
      id: `local_${crypto.randomUUID()}`,
      role: "user",
      content,
      tool_calls: [],
      turn_index: 0,
    };
    const assistantId = `local_${crypto.randomUUID()}`;
    setMessages((current) => [
      ...current,
      userMessage,
      {
        id: assistantId,
        role: "assistant",
        content: "",
        tool_calls: [],
        turn_index: 0,
      },
    ]);
    setDraft("");
    setError("");
    setBusy(true);
    const calls: ChatToolCall[] = [];

    try {
      await api.streamChat(
        token,
        {
          message: content,
          session_id: sessionId,
          confirm_action: confirmAction,
        },
        (event) => handleEvent(event, assistantId, calls)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your message.");
    } finally {
      setBusy(false);
    }
  }

  async function resetChat() {
    if (!token || busy) return;
    setError("");
    try {
      const result = await api.resetChat(token);
      setSessionId(result.session_id);
      setMessages([]);
      setPreview(null);
      setConfirmedStep(null);
      setTrackedOrder(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start a new chat.");
    }
  }

  async function signOut() {
    if (!token) return;
    let signOutError = "";
    try {
      await api.logout(token);
    } catch (err) {
      signOutError =
        err instanceof Error ? err.message : "The server could not revoke this session.";
    } finally {
      sessionStorage.removeItem("twiggy_token");
      setToken(null);
      setUser(null);
      setError(signOutError);
    }
  }

  if (!token || !user) {
    return (
      <AuthScreen
        initialError={error}
        onAuthenticated={(newToken, profile) => {
          sessionStorage.setItem("twiggy_token", newToken);
          setError("");
          setUser(profile);
          setToken(newToken);
        }}
      />
    );
  }

  function toggleProfileEditor() {
    if (!user) return;
    if (profileEditorOpen) {
      setProfileEditorOpen(false);
      return;
    }
    setProfileDraft({
      city: user.city,
      address: user.address,
      diet: user.diet,
      allergens: user.allergens.join(", "),
      budget: user.budget === null ? "" : String(user.budget),
    });
    setProfileEditorError("");
    setProfileEditorOpen(true);
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || !user) return;
    setProfileEditorError("");
    setProfileSaving(true);
    let profileSaved = false;
    try {
      const cityChanged = profileDraft.city !== user.city;
      const patch: Parameters<typeof api.updateProfile>[1] = {
        city: profileDraft.city,
        diet: profileDraft.diet,
        allergens: profileDraft.allergens
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean),
        budget: profileDraft.budget.trim() ? Number(profileDraft.budget) : null,
      };
      if (!cityChanged) patch.address = profileDraft.address.trim();

      const result = await api.updateProfile(token, patch);
      profileSaved = true;
      setUser(result.user);
      setProfileDraft({
        city: result.user.city,
        address: result.user.address,
        diet: result.user.diet,
        allergens: result.user.allergens.join(", "),
        budget: result.user.budget === null ? "" : String(result.user.budget),
      });
      setPreview(null);
      setConfirmedStep(null);

      const refreshedCart = await api.getCart(token);
      setCart(refreshedCart.cart);
      setProfileEditorOpen(false);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not save your profile.";
      setProfileEditorError(
        profileSaved
          ? `Profile saved, but the cart could not be refreshed: ${message}`
          : message
      );
    } finally {
      setProfileSaving(false);
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <Utensils aria-hidden="true" className="brand-icon" size={19} />
          <span>Twiggy Genie</span>
        </div>
        <div className="topbar-right">
          <div className="profile-settings">
            <button
              aria-controls="profile-editor"
              aria-expanded={profileEditorOpen}
              aria-label={`Edit profile, city ${user.city}`}
              className="profile-pill profile-trigger"
              disabled={profileSaving || busy}
              onClick={toggleProfileEditor}
              type="button"
            >
              <MapPin aria-hidden="true" size={14} />
              {user.city}
            </button>
            <button
              aria-controls="profile-editor"
              aria-expanded={profileEditorOpen}
              aria-label={`Edit profile, diet ${user.diet}`}
              className="profile-pill profile-trigger profile-diet"
              disabled={profileSaving || busy}
              onClick={toggleProfileEditor}
              type="button"
            >
              {user.diet}
            </button>
            {profileEditorOpen && (
              <form
                aria-label="Edit food profile"
                className="profile-editor"
                id="profile-editor"
                onSubmit={(event) => void saveProfile(event)}
              >
                <div className="profile-editor-heading">
                  <strong>Edit food profile</strong>
                  <button
                    aria-label="Close profile editor"
                    className="icon-btn"
                    disabled={profileSaving}
                    onClick={() => setProfileEditorOpen(false)}
                    type="button"
                  >
                    <X aria-hidden="true" size={14} />
                  </button>
                </div>
                <div className="profile-editor-grid">
                  <label className="field">
                    City
                    <select
                      onChange={(event) => {
                        const city = event.target.value;
                        setProfileDraft((current) => ({
                          ...current,
                          city,
                          address: city === user.city ? user.address : "",
                        }));
                      }}
                      value={profileDraft.city}
                    >
                      {CITIES.map((city) => (
                        <option key={city} value={city}>
                          {city}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    Diet
                    <select
                      onChange={(event) =>
                        setProfileDraft((current) => ({
                          ...current,
                          diet: event.target.value as UserProfile["diet"],
                        }))
                      }
                      value={profileDraft.diet}
                    >
                      <option value="jain">Jain</option>
                      <option value="veg">Vegetarian</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-vegetarian</option>
                    </select>
                  </label>
                </div>
                <label className="field">
                  Delivery address
                  <input
                    disabled={profileDraft.city !== user.city}
                    onChange={(event) =>
                      setProfileDraft((current) => ({
                        ...current,
                        address: event.target.value,
                      }))
                    }
                    placeholder={
                      profileDraft.city !== user.city
                        ? "Uses the new city default"
                        : "Delivery address"
                    }
                    required={profileDraft.city === user.city}
                    value={profileDraft.address}
                  />
                </label>
                {profileDraft.city !== user.city && (
                  <p className="profile-editor-note">
                    Changing the city applies its default address and coordinates.
                  </p>
                )}
                <label className="field">
                  Allergens
                  <input
                    onChange={(event) =>
                      setProfileDraft((current) => ({
                        ...current,
                        allergens: event.target.value,
                      }))
                    }
                    placeholder="Comma-separated, e.g. peanut, shellfish"
                    value={profileDraft.allergens}
                  />
                </label>
                <label className="field">
                  Budget (₹)
                  <input
                    min="1"
                    onChange={(event) =>
                      setProfileDraft((current) => ({
                        ...current,
                        budget: event.target.value,
                      }))
                    }
                    placeholder="No limit"
                    step="1"
                    type="number"
                    value={profileDraft.budget}
                  />
                </label>
                {profileEditorError && (
                  <div className="error-banner compact-error" role="alert">
                    {profileEditorError}
                  </div>
                )}
                <div className="profile-editor-actions">
                  <button
                    className="btn btn-sm"
                    disabled={profileSaving}
                    onClick={() => setProfileEditorOpen(false)}
                    type="button"
                  >
                    Cancel
                  </button>
                  <button
                    className="btn btn-primary btn-sm"
                    disabled={profileSaving}
                    type="submit"
                  >
                    {profileSaving && (
                      <LoaderCircle
                        aria-hidden="true"
                        className="spin"
                        size={14}
                      />
                    )}
                    Save profile
                  </button>
                </div>
              </form>
            )}
          </div>
          {user.budget !== null && (
            <span className="profile-pill profile-budget">Budget ₹{user.budget}</span>
          )}
          <button
            aria-label="Start a new chat"
            className="btn btn-sm"
            disabled={busy}
            onClick={resetChat}
            title="New chat"
            type="button"
          >
            <RotateCcw aria-hidden="true" size={14} />
          </button>
          <button
            aria-label="Sign out"
            className="btn btn-sm"
            onClick={signOut}
            title="Sign out"
            type="button"
          >
            <LogOut aria-hidden="true" size={14} />
          </button>
        </div>
      </header>

      <div className="workspace">
        <section aria-label="Genie conversation" className="chat-column">
          <div className="chat-scroll">
            <div aria-live="polite" className="chat-inner">
              <div className="conversation-heading">
                {!loadingSession && (
                  <span className="session-status">
                    <span className="status-dot" />
                    {busy ? "Genie is thinking" : "Ready when you are"}
                  </span>
                )}
              </div>

              {loadingSession && (
                <div className="loading-state" role="status">
                  <LoaderCircle aria-hidden="true" className="spin" size={18} />
                  Loading your chat…
                </div>
              )}

              {!loadingSession && messages.length === 0 && (
                <div className="empty-chat">
                  <p>Tell Genie what you’re in the mood for.</p>
                  <div className="starter-grid">
                    {[
                      "Find a vegetarian meal under ₹400",
                      "Show me mild Jain-friendly options",
                      "Find something without peanuts",
                    ].map((suggestion) => (
                      <button
                        className="btn suggestion-button"
                        disabled={busy}
                        key={suggestion}
                        onClick={() => void sendMessage(suggestion)}
                        type="button"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {messages.map((message) => {
                if (!message.content && message.tool_calls.length === 0) return null;
                return (
                  <motion.article
                    className={`msg-row ${message.role}`}
                    key={message.id}
                    layout
                    initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.18, ease: "easeOut" }}
                  >
                    {message.role === "user" ? (
                      <>
                        <div className="msg-bubble user">{message.content}</div>
                        <span className="message-time">You</span>
                      </>
                    ) : (
                      <>
                        <div className="assistant-intro">
                          <span className="assistant-mark">
                            <Utensils aria-hidden="true" size={14} />
                          </span>
                          <span>Genie</span>
                        </div>
                        <ToolTrace calls={message.tool_calls} />
                        {message.content && (
                          <div className="msg-bubble assistant">
                            <ReactMarkdown>{hideDishIds(message.content)}</ReactMarkdown>
                          </div>
                        )}
                      </>
                    )}
                  </motion.article>
                );
              })}

              {preview && (
                <PreviewCard
                  busy={busy}
                  reduceMotion={reduceMotion}
                  onConfirm={(step) =>
                    void sendMessage("yes", {
                      confirmation_id: preview.confirmation_id,
                      step,
                    })
                  }
                  preview={preview}
                  step={
                    preview.requires_second_confirmation && confirmedStep === 1
                      ? 2
                      : 1
                  }
                />
              )}

              {trackedOrder && (
                <motion.section
                  aria-live="polite"
                  className="order-status-card"
                  initial={reduceMotion ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.18, ease: "easeOut" }}
                >
                  <div>
                    <span className="section-label">ORDER STATUS</span>
                    <strong>{trackedOrder.status.replaceAll("_", " ")}</strong>
                  </div>
                  <span className="order-reference">{trackedOrder.id}</span>
                </motion.section>
              )}

              {error && (
                <div className="error-banner chat-error" role="alert">
                  <span>{error}</span>
                  <button
                    aria-label="Dismiss error"
                    className="icon-btn"
                    onClick={() => setError("")}
                    type="button"
                  >
                    <X aria-hidden="true" size={14} />
                  </button>
                </div>
              )}

              {busy && (
                <div className="thinking-indicator" role="status">
                  <LoaderCircle aria-hidden="true" className="spin" size={15} />
                  <span>Working through your request…</span>
                </div>
              )}
              <div ref={bottomRef} />
            </div>
          </div>

          <form
            className="composer-wrap"
            onSubmit={(event) => {
              event.preventDefault();
              void sendMessage(draft);
            }}
          >
            <div className="composer-form">
              <label className="sr-only" htmlFor="message">
                Message Genie
              </label>
              <input
                className="composer-input"
                disabled={busy || loadingSession}
                id="message"
                onChange={(event) => setDraft(event.target.value)}
                placeholder="Ask Genie to find or change something…"
                value={draft}
              />
              <button
                aria-label="Send message"
                className="btn btn-primary composer-send"
                disabled={busy || loadingSession || !draft.trim()}
                type="submit"
              >
                {busy ? (
                  <LoaderCircle aria-hidden="true" className="spin" size={17} />
                ) : (
                  <ArrowUp aria-hidden="true" size={17} />
                )}
              </button>
            </div>
            <p className="composer-caption">
              Genie checks your preferences and asks before placing an order.
            </p>
          </form>
        </section>

        <CartPanel
          address={user.address}
          busy={busy}
          cart={cart}
          mobileOpen={mobileCartOpen}
          onCartChange={(nextCart) => {
            if (cart && cart.version !== nextCart.version) setPreview(null);
            setCart(nextCart);
          }}
          onCloseMobile={() => setMobileCartOpen(false)}
          onError={setError}
          onPreview={() => {
            setMobileCartOpen(false);
            void sendMessage("Please review my cart and show me the order preview.");
          }}
          token={token}
        />
      </div>

      <button
        aria-expanded={mobileCartOpen}
        className="mobile-cart-bar"
        onClick={() => setMobileCartOpen(!mobileCartOpen)}
        type="button"
      >
        <span>
          <ShoppingBag aria-hidden="true" size={15} />
          {cart?.items.length ?? 0} items · ₹{cart?.total ?? 0}
        </span>
        <span>{mobileCartOpen ? "Close cart" : "View cart"}</span>
      </button>
    </main>
  );
}

export default App;
