# US Shopping Agent discovery

The ordinary chat page can now compare Pivota results with Shopify Global Catalog listings on the first page. The parser and named-product safeguards apply independently of the optional provider. No public partner API, checkout, trial or payment settings change.

## Controller rollout

1. Leave both provider flags unset for the first release. Check that both prompts in the table below send the same full name to Pivota. The UI and gateway can land independently.
2. Review the gateway's `docs/shopping-agent-discovery.md` for the catalog client, shared quota, sandbox exclusions and runtime prerequisites. Configure the **same** high-entropy 32–128 character base64url `SHOPPING_AGENT_DISCOVERY_SECRET` on the two servers using a secret manager. Keep credentials out of browser variables and request logs.
3. After approval, enable `SHOPPING_AGENT_SHOPIFY_DISCOVERY_ENABLED=1` on the gateway, then `SHOPPING_AGENT_DISCOVERY_ENABLED=1` on the agent UI for an internal US canary. Both flags are server-side. The UI accepts the production origin https://agent.pivota.cc and targets https://gateway.pivota.cc. Development loopback tests require a matching loopback Origin and Host and an explicit loopback `SHOP_UPSTREAM_API_URL`.
4. Check the browser response on `/api/shopping/discovery` for a successful US result. A working Pivota fallback alone cannot prove the provider works. Exercise provider failure and a non-US market. For rollback unset the UI flag first, then the gateway flag.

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

Only the product query and US market go to the second provider. Buyer identity, conversation, payment and authorization data are excluded. The private gateway and Next.js route enforce independent input limits. An empty response, timeout or disabled provider never enables an alternate checkout.

Treat Shopify results as transient discovery evidence. The UI preserves the returned merchant URL and variant reference, never saves these cards to a list or browser storage, and stops displaying them after ten minutes. Comparisons keep the original numbered set. Mixed or constrained lists suppress internal-only pagination. Products with unknown evidence remain unverified.

Follow the [Shopify catalog usage guidelines](https://shopify.dev/docs/agents/catalog#usage-guidelines). Keep this integration in the first-party shopping experience. Obtain permission before reusing data in a persistent index or distributing listings to other agents. Seller confirmation of the exact option, current price, stock and an authenticated handoff remain separate requirements before AgenPaz.
