// The makers on the report-preset guides (kpi, ranking, comparison, funnel and gauge): turn what a
// person typed into the /chart URL of that preset. Pure and without imports from the renderer, so
// the page script can bundle it for the browser and a test can run it under node.
//
// The size is fixed. Every maker draws at 800 wide and dpr 2, the same as the static example on
// each page, which is far under the free plan's 4 megapixels (test/maker.test.ts checks every
// size against checkFreeSize).

export const MAKER_WIDTH = 800;
export const MAKER_DPR = 2;
// Same as FUNNEL_MAX_STAGES in presets.ts; a test keeps the two equal.
export const MAKER_MIN_STAGES = 2;
export const MAKER_MAX_STAGES = 12;
// Rows of a ranking or a comparison: the same range, so the row editor has one limit.
export const MAKER_MIN_ROWS = 2;
export const MAKER_MAX_ROWS = 12;
// A kpi needs two points to draw a line; 60 is five years of months, far more than a card shows.
export const MAKER_MIN_POINTS = 2;
export const MAKER_MAX_POINTS = 60;
export const MAKER_FREE_PIXELS = 4_000_000;
// The guides tell people to use a POST past a few thousand characters. The preview is a GET,
// so the maker stops there instead of building a URL that may not survive an email client.
export const MAKER_MAX_URL = 3500;

export type MakerKind = 'funnel' | 'gauge' | 'kpi' | 'ranking' | 'comparison';

const MAX_LABEL = 40;
const MAX_TITLE = 60;
const MAX_AFFIX = 12;
// Big enough for any real count or sum, small enough that the number stays readable in JSON.
const MAX_ABS = 1e15;

export interface FunnelInput {
  title: string;
  stages: { label: string; value: string }[];
}

export interface GaugeInput {
  value: string;
  max: string;
  label: string;
  prefix: string;
  suffix: string;
}

export interface KpiInput {
  title: string;
  // The metric's name, the label of the dataset.
  name: string;
  // The values, oldest first, separated by spaces or new lines; the last one is the number shown.
  series: string;
  // Empty means the card compares with the first value of the series.
  previous: string;
  prefix: string;
  suffix: string;
}

export interface RankingInput {
  title: string;
  name: string;
  rows: { label: string; value: string }[];
  prefix: string;
  suffix: string;
}

export interface ComparisonInput {
  title: string;
  // The names of the two periods, the labels of the two datasets.
  current: string;
  previous: string;
  rows: { label: string; value: string; previous: string }[];
}

// `field` names the input to mark invalid: "title", "stage.2.value", "row.0.previous", "max".
export interface MakerError {
  field: string;
  message: string;
}

// `alt` describes the image for the preview's alt text.
export type MakerResult = { ok: true; path: string; width: number; height: number; alt: string; config: Record<string, unknown> } | { ok: false; errors: MakerError[] };

// The example of each guide; test/maker.test.ts compares each with the config written on its page.
export const FUNNEL_EXAMPLE: FunnelInput = {
  title: 'Signup funnel, October',
  stages: [
    { label: 'Visitors', value: '12400' },
    { label: 'Signups', value: '3100' },
    { label: 'Trials', value: '930' },
    { label: 'Paying', value: '214' },
  ],
};

export const GAUGE_EXAMPLE: GaugeInput = { value: '37250', max: '50000', label: 'Q4 revenue goal', prefix: '$', suffix: '' };

export const KPI_EXAMPLE: KpiInput = { title: '', name: 'MRR', series: '8200 8650 8400 8900 9100 9350 9100 9840', previous: '9100', prefix: '$', suffix: '' };

export const RANKING_EXAMPLE: RankingInput = {
  title: '',
  name: 'Share of signups',
  rows: [
    { label: 'Newsletter', value: '27' },
    { label: 'Organic search', value: '38' },
    { label: 'Direct', value: '12' },
    { label: 'Referral', value: '17' },
    { label: 'Social', value: '6' },
  ],
  prefix: '',
  suffix: '%',
};

export const COMPARISON_EXAMPLE: ComparisonInput = {
  title: '',
  current: 'This week',
  previous: 'Last week',
  rows: [
    { label: 'Mon', value: '42', previous: '36' },
    { label: 'Tue', value: '55', previous: '48' },
    { label: 'Wed', value: '38', previous: '41' },
    { label: 'Thu', value: '61', previous: '52' },
    { label: 'Fri', value: '70', previous: '58' },
    { label: 'Sat', value: '33', previous: '35' },
    { label: 'Sun', value: '29', previous: '24' },
  ],
};

// A plain decimal such as 12400, 0.5 or -3. No thousands separators: "1,200" is 1200 in one
// country and 1.2 in another, so it is refused rather than guessed.
function toNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) && Math.abs(n) <= MAX_ABS ? n : null;
}

// `unit` names what to cut in the message when the URL is too long.
function finish(config: Record<string, unknown>, height: number, alt: string, unit = 'stages'): MakerResult {
  const path = `/chart?c=${encodeURIComponent(JSON.stringify(config))}&w=${MAKER_WIDTH}&h=${height}&dpr=${MAKER_DPR}`;
  if (path.length > MAKER_MAX_URL) {
    return { ok: false, errors: [{ field: 'url', message: `The image URL would be ${path.length} characters, over the ${MAKER_MAX_URL} the maker allows. Shorten the labels or use fewer ${unit}.` }] };
  }
  return { ok: true, path, width: MAKER_WIDTH, height, alt, config };
}

// A horizontal bar chart needs a row of height per bar; 450 is the page's example with four or five.
export const funnelHeight = (stages: number) => Math.max(450, 90 + stages * 40);
export const rankingHeight = funnelHeight;
// The comparison draws its bars upright, so its height does not depend on the rows.
export const COMPARISON_HEIGHT = 450;
export const KPI_HEIGHT = 400;

// The checks the makers share. Each pushes an error for a bad input and returns the cleaned value.
function checkTitle(errors: MakerError[], text: string): string {
  const title = text.trim();
  if (title.length > MAX_TITLE) errors.push({ field: 'title', message: `The title takes up to ${MAX_TITLE} characters.` });
  return title;
}

function checkName(errors: MakerError[], field: string, text: string, what: string): string {
  const name = text.trim();
  if (name.length > MAX_LABEL) errors.push({ field, message: `${what} takes up to ${MAX_LABEL} characters.` });
  return name;
}

function checkRowLabel(errors: MakerError[], field: string, noun: string, n: number, text: string): string {
  const label = text.trim();
  if (!label) errors.push({ field, message: `${noun} ${n} needs a label.` });
  else if (label.length > MAX_LABEL) errors.push({ field, message: `${noun} ${n}: the label takes up to ${MAX_LABEL} characters.` });
  return label;
}

// `what` names the number in the message: "the value", "the previous value".
function checkRowNumber(errors: MakerError[], field: string, noun: string, n: number, text: string, what: string, nonNegative: boolean): number {
  const value = toNumber(text);
  if (value === null) errors.push({ field, message: `${noun} ${n}: ${what} must be a plain number such as 1200, without separators.` });
  else if (nonNegative && value < 0) errors.push({ field, message: `${noun} ${n}: ${what} must be zero or more.` });
  return value ?? 0;
}

function checkAffixes(errors: MakerError[], prefix: string, suffix: string) {
  if (prefix.length > MAX_AFFIX) errors.push({ field: 'prefix', message: `The prefix takes up to ${MAX_AFFIX} characters.` });
  if (suffix.length > MAX_AFFIX) errors.push({ field: 'suffix', message: `The suffix takes up to ${MAX_AFFIX} characters.` });
}

const titleBlock = (title: string) => (title ? { title: { display: true, text: title } } : {});
const affixes = (prefix: string, suffix: string) => ({ ...(prefix ? { prefix } : {}), ...(suffix ? { suffix } : {}) });
const named = (name: string) => (name ? { label: name } : {});

// The config of a ranking chart: the one place it is built, for the maker on the ranking guide and
// for the ranking type of the table editor (src/lib/table-chart.ts), so both draw the same chart
// from the same rows. A null value is a gap, which only the table editor passes.
export function rankingConfig({ labels, values, name = '', title = '', prefix = '', suffix = '' }: { labels: string[]; values: (number | null)[]; name?: string; title?: string; prefix?: string; suffix?: string }): Record<string, unknown> {
  return {
    type: 'bar',
    data: { labels, datasets: [{ ...named(name), data: values }] },
    options: {
      plugins: {
        ...titleBlock(title),
        chartpng: { preset: 'ranking', ...affixes(prefix, suffix) },
      },
    },
  };
}

export function funnelUrl(input: FunnelInput): MakerResult {
  const errors: MakerError[] = [];
  const title = checkTitle(errors, input.title);
  const { stages } = input;
  if (stages.length < MAKER_MIN_STAGES || stages.length > MAKER_MAX_STAGES) {
    errors.push({ field: 'stages', message: `A funnel takes ${MAKER_MIN_STAGES} to ${MAKER_MAX_STAGES} stages.` });
  }
  const labels: string[] = [];
  const values: number[] = [];
  stages.forEach((stage, i) => {
    labels.push(checkRowLabel(errors, `stage.${i}.label`, 'Stage', i + 1, stage.label));
    values.push(checkRowNumber(errors, `stage.${i}.value`, 'Stage', i + 1, stage.value, 'the value', true));
  });
  if (errors.length) return { ok: false, errors };

  const config = {
    type: 'bar',
    data: { labels, datasets: [{ data: values }] },
    options: { plugins: { ...titleBlock(title), chartpng: { preset: 'funnel' } } },
  };
  const first = labels[0];
  const last = labels[labels.length - 1];
  return finish(config, funnelHeight(stages.length), `Funnel chart of ${stages.length} stages, from ${first} to ${last}`);
}

export function gaugeUrl(input: GaugeInput): MakerResult {
  const errors: MakerError[] = [];
  const label = input.label.trim();
  const prefix = input.prefix;
  const suffix = input.suffix;
  const value = toNumber(input.value);
  const max = toNumber(input.max);
  if (value === null) errors.push({ field: 'value', message: 'The value must be a plain number such as 37250, without separators.' });
  if (max === null) errors.push({ field: 'max', message: 'The goal (max) must be a plain number such as 50000, without separators.' });
  else if (max <= 0) errors.push({ field: 'max', message: 'The goal (max) must be above 0.' });
  if (label.length > MAX_TITLE) errors.push({ field: 'label', message: `The label takes up to ${MAX_TITLE} characters.` });
  checkAffixes(errors, prefix, suffix);
  if (errors.length) return { ok: false, errors };

  const config = {
    type: 'doughnut',
    data: { datasets: [{ data: [value] }] },
    options: {
      plugins: {
        ...titleBlock(label),
        chartpng: { preset: 'gauge', max, ...affixes(prefix, suffix) },
      },
    },
  };
  const shown = (n: number) => `${prefix}${n}${suffix}`;
  return finish(config, 450, `Half-ring gauge showing ${shown(value as number)} of a ${shown(max as number)} goal`);
}

// The tokens of a pasted series. Spaces, new lines and semicolons separate them, and so does a comma
// followed by a space; a comma inside a token ("1,200", "8200,8650") is not guessed at and is refused.
const seriesTokens = (text: string) =>
  text
    .trim()
    .split(/[\s;]+/)
    .filter(Boolean)
    .map((token) => token.replace(/,$/, ''));

export function kpiUrl(input: KpiInput): MakerResult {
  const errors: MakerError[] = [];
  const title = checkTitle(errors, input.title);
  const name = checkName(errors, 'name', input.name, 'The name');
  const { prefix, suffix } = input;
  checkAffixes(errors, prefix, suffix);

  const tokens = seriesTokens(input.series);
  const values: number[] = [];
  if (tokens.length < MAKER_MIN_POINTS || tokens.length > MAKER_MAX_POINTS) {
    errors.push({ field: 'series', message: `The series takes ${MAKER_MIN_POINTS} to ${MAKER_MAX_POINTS} numbers, oldest first.` });
  } else {
    for (const [i, token] of tokens.entries()) {
      const n = toNumber(token);
      if (n === null) {
        errors.push({ field: 'series', message: `Value ${i + 1} of the series is not a plain number such as 8200, without separators. Separate the numbers with spaces or new lines.` });
        break;
      }
      values.push(n);
    }
  }

  let previous: number | null = null;
  if (input.previous.trim()) {
    previous = toNumber(input.previous);
    if (previous === null) errors.push({ field: 'previous', message: 'The previous value must be a plain number such as 9100, without separators.' });
  }
  if (errors.length) return { ok: false, errors };

  // The kpi draws no axes, so the labels never show; W1, W2... only give each value a place.
  const config = {
    type: 'line',
    data: { labels: values.map((_, i) => `W${i + 1}`), datasets: [{ ...named(name), data: values }] },
    options: {
      plugins: {
        ...titleBlock(title),
        chartpng: { preset: 'kpi', ...(previous !== null ? { previous } : {}), ...affixes(prefix, suffix) },
      },
    },
  };
  const shown = `${prefix}${values[values.length - 1]}${suffix}`;
  return finish(config, KPI_HEIGHT, `KPI card showing ${shown} with a sparkline of ${values.length} values`, 'values');
}

export function rankingUrl(input: RankingInput): MakerResult {
  const errors: MakerError[] = [];
  const title = checkTitle(errors, input.title);
  const name = checkName(errors, 'name', input.name, 'The name');
  const { prefix, suffix, rows } = input;
  checkAffixes(errors, prefix, suffix);
  if (rows.length < MAKER_MIN_ROWS || rows.length > MAKER_MAX_ROWS) {
    errors.push({ field: 'rows', message: `A ranking takes ${MAKER_MIN_ROWS} to ${MAKER_MAX_ROWS} rows.` });
  }
  const labels: string[] = [];
  const values: number[] = [];
  rows.forEach((row, i) => {
    labels.push(checkRowLabel(errors, `row.${i}.label`, 'Row', i + 1, row.label));
    values.push(checkRowNumber(errors, `row.${i}.value`, 'Row', i + 1, row.value, 'the value', false));
  });
  if (errors.length) return { ok: false, errors };

  const config = rankingConfig({ labels, values, name, title, prefix, suffix });
  // The preset sorts the bars; the biggest value leads.
  const lead = labels[values.indexOf(Math.max(...values))];
  return finish(config, rankingHeight(rows.length), `Ranking chart of ${rows.length} rows, led by ${lead}`, 'rows');
}

export function comparisonUrl(input: ComparisonInput): MakerResult {
  const errors: MakerError[] = [];
  const title = checkTitle(errors, input.title);
  const current = checkName(errors, 'current', input.current, 'The name of the current period');
  const previous = checkName(errors, 'previousName', input.previous, 'The name of the previous period');
  const { rows } = input;
  if (rows.length < MAKER_MIN_ROWS || rows.length > MAKER_MAX_ROWS) {
    errors.push({ field: 'rows', message: `A comparison takes ${MAKER_MIN_ROWS} to ${MAKER_MAX_ROWS} rows.` });
  }
  const labels: string[] = [];
  const now: number[] = [];
  const before: number[] = [];
  rows.forEach((row, i) => {
    labels.push(checkRowLabel(errors, `row.${i}.label`, 'Row', i + 1, row.label));
    now.push(checkRowNumber(errors, `row.${i}.value`, 'Row', i + 1, row.value, 'the current value', false));
    before.push(checkRowNumber(errors, `row.${i}.previous`, 'Row', i + 1, row.previous, 'the previous value', false));
  });
  if (errors.length) return { ok: false, errors };

  const config = {
    type: 'bar',
    data: { labels, datasets: [{ ...named(current), data: now }, { ...named(previous), data: before }] },
    options: { plugins: { ...titleBlock(title), chartpng: { preset: 'comparison' } } },
  };
  const names = current && previous ? `${current} with ${previous}` : 'the current period with the previous one';
  return finish(config, COMPARISON_HEIGHT, `Bar chart comparing ${names} across ${rows.length} rows`, 'rows');
}
