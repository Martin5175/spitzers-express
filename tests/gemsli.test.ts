import { test } from "node:test";
import assert from "node:assert/strict";
import { checkShipmentInput, codeFromQr, missingNumbers, newBoxCode, numberRanges, shipmentStatus, weekdayOf, shortDate, addDaysISO } from "../lib/shipments-core.ts";
import { boxLabelZpl, dayShape, labelsZpl, qrGraphic, zplText, type LabelBox } from "../lib/labels.ts";
import jsQR from "jsqr";

const TODAY = "2026-12-07"; // a Monday

const good = { reference: "GM-1001", delivery_date: "2026-12-08", recipient: { name: "Cohen", phone: "845-555-1234", address: "12 Forest Rd, Monroe, NY 10950" }, boxes: 4, price: 18.5 };

test("delivery request: good one passes", () => {
  const r = checkShipmentInput(good, TODAY);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.value.boxes, 4);
    assert.equal(r.value.price, 18.5);
    assert.equal(r.value.recipient.instructions, null);
  }
});

test("delivery request: date defaults to today, can be booked ahead, not in the past", () => {
  const noDate = checkShipmentInput({ ...good, delivery_date: undefined }, TODAY);
  assert.ok(noDate.ok && noDate.value.delivery_date === TODAY);
  assert.ok(checkShipmentInput({ ...good, delivery_date: "2027-01-20" }, TODAY).ok);
  const past = checkShipmentInput({ ...good, delivery_date: "2026-12-06" }, TODAY);
  assert.ok(!past.ok && past.errors.some((e) => e.includes("past")));
  assert.ok(!checkShipmentInput({ ...good, delivery_date: "2027-06-01" }, TODAY).ok);
  assert.ok(!checkShipmentInput({ ...good, delivery_date: "12/08/2026" }, TODAY).ok);
});

test("delivery request: missing or bad fields are explained", () => {
  const r = checkShipmentInput({ recipient: {}, boxes: 0 }, TODAY);
  assert.ok(!r.ok);
  if (!r.ok) {
    assert.ok(r.errors.some((e) => e.startsWith("reference")));
    assert.ok(r.errors.some((e) => e.startsWith("recipient.name")));
    assert.ok(r.errors.some((e) => e.startsWith("recipient.address")));
    assert.ok(r.errors.some((e) => e.startsWith("boxes")));
    assert.ok(r.errors.some((e) => e.startsWith("price")));
  }
  assert.ok(!checkShipmentInput({ ...good, boxes: 2.5 }, TODAY).ok);
  assert.ok(!checkShipmentInput({ ...good, price: -1 }, TODAY).ok);
  const p = checkShipmentInput({ ...good, price: "$1,020.457" }, TODAY);
  assert.ok(p.ok && p.value.price === 1020.46);
  assert.ok(checkShipmentInput({ ...good, price: 0 }, TODAY).ok);
});

test("box codes and QR codes", () => {
  const c = newBoxCode();
  assert.match(c, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);
  assert.notEqual(newBoxCode(), newBoxCode());
  assert.equal(codeFromQr("https://app.example.com/b/AB23CD45EF"), "AB23CD45EF");
  assert.equal(codeFromQr("https://app.example.com/b/ab23cd45ef?x=1"), "AB23CD45EF");
  assert.equal(codeFromQr("AB23CD45EF"), "AB23CD45EF");
  assert.equal(codeFromQr("https://google.com/search?q=hi"), null);
  assert.equal(codeFromQr(""), null);
});

test("dates and weekdays", () => {
  assert.equal(weekdayOf("2026-12-07"), "MON");
  assert.equal(weekdayOf("2026-12-08"), "TUE");
  assert.equal(weekdayOf("2026-12-13"), "SUN");
  assert.equal(shortDate("2026-12-08"), "DEC 8");
  assert.equal(addDaysISO("2026-12-31", 1), "2027-01-01");
});

test("delivery status", () => {
  const boxes = [{ scanned_in_at: "t", scanned_out_at: null }, { scanned_in_at: null, scanned_out_at: null }];
  const base = { cancelled: false, dropoffDone: false, pickupDone: false, arrivingSoon: false, boxes };
  assert.equal(shipmentStatus(base), "scheduled");
  assert.equal(shipmentStatus({ ...base, boxes: [boxes[0]] }), "picked_up");
  assert.equal(shipmentStatus({ ...base, pickupDone: true }), "picked_up");
  assert.equal(shipmentStatus({ ...base, pickupDone: true, arrivingSoon: true }), "arriving_soon");
  assert.equal(shipmentStatus({ ...base, arrivingSoon: true }), "scheduled");
  assert.equal(shipmentStatus({ ...base, dropoffDone: true }), "delivered");
  assert.equal(shipmentStatus({ ...base, cancelled: true, dropoffDone: true }), "cancelled");
  // scanned out at the door without being scanned in still counts as picked up
  assert.equal(shipmentStatus({ ...base, boxes: [{ scanned_in_at: null, scanned_out_at: "t" }] }), "picked_up");
});

test("missing boxes and number ranges", () => {
  const b = [
    { number: 3, scanned_in_at: "t", scanned_out_at: null },
    { number: 1, scanned_in_at: null, scanned_out_at: null },
    { number: 2, scanned_in_at: null, scanned_out_at: "t" },
  ];
  assert.deepEqual(missingNumbers(b, "in"), [1]);
  assert.deepEqual(missingNumbers(b, "out"), [1, 3]);
  assert.equal(numberRanges([5, 3, 6, 7, 8, 12, 13]), "3, 5–8, 12, 13");
  assert.equal(numberRanges([4]), "4");
  assert.equal(numberRanges([]), "");
});

const box: LabelBox = {
  boxId: "GE-120817", boxOf: 2, boxCount: 4, url: "https://app.example.com/b/AB23CD45EF", date: "2026-12-08",
  recipientName: "Chaim Cohen", address: "12 Forest Rd, Monroe, NY 10950", phone: "845-555-1234", instructions: "Leave at side door ^XZ",
  area: "Monroe", reference: "GM-1001", from: "Gemsli", title: "Spitzer's Express", logo: null, businessPhone: "845-781-6392",
};

test("label text can't break the printer commands", () => {
  assert.equal(zplText("a^b~c\\d"), "a b c d");
  assert.equal(zplText("Café “quoted”"), 'Cafe "quoted"');
  assert.equal(zplText("כהן Cohen"), "Cohen");
});

test("label has everything on it", () => {
  const z = boxLabelZpl(box);
  assert.ok(z.startsWith("^XA") && z.endsWith("^XZ"));
  assert.equal((z.match(/\^XA/g) || []).length, 1, "the note can't end the label early");
  assert.ok(z.includes("^FDGE-120817^FS"), "box ID under BOX NUMBER");
  assert.ok(z.includes("BOX ID: GE-120817"));
  assert.ok(z.includes("BOX 2 OUT OF 4"));
  assert.ok(z.includes("^FDTUE^FS"), "day in the shape");
  assert.ok(z.includes("DEC 8"));
  assert.ok(z.includes("MONROE"));
  assert.ok(z.includes("Chaim Cohen"));
  assert.ok(z.includes("CUSTOMER INFO:"));
  assert.ok(!z.includes("^BQ"), "QR is a bitmap, not the printer's own barcode");
  assert.ok(z.includes("^FDSPITZER'S EXPRESS^FS"), "title bar");
  assert.ok(z.includes("FROM: GEMSLI"));
  assert.ok(z.includes("REF: GM-1001"));
  assert.ok(!z.includes("^GFA,40,"), "no logo when there's none");
  const two = labelsZpl([box, { ...box, boxId: "GE-120818", boxOf: 3 }]);
  assert.equal((two.match(/\^XA/g) || []).length, 2, "one label per box, printed in one go");
});

test("only Gemsli's labels say S.S. Express at the bottom", () => {
  assert.ok(boxLabelZpl(box).includes("Delivered by Spitzer's Express"), "default");
  const g = boxLabelZpl({ ...box, business: "S.S. Express" });
  assert.ok(g.includes("Delivered by S.S. Express") && !g.includes("Spitzer"));
});

test("Gemsli label: its own title and logo", () => {
  const logo = "^GFA,2,2,1,FFFF";
  const z = boxLabelZpl({ ...box, title: "GEMSLI DELIVERY", logo });
  assert.ok(z.includes("^FDGEMSLI DELIVERY^FS"));
  assert.ok(z.includes("^FO30,170" + logo));
  assert.ok(!z.includes("^FDSPITZER'S EXPRESS^FS"));
});

test("day shapes are different from each other", () => {
  const days = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;
  const shapes = days.map((d) => dayShape(d, 64).gf);
  assert.equal(new Set(shapes).size, 7);
  // the circle (radius 30 in a 64-dot square) is filled black
  const hex = dayShape("SUN", 64).gf.split(",").pop()!;
  const black = [...hex].reduce((n, h) => n + parseInt(h, 16).toString(2).split("1").length - 1, 0);
  assert.ok(Math.abs(black - Math.PI * 30 * 30) < 60, `black dots: ${black}`);
});

test("label QR code reads back and stays in the top section", () => {
  for (const url of ["https://app.example.com/b/AB23CD45EF", "https://a-much-longer-domain.example.com/tracking/b/AB23CD45EFGH" + "X".repeat(40)]) {
    const { gf, size } = qrGraphic(url, 228);
    assert.ok(size <= 228, "fits between the title bar and the line");
    const [, total, , rowBytes, hex] = gf.split(",");
    const rb = Number(rowBytes), rows = Number(total) / rb;
    const pad = 16, w = size + pad * 2, data = new Uint8ClampedArray(w * w * 4).fill(255);
    for (let y = 0; y < rows; y++) for (let x = 0; x < size; x++) {
      const byte = parseInt(hex.substr((y * rb + (x >> 3)) * 2, 2), 16);
      if (byte & (0x80 >> (x & 7))) { const i = ((y + pad) * w + x + pad) * 4; data[i] = data[i + 1] = data[i + 2] = 0; }
    }
    assert.equal(jsQR(data, w, w)?.data, url);
  }
  const z = boxLabelZpl(box);
  const [, x, y] = z.match(/\^FO(\d+),(\d+)\^GFA,\d+,\d+,\d+,[0-9A-F]+\^FS/g)!.map((f) => f.match(/\^FO(\d+),(\d+)/)!).find((m) => Number(m[2]) < 400 && Number(m[1]) > 500)!;
  assert.ok(Number(x) >= 548 && Number(y) >= 150 && Number(y) + qrGraphic(box.url, 228).size <= 400 && Number(x) + qrGraphic(box.url, 228).size <= 790, "QR below the title bar and above the line");
});
