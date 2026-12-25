import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const DIST_DIR = path.join(ROOT, 'dist-website');
const OUT_FILE = path.join(ROOT, 'website', 'index.html');

execSync('npx vite build --config vite.website.config.ts', {
  cwd: ROOT,
  stdio: 'inherit',
});

const htmlPath = path.join(DIST_DIR, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');

// Inline CSS assets safely using function replacers so minified '$' sequences stay intact.
html = html.replace(/<link\s+[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*\/?>/gi, (_match, href) => {
  const assetPath = path.join(DIST_DIR, href.replace(/^\.?\//, ''));
  const css = fs.readFileSync(assetPath, 'utf8');
  return `<style>${css}</style>`;
});

// Remove Vite modulepreload links once JS is inlined.
html = html.replace(/<link\s+[^>]*rel="modulepreload"[^>]*\/?>/gi, '');

// Inline JS entry module safely using function replacers.
let inlinedJs = '';
html = html.replace(/<script\s+[^>]*type="module"[^>]*src="([^"]+)"[^>]*><\/script>/gi, (_match, src) => {
  const assetPath = path.join(DIST_DIR, src.replace(/^\.?\//, ''));
  const js = fs.readFileSync(assetPath, 'utf8').replace(/<\/script>/gi, '<\\/script>');
  inlinedJs = js;
  return `<script type="module">${js}</script>`;
});

// Remove favicon or external local references if emitted inside dist-website.
fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
fs.writeFileSync(OUT_FILE, html, 'utf8');

// Sanity-check the inlined JS parses as valid ES module syntax.
if (!inlinedJs) {
  throw new Error('Expected Vite website build to emit a module script to inline.');
}
new vm.Script(inlinedJs.replace(/\bimport\.meta\b/g, '({url:location.href})'), {
  filename: 'website/index.html',
});

// Verify standalone website stayed lean (no Android Studio sources, fflate, or @noble).
const forbiddenMarkers = [
  'ANDROID_PROJECT_FILES',
  'NatBeamNoble',
  'com.natbeam.app',
  'LocalOnlyHotspot',
  'fflate',
];
for (const marker of forbiddenMarkers) {
  if (html.includes(marker)) {
    throw new Error(`Standalone website/index.html unexpectedly contains forbidden marker: ${marker}`);
  }
}

const rawBytes = Buffer.byteLength(html, 'utf8');
const gzipBytes = zlib.gzipSync(html).byteLength;
console.log(
  `Built website/index.html: ${(rawBytes / 1024).toFixed(1)} KB raw, ${(gzipBytes / 1024).toFixed(1)} KB gzip`,
);
