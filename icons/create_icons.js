/**
 * create_icons.js
 * Run with Node.js to generate PNG icon files.
 * Usage: node create_icons.js
 *
 * If you don't have canvas module, open generate_icons.html in a browser
 * and download the icons manually.
 */

const fs = require('fs');
const path = require('path');

// Minimal PNG encoder — generates a simple colored icon without external deps
function createPNG(size) {
  // We'll build a raw RGBA bitmap and encode it as PNG
  const pixels = new Uint8Array(size * size * 4);

  // Draw blue rounded rect background + white lines + green circle
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const r = size * 0.22;

      // Check if inside rounded rect
      const inRect = isInRoundedRect(x, y, 0, 0, size, size, r);
      if (!inRect) {
        pixels[idx + 3] = 0; // transparent
        continue;
      }

      // Default: blue background
      let pr = 0x1A, pg = 0x73, pb = 0xE8, pa = 255;

      // Green circle
      const cr = size * 0.18;
      const cx = size * 0.75;
      const cy = size * 0.72;
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      if (dist <= cr) {
        pr = 0x34; pg = 0xA8; pb = 0x53;
      }

      // White lines
      const lw = Math.max(1.2, size * 0.08);
      const left   = size * 0.22;
      const right  = size * 0.78;
      const y1 = size * 0.33;
      const y2 = size * 0.50;
      const y3 = size * 0.67;

      if (x >= left && x <= right) {
        if (Math.abs(y - y1) < lw / 2) { pr = 255; pg = 255; pb = 255; }
        if (Math.abs(y - y2) < lw / 2) { pr = 255; pg = 255; pb = 255; }
        if (Math.abs(y - y3) < lw / 2 && x <= right * 0.7) { pr = 255; pg = 255; pb = 255; }
      }

      // Plus sign inside green circle
      if (dist <= cr) {
        const plw = Math.max(1, size * 0.065);
        const arm = cr * 0.55;
        if (Math.abs(x - cx) < plw / 2 && Math.abs(y - cy) <= arm) { pr = 255; pg = 255; pb = 255; }
        if (Math.abs(y - cy) < plw / 2 && Math.abs(x - cx) <= arm) { pr = 255; pg = 255; pb = 255; }
      }

      pixels[idx]     = pr;
      pixels[idx + 1] = pg;
      pixels[idx + 2] = pb;
      pixels[idx + 3] = pa;
    }
  }

  return encodePNG(size, size, pixels);
}

function isInRoundedRect(px, py, x, y, w, h, r) {
  // Check four corner circles
  if (px < x + r && py < y + r) return dist2(px, py, x + r, y + r) <= r * r;
  if (px > x + w - r && py < y + r) return dist2(px, py, x + w - r, y + r) <= r * r;
  if (px < x + r && py > y + h - r) return dist2(px, py, x + r, y + h - r) <= r * r;
  if (px > x + w - r && py > y + h - r) return dist2(px, py, x + w - r, y + h - r) <= r * r;
  return px >= x && px <= x + w && py >= y && py <= y + h;
}

function dist2(ax, ay, bx, by) { return (ax - bx) ** 2 + (ay - by) ** 2; }

// ─── Minimal PNG encoder ──────────────────────────────────────────────────
function encodePNG(width, height, rgba) {
  const chunks = [];

  // Signature
  chunks.push(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));

  // IHDR
  chunks.push(makeChunk('IHDR', (() => {
    const b = Buffer.alloc(13);
    b.writeUInt32BE(width,  0);
    b.writeUInt32BE(height, 4);
    b[8] = 8;  // bit depth
    b[9] = 6;  // RGBA
    b[10] = 0; b[11] = 0; b[12] = 0;
    return b;
  })()));

  // IDAT — raw deflate of filter-byte-prepended rows
  const rowSize = width * 4;
  const raw = Buffer.alloc(height * (1 + rowSize));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + rowSize)] = 0; // filter type: None
    rgba.copy
      ? rgba.copy(raw, y * (1 + rowSize) + 1, y * rowSize, (y + 1) * rowSize)
      : Buffer.from(rgba).copy(raw, y * (1 + rowSize) + 1, y * rowSize, (y + 1) * rowSize);
  }

  const zlib = require('zlib');
  const compressed = zlib.deflateSync(raw, { level: 9 });
  chunks.push(makeChunk('IDAT', compressed));

  // IEND
  chunks.push(makeChunk('IEND', Buffer.alloc(0)));

  return Buffer.concat(chunks);
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBytes = Buffer.from(type, 'ascii');
  const crc = crc32(Buffer.concat([typeBytes, data]));
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc >>> 0, 0);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}

// CRC32
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

// ─── Generate ─────────────────────────────────────────────────────────────
const outDir = __dirname;
for (const size of [16, 48, 128]) {
  const png = createPNG(size);
  const out = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(out, png);
  console.log(`Created ${out} (${png.length} bytes)`);
}
console.log('Done!');
