// Spitzer's Express box labels for a Zebra 4×6 printer (ZPL, 203 dpi = 812 × 1218 dots).
// Each box gets one label: who it's from (logo, title), the customer big, a black shape for the delivery day,
// the area, the box ID (GE-121001) and a QR code.
import QRCode from "qrcode";
import { DAY_SHAPES, shortDate, weekdayOf, type Weekday } from "./shipments-core.ts";

export type LabelBox = {
  boxId: string;           // GE-121001: printed under BOX NUMBER, and typed or read when scanning
  boxOf: number;           // box 2 …
  boxCount: number;        // … out of 4 for this address
  url: string;             // what the QR code opens (the box's tracking page)
  date: string;            // delivery date YYYY-MM-DD
  recipientName: string;
  address: string;
  phone?: string | null;
  instructions?: string | null;
  area?: string | null;
  reference: string;
  from: string;            // the business sending it (Gemsli)
  title: string;           // big bar on top: "GEMSLI DELIVERY", otherwise "Spitzer's Express"
  logo?: string | null;    // the sender's logo as ZPL ^GFA, about 200 dots tall
  businessPhone?: string | null;
  business?: string | null; // our name in the bottom line: "S.S. Express" on Gemsli's labels, otherwise Spitzer's Express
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

// ---------- QR code, drawn as a bitmap ----------
// Not the printer's own ^BQ barcode: printers don't agree on where ^BQ starts (one printed it about 110 dots
// lower, over the line and the day shape). A ^GFA bitmap lands where it's told, like the logo and the day shape.

/** QR code as ^GFA that fits in `room`×`room` dots, with the size it came out (always ≤ room). */
export function qrGraphic(text: string, room: number): { gf: string; size: number } {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" }).modules;
  const n = qr.size;
  const mag = Math.max(1, Math.min(8, Math.floor(room / n)));
  const s = n * mag, rowBytes = Math.ceil(s / 8);
  let hex = "";
  for (let y = 0; y < s; y++) {
    for (let bx = 0; bx < rowBytes; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        if (x < s && qr.get(Math.floor(y / mag), Math.floor(x / mag))) byte |= 0x80 >> bit;
      }
      hex += byte.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  const total = rowBytes * s;
  return { gf: `^GFA,${total},${total},${rowBytes},${hex}`, size: s };
}

const shapeCache = new Map<Weekday, { gf: string; textY: number }>();

// ---------- One label ----------
//
//  ┌──────────────────────────────┐
//  │        GEMSLI DELIVERY       │  title bar
//  │ [logo] FROM / REF / BOX ID   QR │
//  │──────────────────────────────│
//  │  Customer name     ★ THU     │  customer info big on the left,
//  │  address           DEC 10    │  day shape, date, area and box ID on the right
//  │  phone            [MONROE]   │
//  │  note           BOX NUMBER:  │
//  │                  GE-121001   │
//  │──────────────────────────────│
//  │        BOX 1 OUT OF 1        │
//  └──────────────────────────────┘

/** Font width so a line of text fits `room` dots (the built-in font is about 0.6 of its width setting per letter). */
function fit(text: string, room: number, h: number, wMax: number): [number, number] {
  const w = Math.min(wMax, Math.floor(room / (Math.max(text.length, 1) * 0.6)));
  return [Math.min(h, Math.round(w * 1.15)), w];
}

/** About how many lines a text takes in a box `room` dots wide (letters about 0.55 of the font width). */
function linesFor(text: string, room: number, w: number, max: number): number {
  const per = Math.max(1, Math.floor(room / (w * 0.55)));
  let lines = 1, cur = 0;
  for (const word of text.split(" ")) {
    const need = cur ? cur + 1 + word.length : word.length;
    if (need <= per || !cur) cur = need;
    else { lines++; cur = word.length; }
  }
  return Math.min(lines, max);
}

export function boxLabelZpl(b: LabelBox): string {
  const day = weekdayOf(b.date);
  if (!shapeCache.has(day)) shapeCache.set(day, dayShape(day, 270));
  const shape = shapeCache.get(day)!;
  const title = zplText(b.title, 30).toUpperCase();
  const [th, tw] = fit(title, 770, 96, 84);
  const name = zplText(b.recipientName, 60) || "(name in app)";
  const area = areaLabel(b.area);
  const id = zplText(b.boxId, 14);
  const [ih, iw] = fit(id, 300, 70, 60);
  const bottom = `BOX ${b.boxOf} OUT OF ${b.boxCount}`;
  const [bh, bw] = fit(bottom, 780, 100, 86);
  // QR in the top right, between the title bar (140) and the line (404), clear of both and of the FROM lines (548)
  const qr = qrGraphic(zplText(b.url, 120), 228);
  const qrX = 788 - qr.size, qrY = 160 + Math.round((228 - qr.size) / 2);
  const tx = b.logo ? 196 : 30; // the FROM lines sit right of the logo
  const L = 24, LW = 450;       // customer info column
  const R = 494, RW = 296;      // day, area and box ID column
  // Customer info, stacked by how many lines each part takes
  const addr = zplText(b.address, 160), phone = zplText(b.phone, 30), note = zplText(b.instructions, 110);
  let y = 470;
  const nameY = y; y += linesFor(name, LW, 54, 2) * 68 + 14;
  const addrY = y; y += linesFor(addr, LW, 44, 4) * 58 + 14;
  const phoneY = y; if (phone) y += 64;
  const noteY = y;
  const lines = [
    "^XA",
    "^CI28",
    `^PW${W}`, `^LL${H}`, "^LH0,0",
    // title bar
    `^FO0,0^GB${W},140,140^FS`,
    `^FO0,${Math.round(70 - th / 2) + 4}^FR^A0N,${th},${tw}^FB${W},1,0,C^FD${title}^FS`,
    // who it's from, with their logo, and the QR code on the right
    b.logo ? `^FO30,170${b.logo}^FS` : "",
    `^FO${tx},196^A0N,40,34^FB${548 - tx},1,0,L^FDFROM: ${zplText(b.from, 30).toUpperCase()}^FS`,
    `^FO${tx},250^A0N,34,30^FB${548 - tx},1,0,L^FDREF: ${zplText(b.reference, 30)}^FS`,
    `^FO${tx},300^A0N,34,30^FB${548 - tx},1,0,L^FDBOX ID: ${id}^FS`,
    `^FO${qrX},${qrY}${qr.gf}^FS`,
    "^FO24,404^GB764,4,4^FS",
    // the customer, big
    `^FO${L},428^A0N,30,28^FB${LW},1,0,C^FDCUSTOMER INFO:^FS`,
    `^FO${L},${nameY}^A0N,64,54^FB${LW},2,4,C^FD${name}^FS`,
    `^FO${L},${addrY}^A0N,52,44^FB${LW},4,6,C^FD${addr}^FS`,
    phone ? `^FO${L},${phoneY}^A0N,50,44^FB${LW},1,0,C^FD${phone}^FS` : "",
    note ? `^FO${L},${noteY}^A0N,34,30^FB${LW},${Math.max(1, Math.min(3, Math.floor((1036 - noteY) / 38)))},4,C^FD${note}^FS` : "",
    // day shape with the day inside, the date, the area, the box ID
    `^FO${R + 13},424${shape.gf}^FS`,
    `^FO${R + 13},${424 + Math.round(shape.textY)}^FR^A0N,72,62^FB270,1,0,C^FD${day}^FS`,
    `^FO${R},704^A0N,44,40^FB${RW},1,0,C^FD${shortDate(b.date)}^FS`,
    area ? `^FO${R + 8},760^GB${RW - 16},76,4^FS` : "",
    area ? `^FO${R + 12},776^A0N,48,${Math.min(42, Math.floor(440 / area.length))}^FB${RW - 24},1,0,C^FD${area}^FS` : "",
    `^FO${R},862^A0N,34,30^FB${RW},1,0,C^FDBOX NUMBER:^FS`,
    `^FO${R},904^A0N,${ih},${iw}^FB${RW},1,0,C^FD${id}^FS`,
    // how many boxes go to this address
    "^FO24,1046^GB764,4,4^FS",
    `^FO0,${1066 + Math.round((100 - bh) / 2)}^A0N,${bh},${bw}^FB${W},1,0,C^FD${bottom}^FS`,
    `^FO0,1184^A0N,24,22^FB${W},1,0,C^FD${zplText([`Delivered by ${b.business || "Spitzer's Express"}`, b.businessPhone].filter(Boolean).join("  "), 70)}^FS`,
    "^XZ",
  ];
  return lines.filter(Boolean).join("\n");
}

/** All labels for one delivery, ready to send to the printer in one go. */
export function labelsZpl(boxes: LabelBox[]): string {
  return boxes.map(boxLabelZpl).join("\n");
}
