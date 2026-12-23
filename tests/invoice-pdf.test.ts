import { test } from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { invoicePdf } from "../lib/invoicePdf.ts";
import { nextInvoiceNumber } from "../lib/money.ts";

const row = { date: "Dec 21, 2026", title: "1 Lemberg Ct, Monroe → 4014 18th Ave, Brooklyn", notes: ["2 boxes"], charge: 60, paid: 0 };
const base = { number: "0013", date: "12/23/2026", period: "Dec 21, 2026", billTo: "Test Customer", email: "test@example.com", business: "Spitzer's Express Messenger Service", phone: "845-781-6392", rows: [row], total: 60, paid: 0, due: 60 };

test("invoice PDF: one page for a small invoice", async () => {
  const doc = await PDFDocument.load(await invoicePdf(base));
  assert.equal(doc.getPageCount(), 1);
  assert.equal(doc.getTitle(), "Invoice 0013");
});

test("invoice PDF: many jobs run over several pages", async () => {
  const doc = await PDFDocument.load(await invoicePdf({ ...base, rows: Array.from({ length: 60 }, () => row) }));
  assert.ok(doc.getPageCount() > 2);
});

test("invoice PDF: Hebrew, emoji, line breaks and very long text don't break it", async () => {
  const rows = [
    { ...row, title: "רחוב הרצל 5 → 12 Main St", notes: ["line one\nline two 📦"] },
    { ...row, title: "x".repeat(400), notes: ["long note ".repeat(900)] },
    { ...row, title: "", notes: [] },
  ];
  const doc = await PDFDocument.load(await invoicePdf({ ...base, billTo: "משה כהן", rows }));
  assert.ok(doc.getPageCount() > 1);
});

test("invoice numbers: plain, carrying on from the old INV-year ones", () => {
  assert.equal(nextInvoiceNumber([]), "0001");
  assert.equal(nextInvoiceNumber(["INV-2026-0012", "INV-2026-0011"]), "0013");
  assert.equal(nextInvoiceNumber(["0099", "0100", "INV-2026-0012"]), "0101");
  assert.equal(nextInvoiceNumber(["9999"]), "10000");
});
