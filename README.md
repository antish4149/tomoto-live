# Tomato Live

Order dispatch and live tracking backend. One deployable: Fastify API, BullMQ dispatch worker, SSE gateway.
Postgres is the source of truth; Redis holds rider locations, the queue and pub/sub.

API docs: `/docs`. Health: `/health`.

## Run locally

```
docker compose up -d
cp .env.example .env      # Postgres is on port 5433
npm install
npm run dev
npm test                  # second terminal, server must be running
npm run simulate          # 100 riders, 200 orders
```

For the 300-order test: `ORDERS=300 npm run simulate` (PowerShell: `$env:ORDERS=300; npm run simulate`).

## Flow

1. Customer creates an order (`Idempotency-Key` header). Body: `restaurant_id` plus `total` or `items`.
2. Payment webhook marks it paid.
3. Restaurant sets `ACCEPTED`, then `READY`.
4. Dispatch offers it to the nearest online rider with free capacity (5 km, 30 s to accept).
5. Rider accepts, then sets `PICKED_UP` and `DELIVERED`.

Cancellation: customer while `PLACED`; restaurant while `PLACED` or `ACCEPTED`; admin until pickup.

## Live tracking (SSE)

`GET /api/orders/:id/track` with `Authorization: Bearer <token>` (owning customer or admin).

```
curl -N -H "Authorization: Bearer $TOKEN" $URL/api/orders/$ID/track
```

`status` events are sent on changes and every 10 s; `location` events follow rider pings.
Data: `id, status, total, paid, rider_id, rider_location, eta_minutes, created_at`.
The stream closes on `DELIVERED` or `CANCELLED`.

## Other endpoints

- `POST /api/auth/register`, `POST /api/auth/login`
- `POST /api/support/ask` `{ "question", "order_id"? }`
- `GET /api/admin/delays` (admin)

Errors are always `{ "error": { "code", "message" } }`.
Rate limits: login 20/min per IP, support 10/min per user.

## Configuration

See `.env.example`. Optional: `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GEMINI_API_KEY`,
`OFFER_TIMEOUT_SECONDS` (30), `DISPATCH_RADIUS_KM` (5).
