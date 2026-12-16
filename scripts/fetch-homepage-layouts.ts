import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const CAP_BASE = process.env.CAP_BASE_URL || 'http://localhost:4004';
const OUT_PATH = join('hugo', 'data', 'homepage_layouts.json');

async function main() {
  let payload: {
    layoutEngineEnabled: boolean;
    pages: Record<string, unknown>;
    buildAt: string;
    error: string | null;
  } = {
    layoutEngineEnabled: false,
    pages: {},
    buildAt: new Date().toISOString(),
    error: null,
  };

  try {
    const res = await fetch(`${CAP_BASE}/build/homepage-layouts`);
    if (!res.ok) throw new Error(`status ${res.status}`);
    payload = await res.json();
  } catch (err: any) {
    payload.error = err?.message ?? String(err);
    console.warn(
      `[fetch-homepage-layouts] WARN: ${payload.error} — writing fallback empty payload`,
    );
  }

  mkdirSync(join('hugo', 'data'), { recursive: true });
  writeFileSync(OUT_PATH, JSON.stringify(payload, null, 2), 'utf-8');
  const count = payload.pages ? Object.keys(payload.pages).length : 0;
  console.log(
    `[fetch-homepage-layouts] wrote ${count} page layout(s) (enabled=${Boolean(payload.layoutEngineEnabled)}) to ${OUT_PATH}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
