import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import * as fontkitModule from "@pdf-lib/fontkit";
import * as bidiModule from "bidi-js";

// Both packages export differently in Next and in plain Node (tests)
const fontkit = (fontkitModule as any).default ?? fontkitModule;
const bidi = ((bidiModule as any).default ?? bidiModule)();

export type InvoicePdfData = {
  number: string; date: string; period: string; billTo: string; email: string;
  business: string; phone: string;
  rows: { date: string; title: string; notes: string[]; charge: number; paid: number }[];
  total: number; paid: number; due: number;
};

const usd = (n: number) => "$" + n.toFixed(2);
const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/;
const ORANGE = rgb(0.937, 0.298, 0.137), DARK = rgb(0.231, 0.22, 0.224), GREY = rgb(0.42, 0.42, 0.42), LINE = rgb(0.88, 0.88, 0.88), CREAM = rgb(1, 0.984, 0.89);
const W = 612, H = 792, M = 48, BOTTOM = 64; // US Letter
const COL = { date: M + 8, title: M + 92, charge: W - M - 82, paid: W - M - 8 };
const TITLE_W = COL.charge - 62 - COL.title;

const clean = (s: string) => s.replace(/→/g, "to").replace(/[\s\u0000-\u001f\u200b-\u200f\u202a-\u202e]+/g, " ").trim();

/** Hebrew parts and the rest, in the order they appear on paper from left to right. */
function visualRuns(text: string): string[] {
  if (!HEBREW.test(text)) return [text];
  const shown: string = bidi.getReorderedString(text, bidi.getEmbeddingLevels(text, "ltr"));
  // The font code turns Hebrew around by itself, so hand it each Hebrew part in reading order
  return (shown.match(/[\u0590-\u05FF\uFB1D-\uFB4F]+|[^\u0590-\u05FF\uFB1D-\uFB4F]+/g) || [])
    .map((r) => (HEBREW.test(r) ? [...r].reverse().join("") : r));
}
const widthOf = (text: string, font: PDFFont, size: number) => visualRuns(text).reduce((w, r) => w + font.widthOfTextAtSize(r, size), 0);

function wrap(text: string, font: PDFFont, size: number, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of clean(text).split(" ")) {
    if (line && widthOf(line + " " + word, font, size) <= max) { line += " " + word; continue; }
    if (line) lines.push(line);
    while (widthOf(word, font, size) > max) {
      let n = word.length - 1;
      while (n > 1 && widthOf(word.slice(0, n), font, size) > max) n--;
      lines.push(word.slice(0, n));
      word = word.slice(n);
    }
    line = word;
  }
  if (line) lines.push(line);
  return lines;
}

/** The invoice as a PDF, attached to the invoice email. Long invoices run over several pages. */
export async function invoicePdf(d: InvoicePdfData): Promise<Uint8Array> {
  const root = process.cwd();
  const [regularTtf, boldTtf, logoPng] = await Promise.all([
    readFile(join(root, "lib/fonts/Rubik-Regular.ttf")), readFile(join(root, "lib/fonts/Rubik-Bold.ttf")), readFile(join(root, "public/logo.png")),
  ]);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const regular = await doc.embedFont(regularTtf, { subset: true });
  const bold = await doc.embedFont(boldTtf, { subset: true });
  const logo = await doc.embedPng(logoPng);
  doc.setTitle(`Invoice ${d.number}`);
  doc.setAuthor(d.business);

  let page: PDFPage = doc.addPage([W, H]);
  let y = 0;
  const text = (s: string, x: number, atY: number, o: { font?: PDFFont; size?: number; color?: ReturnType<typeof rgb>; right?: boolean } = {}) => {
    const font = o.font || regular, size = o.size || 10;
    if (o.right) x -= widthOf(s, font, size);
    for (const run of visualRuns(s)) { page.drawText(run, { x, y: atY, size, font, color: o.color || DARK }); x += font.widthOfTextAtSize(run, size); }
  };
  const tableHead = () => {
    page.drawRectangle({ x: M, y: y - 22, width: W - 2 * M, height: 22, color: DARK });
    const o = { font: bold, size: 9.5, color: rgb(1, 1, 1) };
    text("Date", COL.date, y - 15, o); text("Delivery", COL.title, y - 15, o);
    text("Charge", COL.charge, y - 15, { ...o, right: true }); text("Paid", COL.paid, y - 15, { ...o, right: true });
    y -= 22;
  };
  const newPage = () => {
    page = doc.addPage([W, H]);
    text(`Invoice ${d.number}`, M, H - 48, { font: bold, size: 11 });
    y = H - 64;
  };

  // Top of the first page
  page.drawRectangle({ x: 0, y: H - 10, width: W, height: 10, color: ORANGE });
  page.drawImage(logo, { x: M - 12, y: H - 128, width: 108, height: 108 });
  let ty = H - 62;
  for (const l of wrap(d.business, bold, 15, 250)) { text(l, M + 104, ty, { font: bold, size: 15 }); ty -= 19; }
  text(d.phone, M + 104, ty, { color: GREY });
  text("INVOICE", W - M, H - 64, { font: bold, size: 24, color: ORANGE, right: true });
  text(d.number, W - M, H - 82, { font: bold, size: 11, right: true });

  y = H - 156;
  text("BILL TO", M, y, { font: bold, size: 8.5, color: GREY });
  let by = y - 16;
  for (const l of wrap(d.billTo, bold, 13, 270)) { text(l, M, by, { font: bold, size: 13 }); by -= 16; }
  for (const l of wrap(d.email, regular, 10, 270)) { text(l, M, by, { color: GREY }); by -= 13; }
  text("Invoice date", 350, y, { color: GREY }); text(d.date, W - M, y, { right: true });
  text("Deliveries", 350, y - 16, { color: GREY }); text(d.period, W - M, y - 16, { right: true });
  text("Amount due", 350, y - 34, { font: bold }); text(usd(d.due), W - M, y - 34, { font: bold, size: 12, right: true });
  y = Math.min(by, y - 40) - 14;

  tableHead();
  for (const r of d.rows) {
    const title = wrap(r.title, regular, 10, TITLE_W);
    const notes = r.notes.flatMap((n) => wrap(n, regular, 8.5, TITLE_W));
    const h = Math.max(1, title.length) * 13 + notes.length * 11 + 13;
    // A very long description is allowed to run over pages; anything else stays together
    if (y - h < BOTTOM) { newPage(); tableHead(); }
    let ry = y - 17;
    text(r.date, COL.date, ry); text(usd(r.charge), COL.charge, ry, { right: true });
    if (r.paid) text(usd(r.paid), COL.paid, ry, { right: true });
    const next = (step: number) => { ry -= step; if (ry < BOTTOM) { newPage(); tableHead(); ry = y - 17; } };
    title.forEach((l, i) => { if (i) next(13); text(l, COL.title, ry); });
    notes.forEach((l, i) => { next(i ? 11 : 12); text(l, COL.title, ry, { size: 8.5, color: GREY }); });
    y = ry - 9;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE });
  }

  if (y - 128 < BOTTOM) newPage();
  y -= 22;
  text("Total", 380, y, { color: GREY }); text(usd(d.total), COL.paid, y, { right: true });
  text("Paid", 380, y - 17, { color: GREY }); text(usd(d.paid), COL.paid, y - 17, { right: true });
  page.drawRectangle({ x: 368, y: y - 57, width: W - M - 368, height: 30, color: CREAM });
  text("Amount due", 380, y - 47, { font: bold, size: 12 }); text(usd(d.due), COL.paid, y - 47, { font: bold, size: 15, right: true });
  text("Payment by Zelle, cash or check. Thank you!", M, y - 92);

  const pages = doc.getPages();
  pages.forEach((p, i) => {
    page = p;
    text(`${d.business} · ${d.phone}`, M, 34, { size: 8, color: GREY });
    text(`Page ${i + 1} of ${pages.length}`, W - M, 34, { size: 8, color: GREY, right: true });
  });
  return doc.save();
}
