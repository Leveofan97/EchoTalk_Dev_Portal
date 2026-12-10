# C2.1.4 — Dev Portal regression

Apply `EchoTalk_C2.1.4_DevPortal_Regression.zip` to the Dev Portal root and `EchoTalk_C2.1.4_Backend_Browser_E2E.zip` to EchoTalkServer. These are additive test-only files; no npm/go dependencies, production source, CORS or Compose changes. Node >=22.12; installed lockfile dependencies; local Chrome or Edge. Stop any other process using port 13000.

## 1. Local gate (Dev Portal root)

```powershell
node --experimental-strip-types tools/c214-regression.mjs
```

Runs targeted and full Node suites, project vue-tsc, oxlint and eslint **without --fix**, production build. Uses installed local bins, never downloads packages. Produces `c214-regression-<timestamp>.json` with test counts, named baseline failures and separate check statuses. Existing 8 failures are permitted only with matching signatures; no new failures/skips/todos/cancellations. `--tests-only` is a diagnostic mode, not a local-gate sign-off. Build writes normal `dist/`; do not deploy it based on this test. If missing dependencies, restore existing lockfile with your usual installation workflow, not dependency upgrades. Do not send secrets or `.env`.

## 2. Live backend and browser (EchoTalkServer root)

```powershell
.\tools\staging\staging.ps1 -Action Status
# Only if staging is not already up:
.\tools\staging\staging.ps1 -Action Up
.\tools\staging\user-session-e2e.ps1
.\tools\staging\dev-portal-auth-browser-e2e.ps1 -PortalRoot 'C:\Users\Admin\go\src\echotalk-dev-portal'
```

The new launcher checks local Docker context, running Compose identities, loopback ports, readiness and disposable DB marker; generates accounts only after guards succeed. The Go test seeds two new verified human accounts, one with TOTP and a single backup code, and one private draft app per owner via real REST. No shared fixture account is modified. It passes only disposable account credentials via stdin to the child, not DB credentials or signing keys. The Node runner starts the actual Vue app with Vite at `127.0.0.1:13000`, explicitly fixes API to `http://127.0.0.1:18443`, ignores dotenv, uses no HTTP proxy, restricts requests with test-only CSP/CDP and launches a fresh headless browser profile. Real browser CORS is exercised unchanged. The test refuses to bind if port 13000 is busy. `-BrowserPath` can select an installed Chrome/Edge executable if auto-detection fails. Do not run Chrome as administrator or disable browser sandbox/security policy. Browser debugging is loopback-only; do not expose its port. No external OAuth or external avatar/font downloads are required. The request restrictions are not a system-wide firewall.

Browser scenarios: anonymous protected route, password and remembered refresh, two-tab remembered logout, temporary session and real server supersession, challenge cancel/reload, invalid and valid TOTP, synthetic 403/429/503 at browser transport, backup code single-use, delayed real response A→B, and local-first logout with injected network failure (10 named stages total). The delayed response test requires the request to reach response stage and finish after release, and checks foreign bot data is absent; the HTTP client timeout still applies. Synthetic transport faults do not prove Backend emits these statuses in every case. The real 2FA flow and server revocation are not mocked. The runner checks actual storage modes and absence of password/backup/OTP secret in storage, not JS heap erasure. It does not record screenshots, HAR, raw bodies, or tokens in reports. Browser runner does not cover all UI routes, real OAuth consent, real credential rotation in flight, BFCache or every possible race; these remain C3/C5/C8 coverage items. The existing user-session E2E independently tests real user REST/WS lifecycle and recovery. No claims of live PASS until the launcher completes.

Expected final marker: `PORTAL_AUTH_BROWSER_STAGING_PASSED`, `--- PASS: TestDevPortalAuthBrowserE2EStaging`. Output includes only fixed stage names and safe failure labels. Ordinary failures still run fixture cleanup (revoke sessions, invalidate password/2FA, remove backup codes, soft-delete private draft apps, preserve audit rows) and browser cleanup. Forced termination or DB unavailability may leave disposable fixtures/profile; reported user IDs are safe for diagnosis. If interrupted, stop the test browser before removing only its `echotalk-c214-*` temporary profile. Do not clean up arbitrary users or reset the staging volume. Send the local report and both staging command outputs, not the staging env file.
