// Text drawn on a chart from pure JSON: a label by each point (chartjs-plugin-datalabels), lines,
// boxes and captions on the plot (chartjs-plugin-annotation), and the text of chosen ticks
// (ticks.labels). A config is data, so each of the three is closed against code: no function
// reaches either plugin, no annotation takes an image or an event handler, and every count has a cap.
import { RenderError } from './errors.ts';
import { Chart } from 'chart.js';
import Annotation from 'chartjs-plugin-annotation';
import DataLabels from 'chartjs-plugin-datalabels';
import { FONT_STACK, inkFor } from './theme.ts';

export const LABEL_LIMITS = {
  // options.plugins.annotation.annotations: lines, boxes and captions on one chart.
  maxAnnotations: 50,
  // ticks.labels: the ticks of one scale.
  maxTickLabels: 50,
  // datalabels.labels: the named label sets one dataset draws on each point.
  maxLabelSets: 4,
};

type Json = Record<string, any>;
const isObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);

// The plugin's own formatter reads a point's `label`, then `r`, then a list of its keys. This one
// is the same when a point has a label and leaves everything else to the plugin's formatter, so a
// config never carries a function: the text of a label is data on the point.
const pluginFormatter = DataLabels.defaults?.formatter as ((value: unknown, context: unknown) => unknown) | undefined;
function formatter(value: unknown, context: unknown): unknown {
  if (isObject(value) && value.label !== null && value.label !== undefined) return value.label;
  return pluginFormatter ? pluginFormatter(value, context) : value;
}

// Registers both plugins and draws nothing until a config turns them on: datalabels with display
// false (a dataset or options.plugins.datalabels sets it true), annotation with no annotations.
export function registerLabelPlugins(): void {
  Chart.register(DataLabels, Annotation);
  const defaults = Chart.defaults.plugins.datalabels as Json;
  defaults.display = false;
  defaults.formatter = formatter;
}

// --- checks on the config as it arrives (parseRequest) ---

const EVENT_KEYS = new Set([
  'click', 'dblclick', 'enter', 'leave', 'move', 'mousedown', 'mouseup', 'mousemove', 'mouseenter', 'mouseleave',
  'mouseover', 'mouseout', 'touchstart', 'touchmove', 'touchend', 'listeners', 'events',
]);
const MEDIA_KEYS = new Set(['image', 'canvas', 'src', 'drawImage']);

function walkAnnotation(node: unknown, path: string, depth: number): void {
  if (!node || typeof node !== 'object' || depth > 8) return;
  if (Array.isArray(node)) {
    node.forEach((child, i) => walkAnnotation(child, `${path}[${i}]`, depth + 1));
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    const here = `${path}.${key.slice(0, 40)}`;
    if (EVENT_KEYS.has(key.toLowerCase()) || /^on[A-Z]/.test(key)) {
      throw new RenderError(`annotation option ${here} is an event handler, which ChartPNG does not run`, 'annotation_event');
    }
    if (MEDIA_KEYS.has(key)) throw new RenderError(`annotation option ${here} is an image, which ChartPNG does not draw`, 'annotation_content');
    if (key === 'content' && !(typeof child === 'string' || (Array.isArray(child) && child.every((line) => typeof line === 'string')))) {
      throw new RenderError(`annotation content ${here} must be text: a string or a list of strings`, 'annotation_content');
    }
    walkAnnotation(child, here, depth + 1);
  }
}

// options.plugins.annotation as sent: at most maxAnnotations, each an object, text only, no handlers.
export function checkAnnotations(options: unknown): void {
  const plugins = isObject(options) ? options.plugins : undefined;
  const annotation = isObject(plugins) ? plugins.annotation : undefined;
  if (annotation === undefined || annotation === false) return;
  const path = 'options.plugins.annotation';
  if (!isObject(annotation)) throw new RenderError(`${path} must be an object`, 'annotation');
  walkAnnotation(annotation, path, 0);
  const list = annotation.annotations;
  if (list === undefined) return;
  if (!Array.isArray(list) && !isObject(list)) throw new RenderError(`${path}.annotations must be a list or an object`, 'annotation');
  const entries = Object.values(list);
  if (entries.length > LABEL_LIMITS.maxAnnotations) {
    throw new RenderError(`${path} takes at most ${LABEL_LIMITS.maxAnnotations} annotations`, 'annotation_limit');
  }
  if (entries.some((entry) => !isObject(entry))) throw new RenderError(`every item of ${path}.annotations must be an object`, 'annotation');
}

// A ticks object as sent: labels maps at most maxTickLabels numbers to text.
export function checkTickLabels(ticks: Json): void {
  if (ticks.labels === undefined) return;
  const labels = ticks.labels;
  if (!isObject(labels)) throw new RenderError('ticks.labels must map numbers to text, as { "0": "0", "1.7": "+50 %" }', 'tick_labels');
  const entries = Object.entries(labels);
  if (entries.length > LABEL_LIMITS.maxTickLabels) throw new RenderError(`ticks.labels takes at most ${LABEL_LIMITS.maxTickLabels} entries`, 'tick_labels');
  for (const [key, text] of entries) {
    if (key.trim() === '' || !Number.isFinite(Number(key)) || typeof text !== 'string') {
      throw new RenderError('ticks.labels must map numbers to text, as { "0": "0", "1.7": "+50 %" }', 'tick_labels');
    }
  }
}

// The map the scale draws: value to text, in value order.
export function tickLabelMap(labels: Json): Map<number, string> {
  return new Map(Object.entries(labels).map(([key, text]): [number, string] => [Number(key), String(text)]).sort((a, b) => a[0] - b[0]));
}

// --- the options Chart.js is given (layOut) ---

// Sizes a label or an annotation may ask for are held to the canvas diagonal, as element sizes are.
const SIZE_NAME = /(size|radius|width|height|padding|adjust|blur|offset|length|margin|lineheight|thickness|dash|sides|top|bottom|left|right)$/i;

function clampMagnitude(value: unknown, bound: number): unknown {
  if (Array.isArray(value)) return value.map((item) => clampMagnitude(item, bound));
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  return Number.isNaN(n) || Math.abs(n) <= bound ? value : Math.sign(n) * bound;
}

// A copy with every size-like number clamped and the keys of `drop` removed, at any depth.
function tame(tree: unknown, bound: number, drop: ReadonlySet<string>, depth = 0): any {
  if (Array.isArray(tree)) return tree.map((item) => tame(item, bound, drop, depth + 1));
  if (!isObject(tree) || depth > 12) return tree;
  const copy: Json = {};
  for (const [key, value] of Object.entries(tree)) {
    if (drop.has(key)) continue;
    const plain = value === null || typeof value !== 'object' || (Array.isArray(value) && value.every((item) => typeof item !== 'object'));
    copy[key] = SIZE_NAME.test(key) && plain ? clampMagnitude(value, bound) : tame(value, bound, drop, depth + 1);
  }
  return copy;
}

// A formatter or a listener written in a config would be a string, never a function; it is dropped so
// the engine's formatter is the one in force.
const DATALABEL_DROP = new Set(['formatter', 'listeners']);

function labelSets(config: Json, where: string): Json {
  if (!isObject(config.labels)) return config;
  if (Object.keys(config.labels).length > LABEL_LIMITS.maxLabelSets) {
    throw new RenderError(`${where}.labels takes at most ${LABEL_LIMITS.maxLabelSets} label sets`, 'datalabels');
  }
  return config;
}

// A dataset's own datalabels option, or undefined when it has none.
export function datasetLabels(value: unknown, bound: number): unknown {
  if (!isObject(value)) return value;
  return labelSets(tame(value, bound, DATALABEL_DROP), 'datasets[].datalabels');
}

// options.plugins.datalabels: the engine's look under whatever the config set. display is false until
// the config says otherwise; ink follows the background; the font is the engine's.
export function pluginDatalabels(value: unknown, background: string, bound: number): unknown {
  if (value === false) return value;
  const user = isObject(value) ? labelSets(tame(value, bound, DATALABEL_DROP), 'options.plugins.datalabels') : {};
  const base = { display: false, color: inkFor(background).ink };
  return { ...base, ...user, font: { family: FONT_STACK, size: 11, weight: 600, ...(isObject(user.font) ? user.font : {}) } };
}

// options.plugins.annotation, normalised: the annotations as a list (their names are not kept, as
// Chart.js keeps option names), sizes held to the bound, and a scale id renamed as renameScales did.
export function pluginAnnotation(value: unknown, bound: number, scaleNames: ReadonlyMap<string, string>): unknown {
  if (!isObject(value)) return value;
  const tamed = tame(value, bound, new Set());
  if (tamed.annotations === undefined) return tamed;
  const rename = (annotation: Json): Json => {
    const copy = { ...annotation };
    for (const field of ['scaleID', 'xScaleID', 'yScaleID']) {
      const name = typeof copy[field] === 'string' ? scaleNames.get(copy[field]) : undefined;
      if (name) copy[field] = name;
    }
    return copy;
  };
  return { ...tamed, annotations: Object.values(tamed.annotations as Json).map((annotation) => rename(annotation as Json)) };
}
