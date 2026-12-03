// The one reader of tables on the site. The editor on /make and the grid on the landing both go
// through parseTable(), so the same cells give the same numbers on both pages.
//
// Read a table pasted from Excel, Google Sheets, Numbers or a CSV file and turn
// it into the /chart URL of a bar, line, pie, doughnut or ranking chart. Pure and without imports
// from the renderer, so the page script can bundle it for the browser and a test can run it under
// node (test/table-chart.test.ts sends every accepted paste through parseRequest and renderPng).
//
// parseTable() never guesses silently: every assumption it makes comes back as a short note that
// the page shows under the textarea (which delimiter, whether row 1 is a header, which decimal
// mark, which columns were skipped).
import { editLink } from './edit-link.ts';
import { MAKER_DPR, MAKER_MAX_URL, MAKER_WIDTH, rankingConfig } from './maker.ts';
import type { MakerError, MakerResult } from './maker.ts';

// Caps that keep the URL usable and the chart readable. 50 rows of 6 series is about 300 numbers.
export const TABLE_MAX_ROWS = 50;
export const TABLE_MAX_SERIES = 6;
// The editor draws one size, the same as the makers on the guides: 800 by 450 at dpr 2.
export const TABLE_WIDTH = MAKER_WIDTH;
export const TABLE_HEIGHT = 450;
export const TABLE_DPR = MAKER_DPR;
export const TABLE_MAX_URL = MAKER_MAX_URL;
// A paste larger than this is not a table anyone wants as a chart, and parsing it would only freeze the tab.
export const TABLE_MAX_CHARS = 200_000;
const MAX_LABEL = 40;
const MAX_TITLE = 60;
// Big enough for any real count or sum, small enough that the number stays readable in JSON.
const MAX_ABS = 1e15;

export type DecimalChoice = 'auto' | 'dot' | 'comma';
export type Delimiter = 'tab' | 'semicolon' | 'comma' | 'none';

export interface ParseOptions {
  // 'auto' reads the decimal mark from the numbers; a comma is refused when the columns are separated by commas.
  decimal?: DecimalChoice;
  // The table has its categories across the top: rows become columns.
  transpose?: boolean;
  // Row 1 names the columns whatever it holds, as in the landing's grid. Left out, it is detected.
  header?: boolean;
}

// A cell the reader could not use, for a page that wants to point at it: `row` counts from 1 with
// the header row included (0 when the whole column is the problem), `name` is the column's header
// or its position, `sample` is the cell as written.
export interface TableIssue {
  name: string;
  row: number;
  sample: string;
}

export interface TableSeries {
  name: string;
  values: (number | null)[];
}

export interface Table {
  labels: string[];
  series: TableSeries[];
}

export type ParseResult =
  | { ok: true; table: Table; notes: string[]; delimiter: Delimiter; decimal: 'dot' | 'comma'; header: boolean; skipped: TableIssue[]; gaps: TableIssue[] }
  // `reason` says why in one word, for a page or a route that words the refusal itself. `skipped` is
  // there when the table was refused because no column held numbers.
  | { ok: false; error: string; reason: TableRefusal; notes: string[]; skipped?: TableIssue[] };

export type TableRefusal = 'empty' | 'too_long' | 'no_numbers' | 'rows' | 'series';

const DELIMITER_CHARS: Record<Delimiter, string | null> = { tab: '\t', semicolon: ';', comma: ',', none: null };

// Counts the separators outside quotes. A tab wins over a semicolon and a semicolon over a comma: a
// copy from a spreadsheet is tab separated whatever the cells hold, and a CSV written in a locale that
// uses the decimal comma separates with semicolons, so a comma there belongs to a number.
export function detectDelimiter(text: string): Delimiter {
  const count = { '\t': 0, ';': 0, ',': 0 };
  let quoted = false;
  let start = true;
  // Whether the first line with content has a comma outside quotes: a one column copy of 1,5 and 2,5
  // under a header such as Sales has commas, but not in its first line.
  let firstLineComma: boolean | null = null;
  let lineComma = false;
  let lineContent = false;
  const endLine = () => {
    if (firstLineComma === null && lineContent) firstLineComma = lineComma;
    lineComma = false;
    lineContent = false;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') i++;
        else quoted = false;
      }
      continue;
    }
    if (ch === '"' && start) {
      quoted = true;
      start = false;
      lineContent = true;
    } else if (ch === '\t' || ch === ';' || ch === ',') {
      count[ch]++;
      start = true;
      if (ch === ',') lineComma = true;
      lineContent = true;
    } else if (ch === '\n') {
      start = true;
      endLine();
    } else if (ch !== ' ') {
      start = false;
      lineContent = true;
    }
  }
  endLine();
  if (count['\t'] > 0) return 'tab';
  if (count[';'] > 0) return 'semicolon';
  if (count[','] > 0) {
    if (!firstLineComma) return 'none';
    // Every line that has a comma is a lone number such as 1,5 or 1,234: a one column paste with a
    // decimal comma or a thousands group, not two columns of whole numbers.
    const withComma = text.split('\n').map((line) => line.trim()).filter((line) => line.includes(','));
    if (withComma.every((line) => /^\d+,(\d+|\d{3}(\.\d+)?)$/.test(line))) return 'none';
    return 'comma';
  }
  return 'none';
}

// Splits text into rows of cells. A quote opens a quoted cell only at the start of the cell; inside,
// the delimiter, a line break and a doubled quote are all part of the text.
export function splitCells(text: string, delimiter: string | null): { rows: string[][]; unterminated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endField = () => {
    row.push(field);
    field = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field.trim() === '') {
      quoted = true;
      field = '';
    } else if (ch === '\n') {
      endField();
      rows.push(row);
      row = [];
    } else if (delimiter !== null && ch === delimiter) endField();
    else field += ch;
  }
  if (field !== '' || row.length > 0) {
    endField();
    rows.push(row);
  }
  return { rows, unterminated: quoted };
}

// What a cell is once the dressing is off.
type Cell = { kind: 'empty' } | { kind: 'gap' } | { kind: 'text' } | { kind: 'number'; value: number; currency: boolean; percent: boolean };

// A cell that stands for "no value", as spreadsheets and exports write it.
const PLACEHOLDER = /^(n\/a|na|#n\/a|null|nan|-|–|—|\.\.)$/i;
// Thousands groups separated by a space, a non-breaking space or a thin space: French and Swiss exports.
const SPACE_GROUPS = /^\d{1,3}(?:\s\d{3})+(?:[.,]\d+)?$/;

interface Prepared {
  body: string;
  negative: boolean;
  currency: boolean;
  percent: boolean;
}

// Currency symbols, a percent sign, a sign, accounting parentheses and the spaces around a number come
// off; what is left is the digits and their separators.
function prepare(raw: string): Prepared | 'empty' | 'gap' | null {
  let s = raw.trim();
  if (s === '') return 'empty';
  if (PLACEHOLDER.test(s)) return 'gap';
  s = s.replace(/−/g, '-');
  let negative = false;
  const accounting = /^\((.*)\)$/.exec(s);
  if (accounting) {
    negative = true;
    s = accounting[1].trim();
  }
  const currency = /\p{Sc}/u.test(s);
  if (currency) s = s.replace(/\p{Sc}/gu, '').trim();
  const percent = /^%|%$/.test(s);
  if (percent) s = s.replace(/^%|%$/g, '').trim();
  const sign = /^([+-])\s*/.exec(s);
  if (sign) {
    if (sign[1] === '-') negative = !negative;
    s = s.slice(sign[0].length);
  }
  if (SPACE_GROUPS.test(s)) s = s.replace(/\s/g, '');
  return { body: s, negative, currency, percent };
}

// The digits of a prepared body as a JavaScript number string, or null when it is not a number under
// this decimal mark. "1,234.5" is 1234.5 with a dot mark and "1.234,5" is 1234.5 with a comma mark.
function normalize(body: string, mark: 'dot' | 'comma'): string | null {
  let s = body;
  if (mark === 'dot') {
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
    else if (s.includes(',')) return null;
  } else if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^(\d+,\d*|,\d+)(e[+-]?\d+)?$/i.test(s)) s = s.replace(',', '.');
  else if (s.includes('.') || s.includes(',')) return null;
  return /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(s) ? s : null;
}

export function readCell(raw: string, mark: 'dot' | 'comma'): Cell {
  const p = prepare(raw);
  if (p === 'empty') return { kind: 'empty' };
  if (p === 'gap') return { kind: 'gap' };
  if (p === null) return { kind: 'text' };
  const digits = normalize(p.body, mark);
  if (digits === null) return { kind: 'text' };
  const n = Number(digits);
  if (!Number.isFinite(n) || n > MAX_ABS) return { kind: 'text' };
  return { kind: 'number', value: p.negative ? -n : n, currency: p.currency, percent: p.percent };
}

// What the numbers say about the decimal mark. 1.234,5 and 1,5 can only be a comma mark; 1,234.5 and 1.5
// can only be a dot mark; 1.234 and 1,234 could be either, so they decide nothing.
function evidence(rows: string[][], columns: number[]): { comma: boolean; dot: boolean; ambiguous: string | null } {
  let comma = false;
  let dot = false;
  let ambiguous: string | null = null;
  for (const c of columns) {
    let groups = false;
    let plain = false;
    for (const row of rows) {
      const p = prepare(row[c] ?? '');
      if (p === null || typeof p === 'string') continue;
      const b = p.body;
      if (/^\d{1,3}(\.\d{3})+,\d+$/.test(b) || /^\d{1,3}(\.\d{3}){2,}$/.test(b) || /^\d+,(\d{1,2}|\d{4,})$/.test(b) || /^,\d+$/.test(b)) comma = true;
      else if (/^\d{1,3}(,\d{3})+\.\d+$/.test(b) || /^\d{1,3}(,\d{3}){2,}$/.test(b) || /^\.\d+$/.test(b) || (/^\d+\.\d+$/.test(b) && !/^\d{1,3}\.\d{3}$/.test(b))) dot = true;
      else if (/^\d{1,3}[.,]\d{3}$/.test(b)) {
        ambiguous ??= row[c].trim();
        // A General cell in a dot locale drops trailing zeros, so 12.500 is a thousands group.
        if (/^[1-9]\d{0,2}\.\d{2}0$/.test(b)) comma = true;
        else if (/^[1-9]\d{0,2}\.\d{3}$/.test(b)) groups = true;
      } else if (/^\d+$/.test(b)) plain = true;
    }
    // A column that shows 1.234 beside 980 is not formatted to three decimals, or 980 would read 980.000.
    if (groups && plain) comma = true;
  }
  return { comma, dot, ambiguous };
}

const YEAR = /^(19|20)\d{2}$/;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function parseTable(input: string, options: ParseOptions = {}): ParseResult {
  const notes: string[] = [];
  const fail = (error: string, reason: TableRefusal): ParseResult => ({ ok: false, error, reason, notes });
  const text = input.replace(/\r\n?/g, '\n');
  if (text.trim() === '') return fail('Paste a table first: cells copied from a spreadsheet, or CSV text.', 'empty');
  if (text.length > TABLE_MAX_CHARS) return fail(`The paste is ${text.length.toLocaleString('en-US')} characters long; the editor reads up to ${TABLE_MAX_CHARS.toLocaleString('en-US')}. Paste fewer rows.`, 'too_long');

  const delimiter = detectDelimiter(text);
  notes.push(
    {
      tab: 'Columns are separated by tabs, as in cells copied from Excel, Google Sheets or Numbers.',
      semicolon: 'Columns are separated by semicolons.',
      comma: 'Columns are separated by commas.',
      none: 'No column separator found, so the paste is one column.',
    }[delimiter],
  );
  const split = splitCells(text, DELIMITER_CHARS[delimiter]);
  if (split.unterminated) notes.push('A quote was opened and never closed, so the rest of the paste was read as one cell.');

  // Blank rows go; the rest are padded to the same width.
  let rows = split.rows.map((row) => row.map((cell) => cell.trim())).filter((row) => row.some((cell) => cell !== ''));
  if (rows.length === 0) return fail('The paste has no cells with content.', 'empty');
  const width = Math.max(...rows.map((row) => row.length));
  rows = rows.map((row) => [...row, ...Array<string>(width - row.length).fill('')]);

  if (options.transpose) {
    rows = Array.from({ length: width }, (_, c) => rows.map((row) => row[c]));
    notes.push('Rows and columns are switched: the first row is now the first column.');
  }
  // A column with nothing in it, such as the one a copy of columns B to D leaves in front, is not a column.
  const filled = Array.from({ length: rows[0].length }, (_, c) => c).filter((c) => rows.some((row) => row[c] !== ''));
  rows = rows.map((row) => filled.map((c) => row[c]));
  const columns = filled.length;
  // One column of numbers has no labels column; with more, the first column names the rows.
  const dataColumns = columns > 1 ? Array.from({ length: columns - 1 }, (_, i) => i + 1) : [0];

  // The decimal mark. A comma mark is never taken when commas separate the columns: a comma there is
  // part of a thousands group at most.
  let mark: 'dot' | 'comma' = 'dot';
  const found = evidence(rows, dataColumns);
  const asked = options.decimal ?? 'auto';
  if (asked === 'comma' && delimiter === 'comma') {
    notes.push('Decimal mark: dot. A decimal comma needs tabs or semicolons between the columns; with commas between them a comma cannot also be a decimal mark.');
  } else if (asked === 'comma') {
    mark = 'comma';
    notes.push('Decimal mark: comma, as you chose, so 1.234,5 is read as 1234.5.');
  } else if (asked === 'dot') {
    notes.push('Decimal mark: dot, as you chose.');
  } else if (delimiter !== 'comma' && found.comma && !found.dot) {
    mark = 'comma';
    notes.push('Decimal mark: comma, so 1.234,5 is read as 1234.5.');
  } else if (delimiter !== 'comma' && found.comma && found.dot) {
    notes.push('Decimal mark: dot. The paste mixes 1,5 and 1.5; choose the decimal mark below if the dot is wrong.');
  } else {
    notes.push('Decimal mark: dot.');
    if (delimiter !== 'comma' && found.ambiguous) notes.push(`${found.ambiguous} could be a number with a decimal or with a thousands group. It was read with a dot as the decimal mark; choose Comma under Decimal mark if it is a thousands group.`);
  }

  // A header row: row 1 is text over numbers. Years over numbers (2023, 2024) are still a header.
  const cell = (row: string[], c: number) => readCell(row[c], mark);
  const first = rows[0];
  let header = false;
  if (rows.length > 1 && dataColumns.some((c) => cell(rows[1], c).kind === 'number')) {
    const kinds = dataColumns.map((c) => cell(first, c));
    const numbers = dataColumns.filter((c, i) => kinds[i].kind === 'number');
    const noNumbers = numbers.length === 0 && kinds.some((k) => k.kind === 'text');
    const years = numbers.length > 0 && columns > 1 && !/^[\d.,]+$/.test(first[0]) && numbers.every((c) => YEAR.test(first[c]));
    header = noNumbers || years;
  }
  if (options.header) header = true;
  const names = header ? first : [];
  const body = header ? rows.slice(1) : rows;
  notes.push(
    header ? 'Row 1 is a header: its cells name the series.' : 'No header row found, so the series are called Series 1, Series 2 and so on.',
  );

  const label = (i: number) => (columns > 1 ? body[i][0] : String(i + 1));

  // Each column after the first is a series when every cell is a number, a gap or empty.
  const series: TableSeries[] = [];
  const skipped: TableIssue[] = [];
  const gapCells: TableIssue[] = [];
  const rowNumber = (i: number) => i + 1 + (header ? 1 : 0);
  let gaps = 0;
  let money = false;
  let percent = false;
  for (const c of dataColumns) {
    const title = header && names[c] !== '' ? `column "${cut(names[c], MAX_LABEL)}"` : `column ${c + 1}`;
    const name = header && names[c] !== '' ? cut(names[c], MAX_LABEL) : String(c + 1);
    const values: (number | null)[] = [];
    let text: string | null = null;
    let textRow = 0;
    let seen = false;
    let usedMoney = false;
    let usedPercent = false;
    for (const row of body) {
      const read = cell(row, c);
      if (read.kind === 'number') {
        values.push(read.value);
        seen = true;
        usedMoney ||= read.currency;
        usedPercent ||= read.percent;
      } else {
        values.push(null);
        if (read.kind === 'text' && text === null) {
          text = row[c];
          textRow = rowNumber(values.length - 1);
        }
      }
    }
    if (text !== null) {
      notes.push(`Skipped ${title}: "${cut(text.replace(/\s+/g, ' '), 24)}" is not a number.`);
      skipped.push({ name, row: textRow, sample: text });
      continue;
    }
    if (!seen) {
      if (header || body.some((row) => row[c] !== '')) notes.push(`Skipped ${title}: it has no numbers.`);
      skipped.push({ name, row: 0, sample: '' });
      continue;
    }
    values.forEach((v, i) => {
      if (v === null) gapCells.push({ name, row: rowNumber(i), sample: body[i][c] });
    });
    gaps += values.filter((v) => v === null).length;
    money ||= usedMoney;
    percent ||= usedPercent;
    series.push({ name: header && names[c] !== '' ? cut(names[c], MAX_LABEL) : `Series ${series.length + 1}`, values });
  }
  if (series.length === 0) {
    return { ...fail('There is no column of numbers in this paste. The first column names the rows and every other column that holds only numbers becomes a series.', 'no_numbers'), skipped };
  }
  if (columns === 1) notes.push('One column of numbers: the rows are numbered 1, 2, 3 and so on.');
  // Two columns with the same header would be one entry in the legend.
  const used = new Map<string, number>();
  for (const s of series) {
    const times = (used.get(s.name) ?? 0) + 1;
    used.set(s.name, times);
    if (times > 1) s.name = `${s.name} (${times})`;
  }
  if (gaps > 0) notes.push(`${plural(gaps, 'empty cell')} will be drawn as ${gaps === 1 ? 'a gap' : 'gaps'}.`);
  if (money) notes.push('Currency symbols were removed.');
  if (percent) notes.push('Percent signs were removed: 12% is drawn as 12.');

  const labels = body.map((_, i) => label(i) || `Row ${i + 1}`);
  if (labels.some((l) => l.length > MAX_LABEL)) notes.push(`Labels longer than ${MAX_LABEL} characters were shortened.`);

  if (body.length > TABLE_MAX_ROWS) {
    return fail(`The table has ${body.length} rows. Up to ${TABLE_MAX_ROWS} fit a chart you can read and an image URL that stays short; keep the rows that matter or add them up first.`, 'rows');
  }
  if (series.length > TABLE_MAX_SERIES) {
    return fail(`The table has ${series.length} columns of numbers. Up to ${TABLE_MAX_SERIES} fit a legend you can read. If your categories run across the top, tick Switch rows and columns; otherwise keep the columns that matter.`, 'series');
  }
  return { ok: true, table: { labels: labels.map((l) => cut(l, MAX_LABEL)), series }, notes, delimiter, decimal: mark, header, skipped, gaps: gapCells };
}

// ---- The chart ----

export type TableChartType = 'bar' | 'horizontal' | 'line' | 'pie' | 'doughnut' | 'ranking';

export const TABLE_CHART_TYPES: { id: TableChartType; label: string }[] = [
  { id: 'bar', label: 'Bar' },
  { id: 'horizontal', label: 'Horizontal bar' },
  { id: 'line', label: 'Line' },
  { id: 'pie', label: 'Pie' },
  { id: 'doughnut', label: 'Doughnut' },
  { id: 'ranking', label: 'Ranking, biggest first' },
];

export interface TableChartSettings {
  type: TableChartType;
  title: string;
}

// A chart whose GET URL is past TABLE_MAX_URL: the result still carries what the page needs to offer a short URL.
export interface LongChart {
  length: number;
  path: string;
  width: number;
  height: number;
  alt: string;
  config: Record<string, unknown>;
}
export type TableChartResult = Extract<MakerResult, { ok: true }> | { ok: false; errors: MakerError[]; long?: LongChart };

// The same as encodeURIComponent, and also the characters it leaves alone that end a Markdown link or
// a quoted string early: ( ) ' ! *.
const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

// What a chart type says it does with the series, for the notes under the preview.
export function chartNotes(table: Table, type: TableChartType): string[] {
  const notes: string[] = [];
  if ((type === 'pie' || type === 'doughnut' || type === 'ranking') && table.series.length > 1) {
    notes.push(`${type === 'ranking' ? 'A ranking' : type === 'pie' ? 'A pie' : 'A doughnut'} draws one series, so it uses the first, ${table.series[0].name}. Use a bar chart to show all ${table.series.length}.`);
  }
  if ((type === 'ranking' || type === 'horizontal') && table.labels.length > 15) {
    notes.push(`With ${table.labels.length} rows the labels get small. Fifteen or fewer read best.`);
  }
  return notes;
}

const NAMES: Record<TableChartType, string> = { bar: 'Bar chart', horizontal: 'Horizontal bar chart', line: 'Line chart', pie: 'Pie chart', doughnut: 'Doughnut chart', ranking: 'Ranking chart' };

function altOf(table: Table, type: TableChartType, title: string, drawn: TableSeries[]): string {
  const rows = table.labels.length;
  const range = rows > 1 ? `from ${table.labels[0]} to ${table.labels[rows - 1]}` : `for ${table.labels[0]}`;
  const names = drawn.map((s) => s.name).join(', ');
  const head = title ? `${NAMES[type]}: ${title}.` : `${NAMES[type]}.`;
  return `${head} ${plural(rows, 'row')} ${range}. Series: ${names}.`.replace(/\s+/g, ' ');
}

export function tableChartUrl(table: Table, settings: TableChartSettings): TableChartResult {
  const errors: MakerError[] = [];
  const title = settings.title.trim();
  const { type } = settings;
  if (title.length > MAX_TITLE) errors.push({ field: 'title', message: `The title takes up to ${MAX_TITLE} characters.` });
  if (!TABLE_CHART_TYPES.some((t) => t.id === type)) errors.push({ field: 'type', message: 'Pick one of the chart types in the list.' });
  if (table.labels.length === 0 || table.series.length === 0) errors.push({ field: 'table', message: 'The table has no rows to draw.' });
  // Pie, doughnut and ranking draw the first series.
  const single = type === 'pie' || type === 'doughnut' || type === 'ranking';
  const drawn = single ? table.series.slice(0, 1) : table.series;
  if ((type === 'pie' || type === 'doughnut') && drawn.some((s) => s.values.some((v) => v !== null && v < 0))) {
    errors.push({ field: 'type', message: `A ${type === 'pie' ? 'pie' : 'doughnut'} cannot show a negative value, and ${drawn[0].name} has one. Pick a bar or line chart.` });
  }
  if (errors.length) return { ok: false, errors };

  const plugins: Record<string, unknown> = title ? { title: { display: true, text: title } } : {};
  const options: Record<string, unknown> = {
    ...(type === 'horizontal' ? { indexAxis: 'y' } : {}),
    ...(Object.keys(plugins).length ? { plugins } : {}),
  };
  // A ranking is built where the ranking guide's maker builds it, so the two cannot drift apart.
  const config: Record<string, unknown> =
    type === 'ranking'
      ? rankingConfig({ labels: table.labels, values: drawn[0].values, name: drawn[0].name, title })
      : {
          type: type === 'horizontal' ? 'bar' : type,
          data: { labels: table.labels, datasets: drawn.map((s) => ({ label: s.name, data: s.values })) },
          ...(Object.keys(options).length ? { options } : {}),
        };
  const alt = altOf(table, type, title, drawn);
  const path = `/chart?c=${encode(JSON.stringify(config))}&w=${TABLE_WIDTH}&h=${TABLE_HEIGHT}&dpr=${TABLE_DPR}`;
  if (path.length > TABLE_MAX_URL) {
    const message = `The image URL would be ${path.length.toLocaleString('en-US')} characters, past the ${TABLE_MAX_URL.toLocaleString('en-US')} this page builds, because of how much the table holds. Get a short URL below: ChartPNG keeps the chart for 90 days and the URL stays short.`;
    return { ok: false, errors: [{ field: 'url', message }], long: { length: path.length, path, width: TABLE_WIDTH, height: TABLE_HEIGHT, alt, config } };
  }
  return { ok: true, path, width: TABLE_WIDTH, height: TABLE_HEIGHT, alt, config };
}

// The three snippets for an image URL: Markdown for a README or a Notion page, HTML for an email, and
// the Google Sheets formula. The alt is escaped for each. In Markdown and HTML the image links to
// the editor with the chart loaded (editLink); a sheet cell cannot hold a link.
export function tableSnippets(url: string, alt: string, width: number, height: number): { markdown: string; html: string; sheets: string } {
  const html = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const edit = editLink(url);
  return {
    markdown: `[![${alt.replace(/[\\[\]]/g, '\\$&')}](${url})](${edit})`,
    html: `<a href="${html(edit)}"><img src="${html(url)}" alt="${html(alt)}" width="${width}" height="${height}"></a>`,
    sheets: `=IMAGE("${url.replace(/"/g, '""')}")`,
  };
}

// The table the "Use an example" button pastes: a header and two series, tab separated as a spreadsheet copies.
export const TABLE_EXAMPLE = [
  ['Month', 'Signups', 'Trials'],
  ['Jan', '120', '45'],
  ['Feb', '150', '60'],
  ['Mar', '180', '72'],
  ['Apr', '210', '80'],
  ['May', '260', '95'],
  ['Jun', '300', '110'],
]
  .map((row) => row.join('\t'))
  .join('\n');

export const TABLE_EXAMPLE_SETTINGS: TableChartSettings = { type: 'bar', title: 'Signups and trials by month' };

// The example, built the way the page builds it. Throws if the example stops being valid.
export function tableExample(): Extract<TableChartResult, { ok: true }> {
  const parsed = parseTable(TABLE_EXAMPLE);
  if (!parsed.ok) throw new Error(`the table example does not parse: ${parsed.error}`);
  const made = tableChartUrl(parsed.table, TABLE_EXAMPLE_SETTINGS);
  if (!made.ok) throw new Error(`the table example is not valid: ${made.errors.map((e) => e.message).join(' ')}`);
  return made;
}

// ---- The landing's grid ----
//
// The landing shows the table as a grid of cells with the column names in its first row. It reads
// its cells with parseTable(), like /make, and is stricter about what it draws: the grid has no
// place for the notes /make shows, so a cell that is not a number or is empty is an error that
// names the cell, where /make skips the column or draws a gap and says so.

export type GridType = 'bar' | 'line' | 'pie';
export const GRID_TYPES = TABLE_CHART_TYPES.filter((t): t is { id: GridType; label: string } => t.id === 'bar' || t.id === 'line' || t.id === 'pie');

// The table the landing starts with: the same numbers as its sample config.
export const GRID_EXAMPLE = 'Day\tSignups\nMon\t12\nTue\t19\nWed\t7\nThu\t15\nFri\t22';

export type GridResult = { ok: true; config: Record<string, unknown>; rows: number; series: number; notes: string[] } | { ok: false; error: string };

// The cells of a pasted table, row by row, split as parseTable() splits them. Empty lines are
// dropped. The grid uses it to spread a paste over its cells.
export function splitTable(text: string): string[][] {
  const normal = text.replace(/\r\n?/g, '\n');
  return splitCells(normal, DELIMITER_CHARS[detectDelimiter(normal)])
    .rows.map((row) => row.map((cell) => cell.trim()))
    .filter((row) => row.some((cell) => cell !== ''));
}

export function tableToConfig(text: string, type: GridType = 'bar'): GridResult {
  const fail = (error: string): GridResult => ({ ok: false, error });
  const rows = splitTable(text);
  if (rows.length < 2) return fail('A chart needs at least two rows: the column names, then one row of data.');
  const width = Math.max(...rows.map((row) => row.length));
  if (width < 2) return fail('Each row needs a label and at least one number, in separate columns.');
  if (rows.length - 1 > TABLE_MAX_ROWS) return fail(`That is ${rows.length - 1} rows of data; a chart here takes up to ${TABLE_MAX_ROWS}.`);
  if (width - 1 > TABLE_MAX_SERIES) return fail(`That is ${width - 1} columns of numbers; a chart here takes up to ${TABLE_MAX_SERIES}.`);

  const parsed = parseTable(text, { header: true });
  // The cell that is not a number comes first: it says more than "no column of numbers".
  const [bad] = parsed.skipped ?? [];
  if (bad) return fail(bad.row === 0 ? `Column "${bad.name}" has no numbers. Type one in each row.` : `Row ${bad.row}, column "${bad.name}": "${bad.sample}" is not a number.`);
  if (!parsed.ok) return fail(parsed.error);
  const [gap] = parsed.gaps;
  if (gap) return fail(gap.sample === '' ? `Row ${gap.row}, column "${gap.name}" is empty. Type a number.` : `Row ${gap.row}, column "${gap.name}": "${gap.sample}" is not a number.`);
  if (type === 'pie' && parsed.table.series.length > 1) return fail('A pie chart takes one column of numbers. Remove the others or pick bar or line.');

  const made = tableChartUrl(parsed.table, { type, title: '' });
  // The landing draws at its own size and offers POST for a long config, so only the config is taken.
  const config = made.ok ? made.config : made.long?.config;
  if (!config) return fail(made.ok ? '' : made.errors[0].message);
  return { ok: true, config, rows: parsed.table.labels.length, series: parsed.table.series.length, notes: parsed.notes };
}

// ---- Back from a chart URL ----
//
// A chart's numbers are in its URL, so a chart pasted somewhere never changes. To correct one,
// the person pastes its URL into /make: this turns the config back into the table it was made
// from, to edit and get a new URL. Only what a table holds comes back (labels, numbers, the chart
// type and the title); a short URL carries no config and cannot be read.

export type ChartUrlRead =
  // `left` names what the URL held that a table cannot hold, for the page to say.
  | { kind: 'table'; text: string; type: TableChartType; title: string; left: string[] }
  | { kind: 'sheet'; path: string }
  | { kind: 'error'; message: string };

// Only text and numbers are cells: anything else in a hostile config reads as empty, never thrown on.
const cellText = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '').replace(/[\t\r\n]+/g, ' ').trim();

// `hosts` are the hosts whose /chart URLs are ours: the page's own and the public domain.
// Returns null when the text is not one of our chart URLs, so the caller reads it as a table.
export function tableFromChartUrl(text: string, hosts: string[]): ChartUrlRead | null {
  const line = text.trim();
  if (!/^https?:\/\/\S+$/.test(line)) return null;
  let url: URL;
  try {
    url = new URL(line);
  } catch {
    return null;
  }
  if (!hosts.includes(url.host)) return null;
  const fail = (message: string): ChartUrlRead => ({ kind: 'error', message });
  if (/^\/c\/[^/]+\.png$/.test(url.pathname)) return fail('A short URL does not carry the chart, so it cannot be read back. Paste the long image URL, or the table again.');
  if (url.pathname !== '/chart') return null;
  // A chart that reads a Google Sheet is edited in the sheet; the page shows it from its link.
  const sheet = url.searchParams.get('sheet');
  if (sheet !== null) {
    return /^[A-Za-z0-9_-]{25,100}$/.test(sheet) ? { kind: 'sheet', path: `${url.pathname}${url.search}` } : fail('That URL reads a Google Sheet, but the sheet in it is not a sheet id. Paste the link of the sheet instead.');
  }
  const raw = url.searchParams.get('c') ?? url.searchParams.get('chart');
  if (!raw) return fail('That URL has no chart in it: the c parameter is missing.');
  let config: { type?: unknown; data?: { labels?: unknown; datasets?: unknown }; options?: { indexAxis?: unknown; plugins?: { title?: { text?: unknown }; chartpng?: { preset?: unknown } } } };
  try {
    config = JSON.parse(raw);
  } catch {
    return fail('The chart in that URL is not plain JSON, so it cannot be turned back into a table. Open it on the home page to edit its config.');
  }
  const datasets = config?.data?.datasets;
  const labels = config?.data?.labels;
  const numeric = (value: unknown) => value === null || (typeof value === 'number' && Number.isFinite(value));
  const tabular =
    typeof config === 'object' && config !== null && Array.isArray(datasets) && datasets.length > 0 && datasets.length <= TABLE_MAX_SERIES &&
    datasets.every((d) => d && typeof d === 'object' && Array.isArray((d as { data?: unknown }).data) && (d as { data: unknown[] }).data.every(numeric));
  const base = config?.type === 'bar' || config?.type === 'line' || config?.type === 'pie' || config?.type === 'doughnut' ? config.type : null;
  if (!tabular || !base) return fail('That chart was not made from a table (its data is not rows of plain numbers), so it cannot be edited here. Open it on the home page to edit its config.');
  const series = datasets as { label?: unknown; data: (number | null)[] }[];
  const rows = Math.max(...series.map((s) => s.data.length));
  if (rows === 0 || rows > TABLE_MAX_ROWS) return fail(`That chart has ${rows} rows; a table here takes 1 to ${TABLE_MAX_ROWS}.`);
  const names = Array.isArray(labels) ? labels : [];
  const head = ['Label', ...series.map((s, i) => cellText(s.label) || `Series ${i + 1}`)];
  const body = Array.from({ length: rows }, (_, r) => [cellText(names[r]) || String(r + 1), ...series.map((s) => (typeof s.data[r] === 'number' ? String(s.data[r]) : ''))]);
  const preset = config.options?.plugins?.chartpng?.preset;
  const type: TableChartType = base === 'bar' && typeof preset === 'string' && preset.split(',').includes('ranking') ? 'ranking' : base === 'bar' && config.options?.indexAxis === 'y' ? 'horizontal' : base;
  const title = config.options?.plugins?.title?.text;
  // What a table cannot hold: said by the page, so nothing is lost in silence.
  const left: string[] = [];
  if (url.searchParams.has('k') || url.searchParams.has('s')) left.push('its signature, so the new chart is unsigned and carries the watermark');
  if (['w', 'h', 'width', 'height', 'dpr', 'devicePixelRatio'].some((name) => url.searchParams.has(name) && !['800', '450', '2'].includes(url.searchParams.get(name)!))) left.push('its size');
  if (['bkg', 'backgroundColor', 'theme', 'palette', 'preset'].some((name) => url.searchParams.has(name))) left.push('its background, theme or palette');
  const { title: _title, chartpng, ...otherPlugins } = (config.options?.plugins ?? {}) as Record<string, unknown>;
  const { indexAxis: _axis, plugins: _plugins, ...otherOptions } = (config.options ?? {}) as Record<string, unknown>;
  const ownSettings = chartpng && typeof chartpng === 'object' ? Object.keys(chartpng).filter((k) => !(k === 'preset' && type === 'ranking')) : [];
  const styled = series.some((s) => Object.keys(s).some((k) => k !== 'label' && k !== 'data'));
  if (Object.keys(otherOptions).length > 0 || Object.keys(otherPlugins).length > 0 || ownSettings.length > 0 || styled) left.push('its colours and other options');
  if (names.length > rows) left.push('labels that had no number');
  return { kind: 'table', text: [head, ...body].map((row) => row.join('\t')).join('\n'), type, title: typeof title === 'string' ? cut(title.trim(), MAX_TITLE) : '', left };
}
