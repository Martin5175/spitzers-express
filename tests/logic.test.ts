import { test } from "node:test";
import assert from "node:assert/strict";
import { detectArea } from "../lib/areas.ts";
import { mapsLinks } from "../lib/maps.ts";
import { findMatches, duplicateGroups } from "../lib/match.ts";
import { allocateOldestFirst } from "../lib/money.ts";
import { patternsFor } from "../lib/suggest.ts";
import { parsePayment, stripCardData, parseDeliverySheet, parseDateCell } from "../lib/importSheet.ts";

test("areas", () => {
  assert.equal(detectArea("BP /Williamsburg"), "Williamsburg");
  assert.equal(detectArea("BP"), "Borough Park");
  assert.equal(detectArea("Flatbush"), "Borough Park");
  assert.equal(detectArea("Crown Heights"), "Williamsburg");
  assert.equal(detectArea("3 Opal ct. Pomona"), "Monsey");
  assert.equal(detectArea("New square"), "Monsey");
  assert.equal(detectArea("52 Bakertown rd"), "Monroe");
  assert.equal(detectArea("4014 18th Ave"), "Borough Park");
  assert.equal(detectArea("664 Bedford Avenue"), "Williamsburg");
  assert.equal(detectArea("Clark NJ"), null);
  assert.equal(detectArea("16 Main St, Brooklyn, NY 11219"), "Borough Park");
  assert.equal(detectArea("16 Main St, Brooklyn, NY 11211"), "Williamsburg");
  assert.equal(detectArea("16 Main St, Monroe, NY 10950"), "Monroe");
  assert.equal(detectArea("7 Secor Rd, Spring Valley, NY 10977"), "Monsey");
});

test("maps links split at 10", () => {
  const stops = Array.from({ length: 23 }, (_, i) => ({ address: `${i + 1} Main st`, area: "Monroe" }));
  const l = mapsLinks(stops);
  assert.equal(l.length, 3);
  assert.ok(l[0].includes("destination=10%20Main%20st%2C%20Monroe%2C%20NY"));
  assert.ok(decodeURIComponent(l[0]).includes("1 Main st, Monroe, NY|2 Main st"));
});

test("matching", () => {
  const items = [{ name: "Jewelry Master" }, { name: "Gemsli" }, { name: "Balabosta", aliases: ["Bolbusta"] }];
  assert.equal(findMatches("jewelry masters", items)[0].item.name, "Jewelry Master");
  assert.equal(findMatches("balebusta", items)[0].item.name, "Balabosta");
  const g = duplicateGroups(["Sign up ny", "Sign Up NY", "sign up ny ", "Birtch Kitchen", "Birch Kitchen", "Gemsli", "GEMSLI", "Em Kay"]);
  assert.equal(g.length, 3);
});

test("allocation", () => {
  const r = allocateOldestFirst(100, [
    { job_id: "b", job_date: "2026-11-02", balance: 35 },
    { job_id: "a", job_date: "2026-11-01", balance: 50 },
    { job_id: "c", job_date: "2026-11-03", balance: 40 },
  ]);
  assert.deepEqual(r.allocations, [{ job_id: "a", amount: 50 }, { job_id: "b", amount: 35 }, { job_id: "c", amount: 15 }]);
  assert.equal(r.leftover, 0);
  assert.equal(allocateOldestFirst(10, []).leftover, 10);
});

test("patterns", () => {
  const s = (kind: "pickup" | "dropoff", a: string) => ({ kind, contact_id: null, address_id: null, address_text: a, area: null, instructions: null });
  const jobs = [
    { id: "1", job_date: "2026-11-20", price: 35, description: null, stops: [s("pickup", "203 Rutledge"), s("dropoff", "Monroe")] },
    { id: "2", job_date: "2026-11-18", price: 35, description: null, stops: [s("pickup", "203 Rutledge"), s("dropoff", "Monroe")] },
    { id: "3", job_date: "2026-11-10", price: 45, description: null, stops: [s("pickup", "203 Rutledge"), s("dropoff", "Monroe")] },
    { id: "4", job_date: "2026-10-01", price: 60, description: null, stops: [s("pickup", "53 Forest rd"), s("dropoff", "Williamsburg")] },
  ];
  const p = patternsFor(jobs, [], "2026-11-22");
  assert.equal(p[0].count, 3);
  assert.equal(p[0].price?.amount, 35);
  const p2 = patternsFor(jobs, [{ pattern_key: p[0].key, amount: 40 }], "2026-11-22");
  assert.equal(p2[0].price?.amount, 40);
  assert.ok(p2[0].price?.saved);
});

test("payments + card stripping", () => {
  assert.deepEqual(parsePayment("paid 35(zelle)"), { amount: 35, method: "Zelle", raw: "paid 35(zelle)" });
  assert.equal(parsePayment("cc 25")?.method, "Card");
  assert.equal(parsePayment("charged cc 60")?.amount, 60);
  assert.equal(parsePayment("please send a invoice"), null);
  const s = stripCardData("card 4111 1111 1111 1111 exp 12/27 cvv 123");
  assert.ok(s.removed);
  assert.ok(!/4111|12\/27|123/.test(s.text));
  assert.equal(parseDateCell("Nov 3", 2026), "2026-11-03");
  assert.equal(parseDateCell("October 5 2026", 2025), "2026-10-05");
});

test("delivery sheet", () => {
  const rows = [
    ["Date", "Customer Name", "Pick Up Location", "Drop off Location", "Description", "Rate", "Payment Meth", "Payment Status"],
    [],
    ["Nov 4", "Luxury Linen", "16 Arlington", "BP /Williamsburg", "3 stops", 80, "paid 80"],
    ["", "All in one appliances", "1 Lemberg", "Williamsburg", "2 stops", 70, "", "please send a invoice"],
    ["", "Gemsli", "", "", "", 169, "paid 879.29"],
  ];
  const r = parseDeliverySheet("November", rows, 2026);
  assert.equal(r.length, 3);
  assert.equal(r[1].date, "2026-11-04");
  assert.ok(r[1].invoiceRequested);
  assert.equal(r[0].payment?.amount, 80);
  assert.ok(r[2].flags.some((f) => f.includes("doesn't match")));
});

test("card data never survives", () => {
  for (const s of ["4111 1111 1111 1111 12/27 cvv 123", "card 4111-1111-1111-1111 exp 09/28", "amex 3782 822463 10005 sec code 1234", "4111111111111111"]) {
    const t = stripCardData(s).text;
    assert.ok(!/\d{4}[ -]?\d{4}|\d{2}\/\d{2}|\b\d{3,4}\b/.test(t), t);
  }
  assert.equal(stripCardData("call 845-781-6392").text, "call 845-781-6392");
});

import { fillMessage, DEFAULT_PHOTO_MESSAGE } from "../lib/photoMessage.ts";
test("photo message", () => {
  const m = fillMessage(DEFAULT_PHOTO_MESSAGE, { customer: "Gemsli", address: "52 Bakertown Rd", time: "2:15 PM", business: "Spitzer's Express", phone: "845-781-6392" });
  assert.equal(m, "Hi Gemsli, your delivery to 52 Bakertown Rd was completed at 2:15 PM. Photo attached. Thank you! – Spitzer's Express 845-781-6392. Reply STOP to opt out.");
  assert.equal(fillMessage("Delivered {item} to {address}!", { item: "cake", address: "" }), "Delivered cake to!");
});

import { periodRange } from "../lib/periods.ts";
test("periods", () => {
  assert.deepEqual(periodRange("week", 0, "2026-11-22").from, "2026-11-22"); // Sunday
  assert.equal(periodRange("week", 0, "2026-11-25").to, "2026-11-28");
  assert.equal(periodRange("week", -1, "2026-11-25").from, "2026-11-15");
  const m = periodRange("month", -1, "2026-03-10");
  assert.equal(m.from, "2026-02-01"); assert.equal(m.to, "2026-02-28");
  assert.equal(periodRange("month", 2, "2026-11-10").from, "2027-01-01");
  assert.equal(periodRange("year", 0, "2026-11-10").to, "2026-12-31");
});

import { buildWorkbook } from "../lib/exportSheet.ts";
test("excel export layout", () => {
  const base = { description: null, notes: null, delivery_status: "delivered", invoice_requested: false, invoice_number: null, extras: [], payments: [] };
  const tabs = buildWorkbook([
    { ...base, id: "1", job_date: "2026-11-03", customer: "Em Kay", stops: [{ kind: "pickup", address_text: "203 Rutledge", contact: null }, { kind: "dropoff", address_text: "Monroe", contact: null }], total: 35, paid: 35, balance: 0, payments: [{ amount: 35, method: "Zelle" }] },
    { ...base, id: "2", job_date: "2026-11-03", customer: "All in one appliances", invoice_requested: true, stops: [{ kind: "pickup", address_text: "1 Lemberg", contact: null }, { kind: "dropoff", address_text: "Williamsburg", contact: null }, { kind: "dropoff", address_text: "BP", contact: null }], total: 60, paid: 0, balance: 60 },
    { ...base, id: "3", job_date: "2026-10-29", customer: "Gemsli", stops: [], total: 150, paid: 0, balance: 150 },
  ], [{ name: "Gemsli", phone: null, email: null, address: null, balance: 150 }]);
  assert.deepEqual(tabs.map((t) => t.name), ["October 2026", "November 2026", "Open Balances", "Customer Info"]);
  const nov = tabs[1].rows;
  assert.deepEqual(nov[2], ["Nov 3", "Em Kay", "203 Rutledge", "Monroe", "", 35, "paid 35(zelle)", ""]);
  assert.deepEqual(nov[3], ["", "All in one appliances", "1 Lemberg", "Williamsburg / BP", "2 stops", 60, "", "unpaid, please send a invoice"]);
  assert.equal(nov[nov.length - 1][5], 95);
});

// ---------- Update 3 ----------
import { bestOrder, pathCost } from "../lib/route.ts";
import { docIdFromUrl, keyLines, lineSimilarity, locateLine, paragraphsFromDoc } from "../lib/docLines.ts";
import { withoutPhoto } from "../lib/photoMessage.ts";
import { AREAS } from "../lib/areas.ts";

test("Brooklyn: Borough Park comes before Williamsburg", () => {
  assert.ok(AREAS.indexOf("Borough Park") < AREAS.indexOf("Williamsburg"));
});

// stops on a line: positions 0 (driver), then stops at 5, 1, 9, 3
function lineCost(pos: number[]) {
  return pos.map((a) => pos.map((b) => Math.abs(a - b)));
}

test("route: closest first from where the driver is", () => {
  const order = bestOrder(lineCost([0, 5, 1, 9, 3]));
  assert.deepEqual(order, [2, 4, 1, 3]); // 1 → 3 → 5 → 9
});

test("route: drop-off never before its pickup", () => {
  // stop 1 is a pickup at 9, stop 2 its drop-off at 1: must go to 9 first even though 1 is closer
  const cost = lineCost([0, 9, 1, 5]);
  const order = bestOrder(cost, [[], [], [1], []]);
  assert.ok(order.indexOf(1) < order.indexOf(2));
});

test("route: big lists (heuristic) are still sensible", () => {
  const pos = [0, ...Array.from({ length: 20 }, (_, i) => ((i * 7) % 20) + 1)];
  const order = bestOrder(lineCost(pos));
  assert.equal(order.length, 20);
  assert.equal(new Set(order).size, 20);
  assert.equal(pathCost(lineCost(pos), order), 20); // straight out along the line
});

test("google doc link to id", () => {
  assert.equal(docIdFromUrl("https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit?usp=sharing"), "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  assert.equal(docIdFromUrl("https://docs.google.com/document/u/0/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit"), "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  assert.equal(docIdFromUrl("hello"), null);
});

function para(start: number, text: string, strike = false) {
  return { startIndex: start, endIndex: start + text.length + 1, paragraph: { elements: [{ startIndex: start, endIndex: start + text.length + 1, textRun: { content: text + "\n", textStyle: strike ? { strikethrough: true } : {} } }] } };
}

test("google doc lines", () => {
  const doc = { body: { content: [
    para(1, "Monday 12/1"),
    para(13, "52 Bakertown rd 3 boxes", true),
    para(37, ""),
    para(38, "4014 18th Ave"),
    { table: { tableRows: [{ tableCells: [{ content: [para(60, "4014 18th Ave")] }] }] } },
  ] } };
  const lines = keyLines(paragraphsFromDoc(doc));
  assert.equal(lines.length, 4);
  assert.equal(lines[1].struck, true);
  assert.equal(lines[2].key, "4014 18th ave#1");
  assert.equal(lines[3].key, "4014 18th ave#2");
  // the line break itself is not crossed out
  assert.equal(lines[2].end - lines[2].start, "4014 18th Ave".length);
  assert.equal(locateLine(lines, { line_key: "4014 18th ave#2", text: "4014 18th Ave" })!.start, 60);
  assert.ok(lineSimilarity("Deliver 3 boxes to 4014 18th Ave", "Deliver 4 boxes to 4014 18th Ave apt 2") >= 0.5);
  assert.ok(lineSimilarity("Deliver 3 boxes to 4014 18th Ave", "Pick up cake 25 Main St Monsey") < 0.5);
});

test("text without photo drops 'Photo attached'", () => {
  const t = fillMessage(DEFAULT_PHOTO_MESSAGE, { customer: "Gemsli", address: "52 Bakertown Rd", time: "2:15 PM", business: "Spitzer's Express", phone: "845-781-6392" });
  const w = withoutPhoto(t);
  assert.ok(!/photo/i.test(w));
  assert.ok(w.includes("completed at 2:15 PM. Thank you!"));
  assert.equal(withoutPhoto("Delivered! See photo attached. Thanks"), "Delivered! Thanks");
});

import { rowsFromSheet, sourceUrl } from "../lib/docLines.ts";

test("google sheet rows", () => {
  assert.equal(docIdFromUrl("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit#gid=0"), "sheet:1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789");
  assert.equal(sourceUrl("sheet:abc"), "https://docs.google.com/spreadsheets/d/abc/edit");
  const cell = (v: string, strike = false) => ({ formattedValue: v, effectiveFormat: { textFormat: { strikethrough: strike } } });
  const book = { sheets: [{ properties: { sheetId: 7, title: "Jobs" }, data: [{ rowData: [
    { values: [cell("Date"), cell("Address"), cell("Notes")] },
    { values: [cell("12/1", true), cell("52 Bakertown rd", true), cell("", false)] },
    {},
    { values: [cell("12/2"), cell("4014 18th Ave"), cell("2 boxes")] },
  ] }] }, { properties: { sheetId: 9, title: "Old", hidden: true }, data: [{ rowData: [{ values: [cell("x")] }] }] }] };
  const rows = rowsFromSheet(book);
  assert.equal(rows.length, 3);
  assert.equal(rows[1].struck, true); // empty cells don't count
  assert.equal(rows[2].text, "12/2 | 4014 18th Ave | 2 boxes");
  assert.equal(rows[2].ai, "ROW 4: Date: 12/2 | Address: 4014 18th Ave | Notes: 2 boxes");
  assert.deepEqual(rows[2].sheet, { sheetId: 7, row: 3, cols: 3 });
});

import { reallocate } from "../lib/money.ts";

test("editing a payment re-splits it: same jobs first, then oldest", () => {
  const open = [
    { job_id: "old", job_date: "2026-11-01", balance: 20 },
    { job_id: "paid", job_date: "2026-11-10", balance: 35 },
    { job_id: "new", job_date: "2026-11-20", balance: 15 },
  ];
  // $35 payment that paid job "paid" is raised to $60
  assert.deepEqual(reallocate(60, ["paid"], open), { allocations: [{ job_id: "paid", amount: 35 }, { job_id: "old", amount: 20 }, { job_id: "new", amount: 5 }], leftover: 0 });
  // lowered to $10: stays on the same job
  assert.deepEqual(reallocate(10, ["paid"], open), { allocations: [{ job_id: "paid", amount: 10 }], leftover: 0 });
  // more than everything owed: extra is credit
  assert.equal(reallocate(100, ["paid"], open).leftover, 30);
});

import { pairSheetRows } from "../lib/docLines.ts";

test("sheet with separate pickup (P) and drop-off rows, linked by notes", () => {
  const cell = (v: string, note?: string) => ({ formattedValue: v, note });
  const book = { sheets: [{ properties: { sheetId: 1, title: "Sheet1" }, data: [{ rowData: [
    { values: [cell("12 Quickway Unit 303"), cell("P"), cell("Horowitz", "to Tversky Brooklyn NY")] },
    { values: [cell("5 Main St Monsey"), cell(""), cell("Klein")] },
    { values: [cell("9 Dykes Pk"), cell("P"), cell("Weiss", "to Gold Monsey")] },
    { values: [cell("20 Grove St"), cell(""), cell("Gold", "Weiss")] },
    { values: [cell("1234 47th St"), cell(""), cell("Tversky", "Horowitz")] },
  ] }] }] };
  const rows = keyLines(rowsFromSheet(book));
  assert.equal(rows.length, 5);
  assert.equal(rows[0].pickupRow, true);
  assert.equal(rows[0].text, "12 Quickway Unit 303 | P | Horowitz"); // notes never change the row's key
  assert.match(rows[0].ai!, /^PICKUP ROW 1: 12 Quickway Unit 303 \| P \| Horowitz \| NOTE: to Tversky Brooklyn NY$/);
  assert.match(rows[4].ai!, /^ROW 5: 1234 47th St \| Tversky \| NOTE: Horowitz$/); // first row isn't mistaken for column names
  const pairs = pairSheetRows(rows).map(([p, d]) => [p.sheet!.row, d.sheet!.row]);
  assert.deepEqual(pairs, [[0, 4], [2, 3]]); // Klein (row 2) is left alone
});

test("sheet 'CC' with no amount counts as paid in full", () => {
  const rows = [
    ["Date", "Customer Name", "Pick Up Location", "Drop off Location", "Description", "Rate", "Payment Meth", "Payment Status"],
    ["Nov 5", "Luxury Linen", "16 Arlington", "Williamsburg", "", 45, "CC"],
    ["", "Sign Up NY", "1 Lemberg", "Monsey", "", 30, "", "cc"],
  ];
  const r = parseDeliverySheet("November", rows, 2026);
  assert.equal(r[0].payment?.amount, 45);
  assert.equal(r[0].payment?.method, "Card");
  assert.equal(r[1].payment?.amount, 30);
  assert.ok(!r[0].flags.some((f) => f.includes("no amount")));
});

import { locateToMark } from "../lib/docLines.ts";

test("a line written twice is never crossed out by guessing", () => {
  const p = (text: string, start: number, struck = false) => ({ text, start, end: start + 1, struck });
  const line = { line_key: "4014 18th ave#1", text: "4014 18th Ave" };
  assert.equal(locateToMark(keyLines([p("4014 18th Ave", 0), p("4014 18th Ave", 1)]), line, true), null);
  assert.equal(locateToMark(keyLines([p("4014 18th Ave", 0, true), p("4014 18th Ave", 1)]), line, true)!.start, 1);
  assert.equal(locateToMark(keyLines([p("4014 18th Ave", 3)]), line, true)!.start, 3);
});
