// chartpng-render config.json -o out.png [--width n] [--height n] [--dpr 1|2] [--bkg colour] [--theme name] [--palette hex,hex] [--preset name]
// The only file it reads is the config (or standard input when the file is -); the only file it writes is -o.
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fromTable, render, RenderError, TABLE_TYPES } from './index.ts';
import type { TableChartType } from './index.ts';

const USAGE = `Usage: chartpng-render <config.json | -> -o <out.png> [options]
       chartpng-render <table.csv | -> --table <type> -o <out.png> [--title text] [--last n] [options]

  -o, --out <file>     where to write the PNG (required)
  --width <n>          50 to 2000, default 600
  --height <n>         50 to 2000, default 360
  --dpr <1|2>          device pixel ratio, default 1
  --bkg <colour>       background, default white
  --theme <name>       default, editorial, mono, colorblind, vivid, ocean, or false
  --palette <hex,hex>  brand colours
  --preset <name>      kpi, ranking, comparison, funnel, gauge, email or slack
  --table <type>       read the input as a table (CSV, TSV, or cells from a spreadsheet) and draw it
                       as ${TABLE_TYPES.join(', ')}; the alt text is printed on standard output
  --title <text>       with --table, the title above the chart
  --last <n>           with --table, keep only the last n rows (1 to 50)
  -h, --help           show this text

An input of - is read from standard input. Exit code 1 means the config could not be drawn.`;

function fail(message: string, code: number): never {
  console.error(message);
  process.exit(code);
}

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string', short: 'o' },
      width: { type: 'string' },
      height: { type: 'string' },
      dpr: { type: 'string' },
      bkg: { type: 'string' },
      theme: { type: 'string' },
      palette: { type: 'string' },
      preset: { type: 'string' },
      table: { type: 'string' },
      title: { type: 'string' },
      last: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
} catch (error) {
  fail(`${(error as Error).message}\n\n${USAGE}`, 2);
}
const { values, positionals } = parsed;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (positionals.length !== 1 || !values.out) fail(USAGE, 2);

let text: string;
try {
  text = readFileSync(positionals[0] === '-' ? 0 : positionals[0], 'utf8');
} catch (error) {
  fail(`could not read ${positionals[0]}: ${(error as Error).message}`, 1);
}

const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));
if ((values.title !== undefined || values.last !== undefined) && values.table === undefined) fail(`--title and --last need --table\n\n${USAGE}`, 2);

try {
  let config: object | string = text;
  if (values.table !== undefined) {
    const table = fromTable(text, { type: values.table as TableChartType, title: values.title, last: number(values.last) });
    config = table.config;
    console.log(table.alt);
  }
  const png = render(config, {
    width: number(values.width),
    height: number(values.height),
    dpr: number(values.dpr) as 1 | 2 | undefined,
    background: values.bkg,
    theme: values.theme,
    palette: values.palette,
    preset: values.preset,
  });
  writeFileSync(values.out, png);
} catch (error) {
  fail(error instanceof RenderError ? error.message : `could not draw this chart: ${(error as Error).message}`, 1);
}
