// Applies frame batches produced by the Rust RFB engine to a canvas.
// Layout (little-endian): [count u16] then per rect
// [kind u8][x u16][y u16][w u16][h u16] + copy: [sx u16][sy u16] | pixels: w*h*4 RGBA.

export interface FrameTarget {
  resize(w: number, h: number): void;
  pixels(x: number, y: number, w: number, h: number, rgba: Uint8ClampedArray<ArrayBuffer>): void;
  copy(x: number, y: number, w: number, h: number, sx: number, sy: number): void;
}

export function applyFrame(buf: ArrayBuffer, t: FrameTarget): number {
  const v = new DataView(buf);
  if (buf.byteLength < 2) return 0;
  const count = v.getUint16(0, true);
  let p = 2;
  for (let i = 0; i < count; i++) {
    if (p + 9 > buf.byteLength) throw new Error("truncated frame");
    const kind = v.getUint8(p);
    const x = v.getUint16(p + 1, true);
    const y = v.getUint16(p + 3, true);
    const w = v.getUint16(p + 5, true);
    const h = v.getUint16(p + 7, true);
    p += 9;
    if (kind === 0) {
      const len = w * h * 4;
      if (p + len > buf.byteLength) throw new Error("truncated pixels");
      t.pixels(x, y, w, h, new Uint8ClampedArray(buf, p, len));
      p += len;
    } else if (kind === 1) {
      t.copy(x, y, w, h, v.getUint16(p, true), v.getUint16(p + 2, true));
      p += 4;
    } else if (kind === 2) {
      t.resize(w, h);
    } else throw new Error(`unknown rect kind ${kind}`);
  }
  return count;
}

export function canvasTarget(canvas: HTMLCanvasElement): FrameTarget {
  const ctx = () => canvas.getContext("2d", { alpha: false })!;
  return {
    resize(w, h) {
      canvas.width = w;
      canvas.height = h;
    },
    pixels(x, y, w, h, rgba) {
      if (w && h) ctx().putImageData(new ImageData(rgba, w, h), x, y);
    },
    copy(x, y, w, h, sx, sy) {
      if (w && h) ctx().drawImage(canvas, sx, sy, w, h, x, y, w, h);
    },
  };
}

/** Builds a frame batch (used by the preview backend and tests). */
export function encodeFrame(rects: ({ kind: 0; x: number; y: number; w: number; h: number; rgba: Uint8Array } | { kind: 1; x: number; y: number; w: number; h: number; sx: number; sy: number } | { kind: 2; w: number; h: number })[]): ArrayBuffer {
  let size = 2;
  for (const r of rects) size += 9 + (r.kind === 0 ? r.w * r.h * 4 : r.kind === 1 ? 4 : 0);
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  v.setUint16(0, rects.length, true);
  let p = 2;
  for (const r of rects) {
    v.setUint8(p, r.kind);
    const [x, y] = r.kind === 2 ? [0, 0] : [r.x, r.y];
    [x, y, r.w, r.h].forEach((n, i) => v.setUint16(p + 1 + i * 2, n, true));
    p += 9;
    if (r.kind === 0) {
      new Uint8Array(buf, p, r.rgba.length).set(r.rgba);
      p += r.rgba.length;
    } else if (r.kind === 1) {
      v.setUint16(p, r.sx, true);
      v.setUint16(p + 2, r.sy, true);
      p += 4;
    }
  }
  return buf;
}
