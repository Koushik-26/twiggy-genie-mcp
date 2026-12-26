# Twiggy Genie

## About

Twiggy Genie is an AI food-ordering assistant with a React chat interface, Express API, and authenticated MCP tools.
It supports restaurant discovery, cart management, order confirmation, and tracking.

Live URL: `https://twiggy-genie-mcp-m281.onrender.com`

## Setup

Requirements: Node.js 24+ and PostgreSQL (Neon is supported).

Copy `.env.example` to `.env`. Set `DATABASE_URL`, `LLM_PROVIDER`, `LLM_MODEL`, and the matching provider key: `GOOGLE_GENERATIVE_AI_API_KEY`, `GROQ_API_KEY`, `OPENAI_API_KEY`, or `OPENROUTER_API_KEY`. `PORT`, `ORDER_TIME_SCALE`, `CONFIRMATION_TTL_SECONDS`, `EVAL_INPUT_COST_PER_MILLION_USD`, and `EVAL_OUTPUT_COST_PER_MILLION_USD` are optional.

```powershell
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

In another terminal, run the web client with `npm run dev:client`. Run the test suite with:

```powershell
npm test
```

## Test token and MCP

Create a test token:

```http
POST http://localhost:3000/api/eval/token
Content-Type: application/json

{"diet":"veg","allergens":["peanut"],"city":"Bengaluru"}
```

The response contains a bearer token: `{"token":"..."}`.

MCP uses Streamable HTTP at `http://localhost:3000/mcp`. Send `Authorization: Bearer <token>` with MCP requests. Available tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

## Eval results

Latest full run from `eval-results/latest.json` (40 intents):

| Metric | Result |
| --- | ---: |
| Task success | 31 / 40 (77.5%) |
| Unmet expectations | 9 |
| Constraint violations | 7 |
| Rate-limit errors | 0 |
| Average / p50 latency | 7.383 s / 6.786 s |
| Estimated cost | $0.1719553 |

Main failures: 3 missing or over-budget totals, 2 missing previews or premature placements, 2 missing refusals or alternatives, 1 diet mismatch, and 1 missed high-value reconfirmation.

## Screenshots

**01. Sign up**

![Sign up](docs/screenshots/01-signup.png)

**02. Successful tool calls**

![Successful tool calls](docs/screenshots/02-tool-calls.png)

**03. Cart**

![Adding items to the cart](docs/screenshots/03-cart.png)

**04. Order confirmation**

![Confirming the order](docs/screenshots/04-confirm.png)

**05. Order placed**

![Order placed](docs/screenshots/05-order-placed.png)
