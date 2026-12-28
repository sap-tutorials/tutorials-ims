// scripts/vendor-abap-wasm.mjs
//
// Copies the prebuilt browser ABAP Cloud WebAssembly runtime from
// `app/abap-playground/src/wasm-pkg/` into `hugo/static/vendor/abap-wasm/`
// so inline `:::playground` blocks on tutorial pages can lazy-load it on click.

import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'app', 'abap-playground', 'src', 'wasm-pkg');
const DST = join(ROOT, 'hugo', 'static', 'vendor', 'abap-wasm');

mkdirSync(DST, { recursive: true });
for (const file of ['abap_cloud_wasm.js', 'abap_cloud_wasm_bg.wasm']) {
  const from = join(SRC, file);
  if (existsSync(from)) {
    copyFileSync(from, join(DST, file));
  }
}
