# Spitzer's Express API

Book a delivery, get Spitzer's Express labels back for your Zebra printer, give your customer a tracking number and link, and receive status updates.

- **Base address:** `https://YOUR-SPITZERS-APP`
- **Key:** make your own in the **client portal** at `https://YOUR-SPITZERS-APP/portal` (sign in with your work email; you get a code by email). Send it with every request as the header `Authorization: Bearer YOUR_API_KEY`. Keys look like `sxk_live_…`. A key is shown once when you make it; you can make more and turn old ones off there at any time, so you can change keys without stopping.
- **Format:** JSON in, JSON out. Dates are `YYYY-MM-DD`, New York time. Prices are in dollars.

## How it fits together

1. In your system you rate the package against UPS as usual, and choose **Spitzer's Express** as the carrier.
2. You send the delivery here (one call per address). You choose the **delivery date**, today or up to 60 days ahead.
3. You get back one **4×6 label per box** as ZPL. Send it straight to the Zebra printer; all labels for the delivery print in one go.
4. The driver picks up everything for that day from your place, scanning each box. You get status updates as things happen.

All of your deliveries for one day are one pickup from you. Box numbers count up through the whole day (1, 2, 3 …), so the driver can find any box by its big number. Each label also has a black shape for the delivery day (circle Sun, square Mon, triangle Tue, diamond Wed, star Thu, hexagon Fri) so a box from another day stands out.

## Book a delivery

`POST /api/v1/shipments`

```json
{
  "reference": "GM-1001",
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
| `recipient.name`, `recipient.address` | yes | Write the full address with town and ZIP. Labels print Latin letters only. |
| `recipient.phone`, `recipient.instructions` | no | |
| `boxes` | yes | 1 to 99. One label per box. |
| `price` | yes | What Spitzer's Express charges for this delivery. It is used as is. |

Answer: `201 Created` (or `200` if that reference was already booked, with `"already_booked": true`):

```json
{
  "id": "6f1c…",
  "reference": "GM-1001",
  "tracking_number": "SX7KQ4M9TZ2HAB",
  "tracking_url": "https://YOUR-SPITZERS-APP/track/SX7KQ4M9TZ2HAB",
  "status": "scheduled",
  "delivery_date": "2026-12-08",
  "recipient": { "name": "Chaim Cohen", "phone": "845-555-1234", "address": "12 Forest Rd, Monroe, NY 10950", "instructions": "Leave at side door" },
  "area": "Monroe",
  "price": 18.5,
  "boxes_total": 4,
  "boxes": [
    { "number": 5, "box_of": 1, "code": "AB23CD45EF", "tracking_url": "https://YOUR-SPITZERS-APP/b/AB23CD45EF", "scanned_at_pickup": null, "scanned_at_delivery": null }
  ],
  "missing_at_pickup": [],
  "picked_up_at": null,
  "arriving_soon_at": null,
  "delivered_at": null,
  "cancelled_at": null,
  "label_url": "https://YOUR-SPITZERS-APP/api/v1/shipments/6f1c…/label",
  "label": { "format": "zpl", "size": "4x6", "dpi": 203, "zpl": "^XA…^XZ\n^XA…^XZ" }
}
```

Print `label.zpl` exactly as it is (raw ZPL to the Zebra, 4×6 labels, 203 dpi). It holds one label per box.

Booking the same reference again (`"already_booked": true`) gives back the same `tracking_number` and `tracking_url`.

If something is wrong you get `422` with `errors`, a list of what to fix. A wrong or missing key gives `401`.

## Reprint labels

`GET /api/v1/shipments/{id, tracking number or reference}/label` returns the raw ZPL. Add `?box=5` for only box number 5.

## Tracking

Every delivery has a **tracking number** and a **public tracking link**, in the booking answer, the look-ups and every status update:

- `tracking_number`: `SX` followed by 12 capital letters and numbers, 14 characters in all, e.g. `SX7KQ4M9TZ2HAB`. It never changes. Letters that look alike (0/O, 1/I/L) are never used. It is random, so nobody can guess another customer's number.
- `tracking_url`: `https://YOUR-SPITZERS-APP/track/{tracking_number}`. Give it to your customer. It opens on any phone or computer with no login or key and never expires. It shows the status (scheduled, picked up, arriving soon, delivered), the delivery date, when it was delivered, the boxes scanned at the door and the driver's delivery photo, if any. It shows the recipient's name and address and your business name, never the price, phone numbers or any other delivery.
- A customer can also type the number at `https://YOUR-SPITZERS-APP/track`.
- **Per box:** each box's `code` is printed in its label's QR code. `boxes[].tracking_url` (`…/b/{code}`) is what the QR code opens: for anyone except the driver it shows the same tracking page as the delivery. Box codes are 10 letters and numbers.

## Look up a delivery

`GET /api/v1/shipments/{id, tracking number or reference}` returns the delivery as above (without the label). The tracking number can be typed with spaces or dashes and in small letters.

`GET /api/v1/shipments?date=2026-12-08` lists all of your deliveries for that day.

## Cancel

`DELETE /api/v1/shipments/{id, tracking number or reference}` cancels a delivery that isn't delivered yet. It is taken off the driver's route and the price comes off. A delivered one gives `409`. To change the date or the number of boxes, cancel and book again with a new reference.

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
