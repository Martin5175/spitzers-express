// Spitzer's Express box labels for a Zebra 4×6 printer (ZPL, 203 dpi = 812 × 1218 dots).
// Each box gets one label: a huge box number, a black shape for the delivery day, the address and a QR code.
import { DAY_SHAPES, shortDate, weekdayOf, type Weekday } from "./shipments-core.ts";

export type LabelBox = {
  number: number;          // big number, counted per day
  boxOf: number;           // 2 …
  boxCount: number;        // … of 4 for this address
  code: string;
  url: string;             // what the QR code opens
  date: string;            // delivery date YYYY-MM-DD
  recipientName: string;
  address: string;
  phone?: string | null;
  instructions?: string | null;
  area?: string | null;
  reference: string;
  from: string;
  businessName: string;
  businessPhone?: string | null;
};

const W = 812, H = 1218;

/** Text safe for ZPL: no ^ or ~ (commands), Latin letters only (the built-in font has no Hebrew). */
export function zplText(s: string | null | undefined, max = 200): string {
  return (s || "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/[\^~\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function areaLabel(area: string | null | undefined): string {
  if (!area || area === "Other") return "";
  return area === "Borough Park" ? "BORO PARK" : area.toUpperCase();
}

// ---------- Day shapes, drawn as a bitmap ----------

type Pt = [number, number];
function polygon(n: number, r: number, cx: number, cy: number, rot: number): Pt[] {
  return Array.from({ length: n }, (_, i) => {
    const a = rot + (i * 2 * Math.PI) / n;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)] as Pt;
  });
}
function star(r: number, cx: number, cy: number): Pt[] {
  return Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.48 : r;
    return [cx + rr * Math.cos(a), cy + rr * Math.sin(a)] as Pt;
  });
}
function inside(p: Pt[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > y) !== (p[j][1] > y) && x < ((p[j][0] - p[i][0]) * (y - p[i][1])) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  }
  return c;
}

/** Filled black shape for the day, size×size dots. Also says where the day's letters fit (y of their top). */
export function dayShape(day: Weekday, size = 248): { gf: string; textY: number } {
  const s = size, h = s / 2, r = h - 2;
  const shape = DAY_SHAPES[day];
  let test: (x: number, y: number) => boolean;
  let textY = h - 34;
  switch (shape) {
    case "circle": test = (x, y) => (x - h) ** 2 + (y - h) ** 2 <= r * r; break;
    case "square": test = (x, y) => x >= 14 && x <= s - 14 && y >= 14 && y <= s - 14; break;
    case "triangle": { const p: Pt[] = [[h, 2], [s - 2, s - 8], [2, s - 8]]; test = (x, y) => inside(p, x, y); textY = s * 0.6 - 34; break; }
    case "diamond": { const p = polygon(4, r, h, h, -Math.PI / 2); test = (x, y) => inside(p, x, y); break; }
    case "star": { const p = star(r, h, h + 10); test = (x, y) => inside(p, x, y); textY = h - 22; break; }
    case "hexagon": { const p = polygon(6, r, h, h, 0); test = (x, y) => inside(p, x, y); break; }
    default: { const t = s * 0.2; test = (x, y) => (Math.abs(x - h) <= t && y > 6 && y < s - 6) || (Math.abs(y - h) <= t && x > 6 && x < s - 6); textY = h - 34; }
  }
  const rowBytes = Math.ceil(s / 8);
  let hex = "";
  for (let y = 0; y < s; y++) {
    for (let bx = 0; bx < rowBytes; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        if (x < s && test(x + 0.5, y + 0.5)) byte |= 0x80 >> bit;
      }
      hex += byte.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  const total = rowBytes * s;
  return { gf: `^GFA,${total},${total},${rowBytes},${hex}`, textY };
}

const shapeCache = new Map<Weekday, { gf: string; textY: number }>();

// ---------- One label ----------

export function boxLabelZpl(b: LabelBox): string {
  const day = weekdayOf(b.date);
  if (!shapeCache.has(day)) shapeCache.set(day, dayShape(day));
  const shape = shapeCache.get(day)!;
  const num = String(b.number);
  // as big as fits in the left 520 dots
  const [nh, nw] = num.length <= 2 ? [430, 390] : num.length === 3 ? [320, 270] : [240, 200];
  const name = zplText(b.recipientName, 60) || "(name in app)";
  const area = areaLabel(b.area);
  const lines = [
    "^XA",
    "^CI28",
    `^PW${W}`, `^LL${H}`, "^LH0,0",
    // brand bar
    `^FO0,0^GB${W},104,104^FS`,
    `^FO0,20^FR^A0N,74,66^FB${W},1,0,C^FD${zplText(b.businessName, 40).toUpperCase()}^FS`,
    // box number
    "^FO34,122^A0N,40,36^FDBOX^FS",
    `^FO10,${num.length <= 2 ? 160 : 210}^A0N,${nh},${nw}^FB520,1,0,C^FD${num}^FS`,
    `^FO10,598^A0N,42,38^FB520,1,0,C^FD${b.boxOf} of ${b.boxCount} for this address^FS`,
    // day shape with the day's letters inside, date and area under it
    `^FO548,128${shape.gf}^FS`,
    `^FO548,${128 + Math.round(shape.textY)}^FR^A0N,68,60^FB248,1,0,C^FD${day}^FS`,
    `^FO530,392^A0N,52,46^FB282,1,0,C^FD${shortDate(b.date)}^FS`,
    area ? `^FO548,456^GB248,64,4^FS` : "",
    area ? `^FO552,468^A0N,44,${Math.min(38, Math.floor(330 / area.length))}^FB240,1,0,C^FD${area}^FS` : "",
    // recipient
    "^FO24,654^GB764,4,4^FS",
    "^FO30,672^A0N,32,28^FDTO:^FS",
    `^FO30,708^A0N,62,54^FB752,1,0,L^FD${name}^FS`,
    `^FO30,782^A0N,46,40^FB752,3,6,L^FD${zplText(b.address, 160)}^FS`,
    b.phone ? `^FO30,940^A0N,40,36^FD${zplText(b.phone, 30)}^FS` : "",
    b.instructions ? `^FO30,986^A0N,28,26^FB752,1,0,L^FDNote: ${zplText(b.instructions, 80)}^FS` : "",
    "^FO24,1022^GB764,3,3^FS",
    // QR code (opens the job in the app) and where it's from
    `^FO24,1030^BQN,2,5^FDMA,${zplText(b.url, 120)}^FS`,
    `^FO236,1044^A0N,36,32^FB560,1,0,L^FDFROM: ${zplText(b.from, 40).toUpperCase()}^FS`,
    `^FO236,1088^A0N,30,28^FB560,1,0,L^FDREF: ${zplText(b.reference, 40)}^FS`,
    `^FO236,1128^A0N,30,28^FDBOX ID: ${zplText(b.code, 20)}^FS`,
    `^FO236,1168^A0N,28,26^FB560,1,0,L^FD${zplText([b.businessName, b.businessPhone].filter(Boolean).join("  "), 60)}^FS`,
    "^XZ",
  ];
  return lines.filter(Boolean).join("\n");
}

/** All labels for one delivery, ready to send to the printer in one go. */
export function labelsZpl(boxes: LabelBox[]): string {
  return boxes.map(boxLabelZpl).join("\n");
}
