// Report presets: kpi, ranking, comparison, funnel and gauge, chosen with options.plugins.chartpng.preset.
// They sit between the theme and the config: the theme gives the look, the preset gives the
// layout, and anything the config sets still wins. theme: false turns them off too.
// The presets are plain Chart.js options plus one plugin that draws numbers on the canvas.
import type { Plugin } from 'chart.js';
import { addRoundedRectPath } from 'chart.js/helpers';
import { fontStack } from './brand.ts';
import { applyTheme, inkFor, isDark, resolvePalette, underlay } from './theme.ts';
import { RenderError } from './errors.ts';
import type { ChartConfig } from './render.ts';

export const PRESET_NAMES = ['kpi', 'ranking', 'comparison', 'funnel', 'gauge'] as const;
export type PresetName = (typeof PRESET_NAMES)[number];

type Options = Record<string, any>;
const isObject = (v: unknown): v is Options => !!v && typeof v === 'object' && !Array.isArray(v);

// Green and red for a change, muted so they hold on white and on near-black.
// Text on its own background is at least 4.5:1; a chip carries its own fill.
export const TONES = {
  light: {
    up: { text: '#1c7048', fill: '#e1f0e8' },
    down: { text: '#a3342a', fill: '#f7e2df' },
    flat: { text: '#5b5d63', fill: '#ecebe6' },
    muted: '#c3cfdd',
    previous: '#b3b7bf',
  },
  dark: {
    up: { text: '#6cd0a0', fill: '#1c3a2d' },
    down: { text: '#f29a8e', fill: '#44211e' },
    flat: { text: '#a2a39d', fill: '#2c2e33' },
    muted: '#3f5068',
    previous: '#6d717a',
  },
};
type Tone = (typeof TONES)['light'];

// A number from a JSON value, or null: nulls, text and Infinity are not data.
function num(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

// Percent change from base to current. Measured against |base| so a rise from -10
// to -5 reads as +50%. No base (zero, missing, not a number) means no change.
export function variation(current: unknown, base: unknown): number | null {
  const c = num(current);
  const b = num(base);
  if (c === null || b === null || b === 0) return null;
  const change = ((c - b) / Math.abs(b)) * 100;
  return Number.isFinite(change) ? change : null;
}

type Direction = 'up' | 'down' | 'flat';

// '↑ 12.4%', '↓ 3.1%' or '0.0%'. compact: '+12%', for crowded charts.
export function formatChange(change: number, compact = false): { text: string; direction: Direction } {
  const rounded = Math.round(Math.abs(change) * (compact ? 1 : 10)) / (compact ? 1 : 10);
  const direction: Direction = rounded === 0 ? 'flat' : change > 0 ? 'up' : 'down';
  const digits = compact ? 0 : 1;
  const amount = rounded.toLocaleString('en', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  if (compact) return { text: direction === 'flat' ? '0%' : `${direction === 'up' ? '+' : '-'}${amount}%`, direction };
  return { text: direction === 'flat' ? `${amount}%` : `${direction === 'up' ? '↑' : '↓'} ${amount}%`, direction };
}

const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, 16) : '');

// 1234.5 with a prefix and suffix: '$1,234.5k'. The sign goes first: '-$5'.
function figure(n: number, prefix: string, suffix: string): string {
  return `${n < 0 ? '-' : ''}${prefix}${Math.abs(n).toLocaleString('en')}${suffix}`;
}

// What the kpi shows: the last number of a series and its change against `previous`,
// or against the first number when there is no previous.
export function kpiFigures(values: unknown, previous: unknown): { value: number | null; change: number | null } {
  const numbers = (Array.isArray(values) ? values : []).map(num);
  const last = numbers.findLastIndex((n) => n !== null);
  if (last < 0) return { value: null, change: null };
  const first = numbers.findIndex((n) => n !== null);
  const base = num(previous) ?? (first < last ? numbers[first] : null);
  return { value: numbers[last], change: variation(numbers[last], base) };
}

// Two families share the name `preset`, with no name in common. A report preset (above) is a
// layout for what the chart says. An output preset says where the image is going: it sets the
// size, pixel ratio and background the request did not, roomier margins and a type floor of 11 px.
// One request can have one of each, comma-separated: preset=ranking,email.
export const OUTPUT_PRESET_NAMES = ['email', 'slack'] as const;
export type OutputPresetName = (typeof OUTPUT_PRESET_NAMES)[number];

// Reads the preset setting. Always checked, even under theme: false, so a typo is never silent.
// A string of one or two names; at most one of each family.
export function readPresets(value: unknown): { report?: PresetName; output?: OutputPresetName } {
  if (value == null) return {};
  const valid = [...PRESET_NAMES, ...OUTPUT_PRESET_NAMES];
  const found: { report?: PresetName; output?: OutputPresetName } = {};
  for (const name of typeof value === 'string' ? value.split(',').map((part) => part.trim()) : [value]) {
    if (typeof name !== 'string' || !(valid as string[]).includes(name)) {
      throw new RenderError(`unknown preset ${JSON.stringify(String(name).slice(0, 40))}; valid presets: ${valid.join(', ')}`, 'bad_preset');
    }
    const family = (OUTPUT_PRESET_NAMES as readonly string[]).includes(name) ? 'output' : 'report';
    if (found[family]) throw new RenderError(`preset takes at most one of ${family === 'output' ? OUTPUT_PRESET_NAMES.join(', ') : PRESET_NAMES.join(', ')}`, 'bad_preset');
    Object.assign(found, { [family]: name });
  }
  return found;
}

// The most stages a funnel draws: past this the rows are too thin to read.
export const FUNNEL_MAX_STAGES = 12;

function checkShape(preset: PresetName, config: ChartConfig, settings: Options): void {
  const count = Array.isArray(config.data?.datasets) ? config.data.datasets.length : 0;
  const fail = (why: string) => {
    throw new RenderError(`preset ${preset} ${why}`, 'bad_preset');
  };
  if (preset === 'kpi' && config.type !== 'line' && config.type !== 'bar') fail('needs type line or bar');
  if (preset === 'kpi' && count > 1) fail('takes one dataset');
  if (preset === 'ranking' && config.type !== 'bar') fail('needs type bar');
  if (preset === 'comparison' && config.type !== 'line' && config.type !== 'bar') fail('needs type line or bar');
  if (preset === 'comparison' && count > 0 && count !== 2) fail('takes two datasets: the current period first, then the previous one');
  if (preset === 'funnel') {
    if (config.type !== 'bar') fail('needs type bar');
    if (count !== 1) fail('takes one dataset: the value of each stage, from the first stage to the last');
    const values: unknown = (config.data.datasets[0] as Options | undefined)?.data;
    if (!Array.isArray(values)) fail('needs data.datasets[0].data to be a list of numbers, one per stage');
    const stages = values as unknown[];
    if (stages.length === 0) fail('needs at least one stage');
    if (stages.length > FUNNEL_MAX_STAGES) fail(`takes at most ${FUNNEL_MAX_STAGES} stages, got ${stages.length}`);
    const negative = stages.findIndex((v) => (num(v) ?? 0) < 0);
    if (negative >= 0) fail(`needs stage values of zero or more; stage ${negative + 1} is negative`);
  }
  if (preset === 'gauge') {
    if (config.type !== 'doughnut') fail('needs type doughnut');
    if (count !== 1) fail('takes one dataset with the value as its first number');
    const values: unknown = (config.data.datasets[0] as Options | undefined)?.data;
    if (!Array.isArray(values) || num(values.find((v) => num(v) !== null)) === null) fail('needs a number in data.datasets[0].data: the value to show');
    if (settings.max != null && !((num(settings.max) ?? 0) > 0)) fail('needs max to be a number above 0, the value that fills the gauge');
  }
}

// Where the kpi block sits, measured from the top of the image.
const KPI = { top: 14, size: 36, label: 21, sublabel: 18, gap: 14, chipHeight: 22, chipGap: 10 };
const capHeight = (size: number) => size * 0.7;

function kpiPadding(hasLabel: boolean, hasSublabel: boolean): number {
  return Math.ceil(KPI.top + (hasLabel ? KPI.label : 0) + (hasSublabel ? KPI.sublabel : 0) + capHeight(KPI.size) + KPI.gap);
}

function kpiOptions(hasLabel: boolean, hasSublabel: boolean): Options {
  return {
    layout: { padding: { top: kpiPadding(hasLabel, hasSublabel), right: 16, bottom: 8, left: 16 } },
    plugins: { legend: { display: false } },
    scales: { x: { display: false }, y: { display: false, grace: '12%' } },
    elements: { line: { borderWidth: 2 } },
  };
}

// Per-bar styles that must follow their bar when the bars are reordered.
const PER_BAR_KEYS = ['backgroundColor', 'borderColor', 'borderWidth', 'borderRadius', 'borderSkipped', 'hoverBackgroundColor', 'hoverBorderColor', 'hoverBorderWidth', 'inflateAmount', 'base', 'pointStyle'];

// Biggest first. Labels and every dataset follow the first dataset's order, so a
// label keeps its values. Entries that are not numbers go last, in their order.
function rankedData(data: Options, tone: Tone, highlight: string): Options {
  const datasets: unknown[] = Array.isArray(data.datasets) ? data.datasets : [];
  const first = datasets[0];
  if (!isObject(first) || !Array.isArray(first.data)) return data;
  const values = first.data.map(num);
  const order = values.map((_, i) => i).sort((a, b) => (values[b] ?? -Infinity) - (values[a] ?? -Infinity) || a - b);
  const pick = (list: unknown[]) => order.map((i) => list[i] ?? null);
  const colors = order.map((_, rank) => (rank === 0 ? highlight : tone.muted));
  return {
    ...data,
    ...(Array.isArray(data.labels) && { labels: order.map((i) => data.labels[i] ?? '') }),
    datasets: datasets.map((dataset, i) => {
      if (!isObject(dataset) || !Array.isArray(dataset.data)) return dataset;
      const styled = i !== 0 || dataset.backgroundColor != null || dataset.borderColor != null;
      const reordered: Options = { data: pick(dataset.data) };
      for (const key of PER_BAR_KEYS) if (Array.isArray(dataset[key])) reordered[key] = pick(dataset[key]);
      return { ...(!styled && { backgroundColor: colors, borderColor: colors }), ...dataset, ...reordered };
    }),
  };
}

function rankingOptions(user: Options): Options {
  const valueAxis = (user.indexAxis ?? 'y') === 'y' ? 'x' : 'y';
  const categoryAxis = valueAxis === 'x' ? 'y' : 'x';
  return {
    indexAxis: 'y',
    // grace leaves room after the longest bar for its value; every label stays, none is skipped.
    scales: { [valueAxis]: { grid: { display: false }, grace: '16%' }, [categoryAxis]: { ticks: { autoSkip: false } } },
  };
}

// The first dataset is the current period, the second the previous one in grey.
function comparisonData(data: Options, type: string, tone: Tone): Options {
  const datasets: unknown[] = Array.isArray(data.datasets) ? data.datasets : [];
  return {
    ...data,
    datasets: datasets.map((dataset, i) => {
      if (!isObject(dataset)) return dataset;
      const label = i === 0 ? 'Current' : 'Previous';
      if (i !== 1 || dataset.backgroundColor != null || dataset.borderColor != null) return { label, ...dataset };
      const grey = { backgroundColor: tone.previous, borderColor: tone.previous };
      return type === 'line'
        ? { label, ...grey, borderDash: [6, 4], borderWidth: 2, pointRadius: 0, fill: false, ...dataset }
        : { label, ...grey, ...dataset };
    }),
  };
}

function comparisonOptions(type: string, user: Options): Options {
  const horizontal = type === 'bar' && user.indexAxis === 'y';
  return {
    plugins: { legend: { display: true } },
    // Room after the longest bar for its change.
    ...(horizontal && { scales: { x: { grace: '18%' } } }),
  };
}

// The funnel is one set of floating bars, each centred on zero and as wide as its value,
// so the widths are proportional and Chart.js draws them. A stage that is not a number
// has no bar.
function funnelData(data: Options, accent: string): Options {
  const datasets: unknown[] = Array.isArray(data.datasets) ? data.datasets : [];
  const [first, ...rest] = datasets;
  if (!isObject(first) || !Array.isArray(first.data)) return data;
  const bars = first.data.map((v) => {
    const n = num(v);
    return n === null ? null : [-n / 2, n / 2];
  });
  const styled = { backgroundColor: accent, borderColor: accent, borderSkipped: false, categoryPercentage: 1, barPercentage: 0.78 };
  // A stage without a name would not draw at all: each gets Stage n until the labels cover it.
  const given: unknown[] = Array.isArray(data.labels) ? data.labels : [];
  const labels = bars.map((_, i) => (i < given.length ? given[i] : `Stage ${i + 1}`));
  return { ...data, labels, datasets: [{ ...styled, ...first, data: bars }, ...rest] };
}

// Room on the right for the value and the conversion of each stage.
const FUNNEL_COLUMN = 132;

function funnelOptions(values: (number | null)[]): Options {
  const widest = Math.max(0, ...values.map((v) => v ?? 0));
  return {
    indexAxis: 'y',
    layout: { padding: { right: FUNNEL_COLUMN } },
    plugins: { legend: { display: false } },
    scales: {
      x: { display: false, grid: { display: false }, ...(widest > 0 && { min: -widest / 2, max: widest / 2 }) },
      y: { grid: { display: false }, border: { display: false }, ticks: { autoSkip: false } },
    },
  };
}

// Percent of the previous stage; none when that stage is empty or not a number.
export function conversion(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || previous <= 0) return null;
  return (current / previous) * 100;
}

// '42.1%', '9%', '1,234.5%': at most one decimal.
export function formatShare(percent: number): string {
  return `${(Math.round(percent * 10) / 10).toLocaleString('en', { maximumFractionDigits: 1 })}%`;
}

// The gauge is a half doughnut: the value, then what is left up to max.
const gaugeValue = (data: unknown): number => num((Array.isArray(data) ? data : []).find((v) => num(v) !== null)) ?? 0;

function gaugeData(data: Options, value: number, max: number, tone: Tone, accent: string): Options {
  const datasets: unknown[] = Array.isArray(data.datasets) ? data.datasets : [];
  const [first, ...rest] = datasets;
  if (!isObject(first)) return data;
  const filled = Math.min(Math.max(value, 0), max);
  return { ...data, datasets: [{ backgroundColor: [accent, tone.muted], ...first, data: [filled, max - filled] }, ...rest] };
}

function gaugeOptions(): Options {
  return { rotation: -90, circumference: 180, cutout: '78%', plugins: { legend: { display: false } }, elements: { arc: { borderWidth: 0 } } };
}

// Returns what applyTheme returns, with the preset under the config: the preset's options
// are the base the config is merged over, then the theme fills in the rest.
export function applyPreset(config: ChartConfig, background: string): ReturnType<typeof applyTheme> {
  const user: Options = isObject(config.options) ? config.options : {};
  const settings: Options = isObject(user.plugins?.chartpng) ? user.plugins.chartpng : {};
  const { report: preset, output } = readPresets(settings.preset);
  if (!preset || settings.theme === false) return applyTheme(config, background, !!output);
  checkShape(preset, config, settings);

  const tone = TONES[isDark(background) ? 'dark' : 'light'];
  const data = config.data as Options;
  const heading = (block: unknown, shown: boolean): string => {
    if (!isObject(block) || !shown) return '';
    const value = Array.isArray(block.text) ? block.text.join(' ') : block.text;
    return typeof value === 'string' ? value.trim() : '';
  };
  const label = heading(user.plugins?.title, user.plugins?.title?.display !== false);
  const sublabel = heading(user.plugins?.subtitle, user.plugins?.subtitle?.display === true);
  const hasLabel = label !== '';
  const hasSublabel = sublabel !== '';
  const show = settings.values !== false;
  const plugin: Options = { preset, background, show };
  let presetData = data;
  let presetOptions: Options;

  if (preset === 'kpi') {
    const first = Array.isArray(data?.datasets) ? data.datasets[0] : undefined;
    const { value, change } = kpiFigures(isObject(first) ? first.data : [], settings.previous);
    Object.assign(plugin, { text: value === null ? '—' : figure(value, text(settings.prefix), text(settings.suffix)), label, sublabel, ...(change !== null && { change }) });
    presetOptions = kpiOptions(hasLabel, hasSublabel);
  } else if (preset === 'ranking') {
    Object.assign(plugin, { prefix: text(settings.prefix), suffix: text(settings.suffix) });
    presetData = rankedData(data, tone, resolvePalette(settings, background)[0]);
    presetOptions = rankingOptions(user);
  } else if (preset === 'funnel') {
    const values = ((data.datasets[0] as Options).data as unknown[]).map(num);
    Object.assign(plugin, { prefix: text(settings.prefix), suffix: text(settings.suffix), values });
    presetData = funnelData(data, resolvePalette(settings, background)[0]);
    presetOptions = funnelOptions(values);
  } else if (preset === 'gauge') {
    const value = gaugeValue((data.datasets[0] as Options).data);
    const max = num(settings.max) ?? 100;
    Object.assign(plugin, { prefix: text(settings.prefix), suffix: text(settings.suffix), value, max });
    presetData = gaugeData(data, value, max, tone, resolvePalette(settings, background)[0]);
    presetOptions = gaugeOptions();
  } else {
    presetData = comparisonData(data, config.type, tone);
    presetOptions = comparisonOptions(config.type, user);
  }

  const themed = applyTheme({ ...config, data: presetData as ChartConfig['data'], options: underlay(presetOptions, user) }, background, !!output);
  const plugins: Options = { ...themed.options.plugins };
  // The preset draws the numbers itself; the theme's value labels would repeat them.
  plugins.chartpngValues = { ...plugins.chartpngValues, show: false };
  // The kpi draws its title and subtitle itself, as small lines above the number.
  if (preset === 'kpi') {
    plugins.title = { ...plugins.title, display: false };
    plugins.subtitle = { ...plugins.subtitle, display: false };
  }
  plugins.chartpngPreset = plugin;
  return { data: themed.data, options: { ...themed.options, plugins } };
}

// Cuts text to fit maxWidth, ending in an ellipsis. The context's font must be set.
function fit(ctx: CanvasRenderingContext2D, value: string, maxWidth: number): string {
  if (ctx.measureText(value).width <= maxWidth) return value;
  // Binary search for the longest prefix that fits: a 16 KB title would
  // otherwise take one measureText per character, about 30 s.
  const cut = (end: number) => `${value.slice(0, end).trimEnd()}…`;
  let low = 0;
  let high = value.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(cut(mid)).width <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low > 0 ? cut(low) : '';
}

interface PluginOptions {
  preset?: PresetName;
  background?: string;
  show?: boolean;
  text?: string;
  label?: string;
  sublabel?: string;
  change?: number;
  prefix?: string;
  suffix?: string;
  values?: (number | null)[];
  value?: number;
  max?: number;
}

type Drawn = { chart: Parameters<NonNullable<Plugin['afterDraw']>>[0]; opts: PluginOptions; tone: Tone; ink: ReturnType<typeof inkFor> };

function drawKpi({ chart, opts, tone, ink }: Drawn): void {
  const { ctx, chartArea } = chart;
  const left = chartArea.left;
  const room = chartArea.right - left;
  let y = KPI.top;
  if (opts.label) {
    ctx.font = `13px ${fontStack()}`;
    ctx.fillStyle = ink.muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(fit(ctx, opts.label, room), left, y);
    y += KPI.label;
  }
  if (opts.sublabel) {
    ctx.font = `12px ${fontStack()}`;
    ctx.fillStyle = ink.muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(fit(ctx, opts.sublabel, room), left, y);
    y += KPI.sublabel;
  }
  const change = opts.change === undefined ? undefined : formatChange(opts.change);
  ctx.font = `600 12px ${fontStack()}`;
  const chipWidth = change ? Math.ceil(ctx.measureText(change.text).width) + 16 : 0;
  // The number gives way before the chip does, down to a readable size.
  let size = KPI.size;
  const measure = () => {
    ctx.font = `600 ${size}px ${fontStack()}`;
    return ctx.measureText(opts.text ?? '').width;
  };
  while (size > 20 && measure() + (chipWidth ? KPI.chipGap + chipWidth : 0) > room) size -= 2;
  const width = measure();
  const baseline = y + capHeight(size);
  ctx.fillStyle = ink.ink;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(opts.text ?? '', left, baseline);
  if (!change) return;
  const chip = tone[change.direction];
  const x = left + width + KPI.chipGap;
  const top = baseline - capHeight(size) / 2 - KPI.chipHeight / 2;
  const radius = KPI.chipHeight / 2;
  ctx.beginPath();
  addRoundedRectPath(ctx, { x, y: top, w: chipWidth, h: KPI.chipHeight, radius: { topLeft: radius, topRight: radius, bottomLeft: radius, bottomRight: radius } });
  ctx.fillStyle = chip.fill;
  ctx.fill();
  ctx.font = `600 12px ${fontStack()}`;
  ctx.fillStyle = chip.text;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(change.text, x + chipWidth / 2, top + KPI.chipHeight / 2 + 0.5);
}

function drawRanking({ chart, opts, ink }: Drawn): void {
  if (!opts.show) return;
  const { ctx } = chart;
  const visible = chart.data.datasets.map((_, i) => i).filter((i) => chart.isDatasetVisible(i));
  if (visible.length > 2 || (chart.data.labels?.length ?? 0) > 20) return;
  const horizontal = chart.options.indexAxis === 'y';
  ctx.font = `600 12px ${fontStack()}`;
  for (const i of visible) {
    const dataset = chart.data.datasets[i];
    chart.getDatasetMeta(i).data.forEach((bar, j) => {
      const value = num(dataset.data[j]);
      if (value === null) return;
      const { x, y } = bar.getProps(['x', 'y'], true);
      const label = figure(value, opts.prefix ?? '', opts.suffix ?? '');
      const negative = value < 0;
      // A value that would run off the image goes inside its bar, in the colour that reads on it.
      const inside = horizontal && !negative && x + 6 + ctx.measureText(label).width > chart.width - 4;
      const fill = (bar.options as { backgroundColor?: unknown }).backgroundColor;
      // The leader reads strongest, the rest quieter.
      ctx.fillStyle = inside ? (typeof fill === 'string' && !isDark(fill) ? '#15161a' : '#ffffff') : j === 0 && i === 0 ? ink.ink : ink.muted;
      ctx.textAlign = horizontal ? (inside || negative ? 'right' : 'left') : 'center';
      ctx.textBaseline = horizontal ? 'middle' : negative ? 'top' : 'bottom';
      ctx.fillText(label, horizontal ? x + (inside || negative ? -6 : 6) : x, horizontal ? y : y + (negative ? 4 : -4));
    });
  }
}

function drawFunnel({ chart, opts, ink }: Drawn): void {
  if (!opts.show || !chart.isDatasetVisible(0)) return;
  const { ctx, chartArea } = chart;
  const values = opts.values ?? [];
  const left = chartArea.right + 10;
  const right = chartArea.right + FUNNEL_COLUMN - 6;
  chart.getDatasetMeta(0).data.forEach((bar, j) => {
    const value = values[j] ?? null;
    const { y } = bar.getProps(['y'], true);
    const share = j === 0 ? null : conversion(value, values[j - 1] ?? null);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.font = `11px ${fontStack()}`;
    ctx.fillStyle = ink.muted;
    const shareText = share === null ? '' : formatShare(share);
    if (shareText) ctx.fillText(shareText, right, y);
    const room = right - left - (shareText ? ctx.measureText(shareText).width + 8 : 0);
    ctx.textAlign = 'left';
    ctx.font = `600 12px ${fontStack()}`;
    ctx.fillStyle = ink.ink;
    ctx.fillText(fit(ctx, value === null ? '—' : figure(value, opts.prefix ?? '', opts.suffix ?? ''), room), left, y);
  });
}

function drawGauge({ chart, opts, ink }: Drawn): void {
  if (!opts.show) return;
  const arc = chart.getDatasetMeta(0).data[0];
  if (!arc) return;
  const { ctx } = chart;
  const { x, y, innerRadius } = arc.getProps(['x', 'y', 'innerRadius'], true);
  const value = opts.value ?? 0;
  const max = opts.max ?? 100;
  const prefix = opts.prefix ?? '';
  const suffix = opts.suffix ?? '';
  const full = figure(value, prefix, suffix);
  const goal = figure(max, prefix, suffix);
  const share = formatShare((value / max) * 100);
  // 72% of 100% says the same twice, so the share is left out when the value already is one.
  const sub = max === 100 && suffix === '%' ? `of ${goal}` : `${share} of ${goal}`;
  const room = innerRadius * 1.7;
  const subBaseline = y - 4;
  ctx.font = `12px ${fontStack()}`;
  ctx.fillStyle = ink.muted;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(fit(ctx, sub, room), x, subBaseline);
  let size = Math.max(16, Math.min(48, (innerRadius * 0.9 - 26) / 0.7));
  const measure = () => {
    ctx.font = `600 ${size}px ${fontStack()}`;
    return ctx.measureText(full).width;
  };
  while (size > 14 && measure() > room) size -= 2;
  measure();
  ctx.fillStyle = ink.ink;
  ctx.fillText(fit(ctx, full, room), x, subBaseline - 22);
}

function drawComparison({ chart, opts, tone }: Drawn): void {
  if (!opts.show || !chart.isDatasetVisible(0)) return;
  const { ctx } = chart;
  const [current, previous] = chart.data.datasets;
  const points = chart.getDatasetMeta(0).data;
  if (!current || !previous || !points.length) return;
  const type = (chart.config as { type?: string }).type;
  const changes = points.map((_, j) => variation(current.data[j], previous.data[j]));
  ctx.font = `600 11px ${fontStack()}`;

  if (type === 'line') {
    const j = changes.findLastIndex((c) => c !== null);
    if (j < 0) return;
    const { x, y } = points[j].getProps(['x', 'y'], true);
    const other = chart.getDatasetMeta(1).data[j]?.getProps(['y'], true).y;
    // Below the point when the previous line passes above it.
    const below = other !== undefined && other < y && y - other < 24;
    const { text, direction } = formatChange(changes[j]!);
    ctx.fillStyle = tone[direction].text;
    ctx.textAlign = 'right';
    ctx.textBaseline = below ? 'top' : 'bottom';
    ctx.fillText(text, x + 6, below ? y + 9 : y - 9);
    return;
  }

  const horizontal = chart.options.indexAxis === 'y';
  const gaps = points.slice(1).map((p, j) => {
    const a = p.getProps(['x', 'y'], true);
    const b = points[j].getProps(['x', 'y'], true);
    return horizontal ? Math.abs(a.y - b.y) : Math.abs(a.x - b.x);
  });
  const gap = gaps.length ? Math.min(...gaps) : Infinity;
  // The full text, then a short one, then nothing when the bars are too close.
  const widest = (compact: boolean) => Math.max(0, ...changes.map((c) => (c === null ? 0 : ctx.measureText(formatChange(c, compact).text).width)));
  const compact = !horizontal && gap < widest(false) + 6;
  if (horizontal ? gap < 14 : compact && gap < widest(true) + 4) return;
  points.forEach((bar, j) => {
    const change = changes[j];
    if (change === null) return;
    const { x, y, base } = bar.getProps(['x', 'y', 'base'], true);
    const { text, direction } = formatChange(change, compact);
    const negative = (num(current.data[j]) ?? 0) < 0;
    ctx.fillStyle = tone[direction].text;
    if (horizontal) {
      ctx.textAlign = negative ? 'right' : 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, negative ? x - 6 : x + 6, y);
    } else {
      ctx.textAlign = 'center';
      ctx.textBaseline = negative || y > base ? 'top' : 'bottom';
      ctx.fillText(text, x, negative || y > base ? y + 4 : y - 4);
    }
  });
}

// Draws what the preset puts on the canvas: the kpi block, the ranking's values, the comparison's changes,
// the funnel's values and conversions, the gauge's number.
export const presetPlugin: Plugin = {
  id: 'chartpngPreset',
  afterDraw(chart, _args, opts: PluginOptions) {
    if (!opts.preset) return;
    const background = opts.background ?? '#ffffff';
    const drawn: Drawn = { chart, opts, tone: TONES[isDark(background) ? 'dark' : 'light'], ink: inkFor(background) };
    chart.ctx.save();
    try {
      if (opts.preset === 'kpi') drawKpi(drawn);
      else if (opts.preset === 'ranking') drawRanking(drawn);
      else if (opts.preset === 'funnel') drawFunnel(drawn);
      else if (opts.preset === 'gauge') drawGauge(drawn);
      else drawComparison(drawn);
    } finally {
      chart.ctx.restore();
    }
  },
};
