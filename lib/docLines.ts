// Reading a customer's Google Doc line by line. Pure functions (no network) so they can be tested.

export type DocPara = { text: string; start: number; end: number; struck: boolean };
export type KeyedPara = DocPara & { key: string };

/** Doc id from a Google Docs link (or the id itself). */
export function docIdFromUrl(url: string): string | null {
  const t = url.trim();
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
