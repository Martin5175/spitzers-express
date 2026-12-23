// Reading a customer's Google Doc line by line. Pure functions (no network) so they can be tested.

// A "line" is a paragraph of a Google Doc, or a row of a Google Sheet.
export type DocPara = {
  text: string; start: number; end: number; struck: boolean;
  sheet?: { sheetId: number; row: number; cols: number }; // Google Sheet row (0-based) to cross out
  ai?: string; // what the AI reads (Sheet rows get their column names)
  note?: string; // Google Sheet cell notes on this row (e.g. "to Tversky Brooklyn NY")
  pickupRow?: boolean; // Google Sheet row marked "P": the pickup half of a job
};
export type KeyedPara = DocPara & { key: string };

/** Saved id from a Google Docs or Google Sheets link. Sheets are saved as "sheet:<id>". */
export function docIdFromUrl(url: string): string | null {
  const t = url.trim();
  const sheet = t.match(/\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{20,})/);
  if (sheet) return `sheet:${sheet[1]}`;
  const m = t.match(/\/document\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{20,})/) || t.match(/[?&]id=([a-zA-Z0-9_-]{20,})/);
  if (m) return m[1];
  return /^[a-zA-Z0-9_-]{25,}$/.test(t) ? t : null;
}

export function normLine(text: string): string {
  return text.replace(/[\u000b\u2028]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

/** Every non-empty paragraph of a Google Docs API document, including text inside tables. */
export function paragraphsFromDoc(doc: any): DocPara[] {
  const out: DocPara[] = [];
  const walk = (content: any[] | undefined) => {
    for (const el of content || []) {
      if (el.paragraph) {
        const runs = (el.paragraph.elements || []).filter((e: any) => e.textRun && typeof e.textRun.content === "string");
        if (!runs.length) continue;
        const raw = runs.map((e: any) => e.textRun.content).join("");
        const text = raw.replace(/[\u000b\u2028]/g, " / ").replace(/\n$/, "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        const visible = runs.filter((e: any) => e.textRun.content.trim());
        const struck = visible.length > 0 && visible.every((e: any) => e.textRun.textStyle?.strikethrough);
        const start = runs[0].startIndex ?? el.startIndex;
        let end = runs[runs.length - 1].endIndex ?? el.endIndex;
        if (raw.endsWith("\n")) end -= 1; // leave the line break itself alone
        if (end > start) out.push({ text, start, end, struck });
      } else if (el.table) {
        for (const row of el.table.tableRows || []) for (const cell of row.tableCells || []) walk(cell.content);
      } else if (el.tableOfContents) {
        // skip
      }
    }
  };
  walk(doc?.body?.content);
  return out;
}

/** Gives each line a key: its text plus which copy it is (two identical lines get #1 and #2). */
export function keyLines(paras: DocPara[]): KeyedPara[] {
  const seen = new Map<string, number>();
  return paras.map((p) => {
    const n = normLine(p.text);
    const i = (seen.get(n) || 0) + 1;
    seen.set(n, i);
    return { ...p, key: `${n}#${i}` };
  });
}

/** Word overlap 0..1, used to notice a line that was edited rather than newly added. */
export function lineSimilarity(a: string, b: string): number {
  const words = (s: string) => new Set(normLine(s).replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w.length > 1));
  const x = words(a), y = words(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  x.forEach((w) => y.has(w) && both++);
  return both / (x.size + y.size - both);
}

/** Finds where a saved line is now in the doc (the office may have added lines above it). */
export function locateLine(paras: KeyedPara[], line: { line_key: string; text: string }): KeyedPara | null {
  const exact = paras.find((p) => p.key === line.line_key);
  if (exact) return exact;
  const n = normLine(line.text);
  return paras.find((p) => normLine(p.text) === n) || null;
}

/**
 * The line to cross out (on) or un-cross (off). When the same text is written more than once and it isn't
 * certain which copy is this job's, returns null: better to cross out nothing than somebody else's line.
 */
export function locateToMark(paras: KeyedPara[], line: { line_key: string; text: string }, on: boolean): KeyedPara | null {
  const n = normLine(line.text);
  const same = paras.filter((p) => normLine(p.text) === n);
  if (same.length <= 1) return same[0] || null;
  const left = same.filter((p) => p.struck !== on);
  return left.length === 1 ? left[0] : null;
}

export function isSheet(id: string) {
  return id.startsWith("sheet:");
}
export function sourceUrl(id: string) {
  return isSheet(id) ? `https://docs.google.com/spreadsheets/d/${id.slice(6)}/edit` : `https://docs.google.com/document/d/${id}/edit`;
}
export function sourceKind(id: string) {
  return isSheet(id) ? "Google Sheet" : "Google Doc";
}

/** A cell that marks a row as the pickup: "P" (also "P.", "PU", "pickup"). */
export function isPickupMark(v: string): boolean {
  return /^(p\.?|pu|pick ?up)$/i.test(v.trim());
}

/** A first row only counts as column names if it looks like headings (no numbers, no notes, no "P"). */
function looksLikeHeader(vals: string[], cells: any[]): boolean {
  const filled = vals.filter(Boolean);
  return filled.length > 0 && !filled.some((v) => /\d/.test(v) || isPickupMark(v)) && !cells.some((c) => c?.note);
}

/** Every non-empty row of every visible tab of a Google Sheets API spreadsheet (fetched with grid data). */
export function rowsFromSheet(book: any): DocPara[] {
  const out: DocPara[] = [];
  const tabs = (book?.sheets || []).filter((t: any) => !t.properties?.hidden);
  for (const tab of tabs) {
    const sheetId = tab.properties?.sheetId ?? 0;
    const name = tab.properties?.title || "";
    const rows: any[] = tab.data?.[0]?.rowData || [];
    let header: string[] | null = null;
    let first = true;
    rows.forEach((r, row) => {
      const cells: any[] = r?.values || [];
      const vals = cells.map((c) => String(c?.formattedValue ?? "").replace(/\s+/g, " ").trim());
      const notes = cells.map((c) => String(c?.note ?? "").replace(/\s+/g, " ").trim()).filter(Boolean);
      if (!vals.some(Boolean)) return;
      // text (and so the row's key) stays the cell values only, so adding or editing a note never makes a row look new
      const text = vals.filter(Boolean).join(" | ");
      const filled = cells.filter((_, i) => vals[i]);
      const struck = filled.every((c) => c?.effectiveFormat?.textFormat?.strikethrough || c?.userEnteredFormat?.textFormat?.strikethrough);
      const pickupRow = vals.some(isPickupMark);
      const note = notes.join(" / ") || undefined;
      let ai = text;
      if (first) {
        first = false;
        if (looksLikeHeader(vals, cells)) header = vals; // column names
      } else if (header) ai = vals.map((v, i) => (v ? (header![i] ? `${header![i]}: ${v}` : v) : "")).filter(Boolean).join(" | ");
      if (note) ai += ` | NOTE: ${note}`;
      ai = `${pickupRow ? "PICKUP ROW" : "ROW"} ${row + 1}: ${ai}`;
      if (tabs.length > 1) ai = `[${name}] ${ai}`;
      out.push({ text, start: row, end: row + 1, struck, sheet: { sheetId, row, cols: Math.max(cells.length, 1) }, ai, note, pickupRow });
    });
  }
  return out;
}

const NOT_NAMES = new Set(["to", "from", "for", "the", "and", "brooklyn", "monsey", "monroe", "ny", "nj", "new", "york", "unit", "apt", "st", "ave", "rd", "pickup", "pick", "up", "drop", "off", "dropoff", "boxes", "box", "bag", "bags", "williamsburg", "boro", "borough", "park", "bp", "flatbush"]);
const nameWords = (s: string) => normLine(s).replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w.length > 2 && !NOT_NAMES.has(w) && !/^\d+$/.test(w));

/**
 * Pairs Google Sheet rows written as separate pickup and drop-off rows.
 * A row marked "P" is the pickup; its note says where it goes ("to Tversky Brooklyn NY").
 * The drop-off row is the one with that name; its note says where it comes from ("Horowitz" or "from Horowitz").
 * Returns [pickup, dropoff] pairs; each row is used at most once.
 */
export function pairSheetRows<T extends DocPara>(rows: T[]): [T, T][] {
  const picks = rows.filter((r) => r.sheet && r.pickupRow);
  const drops = rows.filter((r) => r.sheet && !r.pickupRow);
  const options: { p: T; d: T; score: number; dist: number }[] = [];
  for (const p of picks) {
    const toWords = nameWords((p.note || "").replace(/^\s*to\b/i, ""));
    const pWords = new Set(nameWords(p.text));
    for (const d of drops) {
      const dWords = new Set(nameWords(d.text));
      const forward = toWords.filter((w) => dWords.has(w)).length; // pickup note names the drop-off row
      const back = d.note && !/^\s*to\b/i.test(d.note) ? nameWords(d.note.replace(/^\s*from\b/i, "")).filter((w) => pWords.has(w)).length : 0; // drop-off note names the pickup row
      if (!forward && !back) continue;
      const dist = d.sheet!.row - p.sheet!.row;
      options.push({ p, d, score: forward * 2 + back * 2 + (dist > 0 ? 1 : 0), dist: Math.abs(dist) });
    }
  }
  options.sort((a, b) => b.score - a.score || a.dist - b.dist);
  const used = new Set<T>();
  const out: [T, T][] = [];
  for (const o of options) {
    if (used.has(o.p) || used.has(o.d)) continue;
    used.add(o.p); used.add(o.d);
    out.push([o.p, o.d]);
  }
  return out.sort((a, b) => a[0].sheet!.row - b[0].sheet!.row);
}
