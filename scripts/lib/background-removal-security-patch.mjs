import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// IMG.LY 1.7.0 embeds Zod 3 in its published ESM bundle. A dependency
// override alone cannot remove that code. Review the replacement again
// when upgrading IMG.LY; a different upstream bundle fails the build.
const REVIEWED_SHA256 = '1bac0a7afd5d6a32bca8032f5e14f292e9b800fee3f2e9931fe79ee70bd9a7fd';
const START = '// ../../node_modules/.pnpm/zod@3.24.2/node_modules/zod/lib/index.mjs';
const END = '// package.json';

export function patchBackgroundRemovalSource(source) {
  if (createHash('sha256').update(source).digest('hex') !== REVIEWED_SHA256) {
    throw new Error('Review the IMG.LY Zod security compatibility patch for this upstream bundle');
  }
  const start = source.indexOf(START);
  const end = source.indexOf(END, start);
  let result = source.slice(0, start) + 'import { z } from "zod";\n\n' + source.slice(end);
  result = result.replace(
    'z.function().args(z.string(), z.number(), z.number()).returns(z.void())',
    'z.custom((value) => typeof value === "function").transform((value) => z.function({ input: [z.string(), z.number(), z.number()], output: z.void() }).implement(value))',
  );
  // Zod 4 default() short-circuits parsing. prefault() preserves the upstream
  // Zod 3 behavior: model aliases and nested output defaults are parsed.
  result = result.replace(').default("medium")', ').prefault("medium")')
    .replace('}).default({})', '}).prefault({})')
    .replace('}).default({}).transform', '}).prefault({}).transform');
  return result;
}

export function backgroundRemovalSecurityPatch() {
  return {
    name: 'background-removal-security-patch',
    enforce: 'pre',
    load(id) {
      const file = id.split('?')[0];
      if (!file.replaceAll('\\', '/').endsWith('/@imgly/background-removal/dist/index.mjs')) return null;
      // Verify published bytes before Vite strips sourcemap comments in dev.
      return { code: patchBackgroundRemovalSource(readFileSync(file, 'utf8')), map: null };
    },
  };
}
