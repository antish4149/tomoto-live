# Design decisions

## No double assignment
- Dispatch locks the order row (`FOR UPDATE`).
- Capacity is reserved with one conditional update (`active_load < capacity`), plus a CHECK constraint.
- A partial unique index allows one pending or accepted offer per order.
- Lock order is always order, offer, rider, to avoid deadlocks.

## Late accept
Accept and expiry are conditional updates on the same pending offer. Only one can win.
A late rider gets `409 OFFER_EXPIRED`; capacity is released and the order is offered to the next rider.
Riders who ignored an order are skipped for two minutes.

## Lost jobs and busy riders
The queue gives low latency; a one-second sweeper gives recovery. It expires offers and
requeues READY orders that have no rider, so orders wait rather than get dropped.

## Location writes
One Redis round trip per ping (GEOADD, ZADD, PUBLISH) and no Postgres write.
Riders silent for 60 s are removed. To scale: partition GEO keys by city zone.

## Payments
HMAC over the raw body, constant-time comparison, 5 minute tolerance, amount check.
The event id is a primary key, so a replay returns `duplicate: true` and changes nothing.
Payment does not auto-accept: the restaurant accepts, and only after payment.

## AI support
Rules classify the delay from timestamps. Gemini only words the reply through a tool that
returns the caller's own order. If the reply states a wrong status, a template is used.

## Known limits
- ETA uses straight-line distance, a fixed speed and a fixed preparation time.
- Order prices come from the client; there is no menu service.
- A paid order that is cancelled is not refunded (mock payments).
- Rate limiting trusts the proxy's forwarded IP.
- No order batching by route and no surge-aware assignment.
