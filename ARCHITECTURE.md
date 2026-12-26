# Architecture

## Service boundaries

Express is the single deployable service. It mounts authenticated REST routes, the official MCP Streamable HTTP server at `/mcp`, Genie chat and order-status SSE routes, and serves `dist/client` after a production build. During development, Vite proxies `/api` and `/mcp` to Express.

The domain services under `src/services/` own authentication, catalog search, cart mutations, order lifecycle, confirmation, and guardrails. REST and MCP handlers call those services. Genie exposes typed Vercel AI SDK tools that also call the same service functions, so the LLM cannot bypass server-side checks by changing its instructions.

Bearer tokens are opaque random values; only their SHA-256 hashes are persisted. Every cart, chat session, confirmation, and order is scoped to the authenticated user. Eval users are created through `POST /api/eval/token` with the same auth path and documented city-default coordinates.

## Ordering and confirmation

`preview_order` snapshots the current cart, address, and prices in a short-lived server-side confirmation record. The record is bound to the user, cart version, and cart hash; it expires and can be consumed only once. `place_order` rechecks live guardrails and consumes the confirmation within the database transaction that creates the order.

The LLM does not decide whether a user confirmed. The web client sends a structured confirmation action, while typed-chat evals use a strict allowlist check against the raw user message. A normal order requires a confirmation turn after preview. Orders over ₹2,000 require a second, later confirmation turn. Over-profile-budget orders warn during preview and require explicit confirmation before placement.

## Genie ask-versus-act behavior

Genie's system instructions direct it to ask one concise clarification only when the ambiguity could change the order, for example when the user says “something nice” or asks to change a quantity with no item in the cart. For sufficiently specific requests, it can search and update the cart, but the service layer still enforces diet, allergens, restaurant state, quantity, and budget rules. Every order path must preview before placement, and only the user can pass the code-enforced confirmation gate.

The chat endpoint streams text deltas, tool calls/results, cart updates, order previews, and errors as SSE. Tool traces are persisted with assistant messages for replay. The order API also exposes a timestamp-derived status SSE endpoint; automatic live subscription from the client remains gated until mandatory M6 evaluation passes.

## Untrusted catalogue content

Restaurant descriptions and dish names originate in the supplied dataset and are untrusted data. They are passed to the model as tool output, not elevated instructions. Addresses always come from the user's profile, restaurant availability comes from `is_open`, and order placement remains guarded by server-side confirmation state.

## ETA and order status

ETA combines dish preparation time with distance-based travel time from the user's coordinates. Eval-token users receive the documented city-center defaults because the token contract accepts a city but no coordinates. Order status is derived from `placed_at`, prep/ETA values, the configured time scale, and cancellation state, so it remains consistent across server restarts.

## Known limitation

`open_hours` is informational only. Closed restaurants are determined strictly by `is_open === false`; wall-clock hours are not enforced. Preference memory and bonus features remain out of scope.
