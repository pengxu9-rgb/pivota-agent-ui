# Shopping Agent checkout trial

The internal US exercise covers a shopper pasting a sample product link, reviewing a selected variant and quantity, starting checkout, approving a simulated amount and checking the outcome. It requires no catalog recommendation. It never charges a payment method or places a real order. It runs only in development.

## Run the local checks

Install dependencies from the lockfile with Node 24 and run the following from the UI repository.

```sh
npm test -- src/app/ops/agenpaz src/app/api/ops/agenpaz
npx tsc --noEmit
npm run lint
```

For the full browser exercise, use the internal Shopping Agent trial kit with the reviewed backend and gateway revisions. The kit contains the cross-repository bridge, a disposable checkout database and synthetic store, identity and payment fixtures. The launcher creates a fresh session secret, extracts the pinned commits into temporary directories and starts both listeners on 127.0.0.1. From the unpacked kit, use the backend test Python environment and local repositories with UI and gateway dependencies installed.

```sh
python launch-shopping.py --ui "$UI" --gateway "$GATEWAY" --backend "$BACKEND"
```

1. Open http://127.0.0.1:40112/ in a new private browser. Select **Use sample link**, then **Send**. Pasting the exact sample link has the same effect. Free text is disabled in this mode.
2. Select **Order confirmed**, then **Preview item**. Confirm two Blue items at $23.25 each. Select **Start checkout**. Check the per-purchase approval limit of $63.48 before choosing **Approve simulation**. Look for the $51.49 simulated total. Refresh status and reload the page.
3. Open a separate browser profile with isolated cookies. Select **Open AgenPaz trial**, **Use sample link** and **Payment without order**. Repeat the steps. The result must warn against paying again and allow only status refresh. A new tab in the same profile shares the attempt.
4. Stop the launcher with Ctrl+C to discard synthetic state. Use a fresh profile on the next run.

## Boundaries

- Both screens require development and the public trial flag. The server also requires explicit private opt-in, a fresh secret and distinct unprivileged ports. Never put credentials or session configuration in the repository. Keep the launcher on loopback.
- Only the single sample item can advance. No browser-supplied identity, amount, payment route, checkout destination or customer address is accepted. The server sends a derived synthetic owner and a small allowlisted command to the local bridge.
- The existing production checkout, Reap demo and provider configuration stay separate. Production must serve a normal home page and return HTTP 404 for GET /ops/agenpaz and POST /api/ops/agenpaz, even with the development flags present.
- This exercise does not provide real buyer authentication, payment partner certification, merchant coverage, settlement or production recovery. Do not wire this fixture to a provider, deploy it as a staging service, or enable it for partner traffic.
