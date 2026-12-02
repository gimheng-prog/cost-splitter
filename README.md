# TripSplit

A group expense tracker for trips. Friends create a trip, record expenses (who paid, what for, how much, receipt photo, who shares it) and TripSplit works out the fewest transfers to settle up: who pays how much to whom, and who receives what from whom.

- **Frontend:** React + TypeScript (Vite), mobile-first with a bottom tab bar on phones
- **Backend:** Cloudflare Workers + [Hono](https://hono.dev) + TypeScript, REST/JSON under `/api`
- **Database:** Cloudflare D1 (SQLite). Money is stored as integer cents.
- **Auth:** email + password hashed with PBKDF2-SHA256 (100,000 iterations, Web Crypto), JWT in an httpOnly cookie. Login and register are rate-limited, and logout revokes the token.
- **Receipts:** JPG/PNG. The app shrinks phone photos in the browser (to about 1800 px, JPEG) before upload, and the server stores them in D1 (up to 1.4 MB each). They are served only to trip members.

The React app is served by Workers Static Assets from the same Worker, so the whole app is one deploy on one URL.

## Hosting on Cloudflare (free plan)

Everything runs on Cloudflare's free plan: 100,000 requests a day, and a 500 MB database (thousands of trips and receipts).

1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up) (no card needed).
2. Go to **Workers & Pages → Create → Import a repository**, connect GitHub and pick `cost-splitter`.
3. Keep the project name **`tripsplit`**, set **Build command** to `npm run build`, leave **Deploy command** as `npx wrangler deploy`, and click **Deploy**.

That is all. The first deploy creates the D1 database automatically, and the app creates its tables and its login-signing secret on the first request. The app is then live at `https://tripsplit.<your-subdomain>.workers.dev`. Every push to `main` redeploys it.

Optional: set a `JWT_SECRET` secret on the Worker (**Settings → Variables and Secrets**) to choose the signing secret yourself. Changing it logs everyone out.

## Local development

Requirements: Node 22+.

```bash
npm install
npm run dev        # Worker + local D1 on :8787, Vite on :5173 with /api proxied
npm run seed       # after opening the app once: creates the Bangkok 2026 scenario locally
```

Seeded users: `alice@example.com`, `bob@example.com`, `charlie@example.com`, all with password `password123`.

`npm run build` type-checks the server and builds the React app. `npx wrangler dev` alone serves the built app and API together on :8787.

## Tests

```bash
npm test
```

- `server/tests/settlement.test.ts`: money helpers, splits, and settlement. Settlement is checked against a brute-force minimum on random small ledgers, and random ledgers must settle to exactly zero.
- `server/tests/rules.test.ts`: payment rules, calendar dates, custom share values, malformed request bodies, error status codes, and the signing-secret retry.
- `server/tests/dates.test.ts`: calendar date validation (rejects dates like 2026-02-30).
- `server/tests/auth.test.ts`: login and register throttling (429), logout revoking tokens on every device, unknown-email responses matching wrong-password ones, and upgrading a first-release database.
- `server/tests/settlement-undo.test.ts`: who may undo a recorded payment (payer, payee, recorder, owner; 403 for others).
- `server/tests/acceptance.test.ts`: the section 8 acceptance flow driven through the real REST API and a local D1 database from Miniflare (register, create trip, add members, add expenses including a receipt upload, balances, settlement, mark as paid), plus permission and validation rules, and receipt storage (replace, remove, size limits, cascade on trip delete).

## Acceptance scenario (Bangkok 2026)

| Expense | Paid by | Shared by | Each share |
| --- | --- | --- | --- |
| Hotel night 1, $90 | Alice | Alice, Bob, Charlie | $30 |
| Taxi, $60 | Bob | Bob, Charlie | $30 |
| Lunch, $30 | Charlie | Alice, Bob, Charlie | $10 |

| Member | Paid | Share | Net |
| --- | --- | --- | --- |
| Alice | 90 | 40 | **+50** |
| Bob | 60 | 70 | **−10** |
| Charlie | 30 | 70 | **−40** |

Settlement: **Charlie pays Alice $40.00**, **Bob pays Alice $10.00** (2 transfers).

> The original spec listed the expected balances as Alice +60, Bob +20, Charlie −80 and the settlement as Charlie → Alice $60, Charlie → Bob $20. Those numbers can't come from these three expenses (Charlie would need a $110 share of $180 total), so the test asserts the arithmetic above instead.

Manual check: run `npm run seed`, log in as Alice, open Bangkok 2026, and look at the Balances and Settle up tabs.

## How the money works

- All arithmetic is in integer cents, so there is no floating-point drift.
- **Equal split:** leftover cents go to the first participants (e.g. $10 / 3 = 3.34, 3.33, 3.33).
- **Custom split by amount:** must add up to the total within ±$0.01, and the largest share absorbs the difference. Each amount has at most 2 decimal places.
- **Custom split by percentage:** percentages must add up to exactly 100. Each share is rounded to whole cents so the shares add up to the total, and each share is within one cent of its exact value (the leftover cents go to the shares that lost the most in rounding).
- **Net balance** = paid − share + payments sent − payments received (recorded settlements).
- **Settlement:** the fewest transfers possible. People with a non-zero balance are split into the largest number of groups that each net to zero, and each group is settled on its own (a group of k people needs k−1 transfers). This search is exact for up to 8 people with a non-zero balance. For larger groups it falls back to greedy matching (largest creditor with largest debtor), which still balances exactly but may need more transfers than the minimum. Because it works in cents, every transfer is exact to 2dp. It is recomputed on every request, so it is correct at any point in the trip.

## API

```
GET    /api/health                              (no login, used for uptime checks)
POST   /api/auth/register | /login | /logout     GET /api/auth/me
GET    /api/trips                               POST /api/trips
GET    /api/trips/:id                           DELETE /api/trips/:id            (owner)
POST   /api/trips/:id/members                   DELETE /api/trips/:id/members/:userId (owner)
GET    /api/trips/:id/expenses?category=&payerId=
POST   /api/trips/:id/expenses                  (JSON or multipart with `receipt`)
GET    /api/expenses/:id                        GET /api/expenses/:id/receipt
PUT    /api/expenses/:id                        DELETE /api/expenses/:id          (creator or owner)
GET    /api/trips/:id/balances
GET    /api/trips/:id/settlement                (transfers, per-member pays/receives, history)
POST   /api/trips/:id/settlements               (mark a transfer as paid)
DELETE /api/trips/:id/settlements/:settlementId (undo a payment: recorder, payer, payee or owner)
```

Recording a payment (`POST /settlements`, body `fromUserId`, `toUserId`, `amount`) needs the logged-in user to be the payer or the payee (403 otherwise). The payer must owe money on the trip, the recipient must be owed money, and the amount can't be more than the smaller of those two balances (400 otherwise). Each payment stores who recorded it (`createdBy` in the history).

Undoing a payment (`DELETE /settlements/:settlementId`) is allowed for the person who recorded it, the payer, the payee and the trip owner (403 otherwise). Balances go back as if the payment was never made.

Login is throttled: more than 10 login attempts for one email, or more than 30 login or register attempts from one IP (`cf-connecting-ip`), within 15 minutes returns 429 with a `Retry-After` header. A successful login clears that email's count. Logout bumps the account's token version, so the token stops working on every device, and the user has to log in again everywhere.

Expense body fields: `description`, `amount`, `payerId`, `expenseDate`, `category`, `participants` (array of user ids), `splitMode` (`equal` | `amount` | `percent`), `shares` (`{ userId: value }` for custom splits). In multipart requests, `participants` and `shares` are JSON strings.

Every endpoint except register and login needs a login and checks trip membership (403 for non-members, 404 for missing trips). A member who is on any expense or settlement can't be removed from the trip.
