# Twiggy Genie

Twiggy Genie is a single-service food ordering prototype: Express serves the commerce API, the authenticated Streamable HTTP MCP endpoint, Genie chat, and the built React client. The catalogue is seeded from the provided dataset and business rules are enforced by the shared service layer.

## Requirements

- Node.js 24+
- PostgreSQL (Neon is supported)
- An API key for one configured provider if you want to use Genie chat (`google`, `groq`, `openai`, or `openrouter`)

## Local setup

In PowerShell:

```powershell
Copy-Item .env.example .env
```

Set `DATABASE_URL` and, for Genie responses, the provider key matching `LLM_PROVIDER`. Then initialize the database and start the API:

```powershell
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

In a second terminal, start the Vite development client:

```powershell
npm run dev:client
```

The client runs at `http://localhost:5173` and proxies API and MCP requests to Express at `http://localhost:3000`. For a production-style local run, use `npm run build` followed by `npm start`; Express then serves the built client and API from one process.

## Authentication and test tokens

The app supports email/password signup and login. Automated or MCP testing can create a fresh eval user with:

```http
POST /api/eval/token
Content-Type: application/json

{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}
```

The response body is exactly `{"token":"..."}`. Send it as `Authorization: Bearer <token>` to authenticated REST and MCP requests. Eval users receive the documented city-center default address and coordinates.

## MCP

- Streamable HTTP endpoint: `http://localhost:3000/mcp`
- Authentication: `Authorization: Bearer <token>` using a token created above
- Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`

For MCP Inspector or another remote Streamable HTTP client, configure the endpoint URL and bearer header in that client's transport settings. `place_order` requires the server-side, unexpired confirmation created by `preview_order`.

## Evaluation

Run the full set of 40 sample intents against the local chat API:

```powershell
npm run eval
```

`npm run eval -- --limit 5` runs a smaller development batch. The full command uses one fresh eval profile per intent, streams through `/api/chat`, records task checks, tool calls, latency, token usage, and rate-limit errors, and removes its temporary users afterward. It writes the actual run to [`eval-results/latest.json`](./eval-results/latest.json). This sends the supplied intent text to the provider configured in `.env`.

To estimate USD cost, set both `EVAL_INPUT_COST_PER_MILLION_USD` and `EVAL_OUTPUT_COST_PER_MILLION_USD` to the rates for the configured model. If those rates are not supplied, the report leaves cost unestimated rather than guessing. The eval output is the source of truth; task failures and rate limits are reported as observed.

### Current status

- The first 40-intent attempt returned no model responses because `gemini-2.5-flash` is no longer available to new users. That run reported no rate-limit errors, so it is not evidence of an API-quota failure or a Genie-quality score.
- The default is now `gemini-3.5-flash-lite`, following the provider's error guidance. A live one-intent smoke run with that model returned a response and passed all of its checks. The current [`eval-results/latest.json`](./eval-results/latest.json) contains that smoke run: 1/1 intent passed, with zero unmet expectations and zero rate-limit errors.
- The full 40-intent evaluation has not been rerun with the updated model. M6 is therefore still incomplete; the smoke run does not meet the required 25-intent minimum. When provider access is available, run `npm run eval` and use the resulting full-run metrics as the M6 result.
- [`EVAL_NOTES.md`](./EVAL_NOTES.md) records the model failure, the change made, and the follow-up smoke-test result.

## Validation

```powershell
npm test
npm run build
```

Latest local verification: `npm test` passed all 26 tests across 6 files, and `npm run build` passed the server, client, and eval-runner type checks plus the Vite production build. These checks do not replace the outstanding full provider-backed evaluation.

## Known limitation

Restaurant availability is enforced strictly from `is_open === false`. `open_hours` is returned as catalogue metadata but is not checked against wall-clock time.

## Project screenshots to add manually

Save screenshots under `docs/screenshots/` and insert each image with the suggested Markdown link:

1. **Authentication and preferences** — show the sign-in or account-creation screen and the diet/allergen/budget fields. Save as `01-auth.png`; insert with `![Twiggy Genie sign-in and profile setup](docs/screenshots/01-auth.png)`.
2. **Genie conversation** — show a natural-language request and a grounded assistant response. Save as `02-genie-chat.png`; insert with `![Genie chat](docs/screenshots/02-genie-chat.png)`.
3. **Tool trace** — expand the compact tool-call row to show tool names and results. Save as `03-tool-trace.png`; insert with `![Genie tool trace](docs/screenshots/03-tool-trace.png)`.
4. **Order preview and confirmation** — show itemized total, delivery address, warnings if applicable, and the explicit confirmation action before placement. Save as `04-order-confirmation.png`; insert with `![Order preview and confirmation](docs/screenshots/04-order-confirmation.png)`.
5. **Live cart layout** — capture the desktop side panel and the mobile bottom sheet (two images: `05-cart-desktop.png` and `06-cart-mobile.png`). Insert with `![Desktop live cart](docs/screenshots/05-cart-desktop.png)` and `![Mobile cart sheet](docs/screenshots/06-cart-mobile.png)`.
6. **Order tracking and evaluation** — show an order status in the chat and the final real evaluation summary from `eval-results/latest.json`. Save as `07-order-and-eval.png`; insert with `![Order tracking and evaluation](docs/screenshots/07-order-and-eval.png)`.

Use seeded sample data or test accounts, and make sure screenshots contain no API keys, bearer tokens, or real personal information.
