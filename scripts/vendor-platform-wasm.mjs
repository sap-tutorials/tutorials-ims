// scripts/vendor-platform-wasm.mjs
//
// Copies the prebuilt browser SAP Business AI Platform WebAssembly runtime from
// `app/platform-playground/src/wasm-pkg/` into `hugo/static/vendor/platform-wasm/`
// so inline `:::playground` blocks on tutorial pages can lazy-load it on click.

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'app', 'platform-playground', 'src', 'wasm-pkg');
const DST = join(ROOT, 'hugo', 'static', 'vendor', 'platform-wasm');

mkdirSync(DST, { recursive: true });
for (const file of ['sap_platform_wasm.js', 'sap_platform_wasm_bg.wasm']) {
  const from = join(SRC, file);
  if (existsSync(from)) {
    copyFileSync(from, join(DST, file));
  }
}
