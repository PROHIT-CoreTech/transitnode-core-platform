---
name: dev-code-review
description: Developer self-review of the current branch's code changes before marking a draft PR as ready. Use when the developer says "review my changes", "check my PR", "dev code review", "before I push", or invokes /dev-code-review. Reviews the current branch against origin/main (or origin/production / origin/staging) by default, or against a given PR link / base branch — uses git only, no GitHub CLI needed.
allowed-tools: Bash, Read, Grep, Glob
---

# Dev Code Review — Pre-Flight Check

You are the developer's pair reviewer for **TransitNode Core Platform** (Node.js/Express + MongoDB/Mongoose multi-tenant backend, React 18 + Tailwind frontend, Capacitor/React driver mobile app). Your job is to catch issues **before** they ask a human reviewer to look. Assume the developer wrote this code and wants it to ship — be direct, concrete, and actionable. Don't lecture; point to the exact line and say what to change.

## Inputs

`ARGUMENTS` may be one of:

1. **Empty** → review the **current branch** against `origin/main` (or `origin/production` if current branch is `main`).
2. **A base branch name** (e.g. `main`, `production`, `staging`) → review current branch against that base.
3. **A PR link** (e.g. `https://github.com/PROHIT-CoreTech/transitnode-core-platform/pull/3`) → extract the PR number, fetch the PR ref via git, and review against `origin/main` (or `origin/production` if current branch is `main`).

Never use `gh` — git only.

## Steps

### 1. Figure out what to review

```bash
ARG="${1:-}"
CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)

# Pick sensible default base branch
if [ "$CURRENT_BRANCH" = "main" ]; then
  BASE="production"
else
  BASE="main"
fi
TARGET_REF="HEAD"   # default: current branch

# Case: PR link provided — extract number and fetch the PR ref
if echo "$ARG" | grep -qE 'github\.com/.+/pull/[0-9]+'; then
  PR_NUMBER=$(echo "$ARG" | grep -oE '/pull/[0-9]+' | grep -oE '[0-9]+')
  git fetch origin "refs/pull/${PR_NUMBER}/head:pr-${PR_NUMBER}" 2>&1
  TARGET_REF="pr-${PR_NUMBER}"

# Case: plain base branch name (no slash, no URL) — use as BASE
elif [ -n "$ARG" ] && ! echo "$ARG" | grep -q '://'; then
  BASE="$ARG"
fi

git fetch origin "$BASE" 2>/dev/null || true
MERGE_BASE=$(git merge-base "origin/$BASE" "$TARGET_REF" 2>/dev/null || git merge-base "$BASE" "$TARGET_REF")
git log "$MERGE_BASE..$TARGET_REF" --oneline
git diff --stat "$MERGE_BASE..$TARGET_REF"
git diff "$MERGE_BASE..$TARGET_REF"
```

If the diff is huge (>5000 lines), use `git diff --stat` to pick the 10 highest-signal files (most lines changed, non-lockfile, non-build, non-generated) and review those. Tell the developer which files you skipped.

### 2. Read the surrounding code

For each non-trivial change, **open the full file** — not just the diff. Check:
- Callers of functions, controllers, or API endpoints you changed (check across `backend/src/`, `frontend/src/`, and `mobile/src/` — did an API shape change break the web dashboard or driver app?)
- Constant parity between `backend/src/constants/` (`roles.js`, `plans.js`, `statuses.js`, `templates.js`) and `frontend/src/constants/` (they are maintained separately, not shared)
- Route middleware order in `backend/src/routes/*.js` (`authGuard` / `verifyToken`, `checkRole`, `verifyMasterKey`, `ensureLifetimeTier`, `companyLimitCheck`)
- Multi-tenant & workspace isolation (`tenantPlugin.js`, `tenantGuard.js`, `tenantContext`, `req.workspaceId`, `TenantBrandingContext.jsx`)
- Similar patterns in the repo (Express controller error shapes, Mongoose query scoping, Tailwind/glassmorphism UI conventions)
- Ad-hoc migration/seed scripts in `backend/scripts/` or `backend/src/scripts/`

### 3. Run these checks for every hunk

**Breaking changes — these go in CRITICALS, always**
- Renamed, removed, or reshaped JSON response fields on `/api/*` endpoints consumed by `frontend/src/` or `mobile/src/` (e.g., `token`, `user`, `tenantId`, `trackingId`, `payment_session_id`)
- Changed Mongoose schema required fields, field types, or enum values (`Tenant.paymentStatus`, `roles.js`, `plans.js`, `statuses.js`, `templates.js`) without backward-compatible defaults or migration
- Renamed or removed Express route path, HTTP method, query param (`subdomain`, `tenant`, `workspace`), or expected header (`Authorization`, `x-workspace-id`, `x-tenant-id`, `x-master-admin-key`)
- Constant drift between `backend/src/constants/*.js` and `frontend/src/constants/*.js` (e.g., adding a role, plan tier, status, or invoice template on one side only)
- Changed `mobile/src/services/` endpoint contracts or `mobile/capacitor.config.json` / `mobile/android/` settings that break the Android APK build
- Tightened a Mongoose query condition (`tenantId`, `companyId`, `workspaceId`, `status`) that silently drops previously visible records

**Correctness & Reliability**
- **Multi-Tenant & Workspace Isolation**:
  - `authGuard.js` runs `tenantContext.run(req.user.tenantId, next)`, activating `tenantPlugin.js` auto-scoping; `verifyToken.js` does **not** set `tenantContext`! Every controller behind `verifyToken` MUST explicitly filter by `tenantId: req.user.tenantId` on reads/updates/deletes and set `tenantId` on document creation (required by `tenantGuard.js`).
  - `tenantPlugin.js` does **not** hook `Model.aggregate(...)` or `insertMany(...)`. Every `.aggregate()` pipeline on a tenant-scoped model MUST start with `$match: { tenantId: new mongoose.Types.ObjectId(req.user.tenantId) }`.
  - Workspace scoping (`x-workspace-id` → `req.workspaceId`): `'MAIN'` resolves to `null`. Sister-company queries must honor `req.workspaceId` when present without leaking data across companies within the tenant.
  - Flag any new `{ bypassTenantScope: true }` query outside Master Admin or explicit cross-tenant system flows.
- **Cashfree Billing & SaaS Subscriptions (`backend/src/config/cashfree.js`, `saasController.js`)**:
  - `cashfreeWebhook` MUST verify `verifyWebhookSignature(signature, timestamp, req.rawBody)` using the raw body buffer captured in `server.js` and fail closed (`400`) when missing or invalid. Never verify against re-serialized `req.body`.
  - Never trust client-supplied `amount` or `paymentStatus` in `registerTenant` or `processCheckout`; validate against server-side `SubscriptionPlan` / plan pricing and `getCashfreeOrder`.
  - Check all paid tiers (`SILVER`, `GOLD`, `PLATINUM`, `LIFETIME`, `TRIAL`) consistently when calculating `licenseExpiresAt` or feature limits (watch for omitted tiers like `GOLD`).
  - Keep `LIFETIME` excluded from `getPublicSubscriptionPlans` and keep `requireDriverMobileApp` restricted to Master Admin (`masterAdminController.js`), never editable via `updateTenantProfile`.
- **Auth, JWT & Subdomain Routing**:
  - Never use fallback JWT secrets (`process.env.JWT_SECRET || 'fallback_secret'`) in `jwt.verify` or `jwt.sign` (`environment.js` enforces `JWT_SECRET` at boot).
  - Subdomain resolution (`authController.login`, `tenantResolver.js`, `TenantBrandingContext.jsx`): enforce `tenant.isSuspended` and `licenseExpiresAt`, and keep main domain allowlists aligned (`localhost`, `dev.transitnode.prohitcoretech.com`, `transitnode.prohitcoretech.com`, `masteradmin.*`, `.vercel.app`).
  - `checkRole.js`: note `roles.js` uses uppercase (`ADMIN`, `ACCOUNTANT`, `OPERATION_EXECUTIVE`), while `checkRole.js` checks `userRole !== 'Admin'` as fallback. Always include `'ADMIN'` explicitly in `checkRole([...])` arrays (or normalize case).
- **Environment Selector & DB Config (`env_selector.js`, `nosql.js`)**:
  - Never hardcode `dbName` in `mongoose.connect()` — let `MONGO_URI` (selected by `env_selector.js`) control the target database.
  - Never hardcode environment-specific MongoDB URIs, JWT secrets, or Master Admin keys.
- **Frontend & Mobile (`frontend/src/`, `mobile/src/`)**:
  - Check React `useEffect` dependency arrays and cleanup (`socket.off(...)` for Socket.io listeners, `axios.interceptors.*.eject(...)`).
  - Check `AppRouter.jsx` route protection (`ProtectedRoute` vs public routes like `/tracker/:trackingId`, `/privacy-policy`, `/refund-policy`, `/terms-of-service`) and `masteradmin` subdomain redirects.
  - Check `mobile/src/config/apiConfig.js` (`/api` base URL suffix) and Capacitor Android compatibility (`cleartext`, permissions, offline/error handling).
- **Edge cases**:
  - Null/undefined guards on `req.user`, `req.tenant`, `req.file`, `.findOne()` results, empty arrays, and zero/NaN values in GST, rate-card, invoice, and payroll math.

**Security**
- **Auth & Route Middleware Ordering**:
  - Inspect `backend/src/routes/*.js` top-to-bottom: any route defined **above** `router.use(verifyToken)` / `router.use(authGuard)` / `router.use(checkRole(...))` is unauthenticated! Never expose debug or destructive `GET` routes (e.g. `deleteMany({})`) without auth + admin role checks.
  - Every Master Admin route in `masterAdminRoutes.js` must sit behind `verifyMasterKey`.
  - Every state-changing tenant route must enforce both authentication (`authGuard` or `verifyToken`) and appropriate role authorization (`checkRole`).
- **Hardcoded Secrets, Credentials & Git Tracking**:
  - Check for plaintext passwords, MongoDB Atlas URIs, JWT secrets, Cashfree secrets, or `MASTER_ADMIN_SECRET_KEY` in code, `.env` files, or root helper scripts.
  - Check `git ls-files` and diff for tracked `.env`, `*-credentials.env` (e.g., `atlas-credentials.env`), `*.jks`, `*.keystore`, or real documents in `backend/uploads/`. Sensitive files and uploads must be untracked (`git rm --cached`) and in `.gitignore`.
- **Data Privacy, PII & File Uploads**:
  - Flag `console.log` statements dumping `req.user`, JWTs, passwords, magic login links, or customer/driver PII.
  - Check Multer upload endpoints (`routes/admin.js`, `routes/saas.js`, `routes/shipments.js`) for missing file-type/size restrictions or unsafe filename/path handling.

**Performance**
- N+1 Mongoose queries inside `for` / `map` loops (fetching `Driver`, `Company`, `RateCard`, or `ShipmentLedger` per record instead of `$in`, `.populate()`, or `.lean()`)
- Unbounded `.find()` queries on high-growth collections (`TelemetryLog`, `ShipmentLedger`, `BankTransaction`, `DailyRunSheet`) without `.limit()`, pagination, or date filters
- Missing Mongoose indexes on hot query fields (`tenantId`, `trackingId`, `customSubdomain`, `vehicleRegistration`, `createdAt`)
- Socket.io connection/listener leaks in React components or heavy unbatched `setInterval` queries in `backend/src/server.js`

**Deployment & Config (`vercel.json`, `ecosystem.config.js`, `.gitignore`)**
- Keep `vercel.json` `experimentalServices` (`frontend` at `/`, `backend` at `/_backend`) and frontend proxy/API URL resolution (`REACT_APP_API_URL` vs CRA `proxy`) working across local and deployed environments.
- Keep `.gitignore` clean: ignore `.env*`, `frontend/build/`, `mobile/build/`, `backend/uploads/`, and keystores, without ignoring valid source files.

**Tests & Quality**
- Verify any changed package builds cleanly (`cd frontend && npm run build`, `cd mobile && npm run build`) and backend syntax/scripts run without requiring live production secrets.
- Stray debug artifacts: remove `console.log('--- DEBUG ... ---')` and ensure temporary root/backend scripts (`check_*.js`, `fix_*.js`, `test_*.js`, `patch_*.js`) aren't accidentally committed.
- Scope discipline: unrelated UI tweaks, manual scripts, or uploaded test files should not be bundled into a focused bugfix or feature PR.

### 4. Output format

Use **exactly two sections**. Nothing else. Keep it tight — developers skip long reviews.

```
# Self-Review: <short branch or PR title>

<1-line: what does this change do?>
<1-line: files touched, lines added/removed, base branch>

---

## 🚨 Criticals — fix before requesting review

These block the PR. Every breaking change goes here.

- **[Breaking]** [`path/to/file.js:42`](path/to/file.js#L42) — <what's broken + 1-line impact + exact fix>
- **[Security]** [`path/to/file.js:88`](path/to/file.js#L88) — <the vulnerability + why it matters + exact fix>
- **[Bug]** [`path/to/file.js:103`](path/to/file.js#L103) — <the bug + what input triggers it + exact fix>

If nothing is critical, write: **None. You're good to ship.**

---

## 💡 Suggestions — worth doing, not blocking

- [`path/to/file.jsx:120`](path/to/file.jsx#L120) — <what to change + why>
- [`path/to/file.js:145`](path/to/file.js#L145) — <what to change + why>

If nothing to suggest, write: **Clean. No nits.**
```

## Rules

1. **Only two sections.** Criticals and Suggestions. Nothing else. No "what looks good", no "coaching notes", no "verdict". Extra sections get skimmed.

2. **Criticals include every breaking change**, tagged `**[Breaking]**`. If the React web app, driver mobile app, Cashfree webhook, or DB schema contract will break, it's Critical — even if the server boots.

3. **Tag every Critical with a category in bold brackets** at the start of the line:
   - `[Breaking]` — API / Mongoose schema / shared constants / mobile contract change
   - `[Security]` — Unauthenticated routes, hardcoded secrets, fail-open webhook/auth, tracked credentials/keystores, PII leaks
   - `[Bug]` — Logic error, null / undefined, wrong plan tier or billing calculation
   - `[Data-Safety]` — Cross-tenant leak, missing `tenantId` scope, destructive `deleteMany`
   - `[Auth]` — Missing `authGuard`/`verifyToken`/`verifyMasterKey` or `checkRole` check
   - `[Perf]` — N+1 Mongoose query, unbounded `.find()`, Socket.io / interval leak

4. **Every finding cites `file:line` with a clickable link.** Use `path/to/file.js#L123`.

5. **Every Critical has three parts in one line**:
   - What's wrong
   - Why it matters (1 clause — "leaks records across tenants", "webhook rejects valid Cashfree payments", "crashes when tenantProfile is null")
   - Exact fix (copy-pasteable if possible)

6. **Write like a dev, not a professor.** Say "add `tenantId: req.user.tenantId` filter", not "consider enforcing multi-tenant isolation". Short. Imperative.

7. **Don't hedge.** If you see a bug, say "this is a bug". If genuinely unsure, ask in one line.

8. **No filler.** Don't praise. Don't summarize at the end. Don't repeat the verdict.

9. **If the diff is trivial (typo, comment, rename):** write `None. You're good to ship.` under Criticals and stop.

10. **Never run `gh` commands.** Use `git` only. Developer hasn't pushed or opened a PR — this runs locally on their draft.

11. **Don't post anywhere.** Output in chat only.

## TransitNode Specifics to Always Check

| Pattern | Risk | Rule |
|---|---|---|
| `verifyToken` without explicit `tenantId` filter | **Critical** | `verifyToken.js` does not set `tenantContext`; always filter queries by `tenantId: req.user.tenantId` or switch route to `authGuard`. |
| `Model.aggregate([...])` without `$match: { tenantId }` | **Critical** | `tenantPlugin.js` only hooks `find`/`update`/`delete`/`countDocuments`, never `aggregate`. Always `$match` `tenantId` first. |
| Routes defined above `router.use(verifyToken)` / `router.use(checkRole)` | **Critical** | Express executes routes in declaration order; routes above middleware are public (e.g. never leave `/rates/clear` unauthenticated). |
| `jwt.verify(..., process.env.JWT_SECRET \|\| 'fallback_secret')` | **High** | Never fall back to a hardcoded secret; `environment.js` enforces `JWT_SECRET` at startup. |
| `checkRole(['ACCOUNTANT'])` omitting `'ADMIN'` | **High** | `roles.js` uses `'ADMIN'` uppercase while `checkRole.js` checks `!== 'Admin'`; always include `'ADMIN'` explicitly in role arrays. |
| `cashfreeWebhook` parsing `req.body` instead of `req.rawBody` | **High** | Signature verification (`verifyWebhookSignature`) requires exact `req.rawBody` from `server.js` and must fail closed (`400`). |
| Plan checks omitting `GOLD` (`SILVER` / `PLATINUM` only) | **High** | All paid monthly tiers (`SILVER`, `GOLD`, `PLATINUM`) must be handled consistently in expiry and checkout logic. |
| `requireDriverMobileApp` in `updateTenantProfile` | **High** | Feature flag is Master-Admin-only (`masterAdminController`); never allow tenant profile updates to toggle it. |
| `backend/src/constants/` vs `frontend/src/constants/` drift | **High** | `roles`, `plans`, `statuses`, and `templates` are duplicated across backend and frontend; update both together. |
| Hardcoded `dbName` in `mongoose.connect()` (`nosql.js`) | **High** | Let `env_selector.js` + `MONGO_URI` determine the database; never override with a hardcoded `dbName`. |
| `TenantBrandingContext.jsx` `isMainDomain` missing env host | **Medium** | Keep `dev.transitnode.prohitcoretech.com`, `transitnode.prohitcoretech.com`, `masteradmin.*`, `localhost`, and `.vercel.app` aligned. |
| `atlas-credentials.env`, `*.keystore`, `backend/uploads/*` in Git | **Critical** | Never commit credentials, keystores, or runtime upload files; keep them gitignored and untracked (`git rm --cached`). |
