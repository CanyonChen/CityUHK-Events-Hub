# CityUHK Events Hub

[![Project checks](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/project-checks.yml/badge.svg)](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/project-checks.yml)
[![Pages](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/cityuhk-events-hub-pages.yml/badge.svg)](https://github.com/CanyonChen/CityUHK-Events-Hub/actions/workflows/cityuhk-events-hub-pages.yml)

When you want to attend a talk, you usually remember the topic, not which e-mail held the registration link. CityUHK Events Hub turns the public events on the CityUHK Announcement Portal (CAP) into a single board. Browse by activity format, or check what is about to close, and follow the card to the organiser's own entry point.

**Language** · English | [简体中文](README.zh-CN.md)
**Open the board** · [English](https://canyonchen.github.io/CityUHK-Events-Hub/) · [简体中文](https://canyonchen.github.io/CityUHK-Events-Hub/?lang=zh-cn) · [繁體中文](https://canyonchen.github.io/CityUHK-Events-Hub/?lang=zh-hk)
**Demonstration video** · [5–8 minute screencast (Google Drive)](https://drive.google.com/file/d/1oFBAgpA1I60pdXBlYmYtq5BtrqFzQEjF/view?usp=sharing)

## Find an event, or host one

- **Students** see the time, the poster published by the organiser, and the registration or submission entry on a single card. The board tries to synchronise every 12 hours and shows the time of the last successful sync. Source: [CityUHK Announcement Portal](https://cap.cityu.edu.hk/).
- **Organisers** can keep the registration form they already publish in the announcement. When assigned seating is needed, they can self-host the ticketing application. Students reserve seats, review orders and present an e-ticket in the same user app; staff sign in to the admin console to configure performances, price tiers and seats, and to admit attendees at the door.
- **Want to try seat selection first?** Open a performance tagged `[Demo]` on the board to see the seat map and per-section occupancy for different performances. The hosted example is read-only; the full booking and ticket-issuing flow runs in the self-hosted application, and payment is simulated.

## Run locally

Previewing the board alone needs Python. The full ticketing application uses Node.js 20+ and MariaDB; by default the user app is on `8080`, the admin console on `8081`, and the API on `3000`.

**Ticketing resources** · [Installation and local run guide](docs/local-run-guide.md) · [Ticketing API reference](docs/api-contract.md) · [Source on GitHub](https://github.com/CanyonChen/CityUHK-Events-Hub/tree/main)

### Quick start

```sh
docker compose up --build
```

On Windows you can also double-click `Start-CityUHK Events Hub.bat` in the repository root; it expects a local Node.js installation and a MariaDB or MySQL server.

Manual setup uses three terminals:

```sh
mysql -u root -p < database/schema.sql
mysql -u root -p < database/seed.sql

cd server && cp .env.example .env && npm ci && npm start
cd web-user && npm ci && npm run serve
cd web-admin && npm ci && npm run serve
```

| Service | URL | Ready when |
| --- | --- | --- |
| API | http://127.0.0.1:3000/health | returns `200` with `"db": "ok"` |
| User app | http://127.0.0.1:8080 | the page loads |
| Admin console | http://127.0.0.1:8081 | the page loads |

Under Docker the database is published on host port `3307`. Copy `.env.docker.example` to `.env` to change ports or credentials, and reset the data with `docker compose down -v && docker compose up --build`.

### How do I sign in as an administrator?

1. On Windows, double-click `Start-CityUHK Events Hub.bat` in the repository root to start the ticketing application.
2. From the board navigation choose **Admin login → open the local admin console**, or open the [local sign-in page](http://127.0.0.1:8081/login) directly. [Board admin entry](https://canyonchen.github.io/CityUHK-Events-Hub/admin/?lang=zh-cn)
3. Sign in with the local demo account **`admin`** and the password **`Demo@1234`**. Open **Performances → Seats** to manage the seats of a performance, or **Orders** to review orders. To try check-in only, use `checker01` with the same password.

The admin console is available in English, Simplified Chinese and Traditional Chinese. The language is carried over when you arrive from the board, and can be switched before or after signing in. The local sign-in pages can also be opened directly: [English](http://127.0.0.1:8081/login?lang=en) · [简体中文](http://127.0.0.1:8081/login?lang=zh-cn) · [繁體中文](http://127.0.0.1:8081/login?lang=zh-hk).

## Tech stack

| Layer | Technology | Port |
| --- | --- | --- |
| Public board | Static HTML/CSS/JS published by GitHub Pages | 80 (Pages) |
| User app / Admin console | Vue 3.5 + Vue Router 4.5, built with Vite 5.4 | `8080` / `8081` |
| API | Node.js 20+, Express 4.21, `ws`, `mysql2`, `jsonwebtoken`, `bcryptjs` | `3000` |
| Database | MariaDB 10.11 or MySQL 8.0+, InnoDB, `utf8mb4`, 17 tables | `3306` (Docker: `3307`) |
| Tooling | Playwright 1.56.1, Python 3.10+, PowerShell 7 | — |

## Repository layout

```text
pages/       public board published to GitHub Pages
server/      Express API: routes, services, SQL, tests
web-user/    buyer app: seat map, orders, tickets
web-admin/   admin console and check-in desk
database/    schema.sql, seed.sql, migrations, validators
scripts/     setup, integration checks, benchmarks, CAP sync
docs/        architecture, database design, API contract, guides
shared/      API base configuration shared by both front ends
deploy/      Nginx configuration for Docker and hosted deployment
```

## Demo accounts

Local seed data only; these are not production credentials.

| Account | Role | Use |
| --- | --- | --- |
| `buyer01`–`buyer30` | Student | Seat selection, orders, payment, e-tickets |
| `admin` | Administrator | Events, performances, price tiers, seats, orders, refunds, reporting |
| `checker01`–`checker03` | Door staff | Check-in for assigned performances only |

Password for all accounts: `Demo@1234`.

## Developer documentation

| What you want to know | Where to start |
| --- | --- |
| Announcement source, event categories and refresh | [Board code](pages/) · [CAP sync script](scripts/sync_cap.py) · [Deployment workflow](.github/workflows/cityuhk-events-hub-pages.yml) |
| How the parts of the ticketing system work together | [Architecture diagram](docs/system-architecture.svg) · [User app](web-user/) · [Admin console](web-admin/) · [API service](server/) |
| Tables, relationships and constraints | [Database design](docs/database-design.md) |
| Requirements and scope | [Requirements specification](docs/requirements-spec.md) |
| Verify a feature or reproduce a benchmark | [Script guide](scripts/README.md) |

## Verification and benchmarks

- `npm test` in `server/`: financial state and ownership regressions, security, date handling.
- `./scripts/dev.ps1` starts everything; `./scripts/smoke.ps1`, `orders_check.ps1` and `admin_check.ps1` cover authentication, reservation/payment/ticket issuing and admin operations.
- Run `node scripts/benchmark_setup.js`, then `benchmark.js baseline|indexes|tuned|drop` to compare timings and query plans.

On the benchmark database (100 performances, 20,000 seats, 10,000 orders), admin order pagination went from 526.74 ms to 26.63 ms average at 25 concurrent clients (P95 590.31 → 33.51 ms), and the sales statistics query from 260.05 ms to 73.15 ms. Method and full tables: [database optimisation](docs/database-optimization-efficiency_almost.md).

The project code is released under the [MIT licence](LICENSE).
