// Server only: Google Docs access with a service account (a robot Google account).
// The customer's doc is shared with the service account's email as an Editor.
import { createSign } from "node:crypto";
import { isSheet, paragraphsFromDoc, rowsFromSheet, sourceKind, type DocPara } from "./docLines";

type ServiceAccount = { client_email: string; private_key: string };

function account(): ServiceAccount | null {
  const json = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (json) {
    try {
      const a = JSON.parse(json);
      if (a.client_email && a.private_key) return { client_email: a.client_email, private_key: a.private_key };
    } catch {}
  }
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (email && key) return { client_email: email, private_key: key.replace(/\\n/g, "\n") };
  return null;
}

export function robotEmail(): string | null {
  return account()?.client_email || null;
}

let cached: { token: string; exp: number } | null = null;

async function token(): Promise<string> {
  if (cached && cached.exp > Date.now() + 60_000) return cached.token;
  const a = account();
  if (!a) throw new Error("Google Doc reading isn't set up yet (missing GOOGLE_SERVICE_ACCOUNT_JSON).");
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: a.client_email, scope: "https://www.googleapis.com/auth/documents https://www.googleapis.com/auth/spreadsheets",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  })}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(a.private_key).toString("base64url");
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${sig}` }),
  });
  if (!r.ok) throw new Error("Google sign-in failed. Check the GOOGLE_SERVICE_ACCOUNT_JSON key.");
  const j = await r.json();
  cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return cached.token;
}

async function explain(r: Response, what = "doc"): Promise<string> {
  const who = robotEmail();
  if (r.status === 403 || r.status === 404) {
    let detail = "";
    try { detail = (await r.clone().json()).error?.message || ""; } catch {}
    if (/has not been used|is disabled/i.test(detail)) return `Turn on the Google ${what === "sheet" ? "Sheets" : "Docs"} API in Google Cloud (APIs & Services → Library).`;
    return `The app can't open this ${what}. Share it with ${who} as an Editor.`;
  }
  // An Excel file opened in Google Drive looks like a Google Sheet but can't be read
  try { if (/office file|not supported for this document/i.test((await r.clone().json()).error?.message || "")) return "This is an Excel file, not a Google Sheet. Open it and choose File → Save as Google Sheets, share that one, and use its link."; } catch {}
  try { return (await r.json()).error?.message || `Google error ${r.status}`; } catch { return `Google error ${r.status}`; }
}

export async function getDoc(docId: string): Promise<any> {
  const r = await fetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`, { headers: { Authorization: `Bearer ${await token()}` } });
  if (!r.ok) throw new Error(await explain(r));
  return r.json();
}

/** Crosses out (or un-crosses) these parts of the doc. */
export async function setStrike(docId: string, ranges: { start: number; end: number }[], on: boolean): Promise<void> {
  if (!ranges.length) return;
  const requests = ranges.map((x) => ({
    updateTextStyle: { range: { startIndex: x.start, endIndex: x.end }, textStyle: { strikethrough: on }, fields: "strikethrough" },
  }));
  const r = await fetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
  });
  if (!r.ok) throw new Error(await explain(r));
}

export async function getSheet(id: string): Promise<any> {
  const fields = "properties.title,sheets(properties(sheetId,title,hidden),data(rowData(values(formattedValue,effectiveValue.numberValue,note,effectiveFormat.textFormat.strikethrough,userEnteredFormat.textFormat.strikethrough))))";
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}?includeGridData=true&fields=${encodeURIComponent(fields)}`, { headers: { Authorization: `Bearer ${await token()}` } });
  if (!r.ok) throw new Error(await explain(r, "sheet"));
  return r.json();
}

/** Sends changes to a spreadsheet (all or none are applied). */
export async function batchSheet(id: string, requests: any[]): Promise<void> {
  if (!requests.length) return;
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}:batchUpdate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
  });
  if (!r.ok) throw new Error(await explain(r, "sheet"));
}

/** Reads a linked Google Doc or Google Sheet ("sheet:<id>") as lines. */
export async function readSource(id: string): Promise<{ title: string; revision: string | null; paras: DocPara[] }> {
  if (isSheet(id)) {
    const book = await getSheet(id.slice(6));
    return { title: book.properties?.title || sourceKind(id), revision: null, paras: rowsFromSheet(book) };
  }
  const doc = await getDoc(id);
  return { title: doc.title || sourceKind(id), revision: doc.revisionId || null, paras: paragraphsFromDoc(doc) };
}

/** Crosses out (or un-crosses) these lines: doc text, or whole sheet rows. */
export async function strikeParas(id: string, paras: DocPara[], on: boolean): Promise<void> {
  if (!paras.length) return;
  if (!isSheet(id)) return setStrike(id, paras.map((p) => ({ start: p.start, end: p.end })), on);
  const requests = paras.filter((p) => p.sheet).map((p) => ({
    repeatCell: {
      range: { sheetId: p.sheet!.sheetId, startRowIndex: p.sheet!.row, endRowIndex: p.sheet!.row + 1, startColumnIndex: 0, endColumnIndex: p.sheet!.cols },
      cell: { userEnteredFormat: { textFormat: { strikethrough: on } } },
      fields: "userEnteredFormat.textFormat.strikethrough",
    },
  }));
  await batchSheet(id.slice(6), requests);
}
