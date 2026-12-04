// Renders a Chart.js config (plain JSON, never code) to a PNG buffer.
import { RenderError } from './errors.ts';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import type { Canvas } from '@napi-rs/canvas';
import { Chart, registerables } from 'chart.js';
import type { ChartConfiguration, ChartType, Plugin } from 'chart.js';
import { addRoundedRectPath } from 'chart.js/helpers';
import { repairConfig } from './repair.ts';
import { chipFor, FONT_EXT, FONT_FAMILY, FONT_STACK, inkFor, valuesPlugin } from './theme.ts';
import { fontStack, readBrand, withBrand } from './brand.ts';
import type { Brand } from './brand.ts';
import { applyPreset, presetPlugin } from './presets.ts';
import type { OutputPresetName } from './presets.ts';
import { checkStyle, floorFonts, isOpaque, OUTPUT_DEFAULTS, OUTPUT_MIN_FONT, outputPreset, styleFields, withStyle } from './style.ts';
import type { StyleFields } from './style.ts';
import { checkAnnotations, checkTickLabels, datasetLabels, LABEL_LIMITS, pluginAnnotation, pluginDatalabels, registerLabelPlugins, tickLabelMap } from './labels.ts';
import { PLEX_EXT_WOFF2_BASE64, PLEX_LATIN_WOFF2_BASE64 } from '../fonts/plex.ts';

Chart.register(...registerables);
// Per-point labels and annotations: registered for every chart, drawing nothing until a config asks.
registerLabelPlugins();

// Serverless hosts ship no system fonts, so the font travels in the bundle.
for (const font of PLEX_LATIN_WOFF2_BASE64) GlobalFonts.register(Buffer.from(font, 'base64'), FONT_FAMILY);
for (const font of PLEX_EXT_WOFF2_BASE64) GlobalFonts.register(Buffer.from(font, 'base64'), FONT_EXT);
Chart.defaults.font.family = FONT_STACK;

export const LIMITS = {
  maxConfigBytes: 16 * 1024,
  maxSide: 2000,
  minSide: 50,
  defaultWidth: 600,
  defaultHeight: 360,
  // Chart.js caps ticks from stepSize at 1000 but not ticks.count: a million
  // ticks takes 25 s and 800 MB, a hundred million kills the process.
  maxTicks: 100,
  // Chart.js merges options recursively; very deep objects overflow the stack.
  maxDepth: 16,
  // Text on the chart (src/lib/labels.ts): annotations on one chart, entries of one ticks.labels,
  // and label sets of one dataset's datalabels.
  maxAnnotations: LABEL_LIMITS.maxAnnotations,
  maxTickLabels: LABEL_LIMITS.maxTickLabels,
  maxLabelSets: LABEL_LIMITS.maxLabelSets,
  // The free plan's ceiling for w × h × dpr²: 2000 × 2000 at dpr 1. Paid keys get the full 16 MP.
  freeMaxPixels: 4_000_000,
  // A POST body: a 16 KB config plus room for the other fields.
  maxBodyBytes: 20 * 1024,
};

const QUERY_FIELDS = new Set(['c', 'w', 'h', 'bkg', 'dpr', 'k', 's', 'theme', 'palette', 'preset']);
// QuickChart's names for the same fields, so moving from QuickChart is a domain change.
const QUICKCHART_NAMES: Record<string, string> = {
  chart: 'c',
  width: 'w',
  height: 'h',
  backgroundColor: 'bkg',
  devicePixelRatio: 'dpr',
};

// Every URL that differs is a new render, so a query with an unknown or
// repeated parameter is refused before any drawing: junk can't bust the cache.
export function queryFields(params: URLSearchParams): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [raw, value] of params) {
    const name = QUICKCHART_NAMES[raw] ?? raw;
    if (!QUERY_FIELDS.has(name)) throw new RenderError(`unknown parameter: ${raw.slice(0, 40)}`, 'unknown_param');
    if (name in fields) throw new RenderError(`parameter given twice: ${name}`, 'repeated_param');
    fields[name] = value;
  }
  return fields;
}

export function checkFreeSize({ width, height, dpr }: RenderRequest): void {
  if (width * height * dpr * dpr > LIMITS.freeMaxPixels) {
    throw new RenderError('the free plan renders up to 4 megapixels (w × h × dpr²); a Pro key lifts it', 'free_size');
  }
}

const CHART_TYPES = new Set(['bar', 'line', 'pie', 'doughnut', 'radar', 'polarArea', 'scatter', 'bubble']);

export { RenderError };

// Plain JSON as it arrives; Chart.js validates the rest while drawing.
export interface ChartConfig {
  type: ChartType;
  data: ChartConfiguration['data'];
  options?: Record<string, any>;
}

export interface RenderRequest {
  config: ChartConfig;
  width: number;
  height: number;
  background: string;
  dpr: 1 | 2;
  // Codes of what the lenient parser repaired; empty when the config was valid as sent.
  fixes: string[];
  // theme=, palette= and preset= as sent (empty when none was), and the output preset in force:
  // the config's own or the request's. Optional so a request built by hand needs neither.
  style?: StyleFields;
  output?: OutputPresetName;
}

function toSide(value: unknown, fallback: number): number {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < LIMITS.minSide || n > LIMITS.maxSide) {
    throw new RenderError(`width and height must be integers between ${LIMITS.minSide} and ${LIMITS.maxSide}`, 'bad_size');
  }
  return n;
}

// Walks the parsed config once: rejects nesting deeper than maxDepth and any
// ticks object asking for more than maxTicks ticks.
function checkConfig(value: unknown, depth = 0): void {
  if (!value || typeof value !== 'object') return;
  if (depth > LIMITS.maxDepth) throw new RenderError(`chart config is nested deeper than ${LIMITS.maxDepth} levels`, 'too_deep');
  for (const [key, child] of Object.entries(value)) {
    if (key === 'ticks' && child && typeof child === 'object') {
      for (const limit of ['count', 'maxTicksLimit'] as const) {
        const n = (child as Record<string, unknown>)[limit];
        if (n != null && !(Number(n) <= LIMITS.maxTicks)) throw new RenderError(`ticks.${limit} must be at most ${LIMITS.maxTicks}`, 'ticks');
      }
      checkTickLabels(child as Record<string, unknown>);
    }
    checkConfig(child, depth + 1);
  }
}

const isObject = (value: unknown): value is Record<string, any> => value !== null && typeof value === 'object' && !Array.isArray(value);

const brandSettings = (config: ChartConfig): unknown => (isObject(config.options) && isObject(config.options.plugins) ? config.options.plugins.chartpng : undefined);

// Chart.js crashes while reading these options when they are not objects, which
// would only surface as a generic draw_failed. This names the path instead.
// It runs only after Chart.js has failed, never before: whether a shape crashes
// depends on the scale (a hidden axis or the radial r never reads its grid), so
// a check up front would refuse charts that draw. For the same reason it runs last of
// the post-failure checks: a shape may draw fine, a type Chart.js cannot resolve never does.
// (An empty dataset type is not one: Chart.js falls back to the chart type.)
// Run on the user's options.
function checkOptionShapes(options: unknown): void {
  if (!isObject(options)) return;
  const refuse = (path: string) => {
    throw new RenderError(`options.${path} must be an object`, 'bad_option');
  };
  if (isObject(options.plugins) && Array.isArray(options.plugins.legend)) refuse('plugins.legend');
  if (!isObject(options.scales)) return;
  for (const [name, scale] of Object.entries(options.scales)) {
    if (!isObject(scale)) continue;
    const at = (key: string) => `scales.${name.slice(0, 40)}.${key}`;
    for (const key of ['ticks', 'grid', 'border']) {
      if (scale[key] !== undefined && !isObject(scale[key])) refuse(at(key));
    }
    // An array, a string or a number as the title is ignored; only null crashes.
    if (scale.title === null) refuse(at('title'));
    // Same for the radial axis: only null crashes pointLabels (reading 'callback') and
    // angleLines (reading 'display'); arrays, strings, numbers and booleans are ignored.
    // Only a radial axis reads them, so a null on any other axis is not named as the cause.
    if (name === 'r' || scale.type === 'radialLinear') {
      for (const key of ['pointLabels', 'angleLines']) if (scale[key] === null) refuse(at(key));
    }
  }
}

// Chart.js 4 builds a time or timeseries axis only with a date adapter, which ChartPNG
// does not have, so the draw fails with a message the caller cannot act on. It runs
// only after a failed draw, never up front, so it can only name a cause and never
// refuses a chart that draws. It is checked first: a time axis fails the draw on its own.
function checkTimeAxes(options: unknown): void {
  if (!isObject(options) || !isObject(options.scales)) return;
  for (const [name, scale] of Object.entries(options.scales)) {
    if (!isObject(scale) || (scale.type !== 'time' && scale.type !== 'timeseries')) continue;
    throw new RenderError(
      `options.scales.${name.slice(0, 40)}.type '${scale.type}' needs a date adapter, which ChartPNG does not have: send the dates as labels with a category axis`,
      'bad_option',
    );
  }
}

// The ids Chart.js has registered for a kind of component. TypedRegistry keeps them in
// an items map the typings do not expose.
const registered = (kind: 'scales' | 'controllers'): string[] => Object.keys((Chart.registry[kind] as unknown as { items: object }).items);

// The ids the message suggests: time and timeseries are registered but checkTimeAxes refuses them
// (no date adapter), so they are not offered. What is accepted is still decided by registered().
const suggested = (kind: 'scales' | 'controllers'): string[] =>
  registered(kind).filter((id) => kind !== 'scales' || (id !== 'time' && id !== 'timeseries'));

// An axis type or a dataset type Chart.js does not know ("foo", or "area" from a caller who
// meant a filled line) fails with a log line only, so the caller gets a draw_failed.
// Like checkTimeAxes this runs only after a failed draw, so it only names a cause, and
// before checkOptionShapes: a type Chart.js does not know fails on its own. The lists come from Chart.js's registry. Run on the user's options and data.
function checkTypes(options: unknown, data: unknown): void {
  const refuse = (path: string, shown: string, kind: 'scales' | 'controllers') => {
    throw new RenderError(`${path} ${shown} is not a registered type; use one of: ${suggested(kind).join(', ')}`, 'bad_option');
  };
  // Chart.js looks a type up as a key of its registry, so a non-string type is read as its string form
  // (["linear"] is 'linear', 5 is '5', {} is '[object Object]'). A form that cannot be built (an object
  // with its own toString) throws inside Chart.js too, so it counts as not registered.
  const asKey = (type: unknown): string | undefined => {
    try {
      return String(type);
    } catch {
      return undefined;
    }
  };
  // A string is quoted as before; anything else is shown as JSON, cut to 40 characters.
  const show = (type: unknown): string => (typeof type === 'string' ? `'${type.slice(0, 40)}'` : (JSON.stringify(type) ?? String(type)).slice(0, 40));
  const known = (type: unknown, kind: 'scales' | 'controllers'): boolean => {
    const key = asKey(type);
    return key !== undefined && registered(kind).includes(key);
  };
  if (isObject(options) && isObject(options.scales)) {
    for (const [name, scale] of Object.entries(options.scales)) {
      // Every present axis type is read: null, false and 0 fail Chart.js too.
      if (isObject(scale) && scale.type !== undefined && !known(scale.type, 'scales')) {
        refuse(`options.scales.${name.slice(0, 40)}.type`, show(scale.type), 'scales');
      }
    }
  }
  if (isObject(data) && Array.isArray(data.datasets)) {
    data.datasets.forEach((dataset: unknown, i: number) => {
      // A falsy dataset type (null, false, 0, '') falls back to the chart type and draws, so it is no cause.
      if (isObject(dataset) && dataset.type && !known(dataset.type, 'controllers')) {
        refuse(`data.datasets[${i}].type`, show(dataset.type), 'controllers');
      }
    });
  }
}

// Accepts the raw query/body values and returns a validated render request.
export function parseRequest({ c, w, h, bkg, dpr, theme, palette, preset }: Record<string, unknown>): RenderRequest {
  // POST bodies may send the config as an object; it gets the same cap as a string.
  const size = Buffer.byteLength(typeof c === 'string' ? c : (JSON.stringify(c) ?? ''));
  if (size > LIMITS.maxConfigBytes) throw new RenderError('chart config is larger than 16 KB', 'config_size');
  // Repairs run only on what strict JSON would reject or what has a known fix; the checks below see the result.
  const repaired = repairConfig(c, LIMITS.maxDepth);
  if (!repaired) throw new RenderError('chart config must be valid JSON', 'bad_json');
  c = repaired.config;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new RenderError('missing chart config (c)', 'no_config');
  // The v2 translation only renames keys (moving legend under a new plugins adds
  // 12 bytes), so it never turns a config under the cap into one over it.
  if (repaired.fixes.some((code) => !code.startsWith('v2_')) && Buffer.byteLength(JSON.stringify(c)) > LIMITS.maxConfigBytes) {
    throw new RenderError('chart config is larger than 16 KB', 'config_size');
  }
  const config = c as Partial<ChartConfig>;
  if (!CHART_TYPES.has(config.type as string)) throw new RenderError(`type must be one of: ${[...CHART_TYPES].join(', ')}`, 'bad_type');
  if (!config.data || typeof config.data !== 'object') throw new RenderError('chart config needs a data object', 'no_data');
  checkConfig(config);
  checkAnnotations(config.options);

  // An output preset (email, slack) fills in what the request left out; what it sent wins.
  const style = styleFields({ theme, palette, preset });
  checkStyle(style);
  readBrand(brandSettings(config as ChartConfig));
  const output = outputPreset(config as ChartConfig, style);
  const given = output ? OUTPUT_DEFAULTS[output] : undefined;

  const ratio = dpr == null || dpr === '' ? (given?.dpr ?? 1) : Number(dpr);
  if (ratio !== 1 && ratio !== 2) throw new RenderError('dpr must be 1 or 2', 'bad_dpr');

  const background = typeof bkg === 'string' && bkg.length <= 32 ? bkg : '#ffffff';
  return {
    config: config as ChartConfig,
    width: toSide(w, given?.width ?? LIMITS.defaultWidth),
    height: toSide(h, given?.height ?? LIMITS.defaultHeight),
    // An inbox or a chat shows the image over its own colour: no transparency.
    background: output && !isOpaque(background) ? '#ffffff' : background,
    dpr: ratio as 1 | 2,
    fixes: repaired.fixes,
    style,
    output,
  };
}

// Chart.js keeps a resolver for every distinct parsing key string for the life of the
// process (keyResolvers is never evicted), and it reads parsing from every option scope a
// dataset has (dataset.datasets.<type>, options.datasets.<type>, options.parsing). So no
// string from a request may reach it: the keys a request names are read here with a plain
// property access and copied onto three fixed names, and the request's own parsing keys are
// removed everywhere. Only short plain keys are honoured; a dotted path or a long key reads as
// unset. The other ways a request string reaches keyResolvers are closed too: _fallback and the
// other resolver descriptors are dropped in repair.ts, and scale ids are renamed (renameScales).
// keyResolvers then gains only fixed names, however many keys are sent.
const PARSING_KEY = /^[A-Za-z0-9_]{1,32}$/;
const PARSING_ALIASES: Record<string, string> = { xAxisKey: 'chartpngParseX', yAxisKey: 'chartpngParseY', key: 'chartpngParseKey' };

// The keys a dataset asks for: the first scope that sets parsing decides false or an object;
// objects are merged field by field, nearest scope first, as Chart.js merges them.
function effectiveParsing(scopes: unknown[]): false | Record<string, string> | undefined {
  const keys: Record<string, string> = {};
  for (const scope of scopes) {
    if (scope === false) return Object.keys(keys).length ? keys : false;
    if (!isObject(scope)) continue;
    for (const field of Object.keys(PARSING_ALIASES)) {
      const value = scope[field];
      if (!(field in keys) && typeof value === 'string' && PARSING_KEY.test(value)) keys[field] = value;
    }
  }
  return Object.keys(keys).length ? keys : undefined;
}

// Options that set how big Chart.js draws an element, under any prefix (lineBorderWidth,
// pointHoverRadius, ...) and in any scope it reads them from (dataset, dataset.elements,
// dataset.datasets.<type>, options.elements, options.datasets...). The work of a fill grows
// with its area, and with layout.autoPadding off a point is not pushed out of view.
// barThickness and maxBarThickness too: with the theme off nothing else caps how wide a bar is.
const SIZE_KEY = /(radius|borderwidth|thickness)$/i;

// Clamps a size option (a number, a numeric string, or an array of them) to the bound.
function clampSize(value: unknown, bound: number): unknown {
  if (Array.isArray(value)) return value.map((item) => clampSize(item, bound));
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isNaN(n) || n <= bound ? value : bound;
}

// A copy of an options tree with every size option clamped and every parsing option removed.
// Keys in `skip` are copied as they are at the top level (a dataset's data, options.plugins).
function limitTree(tree: unknown, bound: number, skip: string[] = [], depth = 0): any {
  if (!isObject(tree) || depth > LIMITS.maxDepth) return tree;
  const copy: Record<string, any> = {};
  for (const [key, value] of Object.entries(tree)) {
    if (key === 'parsing') continue;
    if (skip.includes(key)) copy[key] = value;
    else if (SIZE_KEY.test(key)) copy[key] = clampSize(value, bound);
    else copy[key] = limitTree(value, bound, [], depth + 1);
  }
  return copy;
}

// A dataset with its parsing rewritten onto the fixed names and its sizes clamped.
function limitDataset(dataset: unknown, options: Record<string, any>, chartType: string, bound: number): unknown {
  if (!isObject(dataset)) return dataset;
  const type = typeof dataset.type === 'string' ? dataset.type : chartType;
  const parsing = effectiveParsing([dataset.parsing, isObject(options.datasets) ? options.datasets[type]?.parsing : undefined, options.parsing]);
  const limited = limitTree(dataset, bound, ['data']);
  if ('datalabels' in limited) limited.datalabels = datasetLabels(limited.datalabels, bound);
  if (parsing === false) limited.parsing = false;
  else if (parsing && Array.isArray(dataset.data)) {
    limited.parsing = Object.fromEntries(Object.keys(parsing).map((field) => [field, PARSING_ALIASES[field]]));
    limited.data = dataset.data.map((item: unknown) => {
      if (!isObject(item)) return item;
      const row: Record<string, unknown> = { ...item };
      for (const [field, key] of Object.entries(parsing)) if (Object.hasOwn(item, key)) row[PARSING_ALIASES[field]] = item[key];
      return row;
    });
  }
  return limited;
}

// The bound is the canvas diagonal: a circle that big around any point already covers the
// canvas, so a larger radius draws the same pixels at a higher cost and no ordinary chart has
// one. It only trims the per-element cost; the total is bounded by the draw budget below.
function limitOptions(options: Record<string, any>, datasets: unknown, chartType: string, width: number, height: number): { options: Record<string, any>; datasets?: unknown[]; scaleNames: Map<string, string> } {
  const bound = Math.hypot(width, height);
  const limited = {
    options: limitTree(options, bound, ['plugins']),
    datasets: Array.isArray(datasets) ? datasets.map((dataset) => limitDataset(dataset, options, chartType, bound)) : undefined,
  };
  const scaleNames = renameScales(limited.options, limited.datasets);
  limitNumberFormats(limited.options);
  return { ...limited, scaleNames };
}

// Chart.js keeps one Intl.NumberFormat per locale + JSON of its options for the life of the
// process (intlCache is never evicted), and merges a scale's ticks.format into those options, so a
// request could add a formatter with every chart. So ticks.format never reaches Chart.js: a scale
// that sets one gets its tick labels from here, worked out as Chart.js's numeric formatter does,
// with formatters kept for this render only. The locale is cut to what Intl resolves it to, which
// is one of a finite set; a tag Intl cannot read is dropped, as if none were sent.
function resolvedLocale(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 64) return undefined;
  try {
    return new Intl.NumberFormat(value).resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

function limitNumberFormats(options: Record<string, any>): void {
  if ('locale' in options) {
    const locale = resolvedLocale(options.locale);
    if (locale) options.locale = locale;
    else delete options.locale;
  }
  if (!isObject(options.scales)) return;
  for (const scale of Object.values(options.scales)) {
    if (!isObject(scale) || !isObject(scale.ticks) || !('format' in scale.ticks || 'labels' in scale.ticks)) continue;
    const { format, labels, ...ticks } = scale.ticks;
    if (isObject(labels)) {
      // ticks.labels: the ticks are exactly these values, with this text, and none is skipped.
      const map = tickLabelMap(labels);
      ticks.callback = tickLabels(options.locale, {}, map);
      ticks.autoSkip = false;
      scale.afterBuildTicks = tickPositions(map);
    } else if (ticks.callback === undefined && isObject(format)) ticks.callback = tickLabels(options.locale, format);
    scale.ticks = ticks;
  }
}

// Chart.js 4's formatters.numeric and formatters.logarithmic, with the caller's format applied
// last as Chart.js applies it, and the Intl.NumberFormat objects held by this render.
// ticks.labels: a linear or logarithmic scale shows a tick at each value of the map that lies on
// the axis (a logarithmic one only above 0), and nothing else. A value off the axis is not drawn:
// set min and max to bring it in. Any other scale type is refused.
function tickPositions(labels: Map<number, string>) {
  return (scale: { type: string; min: number; max: number; ticks: { value: number }[] }): void => {
    if (scale.type !== 'linear' && scale.type !== 'logarithmic') {
      throw new RenderError(`ticks.labels needs a linear or logarithmic scale, and this one is ${scale.type}`, 'tick_labels');
    }
    const slack = (scale.max - scale.min) * 1e-9;
    scale.ticks = [...labels.keys()]
      .filter((value) => value >= scale.min - slack && value <= scale.max + slack && (scale.type === 'linear' || value > 0))
      .map((value) => ({ value }));
  };
}

function tickLabels(locale: string | undefined, format: Record<string, unknown>, labels?: Map<number, string>) {
  if (labels) return (value: number): string => labels.get(value) ?? '';
  const formatters = new Map<string, Intl.NumberFormat>();
  const number = (value: number, options: Record<string, unknown>): string => {
    const key = JSON.stringify(options);
    let formatter = formatters.get(key);
    if (!formatter) formatters.set(key, (formatter = new Intl.NumberFormat(locale, options)));
    return formatter.format(value);
  };
  const numeric = (value: number, ticks: { value: number }[]): string => {
    if (value === 0) return '0';
    let notation: string | undefined;
    let delta = value;
    if (ticks.length > 1) {
      const maxTick = Math.max(Math.abs(ticks[0].value), Math.abs(ticks[ticks.length - 1].value));
      if (maxTick < 1e-4 || maxTick > 1e15) notation = 'scientific';
      delta = ticks.length > 3 ? ticks[2].value - ticks[1].value : ticks[1].value - ticks[0].value;
      if (Math.abs(delta) >= 1 && value !== Math.floor(value)) delta = value - Math.floor(value);
    }
    const logDelta = Math.log10(Math.abs(delta));
    const digits = Number.isNaN(logDelta) ? 1 : Math.max(Math.min(-1 * Math.floor(logDelta), 20), 0);
    return number(value, { notation, minimumFractionDigits: digits, maximumFractionDigits: digits, ...format });
  };
  return function (this: { type: string }, value: number, index: number, ticks: { value: number; significand?: number }[]): unknown {
    if (this.type === 'linear' || this.type === 'radialLinear') return numeric(value, ticks);
    if (this.type === 'logarithmic') {
      if (value === 0) return '0';
      const remain = ticks[index].significand || value / Math.pow(10, Math.floor(Math.log10(value)));
      return [1, 2, 3, 5, 10, 15].includes(remain) || index > 0.8 * ticks.length ? numeric(value, ticks) : '';
    }
    // Other scales never read ticks.format: they keep their own default labels.
    const fallback = (Chart.registry.getScale(this.type) as any)?.defaults?.ticks?.callback;
    return typeof fallback === 'function' ? fallback.call(this, value, index, ticks) : value;
  };
}

// A scale id is a key Chart.js resolves through keyResolvers too (one entry per id, kept for the
// life of the process), so, like parsing keys, the ids a request names are not handed over. The
// default ids keep their names; every other id becomes one of a fixed set, and the datasets that
// point at it follow. keyResolvers then gains at most these names, whatever ids are sent.
const KEPT_SCALE_IDS = new Set(['x', 'y', 'r']);
export const MAX_SCALES = 16;
const SCALE_NAMES = Array.from({ length: MAX_SCALES }, (_, i) => `chartpngScale${i}`);
const AXIS_IDS = new Set(['x', 'y', 'r']);

// Chart.js's own rule (determineAxis): the axis option, else the position, else the first letter
// of a longer id. A renamed scale loses its id, so the axis it implied is written out.
function axisOf(id: string, scale: Record<string, any>): string | undefined {
  if (typeof scale.axis === 'string') return scale.axis;
  if (scale.position === 'top' || scale.position === 'bottom') return 'x';
  if (scale.position === 'left' || scale.position === 'right') return 'y';
  const first = id.charAt(0).toLowerCase();
  return id.length > 1 && AXIS_IDS.has(first) ? first : undefined;
}

// Works on the copies limitOptions made, so the request itself is not changed.
const AXIS_FIELDS = ['xAxisID', 'yAxisID', 'rAxisID'];

function renameScales(options: Record<string, any>, datasets: unknown[] | undefined): Map<string, string> {
  const declared = isObject(options.scales) ? Object.keys(options.scales) : [];
  // A dataset can name a scale the options never declare; Chart.js then makes it, under that id.
  const referenced = (datasets ?? []).flatMap((dataset) => (isObject(dataset) ? AXIS_FIELDS.map((field) => dataset[field]) : [])).filter((id): id is string => typeof id === 'string');
  const ids = [...new Set([...declared, ...referenced])];
  if (ids.every((id) => KEPT_SCALE_IDS.has(id))) return new Map();
  if (ids.length > MAX_SCALES) throw new RenderError(`a chart takes at most ${MAX_SCALES} scales`, 'bad_option');
  const names = new Map<string, string>();
  let next = 0;
  for (const id of ids) names.set(id, KEPT_SCALE_IDS.has(id) ? id : SCALE_NAMES[next++]);
  if (isObject(options.scales)) {
    const scales: Record<string, unknown> = {};
    for (const id of declared) {
      const scale = options.scales[id];
      const name = names.get(id) as string;
      const axis = name !== id && isObject(scale) ? axisOf(id, scale) : undefined;
      scales[name] = axis ? { ...scale, axis } : scale;
    }
    options.scales = scales;
  }
  for (const dataset of datasets ?? []) {
    if (!isObject(dataset)) continue;
    for (const field of AXIS_FIELDS) {
      const id = dataset[field];
      if (typeof id === 'string') dataset[field] = names.get(id);
    }
  }
  return names;
}

const backgroundPlugin: Plugin = {
  id: 'background',
  beforeDraw(chart, _args, { color }: { color: string }) {
    const { ctx, width, height } = chart;
    ctx.save();
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  },
};

// The brand's plot colour: the chart area only, drawn before the scales so the grid stays on top of it.
const plotPlugin: Plugin = {
  id: 'chartpngPlot',
  beforeDraw(chart, _args, { color }: { color?: string }) {
    const { ctx, chartArea } = chart;
    if (!color || !chartArea) return;
    ctx.save();
    ctx.fillStyle = color;
    ctx.fillRect(chartArea.left, chartArea.top, chartArea.right - chartArea.left, chartArea.bottom - chartArea.top);
    ctx.restore();
  },
};

// The strip under the chart: the source line on the left, the watermark chip on the right.
interface FooterOptions {
  background: string;
  watermark?: string;
  source?: string;
  // The brand's mark, drawn left of the watermark (or at the right edge when there is none).
  mark?: { text: string; color?: string };
  // The watermark's type size when an output preset raises it from 10.5 px.
  chipSize?: number;
  // A brand lines the strip up with the plot: the source starts at the chart area's left, the mark and chip end at its right.
  align?: boolean;
}

const FOOTER = { margin: 8, height: 14, gap: 8, radius: 3.5 };

// options.plugins.chartpng.source as a single short line, or undefined.
function sourceLine(config: ChartConfig): string | undefined {
  const source = config.options?.plugins?.chartpng?.source;
  const line = typeof source === 'string' ? source.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return line || undefined;
}

// The strip a footer needs under the chart, measured from the image's bottom edge.
const FOOTER_STRIP = 24;

// Chart.js layout padding (a number or per-side) as four sides whose bottom is at
// least the footer strip, so the footer wins over any padding the config set.
function reserveFooter(padding: unknown): { top: number; right: number; bottom: number; left: number } {
  const all = typeof padding === 'number' ? padding : 8;
  const sides = (padding && typeof padding === 'object' ? padding : {}) as Record<string, unknown>;
  const side = (value: unknown) => (value != null && Number.isFinite(Number(value)) ? Number(value) : all);
  return {
    top: side(sides.top ?? sides.y),
    right: side(sides.right ?? sides.x),
    bottom: Math.max(side(sides.bottom ?? sides.y), FOOTER_STRIP),
    left: side(sides.left ?? sides.x),
  };
}

// Cuts text to fit maxWidth, ending in an ellipsis. The context's font must be set.
function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let end = text.length;
  while (end > 0 && ctx.measureText(`${text.slice(0, end).trimEnd()}…`).width > maxWidth) end--;
  return end > 0 ? `${text.slice(0, end).trimEnd()}…` : '';
}

const footerPlugin: Plugin = {
  id: 'chartpngFooter',
  afterDraw(chart, _args, { background, watermark, source, mark, chipSize = 10.5, align }: FooterOptions) {
    if (!watermark && !source && !mark) return;
    const { ctx, width, height } = chart;
    const { margin, gap, radius } = FOOTER;
    const middle = height - margin - FOOTER.height / 2;
    ctx.save();
    // Aligned with the plot only when the chart area leaves room for the chip and sits inside the canvas margins;
    // otherwise today's canvas margins.
    const area = chart.chartArea;
    const fits = (need: number) => !!align && !!area && area.left >= margin && area.right <= width - margin && area.right - area.left >= need;
    let leftEdge = margin;
    let rightEdge = width - margin;
    let right = rightEdge;
    if (watermark) {
      // On its own opaque chip, so no background colour can hide it.
      const chip = chipFor(background);
      ctx.font = `600 ${chipSize}px ${fontStack()}`;
      const padding = 12;
      const textWidth = ctx.measureText(watermark).width;
      // On a very narrow image the chip would run off the left edge: shrink the type to fit between the margins.
      const room = Math.max(width - 2 * margin - padding, 1);
      if (textWidth > room) ctx.font = `600 ${(chipSize * room) / textWidth}px ${fontStack()}`;
      const chipWidth = Math.ceil(Math.min(textWidth, room)) + padding;
      if (fits(chipWidth + gap + 24)) {
        leftEdge = area.left;
        rightEdge = area.right;
      }
      const x = rightEdge - chipWidth;
      ctx.beginPath();
      addRoundedRectPath(ctx, { x, y: height - margin - FOOTER.height, w: chipWidth, h: FOOTER.height, radius: { topLeft: radius, topRight: radius, bottomLeft: radius, bottomRight: radius } });
      ctx.fillStyle = chip.fill;
      ctx.fill();
      ctx.strokeStyle = chip.stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = chip.text;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(watermark, x + chipWidth / 2, middle + 0.5);
      right = x - gap;
    }
    if (!watermark && fits(48)) {
      leftEdge = area.left;
      rightEdge = area.right;
      right = rightEdge;
    }
    if (mark) {
      // The watermark keeps its place at the right edge; the mark takes what is left of it, and is
      // cut (never moved over the chip) when that is not enough. The source line gives way to it.
      ctx.font = `600 ${Math.max(chipSize, 11)}px ${fontStack()}`;
      const room = right - leftEdge;
      const shown = ellipsize(ctx, mark.text, room);
      if (shown) {
        ctx.fillStyle = mark.color ?? inkFor(background).ink;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(shown, right, middle + 0.5);
        right -= ctx.measureText(shown).width + gap;
      }
    }
    if (source) {
      ctx.font = `11px ${fontStack()}`;
      ctx.fillStyle = inkFor(background).muted;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(ellipsize(ctx, source, right - leftEdge), leftEdge, middle + 0.5);
    }
    ctx.restore();
  },
};

// Chart.js 4 rounds the axis end up to a step; near the largest double that
// overflows to Infinity and its tick loop never ends, eating all memory. Data,
// grace and min/max all feed the range, so it is checked once it is final.
const MAX_AXIS_VALUE = 1e300;
// A pie or doughnut has no scale to check, and a slice near the largest double
// makes Chart.js loop forever drawing its arc: the data itself is checked too.
const tooLarge = (value: unknown): boolean => {
  // A point is an object or an array, and a pie reads its slice from any key (parsing.key),
  // so every value one level down is checked, not only x, y and r.
  if (value !== null && typeof value === 'object') return Object.values(value).some((v) => (v === null || typeof v !== 'object') && tooLarge(v));
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && Math.abs(n) > MAX_AXIS_VALUE;
};
// Fill work the chart may ask for, in canvases. An ordinary chart fills well under one canvas
// (a few hundred points of radius 3 are a few thousand pixels); this is a ceiling that leaves
// room for large markers and thick lines, while a request that covers the canvas hundreds of
// times is refused. It is read from the options Chart.js resolved, so it holds for every scope
// and for bubble radii that come from the data.
const DRAW_BUDGET_CANVASES = 32;
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);
const ARC_TYPES = new Set(['pie', 'doughnut', 'polarArea']);
// The final geometry Chart.js laid out (animation is off, so it is already in place).
function barArea(element: any): number {
  if (typeof element?.getProps !== 'function') return 0;
  const { x, y, base, width, height, horizontal } = element.getProps(['x', 'y', 'base', 'width', 'height', 'horizontal'], true);
  return horizontal ? num(Math.abs(height)) * num(Math.abs(x - base)) : num(Math.abs(width)) * num(Math.abs(y - base));
}
function arcArea(element: any): number {
  if (typeof element?.getProps !== 'function') return 0;
  const { innerRadius, outerRadius, circumference } = element.getProps(['innerRadius', 'outerRadius', 'circumference'], true);
  const sweep = Math.min(num(Math.abs(circumference)), 2 * Math.PI);
  return (sweep / 2) * Math.max(num(outerRadius) ** 2 - num(innerRadius) ** 2, 0);
}
function drawCost(chart: Chart): number {
  const area = chart.width * chart.height;
  const diagonal = Math.hypot(chart.width, chart.height);
  let cost = 0;
  chart.data.datasets.forEach((_dataset, index) => {
    if (!chart.isDatasetVisible(index)) return;
    const meta = chart.getDatasetMeta(index);
    let previous: { x: number; y: number } | undefined;
    let length = 0;
    for (const element of meta.data as any[]) {
      // A bar fills its rectangle and an arc its ring sector: bars stacked on one another, or as
      // wide as the canvas, cost as much as the points and lines below.
      if (meta.type === 'bar') cost += Math.min(barArea(element), area);
      else if (ARC_TYPES.has(meta.type)) cost += Math.min(arcArea(element), area);
      const radius = num(element?.options?.radius);
      if (radius > 0) cost += Math.min(Math.PI * (radius + num(element.options.borderWidth) / 2) ** 2, area);
      if (Number.isFinite(element?.x) && Number.isFinite(element?.y)) {
        if (previous) length += Math.min(Math.hypot(element.x - previous.x, element.y - previous.y), diagonal);
        previous = element;
      } else previous = undefined;
    }
    // A stroked line covers its length times its width.
    if (meta.type === 'line' || meta.type === 'radar') cost += Math.min(length * num((meta.dataset as any)?.options?.borderWidth), area);
  });
  return cost;
}
const rangeGuardPlugin: Plugin = {
  id: 'chartpngRangeGuard',
  beforeUpdate(chart) {
    for (const dataset of chart.data.datasets) {
      if (Array.isArray(dataset?.data) && dataset.data.some(tooLarge)) {
        throw new RenderError('numbers in the chart are too large to draw', 'number_range');
      }
    }
  },
  beforeDatasetsDraw(chart) {
    // Parsed values past the guard's limit loop in drawArc whatever key they came from.
    for (let i = 0; i < chart.data.datasets.length; i++) {
      for (const parsed of chart.getDatasetMeta(i)._parsed as unknown[]) {
        if (tooLarge(parsed)) throw new RenderError('numbers in the chart are too large to draw', 'number_range');
      }
    }
    if (drawCost(chart) > DRAW_BUDGET_CANVASES * chart.width * chart.height) throw new RenderError('the chart draws too much for this image size', 'draw_budget');
    return undefined;
  },
  beforeBuildTicks(_chart, { scale }: { scale: any }) {
    clampToZero(scale);
    const range = scale._range ?? scale;
    for (const value of [range.min, range.max, scale.min, scale.max]) {
      if (Number.isFinite(value) && Math.abs(value) > MAX_AXIS_VALUE) {
        throw new RenderError('numbers in the chart are too large to draw', 'number_range');
      }
    }
  },
};

// Chart.js pads a value axis by its grace on both ends, and widens a single value v to v-1..v+1,
// so data that is never negative got an axis below 0 (a lone 0 drew -2..2). The padded range is
// cut at 0 on the side the data never reaches, unless the config set that end itself.
function clampToZero(scale: any): void {
  if (scale?.type !== 'linear' || typeof scale.getMinMax !== 'function' || !scale._range) return;
  const opts = scale.options ?? {};
  const data = scale.getMinMax(false);
  if (!Number.isFinite(data.min) || !Number.isFinite(data.max)) return;
  const range = scale._range;
  // The ticks only ever widen min and max, so both the padded range and the scale's own ends are cut.
  if (data.min >= 0 && opts.min === undefined && opts.suggestedMin === undefined) {
    if (range.min < 0) range.min = 0;
    if (scale.min < 0) scale.min = 0;
  }
  if (data.max <= 0 && data.min < 0 && opts.max === undefined && opts.suggestedMax === undefined) {
    if (range.max > 0) range.max = 0;
    if (scale.max > 0) scale.max = 0;
  }
}

// Destroys the chart a failed constructor left registered for this canvas.
function releaseChart(canvas: unknown): void {
  const stale = Chart.getChart(canvas as HTMLCanvasElement);
  if (!stale) return;
  try {
    stale.destroy();
  } catch {
    // destroy() can trip over the half-built chart that made the draw fail.
  }
  // Still registered: drop the reference ourselves.
  for (const [id, chart] of Object.entries(Chart.instances)) if (chart === stale) delete (Chart.instances as Record<string, unknown>)[id];
}

// Chart.js draws inside its constructor (animation is off), so any option it
// cannot handle throws there. That is the config's fault: a 400 with a generic
// message, and the stack in the logs in case it is ours. When an option has the
// wrong shape, the 400 is a bad_option naming its path in the user's options.
function drawChart(ctx: CanvasRenderingContext2D, config: ChartConfiguration, userOptions: unknown, userData: unknown): Chart {
  try {
    return new Chart(ctx, config);
  } catch (error) {
    // The constructor registers the chart in Chart.instances before it draws, so a throw
    // would leave it and its full-size canvas referenced for the life of the instance.
    releaseChart(ctx.canvas);
    if (error instanceof RenderError) throw error;
    // The request's fault, so a warning and not an error; the stack stays in case it is ours.
    console.warn(JSON.stringify({
      event: 'draw_failed',
      message: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    }));
    // Most certain first: an unknown non-empty or time type breaks the draw on its own, while a
    // mis-shaped option may be harmless (a hidden axis never reads its grid), so a shape
    // is named only when no type is to blame.
    checkTimeAxes(userOptions);
    checkTypes(userOptions, userData);
    checkOptionShapes(userOptions);
    throw new RenderError('could not draw this chart with these options', 'draw_failed');
  }
}

// Builds and lays out the chart on a canvas (Chart.js draws in its constructor). renderPng encodes
// it; inspectChart hands the finished chart to a test, so the invariants of what was drawn (scales,
// chart area, points) are checked on the same object the PNG comes from.
// The plot area a laid-out chart needs, below which it is laid out again in compact form.
const MIN_PLOT_SHARE = 0.25;
function plotTooSmall(chart: Chart, width: number, height: number): boolean {
  const area = chart.chartArea;
  if (!area || Object.keys(chart.scales).length === 0) return false;
  return area.bottom - area.top < height * MIN_PLOT_SHARE || area.right - area.left < width * MIN_PLOT_SHARE;
}

// Compact form, for a chart whose legend, title and axis labels left almost no room to plot: the
// legend is held to a fifth of the height, long category labels end in an ellipsis, and value
// labels stay level (Chart.js then skips some instead of turning them on end). Only charts that
// failed the first layout get it, so every other chart draws exactly as before.
function compactOptions(options: Record<string, any>, type: string, width: number, height: number): Record<string, any> {
  const plugins = isObject(options.plugins) ? options.plugins : {};
  const legend = isObject(plugins.legend) ? plugins.legend : {};
  const scales: Record<string, any> = isObject(options.scales) ? { ...options.scales } : {};
  const indexAxis = options.indexAxis === 'y' ? 'y' : 'x';
  const valueAxis = indexAxis === 'x' ? 'y' : 'x';
  if (type === 'bar' || type === 'line') {
    for (const id of [indexAxis, valueAxis]) scales[id] = isObject(scales[id]) ? { ...scales[id] } : {};
    const category = scales[indexAxis];
    // Labels under the plot are cut to their share of the width, so they lie flat instead of
    // turning on end; labels beside it (indexAxis y) to a fifth of the width. Counting from the
    // height cut labels that fitted across: "15 Sep" came out "15 …" on a short, wide image.
    const ticks = isObject(category.ticks) ? category.ticks : {};
    if (ticks.callback === undefined && (category.type === undefined || category.type === 'category')) {
      category.ticks = {
        ...ticks,
        callback(this: any, value: number) {
          const count = Math.max(1, this.getLabels?.().length ?? 1);
          const budget = indexAxis === 'x' ? (width * 0.9) / count : width * 0.2;
          const maxChars = Math.max(4, Math.floor(budget / 7));
          const label = String(this.getLabelForValue(value) ?? '');
          return label.length > maxChars ? `${label.slice(0, maxChars - 1)}…` : label;
        },
      };
    }
    const valueTicks = isObject(scales[valueAxis].ticks) ? scales[valueAxis].ticks : {};
    scales[valueAxis].ticks = { maxRotation: 0, ...valueTicks };
  }
  return {
    ...options,
    scales,
    plugins: { ...plugins, legend: { maxHeight: Math.round(height * 0.2), maxWidth: Math.round(width * 0.3), ...legend } },
  };
}

function buildChart(request: RenderRequest, { watermark }: { watermark?: string }): { canvas: Canvas; chart: Chart } {
  const first = layOut(request, { watermark, compact: false });
  if (!plotTooSmall(first.chart, request.width, request.height)) return first;
  first.chart.destroy();
  return layOut(request, { watermark, compact: true });
}

function layOut(request: RenderRequest, options: { watermark?: string; compact: boolean }): { canvas: Canvas; chart: Chart } {
  const brand = readBrand(brandSettings(request.style ? withStyle(request.config, request.style) : request.config));
  return withBrand(brand, () => layOutBranded(request, options, brand), (stack) => { Chart.defaults.font.family = stack; });
}

function layOutBranded({ config: sent, width, height, background, dpr, style, output }: RenderRequest, { watermark, compact }: { watermark?: string; compact: boolean }, brand: Brand | undefined): { canvas: Canvas; chart: Chart } {
  // Logical size; Chart.js multiplies it by devicePixelRatio itself.
  const canvas = createCanvas(width, height);
  // theme=, palette= and preset= fill in what the config did not set.
  const config = style ? withStyle(sent, style) : sent;
  const drawn = applyPreset(config, background);
  const limited = limitOptions(drawn.options, drawn.data.datasets, config.type as string, width, height);
  const data = limited.datasets ? ({ ...drawn.data, datasets: limited.datasets } as typeof drawn.data) : drawn.data;
  // An output preset keeps all type at 11 px or more, unless the config turned the theme off.
  const floored = output && config.options?.plugins?.chartpng?.theme !== false ? floorFonts(limited.options) : limited.options;
  const options = compact ? compactOptions(floored, config.type as string, width, height) : floored;
  const bound = Math.hypot(width, height);
  const userPlugins = isObject(options.plugins) ? options.plugins : {};
  const source = sourceLine(config);
  const layout = { padding: 8, ...options.layout };
  // Reserve a strip under the chart so the watermark and the source never cover axis labels.
  if (watermark || source || brand?.mark) layout.padding = reserveFooter(layout.padding);
  // @napi-rs/canvas implements the 2D context Chart.js expects, under its own type.
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  const chart = drawChart(ctx, {
    type: config.type,
    data,
    options: {
      ...options,
      layout,
      responsive: false,
      animation: false,
      devicePixelRatio: dpr,
      plugins: {
        ...userPlugins,
        // The engine's look under the config's: off until asked, the font and ink of the chart.
        datalabels: pluginDatalabels(userPlugins.datalabels, background, bound),
        ...(userPlugins.annotation !== undefined && { annotation: pluginAnnotation(userPlugins.annotation, bound, limited.scaleNames) }),
        // Pinned after the spread: Chart.js skips a plugin whose option is false, so a
        // request must not be able to name any of these. The guard has no options of its own.
        background: { color: background },
        chartpngFooter: { background, watermark, source, mark: brand?.mark, chipSize: output ? OUTPUT_MIN_FONT : undefined, align: !!brand },
        chartpngPlot: { color: brand?.plot },
        chartpngRangeGuard: {},
      },
    },
    plugins: [rangeGuardPlugin, backgroundPlugin, plotPlugin, valuesPlugin, presetPlugin, footerPlugin],
  } as ChartConfiguration, config.options, config.data);
  return { canvas, chart };
}

export function renderPng(request: RenderRequest, { watermark }: { watermark?: string } = {}): Buffer {
  const { canvas, chart } = buildChart(request, { watermark });
  try {
    return canvas.toBuffer('image/png');
  } finally {
    chart.destroy();
  }
}

/** For tests: lays the chart out exactly as renderPng does and passes it to inspect, without encoding. */
export function inspectChart<T>(request: RenderRequest, inspect: (chart: Chart) => T, { watermark }: { watermark?: string } = {}): T {
  const { chart } = buildChart(request, { watermark });
  try {
    return inspect(chart);
  } finally {
    chart.destroy();
  }
}
