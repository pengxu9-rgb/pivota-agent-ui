# US Shopping Agent discovery

The ordinary chat page can now compare Pivota results with Shopify Global Catalog listings on the first page. The parser and named-product safeguards apply independently of the optional provider. No public partner API, checkout, trial or payment settings change.

## Controller rollout

1. Leave both provider flags unset for the first release. Check that both prompts in the table below send the same full name to Pivota. The UI and gateway can land independently.
2. Review the gateway's `docs/shopping-agent-discovery.md` for the catalog client, shared quota, sandbox exclusions and runtime prerequisites. Configure the **same** high-entropy 32–128 character base64url `SHOPPING_AGENT_DISCOVERY_SECRET` on the two servers using a secret manager. Keep credentials out of browser variables and request logs.
3. After approval, enable `SHOPPING_AGENT_SHOPIFY_DISCOVERY_ENABLED=1` on the gateway, then `SHOPPING_AGENT_DISCOVERY_ENABLED=1` on the agent UI for an internal US canary. Select the restricted audience described below. Both flags are server-side. The UI accepts the production origin https://agent.pivota.cc and targets https://gateway.pivota.cc. Development loopback tests require a matching loopback Origin and Host and an explicit loopback `SHOP_UPSTREAM_API_URL`.
4. Check the browser response on `/api/shopping/discovery` for a successful US result. A working Pivota fallback alone cannot prove the provider works. Exercise provider failure and a non-US market. For rollback unset the UI flag first, then the gateway flag.

## Tester access

For the internal rollout set the UI server’s `SHOPPING_AGENT_DISCOVERY_AUDIENCE=canary`. Use a separate random `SHOPPING_AGENT_DISCOVERY_CANARY_KEY` of 32–128 base64url characters. Missing or invalid audience settings block the public host. `us-public` is a separate, explicit choice for a later approved US rollout.

The controller provisions a short-lived cookie in an isolated tester browser through trusted automation. No web endpoint issues it. Use the production host `agent.pivota.cc` with the cookie name `__Secure-pv_discovery`, path `/api/shopping/discovery`, Secure, HttpOnly, SameSite Strict, no Domain and a maximum age of 900 seconds. The value is `v1.<iat>.<nonce>.<mac>`. Use a ten-digit Unix time in seconds and 16 random bytes in lowercase hex for the nonce. The MAC is lowercase hex HMAC-SHA256 over the UTF-8 string `agent.pivota.cc|shopping-discovery|v1.<iat>.<nonce>` with the literal UTF-8 value of the canary key. Never log the key or cookie. Test that a fresh browser without that cookie cannot reach the provider. Development loopback tests skip the audience requirement.

## Verification

| Input or fixture | Expected outcome |
|---|---|
| Supergoop Unseen Sunscreen SPF 50 | Full title retained. Exclude PLAY, body and wrong SPF. |
| Find Supergoop Unseen Sunscreen SPF 50 | Same retrieval and matching as the bare name. |
| Supergoop Unseen Sunscreen SPF 50 1.7 fl oz | Retrieve by name and enforce size separately. Exclude 0.5 fl oz. Surface missing evidence explicitly. |
| Empty index and matching Shopify variant | Show the attributed merchant link and an unverified listing. No synthetic internal PDP or checkout. |
| Twelve unrelated results before an exact result | Rank all source candidates before display limits. |
| Outage, timeout or quota refusal | Continue with the usable provider. |
| Pasted product or checkout URL | Neither catalog receives the link. Keep the existing link response. |
| A market other than US | Keep the existing internal catalog path. |

Use `npm test -- src/features/shopping src/app/api/shopping src/store/chatStore src/components/chat` for the repeatable fixture tests. For a live comparison, use authorized US product searches and record top-one product match, variant conflicts, listings missing size or price, provider success and latency separately. No live offer or payment has been verified by fixture tests.

## Data boundaries

The UI sends only the product query, US market and an optional validated size to the gateway. The size guides variant ordering before the result limit. Only the query and US market context go to the second provider. Buyer identity, conversation, payment and authorization data are excluded. The private gateway and Next.js route enforce independent input limits. An empty response, timeout or disabled provider never enables an alternate checkout.

Treat Shopify results as transient discovery evidence. The UI preserves the returned merchant URL and variant reference, never saves these cards to a list or browser storage, and stops displaying them after ten minutes. Comparisons keep the original numbered set. Mixed or constrained lists suppress internal-only pagination. Products with unknown evidence remain unverified.

Follow the [Shopify catalog usage guidelines](https://shopify.dev/docs/agents/catalog#usage-guidelines). Keep this integration in the first-party shopping experience. Obtain permission before reusing data in a persistent index or distributing listings to other agents. Seller confirmation of the exact option, current price, stock and an authenticated handoff remain separate requirements before AgenPaz.
