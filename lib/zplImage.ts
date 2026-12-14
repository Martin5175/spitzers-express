"use client";
// Turns a logo picture into a Zebra picture (ZPL ^GFA, black and white) for the box labels.

/** Fits the picture into `height` dots tall (at most `maxWidth` wide), black where it's dark. */
export async function logoToZpl(file: File, height = 200, maxWidth = 160): Promise<{ gfa: string; png: string }> {
  const bmp = await createImageBitmap(file);
  const k = Math.min(height / bmp.height, maxWidth / bmp.width);
  const w = Math.max(8, Math.round(bmp.width * k)), h = Math.max(8, Math.round(bmp.height * k));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, w, h); // see-through parts print white
  g.drawImage(bmp, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const rowBytes = Math.ceil(w / 8);
  let hex = "";
  for (let y = 0; y < h; y++) {
    for (let bx = 0; bx < rowBytes; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        if (x >= w) continue;
        const i = (y * w + x) * 4;
        const dark = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2] < 128;
        if (dark) byte |= 0x80 >> bit;
        px[i] = px[i + 1] = px[i + 2] = dark ? 0 : 255; // preview shows what prints
      }
      hex += byte.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  g.putImageData(new ImageData(px, w, h), 0, 0);
  const total = rowBytes * h;
  return { gfa: `^GFA,${total},${total},${rowBytes},${hex}`, png: c.toDataURL("image/png") };
}
