> **Language:** English | [中文版](zh/user-operation-guide.md)

# CityUHK Events Hub Operation Guide

This guide walks through day-to-day workflows in the running **CityUHK Events Hub** ticketing application for **visitors/buyers**, **administrators**, and **gate checkers**. For startup instructions, see [Docker Quickstart](docker-quickstart.md) or [Local Run Guide](local-run-guide.md).

---

## 1. Endpoints and Demo Accounts

Once the stack is running locally, open:

| Service | Default URL | Audience | Language |
|---|---|---|---|
| **User Ticketing App** | `http://127.0.0.1:8080` | Visitors & buyers | English |
| **Admin & Check-in Console** | `http://127.0.0.1:8081` | Administrators & checkers | English / Simplified Chinese / Traditional Chinese |
| **API Health Check** | `http://127.0.0.1:3000/health` | Service verification (`status: "ok", db: "ok"`) | JSON |

### Seeded Demo Accounts (Password: `Demo@1234`)

| Account | Role | Sign-in URL | Scope |
|---|---|---|---|
| `buyer01` – `buyer30` | Standard buyer (`USER`) | `http://127.0.0.1:8080/login` | Browse, select seats, pay, view tickets, cancel/refund own orders |
| `admin` | Administrator (`ADMIN`) | `http://127.0.0.1:8081/login` | Full back-office management + check-in for all performances |
| `checker01` – `checker03` | Ticket checker (`CHECKER`) | `http://127.0.0.1:8081/login` | Check-in workspace only, restricted to assigned performances |

> The user sign-in page includes shortcut buttons (**Use buyer01** / **Use buyer07**) and self-registration (**Create an account**, which always grants standard `USER` access only).

---

## 2. User Ticketing App (`http://127.0.0.1:8080`)

### 2.1 Browse Events and Seat Maps (Public)
1. Open `/events` to search by title, organizer, or description and paginate through active events.
2. Select an event (`/events/:id`) to view its published/paused performances, start times, remaining seat counts, and minimum prices.
3. Open a performance seat map (`/performances/:id/seats`) to inspect zones (`A`/`B`/`C`), price tiers, and live seat statuses (`AVAILABLE`, `HELD`, `SOLD`, `BLOCKED`).

### 2.2 Sign In, Register, and Sign Out
1. Open `/login` to sign in with a demo account or register a new buyer account.
2. Signing out increments `users.token_version` server-side so previously issued JWTs are immediately rejected.

### 2.3 Select Seats and Adjacent-Seat Recommendations
1. **Manual selection**: Pick 1 to 4 `AVAILABLE` seats in the same performance; the sidebar displays selected labels and total cost.
2. **Adjacent-seat recommendations**: Choose party size, zone, and optional total budget to find contiguous, aisle-free blocks ranked by distance to zone center, total price, and first seat number. Click a recommendation to select the whole block.
3. Submit the reservation to atomically lock the seats for **5 minutes** (capped at `sale_end_at`) and open the order page (`/orders/:id`). Each user can hold at most **1** unexpired pending order per performance.

### 2.4 Simulated Payment and Free Booking Confirmation
On `/orders/:id`, the server-persisted countdown and itemized seats are shown:
- **Paid orders**:
  1. Start a payment attempt.
  2. Trigger one of three simulated provider outcomes:
     - **Simulate successful payment**: Marks order `PAID`, marks seats `SOLD`, and issues e-tickets.
     - **Simulate decline**: Marks the attempt `FAILED` while keeping the hold active for retry before expiry.
     - **Simulate timeout**: Leaves the attempt `PENDING` for reconciliation testing.
- **Zero-price orders**:
  - Click **Confirm free booking** to atomically issue tickets and mark seats `SOLD` without creating monetary payment or refund ledger rows.

### 2.5 Order History, Cancellation, and Full Refunds
1. Open `/orders` to filter personal orders by status and resume pending orders via **Pay now**.
2. **Cancel pending order**: Click **Cancel order** on `/orders/:id` to set status to `CANCELLED` and release held seats.
3. **Cancel unused free booking**: Before the 24-hour cutoff and while all tickets remain `VALID`, click **Cancel free booking** to void tickets and restore seats to `AVAILABLE`.
4. **Request full refund (paid orders)**: Before the 24-hour cutoff and while all tickets are unused (`VALID`), submit a full-order refund request. The order and tickets move to `REFUND_PENDING` for administrator resolution.

### 2.6 E-Tickets and Gate Codes
1. Open `/tickets` and select a ticket (`/tickets/:id`) to view seat details, price snapshot, status, and rotating QR PNG.
2. Click **Copy gate code (demo)** to copy the text check-in code (refresh first if near expiry) for paste-based verification in the admin console.

---

## 3. Admin & Check-in Console (`http://127.0.0.1:8081`)

Switch between **English**, **简体中文**, and **繁體中文** from the header on both `/login` and authenticated views.

### 3.1 Overview Dashboard (`/`)
- Sign in as `admin` (`Demo@1234`) to inspect seat inventory counts, tickets sold, check-ins, gross revenue, normal refunds, anomalous/late refunds, net revenue, and per-performance zone occupancy/attendance rates.

### 3.2 Events (`/events`)
- Search and filter events; create new events or edit title, organizer, description, and cover URL.

### 3.3 Performances, Pricing, and Seat Inventory (`/performances`)
1. **Create a draft performance**: Choose an event and venue, set `starts_at`, sales window, check-in window, and 1–10 price tiers (including `0` cents for free seats). The performance starts as `DRAFT` (hidden from public APIs) and initializes all venue seats.
2. **Manage seats**: Open the seat map (including drafts) to block (`BLOCKED`) or restore (`AVAILABLE`) individual seats or entire regions/rows. `HELD` and `SOLD` seats are protected.
3. **Publish / pause / resume**: Publish (`DRAFT -> PUBLISHED`) to open public visibility; pause (`SALES_PAUSED`) or resume (`PUBLISHED`) sales as needed without affecting paid tickets.
4. **Update price tiers**: Price updates apply only to new orders; existing `order_items.price_snapshot` records remain immutable.

### 3.4 Orders (`/orders`)
- Filter across all orders by status, performance, Hong Kong date range, order number (`TIX-YYYYMMDD-NNNNNN`), or buyer name.

### 3.5 Finance, Refunds, Reconciliation, and Audit Logs (`/finance`)
1. **Resolve refunds**: Confirm `PENDING` refunds as **SUCCEEDED** or **FAILED**:
   - Normal refund `SUCCEEDED`: order becomes `REFUNDED`, tickets become `VOID`, seats return to `AVAILABLE`.
   - Normal refund `FAILED`: order returns to `PAID` and tickets return to `VALID`.
   - Late/excess payment refund: settles only that payment attempt without altering resold seats or order state; failed late refunds expose **Retry refund**.
2. **Payment exceptions & reconciliation**: Inspect late payments, failed attempts, and rejected/pending notifications; view the last automatic reconciliation summary or trigger a manual reconciliation run.
3. **Audit logs**: Filter immutable audit entries by object type, object ID, action, and Hong Kong date range.

### 3.6 Users & Role Assignments (`/users`)
- Search accounts, filter by role, **Grant role** (`ADMIN` or performance-scoped `CHECKER`), or **Revoke** active assignments. Role changes take effect on the user's very next request.

### 3.7 Gate Check-in (`/checkin`)
Sign in as `checker01` (or `admin`):
1. Select an authorized performance currently inside its check-in window (seeded **Performance 13** is initialized inside an active check-in window).
2. Paste the ticket text code copied from `/tickets/:id` and submit:
   - First scan: marks the ticket `USED`, inserts the unique check-in record, and shows seat label and timestamp.
   - Duplicate scan: rejected immediately with the original check-in timestamp and checker name.
   - Wrong performance, expired QR, refunded/void ticket, or unauthorized performance: rejected server-side with an explicit error code.

---

## 4. Realtime Updates and Resetting Demo Data

- **WebSocket invalidation (`/ws`)**: Mutations broadcast scoped `data.changed` signals (`order_id` / `performance_id`, no sensitive payload), prompting open seat maps and order pages to refetch via REST automatically.
- **Reset demo data**:
  - Docker Compose: `docker compose down -v && docker compose up --build`
  - Local MariaDB: re-import [schema.sql](../database/schema.sql) and [seed.sql](../database/seed.sql) (or run `Reset-CityUHK Events Hub.bat` on Windows).
