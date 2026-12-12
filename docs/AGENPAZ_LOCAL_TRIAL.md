# Shopping Agent and AgenPaz checkout trial

The US trial has two entry points. The shopper can supply the sample product link directly or select a result from Pivota catalog search. Both paths use the same purchase and hand off to the existing AgenPaz page. All identities, store responses, consent versions, payment authorization and receipts are synthetic. No order is sent to a real store.

## Run the local checks

Use Node 24 and dependencies from the lockfile. Run these checks from the UI repository.

```sh
npm test -- src/app/ops/agenpaz src/app/api/ops/agenpaz
npx tsc --noEmit
npm run lint
```

For the browser exercise, use the internal Shopping Agent trial kit. It includes the cross-repository bridge, a disposable checkout database and the test fixtures. The launcher generates a temporary secret, extracts pinned commits and starts three listeners on 127.0.0.1. From the unpacked kit use the backend test Python environment with UI and gateway dependencies installed.

```sh
python launch-shopping.py --ui "$UI" --gateway "$GATEWAY" --backend "$BACKEND"
```

1. Open http://127.0.0.1:40112/ in a private browser profile. Select **Use sample link**, then **Send**. Alternatively, select **Open AgenPaz trial** and **Pivota catalog** to exercise search. Keep each scenario in a separate browser profile.
2. Choose **Order confirmed** or **Payment without order**. Select **Preview item**. Check two Blue items at $23.25 each. **Start checkout** displays the gateway's branded chat card. Its public description contains the store and quantity. The checkout amount is still being calculated.
3. Open **Sample shipping details**. Select **Review your purchase on AgenPaz**. In the new tab the gateway serves its existing buyer UI. Use the test terms, the provided synthetic contact and the simulated saved card. Never supply real personal or payment data. The terms links are dummy destinations.
4. Check the maximum of $63.48 before approving. The payment provider reply is simulated after the buyer explicitly accepts and confirms the card. No provider page or biometric challenge is exercised. A completed order has a $51.49 total. A payment without a store order stays under review.
5. Return to Shopping Agent. It checks status when the tab becomes visible. **Refresh status** and reload must preserve the result without a new approval option. Ctrl+C stops the launcher and discards the data.

## How the card works

The server fetches public Open Graph metadata without a fragment. Only the known title, store, item count and branded image on the pinned local buyer origin are permitted. Clicking the card submits a same-origin form with the synthetic intent. The server checks the signed session and redirects the browser to the local buyer page. The private buyer token travels in the fragment. It is never part of the Shopping Agent card, history of chat messages or status JSON. Preview metadata cannot authorize a purchase.

The kit verifies the gateway-issued HTTPS test link and signs a local link for that same parent and synthetic user. Real integrations deliver the original complete signed URL to the authorized buyer. Do not re-sign it or replace its origin.

## Boundaries

The screens require development and explicit public opt-in. The handler separately requires server opt-in, a fresh secret, distinct ports and the matching loopback origin. Production must return 404 for GET /ops/agenpaz and POST /api/ops/agenpaz, even with the flags set. In trial mode cart, embed, chat and normal checkout entry points are suppressed on these screens. Outside trial mode ordinary shopping remains unchanged.

Keep the kit local. It does not provide production authentication, merchant coverage, payment certification, settlement, refunds or durable recovery. Do not expose it to partners, enter credentials, or connect the fixtures to payment providers.

## Saved-card exercise

This separate development mode replaces the hosted trial screen locally. It reuses Shopping Agent's trial home and the [AgenPaz lockup](https://github.com/pengxu9-rgb/PIVOTA-Agent/blob/f67f134289b4e65fa5718a5ab818b16d0de63141/src/agenpas/assets/agenpaz-lockup-light.svg) for an embedded review. It never opens the hosted approval page or calls an Evonet, merchant or payment endpoint. The link and catalog choices select a single hardcoded US fixture. The extra verification screen simulates a challenge without requesting a passkey.

With Node 24, installed UI dependencies, Python 3.11+ and the companion backend checkout containing `scripts/saved_card_trial.py`, run this from the UI repo on macOS or Linux.

```sh
python3 scripts/run_saved_card_trial.py --backend /path/to/pivota-backend
```

The launcher stages both committed HEADs in a temporary directory with a random test secret. It removes the storefront's remote font import from the disposable copy. It binds the UI and fixture to 127.0.0.1 on ports 40162 and 41766. Override them with `--port` and `--fixture-port`. Do not reuse these flags, credentials or session logic in a deployed service.

1. Open http://127.0.0.1:40162/ in a fresh private browser session. Use the sample link and Send, or open the trial and choose Pivota catalog.
2. Choose a scenario and review the seller, variant, quantity, full USD 51.49 quote, address and saved test card. Only the explicit confirmation button advances the review. The quote expires in five minutes. You may also cancel.
3. Expect one of five results. A match finishes the test, a challenge waits for a second test action, a price change stops before simulated payment, a decline creates no order and a missing receipt stays on hold. Refresh and reload should keep terminal actions closed.
4. Use a separate private browser profile for each case. Ctrl+C stops both processes and discards the session state.

The fixture cookie only distinguishes test browsers. Production still needs authenticated buyer evidence, a fresh enforceable merchant quote, durable single-use consumption and written confirmation of the applicable partner program. A typed reply, card choice or matching review digest alone cannot authorize a transaction.
