# TripSplit

A group expense tracker for trips. Friends create a trip, record expenses (who paid, what for, how much, receipt photo, who shares it) and TripSplit works out the fewest transfers to settle up: who pays how much to whom, and who receives what from whom.

- **Frontend:** React + TypeScript (Vite), mobile-first with a bottom tab bar on phones
- **Backend:** Node.js + Express 5 + TypeScript, REST/JSON
- **Database:** PostgreSQL
- **Auth:** email + password, bcrypt (cost 12), JWT in an httpOnly cookie
- **Receipts:** JPG/PNG up to 5 MB, saved on disk under `server/uploads/`. Only the filename goes in the database, and files are served only to trip members.

## Setup

Requirements: Node 20+ and PostgreSQL 14+.

```bash
npm install                       # installs both workspaces
createdb tripsplit                # dev database
createdb tripsplit_test           # used by the automated tests
cp server/.env.example server/.env   # then edit as needed
```

### Environment variables (`server/.env`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | `postgres://postgres:postgres@localhost:5432/tripsplit` | Postgres connection |
| `JWT_SECRET` | dev-only value | **Required in production** (32+ characters), or the server will not start |
| `PORT` | `4000` | API port |
| `UPLOAD_DIR` | `uploads` (or `<volume>/uploads` on Railway) | Where receipt images are stored (relative to `server/`) |
| `COOKIE_SECURE` | `false` (`true` in production) | Set `true` when served over HTTPS |
| `TEST_DATABASE_URL` | `.../tripsplit_test` | Database the tests use (it is wiped on each run) |

### Migrations and seed

```bash
npm run migrate    # applies server/migrations/*.sql (also runs automatically on server start)
npm run seed       # creates the Bangkok 2026 acceptance scenario
```

Seeded users: `alice@example.com`, `bob@example.com`, `charlie@example.com`, all with password `password123`.

### Run

Development (API on :4000, Vite on :5173 with `/api` proxied):

```bash
npm run dev
```

Production (the API also serves the built React app):

```bash
npm run build
npm start          # http://localhost:4000
```

## Hosting on Railway

The repo includes a `Dockerfile` and `railway.json`, so Railway builds and runs the app (API plus React app in one service) with no extra setup. Rough cost: the Hobby plan at about US$5 a month, which covers a small app, its database and receipt storage.

1. Sign in at [railway.com](https://railway.com) with GitHub.
2. **New Project → Deploy from GitHub repo →** `cost-splitter`.
3. In the project, **+ Create → Database → PostgreSQL**.
4. Open the `cost-splitter` service → **Variables → Raw Editor**, paste and save:
   ```
   DATABASE_URL=${{Postgres.DATABASE_URL}}
   JWT_SECRET=<a random string of 32+ characters>
   ```
5. Right-click the `cost-splitter` service → **Attach volume**, mount path `/data`. Receipts are saved there so they survive redeploys.
6. Service **Settings → Networking → Generate Domain**. That URL is the app; open it on any phone browser.

On Railway the server detects production automatically: it refuses to start without a strong `JWT_SECRET`, sets secure cookies, and stores receipts on the attached volume. Migrations run on every start. Each push to `main` redeploys. `GET /api/health` is the health check.

## Tests

```bash
npm test
```

- `server/tests/settlement.test.ts`: money helpers, splits, and the greedy settlement algorithm, including a randomized check that every ledger settles to exactly zero in at most n−1 transfers.
- `server/tests/acceptance.test.ts`: the section 8 acceptance flow driven through the real REST API and Postgres (register, create trip, add members, add expenses including a receipt upload, balances, settlement, mark as paid), plus permission and validation rules.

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
- **Custom split** by amount or percentage: must add up to the total within ±$0.01, and the largest share absorbs the difference.
- **Net balance** = paid − share + payments sent − payments received (recorded settlements).
- **Settlement:** repeatedly match the largest creditor with the largest debtor and transfer min(credit, debt). Because it works in cents, every transfer is exact to 2dp and the books always balance, with no remainder to absorb. It is recomputed on every request, so it is correct at any point in the trip.

## API

```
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
```

Expense body fields: `description`, `amount`, `payerId`, `expenseDate`, `category`, `participants` (array of user ids), `splitMode` (`equal` | `amount` | `percent`), `shares` (`{ userId: value }` for custom splits). In multipart requests, `participants` and `shares` are JSON strings.

Every endpoint except register and login needs a login and checks trip membership (403 for non-members, 404 for missing trips). A member who is on any expense or settlement can't be removed from the trip.
