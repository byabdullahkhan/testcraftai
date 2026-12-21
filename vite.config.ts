import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {defineConfig} from 'vite';

/* Logo PNGs are generated at build time: binary files cannot ride
   the GitHub snapshot push, and the Pages workflow still regenerates
   the OLD blue-T icons into public/ before building. This plugin runs
   after the bundle is written and overwrites dist/ icons with the
   black dart logo — tab icons borderless on transparency, and
   logo-bordered.png (bordered) for og:image and email headers. */
const DART: Array<[number, number]> = [
  [4, 29], [97, 3], [40, 38], [43, 97], [26, 45],
];
function inDart(x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = DART.length - 1; i < DART.length; j = i++) {
    const [xi, yi] = DART[i];
    const [xj, yj] = DART[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}
function renderLogo(size: number, bordered: boolean): Buffer {
  const ss = 3;
  const big = size * ss;
  const buf = Buffer.alloc(size * size * 4, 0);
  const ink = [10, 21, 18];
  const green = [14, 122, 95];
  const paper = [244, 245, 243];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = ((x * ss + sx + 0.5) / big) * 100;
          const py = ((y * ss + sy + 0.5) / big) * 100;
          let col: number[] | null = null;
          if (bordered) {
            col = paper;
            const inset = 4.5;
            const edge = Math.min(px, py, 100 - px, 100 - py);
            if (edge >= inset && edge < inset + 3.5) col = ink;
            const dx = (px - 17) / 0.66;
            const dy = (py - 17) / 0.66;
            if (dx >= 0 && dx <= 100 && dy >= 0 && dy <= 100) {
              if (inDart(dx, dy)) col = ink;
              if (Math.hypot(dx - 80, dy - 80) <= 11) col = green;
            }
          } else {
            if (inDart(px, py)) col = ink;
            if (Math.hypot(px - 80, py - 80) <= 11) col = green;
          }
          if (col) {
            r += col[0]; g += col[1]; b += col[2]; a += 255;
          }
        }
      }
      const n = ss * ss;
      const idx = (y * size + x) * 4;
      if (a > 0) {
        const covered = a / 255;
        buf[idx] = Math.round(r / covered);
        buf[idx + 1] = Math.round(g / covered);
        buf[idx + 2] = Math.round(b / covered);
        buf[idx + 3] = Math.round(a / n);
      }
    }
  }
  return buf;
}
function encodePNG(size: number, rgba: Buffer): Buffer {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const crcTable: number[] = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (data: Buffer) => {
    let c = 0xffffffff;
    for (const byte of data) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, {level: 9})),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function dartLogoPlugin(rootDir: string) {
  return {
    name: 'testcraft-dart-logo',
    closeBundle() {
      const dist = path.join(rootDir, 'dist');
      if (!fs.existsSync(dist)) return;
      for (const s of [32, 48, 96, 144, 192, 512]) {
        fs.writeFileSync(
          path.join(dist, `favicon-${s}x${s}.png`),
          encodePNG(s, renderLogo(s, false)),
        );
      }
      // Apple touch icon must be opaque: iOS fills transparency with
      // black, which would hide the black dart.
      fs.writeFileSync(
        path.join(dist, 'apple-touch-icon.png'),
        encodePNG(180, renderLogo(180, true)),
      );
      fs.writeFileSync(
        path.join(dist, 'logo-bordered.png'),
        encodePNG(512, renderLogo(512, true)),
      );
      // Fresh filename for email headers so mail clients that cached
      // the old logo under the old URL fetch the new dart logo.
      fs.writeFileSync(
        path.join(dist, 'logo-email.png'),
        encodePNG(512, renderLogo(512, true)),
      );
      const icoPng = encodePNG(48, renderLogo(48, false));
      const header = Buffer.alloc(6);
      header.writeUInt16LE(0, 0);
      header.writeUInt16LE(1, 2);
      header.writeUInt16LE(1, 4);
      const entry = Buffer.alloc(16);
      entry[0] = 48;
      entry[1] = 48;
      entry.writeUInt16LE(1, 4);
      entry.writeUInt16LE(32, 6);
      entry.writeUInt32LE(icoPng.length, 8);
      entry.writeUInt32LE(22, 12);
      fs.writeFileSync(
        path.join(dist, 'favicon.ico'),
        Buffer.concat([header, entry, icoPng]),
      );
    },
  };
}

export default defineConfig(() => {
  const rootDir = import.meta.dirname || path.resolve('.');
  return {
    base: './',
    plugins: [react(), tailwindcss(), dartLogoPlugin(rootDir)],
    resolve: {
      alias: {
        '@': rootDir,
      },
    },
    build: {
      minify: true,
      cssMinify: true,
      target: 'es2022',
      sourcemap: false,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules') && id.includes('firebase')) {
              return 'vendor-firebase';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
