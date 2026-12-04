// The ChartPNG look: what a chart gets when its config doesn't style itself.
// Every value here is a default; anything the config sets wins. A config can
// turn it all off with options.plugins.chartpng = { theme: false }.
import type { ChartConfiguration, Plugin, ScriptableContext } from 'chart.js';
import { RenderError } from './errors.ts';
import type { ChartConfig } from './render.ts';
import { activeBrand, FONT_EXT, FONT_FAMILY, FONT_STACK, fontStack } from './brand.ts';

// Blue and orange first: they stay apart for colour-blind readers.
export const PALETTE = ['#1f5fad', '#e0712c', '#13896f', '#c99a2e', '#5d6b7a', '#c4456a', '#4ba3d9', '#7c8f3a'];

// Named themes: options.plugins.chartpng.theme, or theme= in the request. Each has a palette
// for light and one for dark backgrounds. Light and dark are picked with isDark(background), as for the ink.
// editorial: the series-1..3 tokens of the ChartPNG design system. mono: its ink,
// ink-muted, rule-strong and rule tokens on light; on dark, the light-ink token, ink-muted,
// the rule-strong grey and one mid grey (the light set's near-black vanishes on dark).
// colorblind: Okabe-Ito (Okabe and Ito, 2008); on dark its black becomes the light-ink token.
// vivid and ocean are ours. test/contrast.test.ts holds every colour against light and dark
// backgrounds, and lists the few older colours that fall short of 3:1.
const MONO = ['#15161a', '#585a61', '#85878c', '#d9d5ca'];
const OKABE_ITO = ['#0072B2', '#E69F00', '#009E73', '#CC79A7', '#56B4E9', '#D55E00', '#F0E442', '#000000'];
export const THEMES: Record<string, { light: string[]; dark: string[] }> = {
  default: { light: PALETTE, dark: PALETTE },
  editorial: { light: ['#1f5fad', '#b8430f', '#585a61'], dark: ['#7aa7e6', '#f0894a', '#a2a39d'] },
  mono: { light: MONO, dark: ['#ecebe6', '#a2a39d', '#85878c', '#6d717a'] },
  colorblind: { light: OKABE_ITO, dark: [...OKABE_ITO.slice(0, 7), '#ecebe6'] },
  vivid: {
    light: ['#2f5be3', '#d9480f', '#0b8f5b', '#a626aa', '#0e8aa8', '#c92a4b', '#a16207', '#475569'],
    dark: ['#6c8cff', '#ff8a4c', '#3ccf91', '#d675dc', '#4cc9e6', '#ff6b86', '#e6c229', '#a3aab8'],
  },
  ocean: {
    light: ['#0b5394', '#0e8a8a', '#c4502a', '#4f6f9f', '#6b7f1a', '#7b5ea7', '#8a6d1c', '#5e6168'],
    dark: ['#5aa9e6', '#4fd1c5', '#ff8f66', '#9db4d8', '#b8c76a', '#b39ddb', '#d8b45a', '#a3aab8'],
  },
};
export const THEME_NAMES = Object.keys(THEMES);

// The palette a theme setting draws with. Unset means default; an unknown name is a 400.
export function paletteFor(theme: unknown, background: string): string[] {
  if (theme === undefined || theme === null) return PALETTE;
  if (typeof theme !== 'string' || !Object.hasOwn(THEMES, theme)) {
    throw new RenderError(`unknown theme ${JSON.stringify(String(theme).slice(0, 40))}; valid themes: ${THEME_NAMES.join(', ')}`, 'bad_theme');
  }
  return THEMES[theme][isDark(background) ? 'dark' : 'light'];
}

export const PALETTE_MAX = 12;

// A brand palette: hex colours as a comma-separated string or an array of strings, the "#"
// optional (in a URL a bare # starts the fragment). Returned as lowercase #rrggbb.
export function readPalette(value: unknown): string[] {
  const items = typeof value === 'string' ? value.split(',') : Array.isArray(value) ? value : [value];
  const colors: string[] = [];
  for (const item of items) {
    const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(typeof item === 'string' ? item.trim() : '');
    if (!hex) break;
    colors.push(`#${hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1]}`.toLowerCase());
  }
  if (colors.length !== items.length || colors.length < 1 || colors.length > PALETTE_MAX) {
    const shown = (typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value))).slice(0, 40);
    throw new RenderError(`palette must be 1 to ${PALETTE_MAX} hex colours such as 1f5fad,e0712c (#rgb or #rrggbb); got ${JSON.stringify(shown)}`, 'bad_palette');
  }
  return colors;
}

// What a dataset is painted with: the palette setting when there is one, else the theme's.
// The theme is checked either way, so a typo is never silent.
export function resolvePalette(settings: Record<string, unknown>, background: string): string[] {
  const themed = paletteFor(settings.theme, background);
  return settings.palette == null ? themed : readPalette(settings.palette);
}

// Registered in render.ts from src/fonts/plex.ts; weights 400 and 600 only. Skia
// takes one face per family and weight, so the latin-ext glyphs (Ł ž ş ő) live under
// a second family and every font string lists both: the stack falls through per glyph.
// A brand may put its own family first (see brand.ts); the bundled fonts stay behind it.
export { FONT_EXT, FONT_FAMILY, FONT_STACK };
const font = (size: number, weight?: string) => ({ family: fontStack(), size, ...(weight && { weight }) });

const LIGHT = { ink: '#15161a', muted: '#5b5d63', grid: '#e7e4dc', axis: '#c9c5ba', label: '#ffffff' };
const DARK = { ink: '#ecebe6', muted: '#a2a39d', grid: '#2c2e33', axis: '#45484e', label: '#111215' };

// The watermark label: paper with a hairline on light backgrounds, a light chip on
// dark ones. Opaque either way, so it reads on black, white and transparent.
const CHIP_LIGHT = { fill: '#f5f3ee', stroke: '#d6d2c6', text: '#15161a' };
const CHIP_DARK = { fill: '#ecebe6', stroke: '#ecebe6', text: '#15161a' };

const CARTESIAN = new Set(['bar', 'line', 'scatter', 'bubble']);
const ROUND = new Set(['pie', 'doughnut', 'polarArea']);

type Options = Record<string, any>;
type Ink = typeof LIGHT;

// #rgb, #rrggbb and rgb() backgrounds darker than mid-grey get light text.
export function isDark(background: string): boolean {
  const bg = background.trim().toLowerCase();
  if (bg === 'black') return true;
  let rgb: number[] | null = null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(bg);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const fn = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/.exec(bg);
  if (fn) rgb = fn.slice(1, 4).map(Number);
  if (!rgb) return false;
  const [r, g, b] = rgb.map((v) => v / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.45;
}

// The ink for a background: the theme's, with the brand's colours over it while a branded chart is drawn.
// The category axis line takes the brand's grid colour; the border between slices, its plot colour.
export function inkFor(background: string): Ink {
  const ink = isDark(background) ? DARK : LIGHT;
  const brand = activeBrand();
  if (!brand) return ink;
  return {
    ink: brand.text ?? ink.ink,
    muted: brand.muted ?? ink.muted,
    grid: brand.grid ?? ink.grid,
    axis: brand.grid ?? ink.axis,
    label: brand.plot ?? ink.label,
  };
}
export const chipFor = (background: string) => (isDark(background) ? CHIP_DARK : CHIP_LIGHT);

const isObject = (v: unknown): v is Options => !!v && typeof v === 'object' && !Array.isArray(v);

// The theme under the user's options: objects merge, anything else the user set wins.
export function underlay(base: Options, user: Options): Options {
  const out: Options = { ...base };
  for (const [key, value] of Object.entries(user)) {
    // Skipped, not copied: out['__proto__'] = x would re-prototype the copy, and as an own key it breaks Chart.js.
    if (key === '__proto__') continue;
    out[key] = isObject(value) && Object.hasOwn(base, key) && isObject(base[key]) ? underlay(base[key], value) : value;
  }
  return out;
}

// The margins of an image meant for an inbox or a chat: roomier than the default look.
const OUTPUT_PADDING = { right: 20, bottom: 12, left: 16 };

function themeOptions(type: string, options: Options, ink: Ink, named: boolean, output = false, datasets: unknown[] = []): Options {
  const horizontal = options.indexAxis === 'y';
  const subtitle = !!options.plugins?.subtitle?.display;
  const header = !!options.plugins?.title?.display || subtitle;
  const ticks = { color: ink.muted, font: font(12) };
  // grace leaves room above the tallest bar for the value drawn on top of it.
  const valueAxis = { grace: '8%', grid: { color: ink.grid, drawTicks: false }, border: { display: false }, ticks: { ...ticks, padding: 8, maxTicksLimit: 6 } };
  const categoryAxis = { grid: { display: false }, border: { color: ink.axis }, ticks };
  const base: Options = {
    // Room above for the last value a line labels, unless a header already gives it air.
    layout: { padding: output
      ? { top: type === 'line' && !header ? 28 : 16, ...OUTPUT_PADDING }
      : { top: type === 'line' && !header ? 24 : 12, right: 16, bottom: 8, left: 8 } },
    plugins: {
      legend: {
        display: ROUND.has(type) || named,
        position: ROUND.has(type) ? 'right' : 'top',
        align: 'start',
        labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8, boxHeight: 8, padding: 16, color: ink.muted, font: font(12) },
      },
      // A report header: a bold headline, a quieter line under it, then air before the chart.
      // Alone, the title keeps its air below: the tallest bar's value label sits there.
      title: { align: 'start', color: ink.ink, font: font(17, '600'), padding: { top: 0, bottom: subtitle ? 4 : 20 } },
      subtitle: { align: 'start', color: ink.muted, font: font(12), padding: { bottom: 16 } },
    },
    elements: {
      bar: { borderRadius: 4, borderSkipped: 'start', maxBarThickness: 48 },
      // Monotone on line charts: the smooth curve never swings past a point, so revenue that jumps
      // from 0 does not dip below 0 first. Radar keeps plain tension: monotone draws no radar lines.
      line: { tension: 0.35, ...(type === 'line' && { cubicInterpolationMode: 'monotone' }), borderWidth: 2.5 },
      // Lines hide their points (the last one is drawn per dataset below). A scatter chart is only
      // its points: at radius 0 it drew the axes and no data.
      point: { radius: type === 'scatter' ? 4 : 0, hitRadius: 0 },
      arc: { borderWidth: 2, borderColor: ink.label },
    },
  };
  if (CARTESIAN.has(type)) {
    base.scales = horizontal ? { x: valueAxis, y: categoryAxis } : { x: categoryAxis, y: valueAxis };
    if (type === 'scatter' || type === 'bubble') base.scales.x = valueAxis;
    // Datasets bound to their own axes (yAxisID: 'y1') leave the default axis unused:
    // themed, Chart.js would still draw it, empty. Style the axes the chart uses instead.
    const scales: Options = isObject(options.scales) ? options.scales : {};
    for (const axis of ['x', 'y'] as const) {
      const style = base.scales[axis];
      const series = datasets.filter(isObject);
      // No series yet: the default axes still draw the labels and the grid.
      const ids = new Set(series.length ? series.map((d) => (typeof d[`${axis}AxisID`] === 'string' ? d[`${axis}AxisID`] : axis)) : [axis]);
      // Chart.js decides an axis from its axis option first, then its id's first letter.
      for (const id of Object.keys(scales)) if (id !== '__proto__' && isObject(scales[id]) && (scales[id].axis ?? id[0]) === axis) ids.add(id);
      if (!ids.has(axis)) delete base.scales[axis];
      for (const id of ids) if (id !== 'x' && id !== 'y' && id !== 'r') base.scales[id] = style;
    }
  }
  if (type === 'doughnut') base.cutout = '62%';
  if (type === 'radar' || type === 'polarArea') {
    base.scales = { r: { grid: { color: ink.grid }, angleLines: { color: ink.grid }, pointLabels: { color: ink.muted, font: font(12) }, ticks: { display: false } } };
  }
  return base;
}

// A soft area under a single line, fading to nothing at the axis.
const areaFill = (color: string) => (context: ScriptableContext<'line'>) => {
  const { ctx, chartArea } = context.chart;
  if (!chartArea) return 'transparent';
  const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
  gradient.addColorStop(0, `${color}38`);
  gradient.addColorStop(1, `${color}00`);
  return gradient;
};

function themeDatasets(type: string, data: Options, colors: string[]): Options {
  const datasets: Options[] = Array.isArray(data.datasets) ? data.datasets : [];
  const single = datasets.length === 1;
  // Several series get a legend; one without a label would read "undefined" there.
  const named = (dataset: Options, i: number) =>
    !single && !ROUND.has(type) && dataset.label == null ? { ...dataset, label: `Series ${i + 1}` } : dataset;
  return {
    ...data,
    datasets: datasets.map((raw, i) => {
      if (!isObject(raw)) return raw;
      const dataset = named(raw, i);
      if (dataset.backgroundColor != null || dataset.borderColor != null) return dataset;
      const color = colors[i % colors.length];
      const points = Array.isArray(dataset.data) ? dataset.data.length : 0;
      if (ROUND.has(type)) return { backgroundColor: colors.slice(0, Math.max(points, 1)), ...dataset };
      if (type === 'line') {
        // Only the last value gets a dot: that's the number people read.
        const pointRadius = Array.from({ length: points }, (_, j) => (j === points - 1 ? 4 : 0));
        return { borderColor: color, backgroundColor: color, pointBackgroundColor: color, pointRadius, fill: single ? { target: 'origin', above: areaFill(color) } : false, ...dataset };
      }
      if (type === 'radar') return { borderColor: color, backgroundColor: `${color}26`, pointRadius: 0, ...dataset };
      return { backgroundColor: color, borderColor: color, ...dataset };
    }),
  };
}

// Numbers on the chart itself, so a reader in an inbox needs no tooltip:
// on top of bars when there are few, the last point of each line, the total
// inside a doughnut.
export const valuesPlugin: Plugin = {
  id: 'chartpngValues',
  afterDatasetsDraw(chart, _args, opts: { show?: boolean; color?: string; strong?: string }) {
    if (!opts.show) return;
    const { ctx } = chart;
    const type = (chart.config as { type?: string }).type;
    const format = (n: unknown) => (typeof n === 'number' ? n.toLocaleString('en') : '');
    ctx.save();
    ctx.font = `600 11px ${fontStack()}`;
    ctx.fillStyle = opts.color ?? LIGHT.muted;
    if (type === 'bar') {
      const horizontal = chart.options.indexAxis === 'y';
      const visible = chart.data.datasets.filter((_, i) => chart.isDatasetVisible(i));
      if (visible.length > 2 || (chart.data.labels?.length ?? 0) > 12) return ctx.restore();
      chart.data.datasets.forEach((dataset, i) => {
        // A line mixed into a bar chart is not a bar: its numbers would sit on the bars.
        if (!chart.isDatasetVisible(i) || chart.getDatasetMeta(i).type !== 'bar') return;
        chart.getDatasetMeta(i).data.forEach((bar, j) => {
          const { x, y } = bar.getProps(['x', 'y'], true);
          ctx.textAlign = horizontal ? 'left' : 'center';
          ctx.textBaseline = horizontal ? 'middle' : 'bottom';
          ctx.fillText(format(dataset.data[j]), horizontal ? x + 6 : x, horizontal ? y : y - 4);
        });
      });
    } else if (type === 'line') {
      chart.data.datasets.forEach((dataset, i) => {
        const points = chart.getDatasetMeta(i).data;
        const last = points[points.length - 1];
        if (!chart.isDatasetVisible(i) || !last) return;
        const { x, y } = last.getProps(['x', 'y'], true);
        ctx.fillStyle = (dataset.borderColor as string) ?? opts.color;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(format(dataset.data[dataset.data.length - 1]), x - 2, y - 8);
      });
    } else if (type === 'doughnut') {
      const arc = chart.getDatasetMeta(0).data[0];
      if (!arc) return ctx.restore();
      const { x, y } = arc.getProps(['x', 'y'], true);
      const total = (chart.data.datasets[0]?.data ?? []).reduce((sum: number, n) => sum + (typeof n === 'number' ? n : 0), 0);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = opts.strong ?? LIGHT.ink;
      ctx.font = `600 22px ${fontStack()}`;
      ctx.fillText(format(total), x, y);
    }
    ctx.restore();
  },
};

// Returns the config Chart.js draws: the user's config over the theme. output is true for the
// email and slack presets, which ask for roomier margins.
export function applyTheme(config: ChartConfig, background: string, output = false): Pick<ChartConfiguration, 'data'> & { options: Options } {
  const options: Options = isObject(config.options) ? config.options : {};
  const settings: Options = isObject(options.plugins?.chartpng) ? options.plugins.chartpng : {};
  if (settings.theme === false) return { data: config.data, options };
  const palette = resolvePalette(settings, background);
  const ink = inkFor(background);
  const datasets: unknown[] = Array.isArray(config.data?.datasets) ? config.data.datasets : [];
  // A legend only says something when a series has a name or there are several.
  const named = datasets.length > 1 || datasets.some((d) => isObject(d) && typeof d.label === 'string' && d.label !== '');
  const themed = underlay(themeOptions(config.type, options, ink, named, output, datasets), options);
  themed.plugins = { ...themed.plugins, chartpngValues: { show: settings.values !== false, color: ink.muted, strong: ink.ink } };
  return { data: themeDatasets(config.type, config.data as Options, palette) as ChartConfiguration['data'], options: themed };
}
