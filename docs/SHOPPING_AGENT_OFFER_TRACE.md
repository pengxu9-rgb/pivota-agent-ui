# Shopping Agent offer measurement

Internal US canary only. Requires the Shopping Agent discovery changes in #519 and a gateway exposing `POST /shopping-agent/offer-trace`. The browser sends small observations to the same-origin `POST /api/shopping/offer-trace`. This integration has no authority to create orders, initiate payments or report verified sales. Every observation from this build is marked `is_test=true` by the server.

## Controller sequence

1. Leave all flags unset until the backend migration, backend observation receiver, gateway and UI changes have passed review. Use test credentials and keep Shop Pay and live checkout flags unchanged.
2. Build the tester UI with `NEXT_PUBLIC_SHOPPING_AGENT_OFFER_TRACE_ENABLED=1`. Set `SHOPPING_AGENT_OFFER_TRACE_ENABLED=1` on the UI server and gateway. Set the same `SHOPPING_AGENT_OFFER_TRACE_SECRET` on those two servers. Provision separate `SHOPPING_AGENT_OFFER_TRACE_ALIAS_KEY` and `SHOPPING_AGENT_OFFER_TRACE_CANARY_KEY` on the UI server. Use three independent random keys of 32–128 base64url characters. Only the feature flag belongs in the client build.
3. Production requests require a US buyer market, same-origin fetch from `https://agent.pivota.cc`, the pinned `https://gateway.pivota.cc` upstream and a signed tester cookie. For logged-in observations, configure `ACCOUNTS_UPSTREAM_BASE=https://api.pivota.cc/accounts`. A development loopback test requires explicit loopback gateway and accounts bases and a matching loopback Origin and Host. Local development skips the tester cookies.
4. In an isolated tester browser provision two host-only Secure SameSite Strict cookies for up to 900 seconds. Set the readable marker `pv_offer_trace_enabled=1` at path `/` to avoid traffic from other browsers. Set the HttpOnly cookie `__Secure-pv_offer_trace` at path `/api/shopping/offer-trace`. Its value is `v1.<issued>.<nonce>.<mac>` using a ten-digit Unix timestamp in seconds, 16 random bytes in lowercase hex, and the lowercase hex HMAC-SHA256 of `pivota-shopping:v1:canary|v1.<issued>.<nonce>` under the literal canary key. Only trusted controller tooling issues these credentials. The marker grants no access. The Shopify discovery tester cookie has separate scope and signing.
5. Inspect HTTP status and restricted test counts. A 202 confirms the gateway accepted that batch. A 403, timeout or failed batch leaves the UI usable. No analytics failures initiate checkout retries. Deactivate the UI server flag for rollback and remove the tester cookies.

## What to verify

| Test | Expected observations |
|---|---|
| Signed checkout URL or malformed link | No observation and no discovery lookup |
| Plain HTTPS product link on a /products/ path with optional variant | One external request, no URL or identifier. Existing unsupported checkout response remains in place |
| Search, refine and compare | Reuse the intent for continuing goals. A new goal receives a new request ID. Distinct delivery and render events identify ranked offers. React remounts do not inflate renders |
| Open a Shopify listing | Preserve the attributed URL. An outbound event shares the transient card reference. No seller selection or order is inferred |
| Choose seller A, then seller B, then Buy on B | Separate selected actions. B points at A. The checkout start references B. Opening details and automatic defaults create no selection |
| Buy a default offer | One selection and one start after the existing purchase guards pass. Never count a seller redirect as payment |
| Change variant, price, quantity, user or market before order submission | Omit any stale association. Multi-item, resume, token and unacknowledged paths skip direct-order metadata |

## Data boundaries

Requests and actions use opaque UUIDs. Matching context stays in tab memory for at most 15 minutes of use. Existing search, product evidence and checkout flows stay independent. Only accepted reports can emit delivery. A render means the comparison component committed to the DOM, with no viewability or purchase claim. Up to twelve new ranked cards per batch are observed. Browser requests strip the referrer and send SHA-256 digests for allowlisted internal catalog IDs. The server applies a second, field-separated HMAC. Shopify cards use a fresh random reference per presentation. No raw product URL, title, prompt, UID or catalog payload goes to the trace receiver.

The proxy resolves a signed-in account via `/accounts/auth/me` using only the accounts cookie. It derives `actor_alias` as lowercase HMAC-SHA256 of `pivota-shopping:v1:actor|<verified account id>` with the alias key. Guest events omit the alias. Rotating this key changes aliases and requires controller coordination. The gateway receives no browser credentials. Never enable body logging.

Direct Buy in this UI opens the existing legacy order screen. Only the exact same single-item purchase after both selection and checkout acknowledgement may include `order.metadata.offer_trace` with request ID, selected action ID and entry mode. Treat this client metadata as advisory. The authenticated AgenPaz purchase endpoint owns financial attribution. A reload, blocked telemetry, cart checkout or third-party redirect can leave the order unattributed. The local AgenPaz fixture is separate and excluded. Verify authoritative bindings through independent provider and merchant evidence before counting a conversion.

Run `npm test -- src/features/shopping src/app/api/shopping src/app/shoppingLink src/features/pdp/containers src/app/products src/components/order src/components/chat` and `node_modules/.bin/tsc --noEmit`.
