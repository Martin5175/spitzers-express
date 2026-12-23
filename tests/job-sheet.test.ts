import { test } from "node:test";
import assert from "node:assert/strict";
import { JOB_COLUMNS, jobDay, jobStatus, matchRows, packFields, planWrites, readJobRows, rowProblem, setupRequests, wantsCancel, type JobState } from "../lib/jobSheet.ts";

const TODAY = "2026-12-23";
type V = string | number;
const cell = (v: V, struck = false) => ({ formattedValue: String(v), effectiveValue: typeof v === "number" ? { numberValue: v } : {}, effectiveFormat: { textFormat: { strikethrough: struck } } });
const OLD = JOB_COLUMNS.filter((c) => !c.includes("Phone")); // tabs made before the phone columns must keep working
const book = (rows: V[][], struck: number[] = [], head: readonly string[] = OLD) => ({ sheets: [
  { properties: { sheetId: 1, title: "Old jobs" }, data: [{ rowData: [{ values: [cell("52 Bakertown"), cell("P")] }] }] },
  { properties: { sheetId: 5, title: "Jobs" }, data: [{ rowData: [{ values: head.map((c) => cell(c)) }, ...rows.map((r, i) => ({ values: r.map((v) => cell(v, struck.includes(i))) }))] }] },
] });
const row = (id = "", status = "", over: Partial<Record<number, V>> = {}): V[] => {
  const r: V[] = ["12/24/2026", "Horowitz", "12 Quickway, Monroe", "Tversky", "1234 47th St, Brooklyn", "2 boxes", "$35", "ring bell", id, status];
  Object.entries(over).forEach(([i, v]) => (r[Number(i)] = v!));
  return r;
};
const read = (rows: V[][], struck?: number[]) => readJobRows(book(rows, struck))!;
const job = (over: Partial<JobState> = {}): JobState => ({ delivery_status: "upcoming", job_date: "2026-12-24", stops: [{ kind: "pickup", status: "pending", completed_at: null }, { kind: "dropoff", status: "pending", completed_at: null }], ...over });

test("jobs tab: columns are read by heading, other tabs are ignored", () => {
  const rows = read([row(), ["", "", "", "", "", "", "", "", "", ""], ["12/25/2026"], row("SE-ABC234")]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].fields, { date: "2026-12-24", pickupName: "Horowitz", pickupAddress: "12 Quickway, Monroe", dropoffName: "Tversky", dropoffAddress: "1234 47th St, Brooklyn", items: "2 boxes", price: "$35", notes: "ring bell", dropoffPhone: "", pickupPhone: "" });
  assert.equal(rows[1].id, "SE-ABC234");
  assert.equal(rows[1].row, 4);
  assert.equal(readJobRows({ sheets: [book([]).sheets[0]] }), null);
});

test("jobs tab: dates", () => {
  assert.deepEqual(jobDay(read([row("", "", { 0: 46380 })])[0].fields.date, TODAY), { day: "2026-12-24" }); // a real Sheets date
  assert.deepEqual(jobDay(read([row("", "", { 0: "Dec 24" })])[0].fields.date, TODAY), { day: "2026-12-24" });
  assert.deepEqual(jobDay("2026-01-02", TODAY), { day: "2027-01-02" }); // "1/2" typed in December
  assert.deepEqual(jobDay("2026-12-22", TODAY), { day: TODAY }); // yesterday's row goes on today
  for (const bad of ["", "soon", "2026-02-31", "2026-11-02", "2027-09-01"]) assert.ok("problem" in jobDay(bad, TODAY), bad);
});

test("jobs tab: a row with something missing says so and is not a job", () => {
  assert.equal(rowProblem(read([row()])[0].fields, TODAY), null);
  assert.equal(rowProblem(read([row("", "", { 4: "", 6: "35 cash" })])[0].fields, TODAY), "drop-off address is missing, price isn't a number");
  const w = planWrites(matchRows(read([row("", "", { 2: "" })]), new Map()), new Map(), TODAY);
  assert.deepEqual(w.cells.map((c) => c.value), ["⚠️ Fix: pickup address is missing"]);
});

test("jobs tab: rows follow their Job #, not their place or text", () => {
  const f = packFields(read([row()])[0].fields);
  const known = new Map([["SE-AAAAAA", f], ["SE-BBBBBB", f]]);
  // two identical deliveries, sorted the other way round, with a new identical one above
  const m = matchRows(read([row(), row("SE-BBBBBB"), row("SE-AAAAAA")]), known);
  assert.deepEqual(m.map((x) => [x.kind, (x as any).id]), [["new", null], ["job", "SE-BBBBBB"], ["job", "SE-AAAAAA"]]);
});

test("jobs tab: copied row is a new job, erased Job # is put back, '-' is left alone", () => {
  const f = packFields(read([row()])[0].fields);
  const known = new Map([["SE-AAAAAA", f]]);
  const copy = matchRows(read([row("SE-AAAAAA", "✅ Delivered", { 4: "9 Main St, Monsey" }), row("SE-AAAAAA")]), known);
  assert.deepEqual(copy.map((x) => [x.kind, (x as any).id]), [["new", null], ["job", "SE-AAAAAA"]]);
  assert.deepEqual(matchRows(read([row()]), known).map((x) => [x.kind, (x as any).id]), [["job", "SE-AAAAAA"]]);
  assert.equal(matchRows(read([row("-")]), known)[0].kind, "skip");
});

test("jobs tab: only a delivered job is crossed out", () => {
  const done = (kind: string) => ({ kind, status: "done", completed_at: "2026-12-24T19:15:00Z" });
  const picked = job({ delivery_status: "picked_up", stops: [done("pickup"), { kind: "dropoff", status: "pending", completed_at: null }] });
  const delivered = job({ delivery_status: "delivered", stops: [done("pickup"), done("dropoff")] });
  assert.deepEqual(jobStatus(job(), false, null), { status: "👍 Received for Thu, Dec 24", strike: false });
  assert.deepEqual(jobStatus(picked, false, null), { status: "📦 Picked up Dec 24, 2:15 PM", strike: false });
  assert.deepEqual(jobStatus(delivered, false, null), { status: "✅ Delivered Dec 24, 2:15 PM", strike: true });
  assert.match(jobStatus(picked, true, null).status, /Changed after pickup/);

  const rows = read([row("SE-AAAAAA"), row("SE-BBBBBB", "", { 4: "5 Lee Ave" })], [1]); // the wrong row is crossed out
  const known = new Map(rows.map((r) => [r.id, packFields(r.fields)]));
  const w = planWrites(matchRows(rows, known), new Map([["SE-AAAAAA", delivered], ["SE-BBBBBB", job()]]), TODAY);
  assert.deepEqual(w.strikes.map((s) => [s.row, s.on]), [[1, true], [2, false]]);
});

test("jobs tab: cancel word, and setup never touches existing tabs", () => {
  assert.ok(wantsCancel("Cancel") && wantsCancel("cancelled"));
  assert.ok(!wantsCancel("❌ Cancelled") && !wantsCancel("Received"));
  const reqs = setupRequests({ sheets: [{ properties: { sheetId: 1, title: "Jobs" }, data: [{ rowData: [{ values: [cell("x")] }] }] }] }, 77);
  assert.equal(reqs[0].addSheet.properties.title, "Jobs 2");
  assert.ok(!JSON.stringify(reqs).includes('"sheetId":1,') && !JSON.stringify(reqs).includes('"sheetId":1}'));
  assert.ok(setupRequests({ sheets: [{ properties: { sheetId: 0, title: "Sheet1" } }] }, 77)[0].updateSheetProperties);
});

import * as XLSX from "xlsx";
import { readFileSync } from "node:fs";
import { copyLink, inviteMessage } from "../lib/sheetInvite.ts";

test("customer template: same columns as the app, starts empty, and its How to tab is never read as jobs", () => {
  const wb = XLSX.read(readFileSync(new URL("../public/jobs-template.xlsx", import.meta.url)));
  const asBook = () => ({ sheets: wb.SheetNames.map((title, sheetId) => ({ properties: { sheetId, title }, data: [{ rowData: (XLSX.utils.sheet_to_json(wb.Sheets[title], { header: 1, defval: "" }) as V[][]).map((r) => ({ values: r.map((v) => cell(v)) })) }] })) });
  assert.deepEqual((XLSX.utils.sheet_to_json(wb.Sheets.Jobs, { header: 1 }) as V[][])[0], [...JOB_COLUMNS]);
  assert.deepEqual(readJobRows(asBook()), []);
  XLSX.utils.sheet_add_aoa(wb.Sheets.Jobs, [[...row().slice(0, 3), "", ...row().slice(3, 5), "845-555-1234", ...row().slice(5)]], { origin: "A2" });
  const rows = readJobRows(asBook())!;
  assert.equal(rows.length, 1);
  assert.equal(rowProblem(rows[0].fields, TODAY), null);
  assert.equal(rows[0].fields.dropoffPhone, "845-555-1234");
  assert.equal(rows[0].fields.items, "2 boxes");
});

test("invite message uses the make-a-copy link", () => {
  const link = copyLink("https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/edit?usp=sharing");
  assert.equal(link, "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789/copy");
  assert.equal(copyLink("https://example.com"), null);
  assert.ok(inviteMessage(link!, "robot@x.iam").includes(link!) && inviteMessage(link!, "robot@x.iam").includes("robot@x.iam"));
});

test("cross out by stop: pickup columns at pickup, drop-off columns at delivery", () => {
  const stops = (p: string, d: string) => [{ kind: "pickup", status: p, completed_at: null }, { kind: "dropoff", status: d, completed_at: null }];
  const rows = read([row("SE-AAAAAA")]);
  const known = new Map([["SE-AAAAAA", packFields(rows[0].fields)]]);
  const cross = (j: JobState, r = rows) => planWrites(matchRows(r, known), new Map([["SE-AAAAAA", j]]), TODAY, { byStop: true }).strikes.map((s) => [s.cols, s.on]);
  assert.deepEqual(cross(job()), []);
  assert.deepEqual(cross(job({ delivery_status: "picked_up", stops: stops("done", "pending") })), [[[1, 2], true]]);
  assert.deepEqual(cross(job({ delivery_status: "delivered", stops: stops("done", "done") })), [[[1, 2, 3, 4], true]]);
  assert.deepEqual(cross(job({ delivery_status: "delivered", stops: stops("pending", "done") })), [[[3, 4], true]]); // pickup never marked
  // a whole row crossed out before goes back to only what was done
  assert.deepEqual(cross(job({ delivery_status: "picked_up", stops: stops("done", "pending") }), read([row("SE-AAAAAA")], [0])), [[[0, 3, 4, 5, 6, 7], false]]);
});

import { phoneColumnRequests } from "../lib/jobSheet.ts";
import { phoneInNote } from "../lib/phone.ts";

test("phone column: read, checked, and added to older tabs without making old rows look changed", () => {
  const withPhone = (drop: string, pick: string) => { const r = row("SE-AAAAAA"); r.splice(5, 0, drop); r.splice(3, 0, pick); return r; };
  const readNew = (drop: string, pick = "") => readJobRows(book([withPhone(drop, pick)], [], JOB_COLUMNS))![0];
  const both = readNew("845-555-1234", "718-555-0000").fields;
  assert.deepEqual([both.dropoffPhone, both.pickupPhone, both.dropoffName, both.items], ["845-555-1234", "718-555-0000", "Tversky", "2 boxes"]);
  assert.equal((matchRows([readNew("", "718-555-0000")], new Map([["SE-AAAAAA", packFields(readNew("").fields)]]))[0] as any).changed, true);
  assert.equal(rowProblem(readNew("555-1234").fields, TODAY), "drop-off phone isn't complete");
  const saved = JSON.stringify(["2026-12-24", "Horowitz", "12 Quickway, Monroe", "Tversky", "1234 47th St, Brooklyn", "2 boxes", "$35", "ring bell"]); // as saved before
  assert.equal((matchRows([readNew("")], new Map([["SE-AAAAAA", saved]]))[0] as any).changed, false);
  assert.equal((matchRows([readNew("845-555-1234")], new Map([["SE-AAAAAA", saved]]))[0] as any).changed, true);
  const add = phoneColumnRequests(book([row()]));
  // apply them to the old headings: each phone lands right after its address
  const heads = [...OLD] as string[];
  for (const q of add) {
    if (q.insertDimension) heads.splice(q.insertDimension.range.startIndex, 0, "");
    if (q.updateCells) heads[q.updateCells.range.startColumnIndex] = q.updateCells.rows[0].values[0].userEnteredValue.stringValue;
  }
  assert.deepEqual(heads, [...JOB_COLUMNS]);
  assert.deepEqual(phoneColumnRequests(book([], [], JOB_COLUMNS)), []);
  assert.equal(phoneInNote("Name: Tversky · Phone: (845) 555-1234 · Ring bell 2"), "(845) 555-1234");
  assert.equal(phoneInNote("Ring bell 2"), null);
});
