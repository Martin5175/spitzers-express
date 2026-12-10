import { test } from "node:test";
import assert from "node:assert/strict";
import { boxLabelId, checkShipmentInput, cleanBoxId, daysBetween, holdFee, pickupOpen, planChange, prefixFrom, prettyBoxId, type ShipmentNow } from "../lib/shipments-core.ts";
import { bestOrder } from "../lib/route.ts";

const TODAY = "2026-12-07"; // a Monday
const good = { reference: "GM-1", delivery_date: "2026-12-09", recipient: { name: "Cohen", address: "12 Forest Rd, Monroe, NY 10950" }, boxes: 4, price: 18.5 };

test("booking: pickup is the delivery day unless they send an earlier one", () => {
  const same = checkShipmentInput(good, TODAY);
  assert.ok(same.ok && same.value.pickup_date === "2026-12-09");
  const held = checkShipmentInput({ ...good, pickup_date: "2026-12-07" }, TODAY);
  assert.ok(held.ok && held.value.pickup_date === "2026-12-07");
  assert.ok(!checkShipmentInput({ ...good, pickup_date: "2026-12-10" }, TODAY).ok, "pickup after delivery");
  assert.ok(!checkShipmentInput({ ...good, pickup_date: "2026-12-06" }, TODAY).ok, "pickup in the past");
  assert.ok(!checkShipmentInput({ ...good, delivery_date: "2026-02-30" }, TODAY).ok, "no such day");
});

test("holding fee: $3 per box per extra day", () => {
  assert.equal(daysBetween("2026-12-07", "2026-12-09"), 2);
  assert.equal(holdFee("2026-12-07", "2026-12-09", 4), 24);
  assert.equal(holdFee("2026-12-09", "2026-12-09", 4), 0);
  assert.equal(holdFee("2026-12-30", "2027-01-02", 1), 9);
});

test("cancel: allowed until midnight going into the pickup day", () => {
  assert.ok(pickupOpen("2026-12-08", "2026-12-07"), "day before: yes");
  assert.ok(!pickupOpen("2026-12-08", "2026-12-08"), "pickup day: no");
  assert.ok(!pickupOpen("2026-12-08", "2026-12-09"), "after: no");
});

const now: ShipmentNow = {
  status: "scheduled", pickup_date: "2026-12-08", delivery_date: "2026-12-08", box_count: 3, price: 20,
  recipient_name: "Cohen", recipient_phone: null, address: "12 Forest Rd, Monroe, NY", instructions: null, notes: null,
};

test("change: moving the day before pickup moves the pickup too (no hold)", () => {
  const r = planChange(now, { delivery_date: "2026-12-10" }, TODAY);
  assert.ok(r.ok);
  if (r.ok) {
    assert.equal(r.plan.pickup_date, "2026-12-10");
    assert.equal(r.plan.delivery_date, "2026-12-10");
    assert.ok(r.plan.pickupMoved && r.plan.labelsChanged);
  }
});

test("change: on the pickup day the pickup stays, a later delivery day holds the boxes", () => {
  const r = planChange(now, { delivery_date: "2026-12-10" }, "2026-12-08");
  assert.ok(r.ok && r.plan.pickup_date === "2026-12-08" && r.plan.delivery_date === "2026-12-10" && !r.plan.pickupMoved);
  const moveP = planChange(now, { pickup_date: "2026-12-09" }, "2026-12-08");
  assert.ok(!moveP.ok && moveP.status === 422);
});

test("change: boxes only before pickup; nothing after delivery or cancel", () => {
  assert.ok(planChange(now, { boxes: 5 }, TODAY).ok);
  const picked = planChange({ ...now, status: "picked_up" }, { boxes: 5 }, "2026-12-08");
  assert.ok(!picked.ok);
  assert.ok(planChange({ ...now, status: "picked_up" }, { recipient: { address: "1 Main St, Monsey, NY" } }, "2026-12-08").ok, "address after pickup is fine");
  const done = planChange({ ...now, status: "delivered" }, { notes: "x" }, TODAY);
  assert.ok(!done.ok && done.status === 409);
  assert.ok(!planChange({ ...now, status: "cancelled" }, { notes: "x" }, TODAY).ok);
});

test("change: delivery can't be before pickup, reference can't change, lines describe it", () => {
  const held = { ...now, pickup_date: "2026-12-08", delivery_date: "2026-12-10" };
  assert.ok(!planChange(held, { delivery_date: "2026-12-07" }, TODAY).ok);
  assert.ok(!planChange(now, { reference: "NEW" }, TODAY).ok);
  const r = planChange(now, { recipient: { address: "40 Bakertown Rd, Monroe, NY" }, price: 25 }, TODAY);
  assert.ok(r.ok && r.plan.addressChanged && r.plan.lines.length === 2 && r.plan.lines[0].startsWith("Address:"));
  const nothing = planChange(now, {}, TODAY);
  assert.ok(nothing.ok && nothing.plan.lines.length === 0 && !nothing.plan.labelsChanged);
});

test("route order: closest stop next, no going back and forth", () => {
  // Start at 0 on a line; stops at 5, 1, 3 → 1, 3, 5
  const pos = [0, 5, 1, 3];
  const cost = pos.map((a) => pos.map((b) => Math.abs(a - b)));
  assert.deepEqual(bestOrder(cost), [2, 3, 1]);
});

test("box IDs: customer letters, pickup month and day, box of the day", () => {
  assert.equal(prefixFrom("Gemsli"), "GE");
  assert.equal(prefixFrom("4 Kids Toys"), "KI");
  assert.equal(prefixFrom("X"), "XX");
  assert.equal(boxLabelId("GE", "2026-12-10", 1), "GE121001");
  assert.equal(boxLabelId("GE", "2026-01-05", 12), "GE010512");
  assert.equal(boxLabelId("GE", "2026-12-10", 104), "GE1210104");
  assert.equal(prettyBoxId("GE121001"), "GE-121001");
  assert.equal(cleanBoxId("ge-1210 01"), "GE121001");
  assert.equal(cleanBoxId("GE1210104"), "GE1210104");
  assert.equal(cleanBoxId("12"), null);
  assert.equal(cleanBoxId("https://x/b/AB23CD45EF"), null);
});
