// Builds dist: tsc emits the JavaScript (rewriteRelativeImportExtensions turns './render.ts' into
// './render.js') and the declarations. TypeScript 7.0.2 leaves '.ts' in the declarations' imports,
// which a consumer on NodeNext cannot resolve, so they are rewritten here.
// Run: node packages/render/build.mjs   (or: pnpm --filter @chartpng/render build)
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const tsc = join(here, '../../node_modules/typescript/bin/tsc');
const dist = join(here, 'dist');

rmSync(dist, { recursive: true, force: true });
execFileSync(process.execPath, [tsc, '-p', join(here, 'tsconfig.json')], { stdio: 'inherit' });

const declarations = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? declarations(join(dir, e.name)) : e.name.endsWith('.d.ts') ? [join(dir, e.name)] : []));
for (const file of declarations(dist)) {
  const text = readFileSync(file, 'utf8');
  const fixed = text.replace(/(from\s+'\.{1,2}\/[^']*)\.ts'/g, "$1.js'");
  if (fixed !== text) writeFileSync(file, fixed);
}
