# Spitzer's Express API

Book a delivery, get Spitzer's Express labels back for your Zebra printer, give your customer a tracking number and link, and receive status updates.

- **Base address:** `https://YOUR-SPITZERS-APP`
- **Key:** make your own in the **client portal** at `https://YOUR-SPITZERS-APP/portal` (sign in with your work email; you get a code by email). Send it with every request as the header `Authorization: Bearer YOUR_API_KEY`. Keys look like `sxk_live_…`. A key is shown once when you make it; you can make more and turn old ones off there at any time, so you can change keys without stopping.
- **Format:** JSON in, JSON out. Dates are `YYYY-MM-DD`, New York time. Prices are in dollars.

## How it fits together

1. In your system you rate the package against UPS as usual, and choose **Spitzer's Express** as the carrier.
2. You send the delivery here (one call per address). You choose the **delivery date**, today or up to 60 days ahead. The boxes are picked up the same day, unless you ask us to pick them up earlier and hold them (see **Holding boxes**).
3. You get back one **4×6 label per box** as ZPL. Send it straight to the Zebra printer; all labels for the delivery print in one go.
4. The driver picks up everything for that day from your place, scanning each box. You get status updates as things happen.

All of your deliveries for one day are one pickup from you. Every box gets its own **box ID**, like `GE-121001`: your 2 letters, the pickup day's month and day, and the box's place in that day's count (01, 02, 03 …). It never repeats on the same day, and it's what the driver scans or types. Each label also has a black shape for the delivery day (circle Sun, square Mon, triangle Tue, diamond Wed, star Thu, hexagon Fri) so a box from another day stands out.

## Book a delivery

`POST /api/v1/shipments`

```json
{
  "reference": "GM-1001",
  "pickup_date": "2026-12-08",
  "delivery_date": "2026-12-08",
  "recipient": {
    "name": "Chaim Cohen",
    "phone": "845-555-1234",
    "address": "12 Forest Rd, Monroe, NY 10950",
    "instructions": "Leave at side door"
  },
  "boxes": 4,
  "price": 18.50,
  "notes": "optional, only for the driver"
}
```

| Field | Required | |
|---|---|---|
| `reference` | yes | Your order number. Sending the same reference again gives back the first booking instead of booking twice, so it is safe to retry. |
| `delivery_date` | no | Defaults to today. Not in the past, at most 60 days ahead. |
| `pickup_date` | no | Defaults to `delivery_date` (picked up and delivered the same day). Send an earlier date to have the boxes picked up early and held. Not in the past, not after `delivery_date`. |
| `recipient.name`, `recipient.address` | yes | Write the full address with town and ZIP. Labels print Latin letters only. |
| `recipient.phone`, `recipient.instructions` | no | |
| `boxes` | yes | 1 to 99. One label per box. |
| `price` | yes | What Spitzer's Express charges for this delivery. It is used as is. The holding fee, if any, is added on top. |

Answer: `201 Created` (or `200` if that reference was already booked, with `"already_booked": true`):

```json
{
  "id": "6f1c…",
  "reference": "GM-1001",
  "tracking_number": "SX7KQ4M9TZ2HAB",
  "tracking_url": "https://YOUR-SPITZERS-APP/track/SX7KQ4M9TZ2HAB",
  "status": "scheduled",
  "pickup_date": "2026-12-08",
  "delivery_date": "2026-12-08",
  "recipient": { "name": "Chaim Cohen", "phone": "845-555-1234", "address": "12 Forest Rd, Monroe, NY 10950", "instructions": "Leave at side door" },
  "area": "Monroe",
  "price": 18.5,
  "hold_fee": 0,
  "total": 18.5,
  "boxes_total": 4,
  "boxes": [
    { "box_id": "GE121005", "number": 5, "box_of": 1, "code": "AB23CD45EF", "tracking_url": "https://YOUR-SPITZERS-APP/b/AB23CD45EF", "scanned_at_pickup": null, "scanned_at_delivery": null }
  ],
  "missing_at_pickup": [],
  "picked_up_at": null,
  "arriving_soon_at": null,
  "delivered_at": null,
  "cancelled_at": null,
  "changed_at": null,
  "label_url": "https://YOUR-SPITZERS-APP/api/v1/shipments/6f1c…/label",
  "label": { "format": "zpl", "size": "4x6", "dpi": 203, "zpl": "^XA…^XZ\n^XA…^XZ" }
}
```

Print `label.zpl` exactly as it is (raw ZPL to the Zebra, 4×6 labels, 203 dpi). It holds one label per box.

Booking the same reference again (`"already_booked": true`) gives back the same `tracking_number` and `tracking_url`.

If something is wrong you get `422` with `errors`, a list of what to fix. A wrong or missing key gives `401`.

## Holding boxes

If you want the boxes picked up before the delivery day, send a `pickup_date` earlier than the `delivery_date`. The driver picks them up on the pickup day with the rest of that day's boxes and delivers them on the delivery day.

- **Holding fee:** $3 per box for every day between pickup and delivery. 4 boxes picked up Monday and delivered Wednesday: 4 × 2 × $3 = $24.
- The answer shows it as `hold_fee`; `total` is `price` + `hold_fee`.
- The label shows the delivery day and its shape. The box IDs carry the pickup day.
- If a change later moves the delivery day after the boxes were picked up, the holding fee is worked out again.

## Labels

Each 4×6 label has, from top to bottom:

- A title bar: **GEMSLI DELIVERY** on Gemsli's labels, **SPITZER'S EXPRESS** on everyone else's.
- Your logo, FROM, your REF (order number) and the BOX ID, with the QR code on the right.
- The customer's name, address, phone and note, in big letters on the left.
- On the right: the delivery day's shape with the day inside, the date, the area (MONROE, MONSEY, BORO PARK, WILLIAMSBURG) and the box ID under BOX NUMBER.
- At the bottom: BOX 1 OUT OF 4.

`boxes[].box_id` is the ID without the dash (`GE121005`); the label prints it as `GE-121005`.

## Reprint labels

`GET /api/v1/shipments/{id, tracking number or reference}/label` returns the raw ZPL. Add `?box=GE121005` for only that box.

## Tracking

Every delivery has a **tracking number** and a **public tracking link**, in the booking answer, the look-ups and every status update:

- `tracking_number`: `SX` followed by 12 capital letters and numbers, 14 characters in all, e.g. `SX7KQ4M9TZ2HAB`. It never changes. Letters that look alike (0/O, 1/I/L) are never used. It is random, so nobody can guess another customer's number.
- `tracking_url`: `https://YOUR-SPITZERS-APP/track/{tracking_number}`. Give it to your customer. It opens on any phone or computer with no login or key and never expires. It shows the status (scheduled, picked up, arriving soon, delivered), the delivery date, when it was delivered, the boxes scanned at the door and the driver's delivery photo, if any. It shows the recipient's name and address and your business name, never the price, phone numbers or any other delivery.
- A customer can also type the number at `https://YOUR-SPITZERS-APP/track`.
- **Per box:** each box's `code` is printed in its label's QR code. `boxes[].tracking_url` (`…/b/{code}`) is what the QR code opens: for anyone except the driver it shows the same tracking page as the delivery. Box codes are 10 letters and numbers.

## Look up a delivery

`GET /api/v1/shipments/{id, tracking number or reference}` returns the delivery as above (without the label). The tracking number can be typed with spaces or dashes and in small letters.

`GET /api/v1/shipments?date=2026-12-08` lists all of your deliveries for that day.

## Change a delivery

`PATCH /api/v1/shipments/{id, tracking number or reference}` with only the fields you want to change:

```json
{
  "delivery_date": "2026-12-10",
  "recipient": { "address": "40 Bakertown Rd, Monroe, NY 10950" }
}
```

You can change `pickup_date`, `delivery_date`, `recipient.name`, `recipient.phone`, `recipient.address`, `recipient.instructions`, `boxes`, `price` and `notes`. The `reference` and the tracking number never change.

**When a change is allowed**

| What | Until |
|---|---|
| Anything | The driver starts the route for that delivery's area on its delivery day (when he gets his Google Maps route for Monroe, Monsey, Borough Park, Williamsburg or Other). From then on, every change to a delivery in that area that day gives `409`. Call 845-781-6392. A change can't move a delivery into an area whose route already started that day either. |
| `pickup_date` | Midnight going into the current pickup day (New York time), and only before pickup. |
| `boxes` | The boxes are picked up. |
| Anything | It is delivered or cancelled (`409`). |

- `delivery_date` can't be before the pickup day.
- If you send only `delivery_date` while the pickup can still move, and the boxes weren't being held, the pickup moves with it: picked up and delivered on the new day, no holding fee. To have them held, send both dates.
- Moving the delivery to a later day after the boxes were picked up holds them, and the holding fee is added.

**The answer** is the delivery as above, plus:

- `changed`: what changed, in words.
- `labels_changed`: `true` if anything printed on the label changed (dates, name, phone, address, instructions, number of boxes). If the boxes are still with you, print the new `label.zpl` and put it on in place of the old one. If the pickup day or the number of boxes changed, the box IDs are new.
- `label`: the labels as they are now.

The driver gets a message in his app about every change.

## Cancel

`DELETE /api/v1/shipments/{id, tracking number or reference}` cancels a delivery. It is taken off the driver's route and the price comes off.

You can cancel **until midnight going into the pickup day** (New York time). For a delivery picked up Thursday, the last moment is Wednesday 11:59 PM. On the pickup day itself, or later, you get `409`: call 845-781-6392. A delivered one also gives `409`. The driver gets a message in his app.

## Status updates to your server

Set your webhook address in the client portal. You get a signing secret there (`whsec_…`) and a button that sends a test update (`"event": "ping"`). Spitzer's Express sends a `POST` to your webhook address every time a delivery's status changes. The body is:

```json
{
  "id": "event id (the same id if an update is sent again)",
  "event": "shipment.picked_up",
  "created_at": "2026-12-08T14:02:11Z",
  "shipment": { "…": "same as the delivery above, with tracking_number and tracking_url" }
}
```

| `event` | When |
|---|---|
| `shipment.picked_up` | All its boxes were scanned at your place, or the driver marked the pickup done. If he picked up without scanning some, `missing_at_pickup` lists their numbers. From here it is in transit. |
| `shipment.arriving_soon` | The driver started the route for that area (Monroe, Monsey, Borough Park, Williamsburg). Use it to tell your customer "arriving soon". |
| `shipment.delivered` | The driver marked it delivered. `delivered_at` has the time and each box's `scanned_at_delivery` shows which were scanned at the door. |
| `shipment.cancelled` | It was cancelled. |
| `shipment.updated` | You changed it (`PATCH`), or we moved its delivery to today because it wasn't delivered on its day (no charge for that). `shipment` shows it after the change. |
| `shipment.scheduled` | Only if the driver undid a pickup by mistake. Statuses can go back when the driver corrects a tap; always use the latest. |

- Answer with any `2xx` within 8 seconds. Otherwise it is sent again about every 5 minutes, up to 20 times, keeping each delivery's updates in order.
- Headers: `X-Spitzers-Event` (the event), `X-Spitzers-Timestamp` (Unix seconds) and `X-Spitzers-Signature`.
- **Check the signature:** `X-Spitzers-Signature` is `sha256=` followed by the HMAC-SHA256 (hex) of `timestamp + "." + raw body`, using your signing secret. Reject it if it doesn't match.

```js
const crypto = require("crypto");
function valid(rawBody, headers, secret) {
  const want = "sha256=" + crypto.createHmac("sha256", secret).update(headers["x-spitzers-timestamp"] + "." + rawBody).digest("hex");
  const got = headers["x-spitzers-signature"] || "";
  return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
```
