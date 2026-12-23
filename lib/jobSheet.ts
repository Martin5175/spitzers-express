// The "Jobs" tab: a Google Sheet tab with fixed columns, one row per job. Read exactly as written, no AI.
// Every row gets a permanent Job # from the app, so rows can be sorted, moved, copied or edited without mix-ups.
// Pure functions (no network) so they can be tested.
import { parseDateCell } from "./importSheet.ts";

export const JOB_COLUMNS = ["Date", "Pickup Name", "Pickup Address", "Pickup Phone", "Drop-off Name", "Drop-off Address", "Drop-off Phone", "Items", "Price", "Notes", "Job #", "Status"] as const;
export const SKIP_ID = "-"; // Job # of a row the app must leave alone
export const ROW_KEY = "row:"; // doc_lines.line_key of a Jobs-tab row is "row:<Job #>"

const FIELDS = ["date", "pickupName", "pickupAddress", "dropoffName", "dropoffAddress", "items", "price", "notes", "dropoffPhone", "pickupPhone"] as const; // saved in this order: only add at the end
type Field = (typeof FIELDS)[number];
export type SheetFields = Record<Field, string>; // date is YYYY-MM-DD, or what was typed when it isn't a date

const HEADINGS: Record<string, Field | "id" | "status"> = {
  date: "date", pickupname: "pickupName", pickupaddress: "pickupAddress", dropoffname: "dropoffName", dropoffaddress: "dropoffAddress",
  pickupphone: "pickupPhone", pickupphonenumber: "pickupPhone",
  dropoffphone: "dropoffPhone", dropoffphonenumber: "dropoffPhone", phone: "dropoffPhone", phonenumber: "dropoffPhone",
  items: "items", item: "items", boxes: "items", price: "price", notes: "notes", note: "notes", job: "id", status: "status",
};

export type SheetRow = {
  sheetId: number; row: number; tab: string;
  idCol: number; statusCol: number;
  filled: number[]; struck: number[];                  // columns with something written in them / crossed out
  parts: { pickup: number[]; dropoff: number[] };      // columns that belong to the pickup / the drop-off
  id: string; status: string; fields: SheetFields;
};

const text = (c: any) => String(c?.formattedValue ?? "").replace(/\s+/g, " ").trim();

function headings(cells: any[]): Partial<Record<Field | "id" | "status", number>> | null {
  const cols: Partial<Record<Field | "id" | "status", number>> = {};
  cells.forEach((c, i) => {
    const f = HEADINGS[text(c).toLowerCase().replace(/[^a-z]/g, "")];
    if (f && cols[f] == null) cols[f] = i;
  });
  const need = ["date", "pickupAddress", "dropoffAddress", "id", "status"] as const;
  return need.every((k) => cols[k] != null) ? cols : null;
}

/** Rows of every visible tab that has the Jobs headings. null = this spreadsheet has no such tab. */
export function readJobRows(book: any): SheetRow[] | null {
  let found = false;
  const out: SheetRow[] = [];
  for (const tab of book?.sheets || []) {
    if (tab.properties?.hidden) continue;
    const rows: any[] = tab.data?.[0]?.rowData || [];
    let cols: ReturnType<typeof headings> = null;
    rows.forEach((r, row) => {
      const cells: any[] = r?.values || [];
      if (!cols) { if (row < 10) cols = headings(cells); if (cols) found = true; return; }
      const fields = Object.fromEntries(FIELDS.map((f) => [f, cols![f] == null ? "" : text(cells[cols![f]!])])) as SheetFields;
      const rawDate = cells[cols.date!];
      fields.date = parseDateCell(rawDate?.effectiveValue?.numberValue ?? fields.date, 0) || fields.date;
      const id = text(cells[cols.id!]);
      // a row with only a date (or nothing) isn't a job yet
      if (!id && !FIELDS.some((f) => f !== "date" && fields[f])) return;
      const contentCols = FIELDS.map((f) => cols![f]).filter((c): c is number => c != null).sort((a, b) => a - b);
      const filled = contentCols.filter((c) => text(cells[c]));
      const struck = filled.filter((c) => cells[c]?.effectiveFormat?.textFormat?.strikethrough || cells[c]?.userEnteredFormat?.textFormat?.strikethrough);
      const part = (...f: Field[]) => f.map((k) => cols![k]).filter((c): c is number => c != null);
      out.push({
        sheetId: tab.properties?.sheetId ?? 0, row, tab: tab.properties?.title || "",
        idCol: cols.id!, statusCol: cols.status!, filled, struck,
        parts: { pickup: part("pickupName", "pickupAddress"), dropoff: part("dropoffName", "dropoffAddress") }, id, status: text(cells[cols.status!]), fields,
      });
    });
  }
  return found ? out : null;
}

/** True when nothing at all is written in the spreadsheet. */
export function isBlankBook(book: any): boolean {
  return !(book?.sheets || []).some((t: any) => (t.data?.[0]?.rowData || []).some((r: any) => (r?.values || []).some((c: any) => text(c))));
}

// ---- checking a row ----------------------------------------------------------
const DAY = 86400000;
function realDate(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(iso + "T00:00:00Z");
  return !isNaN(+d) && d.toISOString().slice(0, 10) === iso;
}

/** The day the job is for, or why the date can't be used. */
export function jobDay(date: string, today: string): { day: string } | { problem: string } {
  if (!date) return { problem: "date is missing" };
  let iso = date;
  if (iso.startsWith("0000-") || iso.startsWith("0-")) iso = today.slice(0, 4) + iso.slice(iso.indexOf("-")); // typed without a year
  if (!realDate(iso)) return { problem: "date isn't clear" };
  let diff = (Date.parse(iso) - Date.parse(today)) / DAY;
  if (diff < -300) { // "1/2" typed at the end of December: next year is meant
    const next = `${Number(iso.slice(0, 4)) + 1}${iso.slice(4)}`;
    if (realDate(next)) { iso = next; diff = (Date.parse(iso) - Date.parse(today)) / DAY; }
  }
  if (diff < -7) return { problem: "date is in the past" };
  if (diff > 120) return { problem: "date is too far ahead" };
  return { day: diff < 0 ? today : iso };
}

export function priceOf(v: string): number | null {
  const n = v.replace(/[$,\s]/g, "");
  return /^\d+(\.\d+)?$/.test(n) ? Number(n) : null;
}

/** What still has to be fixed in this row before it can become a job. */
export function rowProblem(f: SheetFields, today: string): string | null {
  const out: string[] = [];
  const d = jobDay(f.date, today);
  if ("problem" in d) out.push(d.problem);
  if (!f.pickupAddress) out.push("pickup address is missing");
  if (!f.dropoffAddress) out.push("drop-off address is missing");
  if (f.price && priceOf(f.price) == null) out.push("price isn't a number");
  const short = (v: string) => !!v && v.replace(/\D/g, "").length < 10;
  if (short(f.pickupPhone)) out.push("pickup phone isn't complete");
  if (short(f.dropoffPhone)) out.push("drop-off phone isn't complete");
  return out.length ? out.join(", ") : null;
}

export const wantsCancel = (status: string) => /^cancel(l?ed)?[.!]?$/i.test(status.trim());

// ---- matching rows to jobs ---------------------------------------------------
/** Empty phones at the end are left out, so rows saved before the phone columns existed still count as unchanged. */
export const packFields = (f: SheetFields) => {
  const v = FIELDS.map((k) => f[k]);
  while (v.length > FIELDS.indexOf("dropoffPhone") && !v[v.length - 1]) v.pop();
  return JSON.stringify(v);
};
export function unpackFields(s: string): SheetFields | null {
  try {
    const a = JSON.parse(s);
    return Array.isArray(a) ? (Object.fromEntries(FIELDS.map((k, i) => [k, String(a[i] ?? "")])) as SheetFields) : null;
  } catch { return null; }
}
export function changedFields(was: SheetFields, now: SheetFields): Field[] {
  return FIELDS.filter((k) => was[k] !== now[k]);
}

export const validId = (id: string) => /^SE-[A-Z0-9]{6}$/.test(id);

export type RowMatch =
  | { kind: "skip"; row: SheetRow }
  | { kind: "job"; row: SheetRow; id: string; changed: boolean }   // already a job
  | { kind: "new"; row: SheetRow; id: string | null };             // not a job yet (id: keep this Job #)

/**
 * Decides which job each row belongs to, by its Job # only.
 * - A copied row (same Job # twice): the original keeps it, the copy is a new job.
 * - A Job # that was erased is put back when the row is otherwise the same, so it never becomes a second job.
 */
export function matchRows(rows: SheetRow[], known: Map<string, string>): RowMatch[] {
  const byId = new Map<string, SheetRow[]>();
  rows.forEach((r) => r.id && r.id !== SKIP_ID && byId.set(r.id, [...(byId.get(r.id) || []), r]));
  const owner = new Map<string, SheetRow>();
  byId.forEach((list, id) => owner.set(id, list.find((r) => packFields(r.fields) === known.get(id)) || list[0]));
  const lost = new Map<string, string[]>();
  known.forEach((f, id) => { if (!byId.has(id)) lost.set(f, [...(lost.get(f) || []), id]); });
  return rows.map((row): RowMatch => {
    if (row.id === SKIP_ID) return { kind: "skip", row };
    if (row.id && owner.get(row.id) === row) {
      if (known.has(row.id)) return { kind: "job", row, id: row.id, changed: known.get(row.id) !== packFields(row.fields) };
      return { kind: "new", row, id: validId(row.id) ? row.id : null };
    }
    const back = row.id ? undefined : lost.get(packFields(row.fields))?.shift();
    return back ? { kind: "job", row, id: back, changed: false } : { kind: "new", row, id: null };
  });
}

// ---- what the app writes back --------------------------------------------------
export type JobState = { delivery_status: string; job_date: string; stops: { kind: string; status: string; completed_at: string | null }[] };

const at = (iso: string | null, withDay: boolean) => iso
  ? new Date(iso).toLocaleString("en-US", { ...(withDay ? { month: "short", day: "numeric" } as const : {}), hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).replace(/\u202f/g, " ")
  : "";
const latest = (stops: JobState["stops"], kind: string) => stops.filter((s) => s.kind === kind && s.completed_at).map((s) => s.completed_at!).sort().pop() || null;
export const started = (j: JobState) => j.delivery_status !== "upcoming" || j.stops.some((s) => s.status === "done");

/** Status text and cross-out for a row that is a job. Only a delivered job is ever crossed out. */
export function jobStatus(j: JobState, changed: boolean, problem: string | null): { status: string; strike: boolean } {
  if (j.delivery_status === "cancelled") return { status: "❌ Cancelled", strike: false };
  if (j.delivery_status === "delivered") return { status: `✅ Delivered ${at(latest(j.stops, "dropoff"), true)}`.trim(), strike: true };
  if (changed && started(j)) return { status: "⚠️ Changed after pickup. Please call us", strike: false };
  if (changed && problem) return { status: `⚠️ Fix: ${problem}`, strike: false };
  if (j.delivery_status === "picked_up") return { status: `📦 Picked up ${at(latest(j.stops, "pickup"), true)}`.trim(), strike: false };
  const day = new Date(j.job_date + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  return { status: `👍 Received for ${day}`, strike: false };
}

export type CellWrite = { sheetId: number; row: number; col: number; value: string };
export type StrikeWrite = { sheetId: number; row: number; cols: number[]; on: boolean };

/** Columns to cross out. byStop: the pickup's columns once it's picked up, the drop-off's once it's dropped off. */
function crossOut(row: SheetRow, j: JobState | null, strike: boolean, byStop: boolean): number[] {
  if (!byStop) return strike ? row.filled : [];
  if (!j || j.delivery_status === "cancelled") return [];
  const done = (kind: "pickup" | "dropoff") => { const s = j.stops.filter((x) => x.kind === kind); return s.length > 0 && s.every((x) => x.status === "done"); };
  const cols = [...(done("pickup") ? row.parts.pickup : []), ...(done("dropoff") ? row.parts.dropoff : [])];
  return row.filled.filter((c) => cols.includes(c));
}

/** The changes needed so the sheet shows exactly what the app knows. Nothing when it already does. */
export function planWrites(matches: RowMatch[], jobs: Map<string, JobState>, today: string, opts: { onlyJobs?: boolean; byStop?: boolean } = {}): { cells: CellWrite[]; strikes: StrikeWrite[] } {
  const cells: CellWrite[] = [], strikes: StrikeWrite[] = [];
  for (const m of matches) {
    if (m.kind === "skip" || (opts.onlyJobs && m.kind !== "job")) continue;
    const { row } = m;
    const problem = rowProblem(row.fields, today);
    let want: { status: string; strike: boolean };
    if (m.kind === "job") {
      const j = jobs.get(m.id);
      if (!j) continue;
      want = jobStatus(j, m.changed, problem);
      if (row.id !== m.id) cells.push({ sheetId: row.sheetId, row: row.row, col: row.idCol, value: m.id });
    } else {
      if (wantsCancel(row.status)) continue;
      want = { status: problem ? `⚠️ Fix: ${problem}` : "⏳ Sending…", strike: false };
      if (row.id && !m.id) cells.push({ sheetId: row.sheetId, row: row.row, col: row.idCol, value: "" }); // copied from another row
    }
    if (row.status !== want.status) cells.push({ sheetId: row.sheetId, row: row.row, col: row.statusCol, value: want.status });
    const cross = crossOut(row, m.kind === "job" ? jobs.get(m.id)! : null, want.strike, !!opts.byStop);
    const on = cross.filter((c) => !row.struck.includes(c)), off = row.struck.filter((c) => !cross.includes(c));
    if (on.length) strikes.push({ sheetId: row.sheetId, row: row.row, cols: on, on: true });
    if (off.length) strikes.push({ sheetId: row.sheetId, row: row.row, cols: off, on: false });
  }
  return { cells, strikes };
}

/** Google Sheets batchUpdate requests for these writes. */
export function writeRequests(cells: CellWrite[], strikes: StrikeWrite[]): any[] {
  const range = (sheetId: number, row: number, from: number, to: number) => ({ sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: from, endColumnIndex: to + 1 });
  return [
    ...cells.map((c) => ({
      updateCells: { range: range(c.sheetId, c.row, c.col, c.col), rows: [{ values: [{ userEnteredValue: c.value ? { stringValue: c.value } : {} }] }], fields: "userEnteredValue" },
    })),
    ...strikes.flatMap((s) => {
      const runs: [number, number][] = [];
      s.cols.forEach((c) => { const last = runs[runs.length - 1]; if (last && last[1] === c - 1) last[1] = c; else runs.push([c, c]); });
      return runs.map(([a, b]) => ({
        repeatCell: { range: range(s.sheetId, s.row, a, b), cell: { userEnteredFormat: { textFormat: { strikethrough: s.on } } }, fields: "userEnteredFormat.textFormat.strikethrough" },
      }));
    }),
  ];
}

/** Puts the phone columns into Jobs tabs made before they existed, each right after its address. */
export function phoneColumnRequests(book: any): any[] {
  const out: any[] = [];
  for (const tab of book?.sheets || []) {
    if (tab.properties?.hidden) continue;
    const rows: any[] = (tab.data?.[0]?.rowData || []).slice(0, 10);
    const row = rows.findIndex((r) => headings(r?.values || []));
    const cols = row >= 0 && headings(rows[row].values);
    if (!cols) continue;
    const sheetId = tab.properties?.sheetId ?? 0;
    const missing = [
      ...(cols.pickupPhone == null ? [{ at: cols.pickupAddress! + 1, value: "Pickup Phone" }] : []),
      ...(cols.dropoffPhone == null ? [{ at: cols.dropoffAddress! + 1, value: "Drop-off Phone" }] : []),
    ].sort((a, b) => b.at - a.at); // from the right, so adding one doesn't move the place of the other
    for (const { at, value } of missing) out.push(
      { insertDimension: { range: { sheetId, dimension: "COLUMNS", startIndex: at, endIndex: at + 1 }, inheritFromBefore: true } },
      { updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: at, endIndex: at + 1 }, properties: { pixelSize: 130 }, fields: "pixelSize" } },
      { repeatCell: { range: { sheetId, startRowIndex: row + 1, startColumnIndex: at, endColumnIndex: at + 1 }, cell: { userEnteredFormat: { numberFormat: { type: "TEXT" }, textFormat: { strikethrough: false } } }, fields: "userEnteredFormat(numberFormat,textFormat.strikethrough)" } },
      ...writeRequests([{ sheetId, row, col: at, value }], []),
    );
  }
  return out;
}

/** Makes the Jobs tab: in the first tab when the spreadsheet is blank, else as a new tab (nothing else is touched). */
export function setupRequests(book: any, newSheetId: number): any[] {
  const tabs = (book?.sheets || []).map((t: any) => t.properties || {});
  const blank = isBlankBook(book) && tabs.length > 0;
  const sheetId = blank ? tabs[0].sheetId ?? 0 : newSheetId;
  const taken = new Set(tabs.filter((t: any) => !blank || t.sheetId !== sheetId).map((t: any) => String(t.title || "").toLowerCase()));
  let title = "Jobs";
  for (let i = 2; taken.has(title.toLowerCase()); i++) title = `Jobs ${i}`;
  const col = (from: number, to = from) => ({ sheetId, startColumnIndex: from, endColumnIndex: to + 1 });
  const body = (from: number, to = from) => ({ ...col(from, to), startRowIndex: 1 });
  const format = (from: number, userEnteredFormat: any, fields: string, to = from) => ({ repeatCell: { range: body(from, to), cell: { userEnteredFormat }, fields: `userEnteredFormat.${fields}` } });
  const widths = [110, 150, 260, 130, 150, 260, 130, 150, 80, 220, 110, 260];
  return [
    blank ? { updateSheetProperties: { properties: { sheetId, title, index: 0 }, fields: "title,index" } } : { addSheet: { properties: { sheetId, title, index: 0 } } },
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 1 } }, fields: "gridProperties.frozenRowCount" } },
    {
      updateCells: {
        range: { ...col(0, JOB_COLUMNS.length - 1), startRowIndex: 0, endRowIndex: 1 },
        rows: [{ values: JOB_COLUMNS.map((h) => ({ userEnteredValue: { stringValue: h }, userEnteredFormat: { textFormat: { bold: true }, backgroundColor: { red: 1, green: 0.85, blue: 0.8 } } })) }],
        fields: "userEnteredValue,userEnteredFormat(textFormat,backgroundColor)",
      },
    },
    ...widths.map((pixelSize, i) => ({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: i, endIndex: i + 1 }, properties: { pixelSize }, fields: "pixelSize" } })),
    format(0, { numberFormat: { type: "DATE", pattern: "ddd m/d/yyyy" } }, "numberFormat"),
    format(1, { numberFormat: { type: "TEXT" } }, "numberFormat", 7),
    format(9, { numberFormat: { type: "TEXT" } }, "numberFormat"),
    format(10, { backgroundColor: { red: 0.94, green: 0.94, blue: 0.94 } }, "backgroundColor", 11),
    { setDataValidation: { range: body(0), rule: { condition: { type: "DATE_IS_VALID" }, strict: true, inputMessage: "Type a date, like 12/24" } } },
    { addProtectedRange: { protectedRange: { range: col(10), description: "The app fills in the Job #", warningOnly: true } } },
  ];
}
