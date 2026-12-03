// Repairs the near-JSON that language models write. Nothing here evaluates the
// config: text is scanned, then parsed by the strict JSON.parse, and function
// strings are dropped, never run.

// In the order of the X-ChartPNG-Fixes header.
export const FIX_CODES = [
  'trailing_comma',
  'code_fence',
  'single_quotes',
  'unquoted_keys',
  'double_encoded',
  'function_string',
  'missing_type',
  'v2_scales',
  'v2_plugins',
  'v2_datasets',
  'v2_defaults',
] as const;
export type FixCode = (typeof FIX_CODES)[number];

// How many times a config can be a JSON string inside a JSON string.
const MAX_ENCODINGS = 2;

function tryParse(text: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return null;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

// The text inside a ``` fence, with an optional language tag; prose around it is ignored.
function unfence(text: string, fixes: Set<FixCode>): string {
  const open = text.indexOf('```');
  if (open < 0) return text;
  fixes.add('code_fence');
  let body = text.slice(open + 3);
  const tagLine = /^[A-Za-z0-9_-]*[ \t]*\r?\n/.exec(body) ?? /^(?:jsonc?|json5|javascript|js)[ \t]+/i.exec(body);
  if (tagLine) body = body.slice(tagLine[0].length);
  const close = body.indexOf('```');
  return (close < 0 ? body : body.slice(0, close)).trim();
}

// Index just past the closing quote of the string that starts at `start`.
function stringEnd(text: string, start: number): number {
  const quote = text[start];
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === quote) return i + 1;
    else i++;
  }
  return text.length;
}

// A 'single quoted' string as a JSON string. An unterminated one stays open so JSON.parse rejects it.
function doubleQuoted(text: string, start: number): { json: string; end: number } {
  let body = '';
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '\\' && i + 1 < text.length) {
      body += text[i + 1] === "'" ? "'" : ch + text[i + 1];
      i += 2;
    } else if (ch === "'") {
      return { json: `"${body}"`, end: i + 1 };
    } else {
      body += ch === '"' ? '\\"' : ch;
      i++;
    }
  }
  return { json: `"${body}`, end: text.length };
}

const WHITESPACE = /\s/;
const BARE_TOKEN = /[A-Za-z0-9_$.+-]/;

function nextNonSpace(text: string, from: number): number {
  let i = from;
  while (i < text.length && WHITESPACE.test(text[i]!)) i++;
  return i;
}

// One pass that respects strings: commas, quotes and colons inside them are never touched.
function scan(text: string, fixes: Set<FixCode>): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === '"') {
      const end = stringEnd(text, i);
      out += text.slice(i, end);
      i = end;
    } else if (ch === "'") {
      const { json, end } = doubleQuoted(text, i);
      fixes.add('single_quotes');
      out += json;
      i = end;
    } else if (ch === ',') {
      const next = text[nextNonSpace(text, i + 1)];
      if (next === '}' || next === ']') fixes.add('trailing_comma');
      else out += ch;
      i++;
    } else if (BARE_TOKEN.test(ch)) {
      let end = i + 1;
      while (end < text.length && BARE_TOKEN.test(text[end]!)) end++;
      const token = text.slice(i, end);
      if (text[nextNonSpace(text, end)] === ':') {
        fixes.add('unquoted_keys');
        out += JSON.stringify(token);
      } else {
        out += token;
      }
      i = end;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

// Strict parse first; only when it fails does the text get repaired. A JSON
// string holding a config is decoded again, up to MAX_ENCODINGS times.
function parseLoose(text: string, fixes: Set<FixCode>, level = 0): { value: unknown } | null {
  let parsed = tryParse(text);
  if (!parsed) {
    const found = new Set<FixCode>();
    parsed = tryParse(scan(unfence(text, found), found));
    if (!parsed) return null;
    for (const code of found) fixes.add(code);
  }
  if (typeof parsed.value === 'string' && level < MAX_ENCODINGS) {
    const inner = new Set<FixCode>();
    const decoded = parseLoose(parsed.value, inner, level + 1);
    if (decoded && isObject(decoded.value)) {
      for (const code of inner) fixes.add(code);
      fixes.add('double_encoded');
      return decoded;
    }
  }
  return parsed;
}

// "function(v) { ... }", "async function name(a) { ... }", "(v) => v + '%'" and
// "v => v * 2". An arrow only counts as code when its body reads as a JS
// expression (using a parameter, or with operators or calls), so labels like "Plan => Plan, ok",
// "Precio => Precio final" or "(Antes) => Después" stay labels.
// No two adjacent quantifiers here can match the same character (the star, the name and the
// spaces are separated by literals), so a failed match is linear: 'function' + 20000 spaces + 'x'
// used to backtrack cubically.
const FUNCTION_SOURCE = /^(?:async\s+)?function\b\s*(?:\*\s*)?(?:[\w$]+\s*)?\([^)]*\)\s*\{/;
// Only the head of an arrow, for strings too long to read the body of.
const ARROW_HEAD = /^(?:async\s*)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\S/;
// The arrow body checks (STRING_LITERAL retries from every quote of an unterminated string, so it
// is quadratic) run only up to this many characters. Real callbacks are a line or two; 2048 keeps
// the worst case near 4 million steps, and the 16 KB config cap bounds anything above it.
const MAX_CODE_CHECK = 2048;
const ARROW = /^(?:async\s*)?(?:\(([^()]*)\)|([A-Za-z_$][\w$]*))\s*=>\s*(\S[\s\S]*)$/;
const PARAMS = /^[\w$\s,.{}[\]=:]*$/;
const STRING_LITERAL = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const EXPRESSION_CHARS = /^[\w$\s.+\-*/%?:<>=!&|()[\]{},]*$/;
const OPERATOR_WORDS = /(?<![\w$])(?:return|typeof|new|await|void|in|instanceof|delete)(?![\w$])/g;

function hasWord(text: string, word: string): boolean {
  return new RegExp(`(?<![\\w$])${word.replace(/\$/g, '\\$')}(?![\\w$])`).test(text);
}

// Outside quotes, a body may hold identifiers, numbers and operators, but two
// words in a row ("Precio final") or a top-level comma make it prose.
function readsAsExpression(body: string): boolean {
  const bare = body.replace(STRING_LITERAL, 'S');
  if (!EXPRESSION_CHARS.test(bare)) return false;
  const spaced = bare.replace(OPERATOR_WORDS, '+');
  if (/[\w$]\s+[\w$]/.test(spaced)) return false;
  let depth = 0;
  for (const char of spaced) {
    if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') depth--;
    else if (char === ',' && depth === 0) return false;
  }
  return true;
}

function isArrowSource(source: string): boolean {
  const arrow = ARROW.exec(source);
  if (!arrow) return false;
  const parens = arrow[1] !== undefined;
  if (parens && !PARAMS.test(arrow[1]!)) return false;
  const body = arrow[3]!.trim();
  if (body.startsWith('{')) return body.endsWith('}');
  if (!readsAsExpression(body)) return false;
  const names = (parens ? arrow[1]! : arrow[2]!).match(/[A-Za-z_$][\w$]*/g) ?? [];
  if (names.length === 0) return !/^[A-Za-z_$][\w$]*$/.test(body);
  if (names.some((name) => hasWord(body, name))) return true;
  return /[^\w$\s]/.test(body.replace(STRING_LITERAL, 'S'));
}

export function isFunctionSource(text: string): boolean {
  const source = text.trim();
  if (FUNCTION_SOURCE.test(source)) return true;
  // Too long to judge its body: an arrow head is treated as code, which is the safe side, since
  // code strings are dropped and a label this long is not a real case.
  if (source.length > MAX_CODE_CHECK) return ARROW_HEAD.test(source);
  return isArrowSource(source);
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

// Keys removed at any depth, whatever their value. JSON.parse makes '__proto__' an own key, which
// downstream merges and Chart.js would treat as a scale or option name. The other four are
// Chart.js resolver descriptors, read from every option scope: a _fallback string is kept for the
// life of the process (keyResolvers is never evicted), and two _fallback keys that point at each
// other send the resolver round a loop that never ends. None of them belongs in a request.
const DROPPED_KEYS = new Set(['__proto__', '_fallback', '_scriptable', '_indexable', '_allKeys']);

// Object keys whose value is a function string are removed, at any depth. The
// input is never changed: only the objects on a changed path are copied.
// Arrays are left alone: a string in an array is a label, not a callback.
function dropFunctionStrings(node: unknown, depth: number, maxDepth: number, found: { any: boolean }): unknown {
  if (!node || typeof node !== 'object' || depth > maxDepth) return node;
  if (Array.isArray(node)) {
    let copy: unknown[] | undefined;
    node.forEach((item, index) => {
      const next = dropFunctionStrings(item, depth + 1, maxDepth, found);
      if (next !== item) (copy ??= [...node])[index] = next;
    });
    return copy ?? node;
  }
  let copy: Record<string, unknown> | undefined;
  for (const [key, child] of Object.entries(node)) {
    if (DROPPED_KEYS.has(key)) {
      copy ??= { ...node };
      delete copy[key];
      continue;
    }
    if (typeof child === 'string' && isFunctionSource(child)) {
      copy ??= { ...node };
      delete copy[key];
      found.any = true;
      continue;
    }
    const next = dropFunctionStrings(child, depth + 1, maxDepth, found);
    if (next !== child) setOwn((copy ??= { ...node }), key, next);
  }
  return copy ?? node;
}

// Chart.js v2 options, the kind QuickChart's default version takes, renamed as
// the Chart.js v3 migration guide says. Nothing is translated when the v4 key
// is already there, and a v4 key inside an axis always wins over its v2 spelling.
const CARTESIAN_TYPES = new Set(['bar', 'line', 'scatter', 'bubble']);
// Axis types the renderer can draw; a time axis needs a date adapter it does not have.
const SCALE_TYPES = new Set(['category', 'linear', 'logarithmic']);
const V2_AXIS_KEYS = new Set(['gridLines', 'scaleLabel', 'ticks', 'id']);
const TICK_TO_SCALE = ['beginAtZero', 'min', 'max', 'suggestedMin', 'suggestedMax', 'reverse'];
const V2_AXES = [['xAxes', 'x', 'xAxisID'], ['yAxes', 'y', 'yAxisID']] as const;
const V2_PLUGINS = [['legend', 'legend'], ['title', 'title'], ['tooltips', 'tooltip']] as const;

// fontColor, fontFamily, fontSize, fontStyle and lineHeight of a v2 text option as
// color and font.{family,size,style,weight,lineHeight}, the shape Chart.js 3 and
// later read (https://www.chartjs.org/docs/latest/general/fonts.html). fontStyle
// was a CSS font shorthand ('bold', 'italic', 'bold italic'); in v4 the weight and
// the style are two options. A v4 key already there wins, and a v2 value of the
// wrong type is left where it is, as Chart.js 4 ignored it before.
const FONT_WEIGHT = /^(bold|bolder|lighter|[1-9]00)$/;
const FONT_STYLE = /^(italic|oblique)$/;
function translateFont(node: Record<string, unknown>): Record<string, unknown> {
  if (!('fontColor' in node || 'fontFamily' in node || 'fontSize' in node || 'fontStyle' in node || 'lineHeight' in node)) return node;
  const out: Record<string, unknown> = { ...node };
  const font: Record<string, unknown> = isObject(node.font) ? { ...node.font } : {};
  const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  const setFont = (key: string, value: unknown) => {
    if (!(key in font)) setOwn(font, key, value);
  };
  if (typeof node.fontColor === 'string') {
    if (!('color' in node)) setOwn(out, 'color', node.fontColor);
    delete out.fontColor;
  }
  if (typeof node.fontFamily === 'string') {
    setFont('family', node.fontFamily);
    delete out.fontFamily;
  }
  if (finite(node.fontSize)) {
    setFont('size', node.fontSize);
    delete out.fontSize;
  }
  if (finite(node.lineHeight) || typeof node.lineHeight === 'string') {
    setFont('lineHeight', node.lineHeight);
    delete out.lineHeight;
  }
  if (typeof node.fontStyle === 'string') {
    const words = node.fontStyle.trim().split(/\s+/);
    if (words.every((word) => word === 'normal' || FONT_WEIGHT.test(word) || FONT_STYLE.test(word))) {
      for (const word of words) {
        if (FONT_WEIGHT.test(word)) setFont('weight', word);
        else if (FONT_STYLE.test(word)) setFont('style', word);
      }
      delete out.fontStyle;
    }
  }
  if (Object.keys(font).length) setOwn(out, 'font', font);
  return out;
}

function translateAxis(axis: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(axis)) if (!V2_AXIS_KEYS.has(key)) setOwn(out, key, value);
  const put = (key: string, value: unknown) => {
    if (value !== undefined && !(key in axis)) setOwn(out, key, value);
  };
  // gridLines.drawBorder is border.display in Chart.js 4 (v4 migration guide).
  if (isObject(axis.gridLines) && typeof axis.gridLines.drawBorder === 'boolean') {
    const { drawBorder, ...grid } = axis.gridLines;
    if (Object.keys(grid).length) put('grid', grid);
    put('border', isObject(axis.border) ? { display: drawBorder, ...axis.border } : { display: drawBorder });
  } else {
    put('grid', axis.gridLines);
  }
  if (isObject(axis.scaleLabel)) {
    const { labelString, ...title } = axis.scaleLabel;
    put('title', translateFont(labelString === undefined ? title : { ...title, text: labelString }));
  }
  if (isObject(axis.ticks)) {
    const ticks = { ...axis.ticks };
    for (const key of TICK_TO_SCALE) {
      put(key, ticks[key]);
      delete ticks[key];
    }
    const font = translateFont(ticks);
    if (Object.keys(font).length) setOwn(out, 'ticks', font);
  }
  return out;
}

// Chart.js 4 ignores a v2 axis, so an axis is only translated when the v4 one
// draws: grid and title must be objects, a callback can only be a function
// (function strings are already gone), and a limit past the range guard would
// turn a chart that renders into a 400.
const LIMIT_KEYS = ['min', 'max', 'suggestedMin', 'suggestedMax'];
function drawsInV4(axis: Record<string, unknown>): boolean {
  if (axis.gridLines !== undefined && !isObject(axis.gridLines)) return false;
  if (axis.title === null) return false;
  const ticks = isObject(axis.ticks) ? axis.ticks : {};
  if (typeof ticks.callback === 'string') return false;
  return LIMIT_KEYS.every((key) => {
    const value = ticks[key];
    if (typeof value !== 'number' && typeof value !== 'string') return true;
    const number = Number(value);
    return Number.isNaN(number) || Math.abs(number) <= 1e300;
  });
}

// Several axes in one list, each with its own id: scales[id] for every one. Done
// only when nothing can be left pointing at the wrong axis: every axis has a
// distinct id that is free in scales, every dataset that names an axis names one
// of these, and a dataset that names none lands on an axis called x or y, the
// first one, as it did in v2. A v4 axis takes its direction from the first letter
// of its id, so `axis` is written when the id does not start with x or y.
function translateAxisList(list: unknown[], id: string, ref: string, scales: Record<string, unknown>, datasets: unknown[]): Record<string, unknown> | null {
  const axes = list.filter(isObject);
  if (axes.length !== list.length) return null;
  const ids = axes.map((axis) => axis.id);
  if (!ids.every((name): name is string => typeof name === 'string' && name !== '' && !(name in scales))) return null;
  if (new Set(ids).size !== ids.length) return null;
  if (!axes.every((axis) => (axis.type === undefined || SCALE_TYPES.has(axis.type as string)) && (axis.ticks === undefined || isObject(axis.ticks)) && drawsInV4(axis))) return null;
  for (const dataset of datasets) {
    if (!isObject(dataset)) continue;
    if (dataset[ref] === undefined ? ids[0] !== id : !ids.includes(dataset[ref] as string)) return null;
  }
  const out: Record<string, unknown> = { ...scales };
  delete out[id === 'x' ? 'xAxes' : 'yAxes'];
  for (const axis of axes) {
    const translated = translateAxis(axis);
    if (!(axis.id as string).startsWith(id) && !('axis' in translated)) setOwn(translated, 'axis', id);
    setOwn(out, axis.id as string, translated);
  }
  return out;
}

// An axis keyed x or y that still carries a v2 gridLines or scaleLabel: the config
// mixes the two spellings. Chart.js 4 ignores both keys, so they are renamed in place.
function translateKeyedAxes(scales: Record<string, unknown>): Record<string, unknown> | null {
  let out: Record<string, unknown> | null = null;
  for (const id of ['x', 'y']) {
    const axis = scales[id];
    if (!isObject(axis) || !('gridLines' in axis || 'scaleLabel' in axis)) continue;
    if (axis.ticks !== undefined && !isObject(axis.ticks)) continue;
    if (!drawsInV4(axis)) continue;
    out ??= { ...scales };
    setOwn(out, id, translateAxis(axis));
  }
  return out;
}

// scales.xAxes[0]/yAxes[0] as scales.x/y. A list with several axes goes to
// translateAxisList; an axis type the renderer lacks, or a dataset that names a
// single axis by id, is left as it came.
function translateScales(scales: Record<string, unknown>, datasets: unknown[]): Record<string, unknown> | null {
  let out: Record<string, unknown> | null = null;
  for (const [legacy, id, ref] of V2_AXES) {
    const list = scales[legacy];
    if (!Array.isArray(list) || id in scales) continue;
    if (list.length > 1) {
      const translated = translateAxisList(list, id, ref, out ?? scales, datasets);
      if (translated) out = translated;
      continue;
    }
    if (list.length !== 1 || !isObject(list[0])) continue;
    const axis = list[0];
    if (axis.type !== undefined && !SCALE_TYPES.has(axis.type as string)) continue;
    if (axis.ticks !== undefined && !isObject(axis.ticks)) continue;
    if (!drawsInV4(axis)) continue;
    if (datasets.some((dataset) => isObject(dataset) && dataset[ref] !== undefined)) continue;
    out ??= { ...scales };
    delete out[legacy];
    setOwn(out, id, translateAxis(axis));
  }
  const keyed = translateKeyedAxes(out ?? scales);
  return keyed ?? out;
}

// options.legend, title and tooltips as options.plugins.legend, title and tooltip.
// The text options inside move to color and font as well.
function translatePlugins(options: Record<string, unknown>): Record<string, unknown> | null {
  if (options.plugins !== undefined && !isObject(options.plugins)) return null;
  const plugins: Record<string, unknown> = { ...options.plugins };
  let out: Record<string, unknown> | null = null;
  for (const [legacy, id] of V2_PLUGINS) {
    const value = options[legacy];
    if (!isObject(value) || id in plugins) continue;
    out ??= { ...options };
    delete out[legacy];
    let moved: Record<string, unknown> = value;
    if (id === 'title') moved = translateFont(moved);
    if (id === 'legend' && isObject(moved.labels)) moved = { ...moved, labels: translateFont(moved.labels) };
    setOwn(plugins, id, moved);
  }
  if (out) out.plugins = plugins;
  return out;
}

// The dataset option steppedLine is stepped in Chart.js 3 and later, with the same values.
function translateDatasets(data: Record<string, unknown>): Record<string, unknown> | null {
  if (!Array.isArray(data.datasets)) return null;
  const stepped = (value: unknown) => typeof value === 'boolean' || value === 'before' || value === 'after' || value === 'middle';
  if (!data.datasets.some((dataset) => isObject(dataset) && 'steppedLine' in dataset && !('stepped' in dataset) && stepped(dataset.steppedLine))) return null;
  const datasets = data.datasets.map((dataset) => {
    if (!isObject(dataset) || !('steppedLine' in dataset) || 'stepped' in dataset || !stepped(dataset.steppedLine)) return dataset;
    const { steppedLine, ...rest } = dataset;
    return { ...rest, stepped: steppedLine };
  });
  return { ...data, datasets };
}

// Chart.js 2 filled the area under a line by default, Chart.js 3 and later do not
// ("elements.line.fill default changed from true to false" in the v3 guide). On a
// config that is v2 for certain, because another v2 option was translated, a line
// dataset that does not say fill gets the v2 default back through
// options.elements.line.fill. A fill the config sets, on a dataset or there, wins.
function restoreLineFill(config: Record<string, unknown>): Record<string, unknown> | null {
  const datasets = isObject(config.data) && Array.isArray(config.data.datasets) ? config.data.datasets : [];
  const line = (dataset: unknown) => isObject(dataset) && (dataset.type ?? config.type) === 'line';
  if (!datasets.some((dataset) => line(dataset) && !('fill' in (dataset as Record<string, unknown>)))) return null;
  const options = isObject(config.options) ? config.options : {};
  if (options.elements !== undefined && !isObject(options.elements)) return null;
  const elements = isObject(options.elements) ? options.elements : {};
  if (elements.line !== undefined && !isObject(elements.line)) return null;
  const lineElement = isObject(elements.line) ? elements.line : {};
  if ('fill' in lineElement) return null;
  return { ...config, options: { ...options, elements: { ...elements, line: { ...lineElement, fill: true } } } };
}

// Scales are only translated for cartesian charts: Chart.js 4 ignores the v2
// arrays on a pie or radar, and a scales.y there would draw an axis over it.
function translateV2(config: Record<string, unknown>, fixes: Set<FixCode>): Record<string, unknown> {
  let out = config;
  if (isObject(out.data)) {
    const data = translateDatasets(out.data);
    if (data) {
      out = { ...out, data };
      fixes.add('v2_datasets');
    }
  }
  // A v4 config with a stray gridLines on scales.y is not v2 for certain; the axis lists,
  // the moved plugins and the dataset keys are, and only they restore v2's line fill.
  let v2ForCertain = fixes.has('v2_datasets');
  if (isObject(out.options)) {
    let options = out.options;
    if (CARTESIAN_TYPES.has(out.type as string) && isObject(options.scales)) {
      const datasets = isObject(out.data) && Array.isArray(out.data.datasets) ? out.data.datasets : [];
      const scales = translateScales(options.scales, datasets);
      if (scales) {
        if (['xAxes', 'yAxes'].some((key) => key in (options.scales as object) && !(key in scales))) v2ForCertain = true;
        options = { ...options, scales };
        fixes.add('v2_scales');
      }
    }
    const moved = translatePlugins(options);
    if (moved) {
      options = moved;
      fixes.add('v2_plugins');
      v2ForCertain = true;
    }
    if (options !== out.options) out = { ...out, options };
  }
  if (v2ForCertain) {
    const filled = restoreLineFill(out);
    if (filled) {
      out = filled;
      fixes.add('v2_defaults');
    }
  }
  return out;
}

export interface Repaired {
  config: unknown;
  fixes: FixCode[];
}

// The raw `c` (a string, or an object from a POST body) as a config object plus
// the codes of what was fixed. Null when a string can't be turned into valid JSON.
// Validation (type, data, limits) stays with the caller and runs after this.
export function repairConfig(c: unknown, maxDepth: number): Repaired | null {
  const fixes = new Set<FixCode>();
  let config = c;
  if (typeof c === 'string') {
    const parsed = parseLoose(c, fixes);
    if (!parsed) return null;
    config = parsed.value;
  }
  if (isObject(config)) {
    const found = { any: false };
    config = dropFunctionStrings(config, 0, maxDepth, found);
    if (found.any) fixes.add('function_string');
    let object = config as Record<string, unknown>;
    const data = object.data;
    if (object.type === undefined && isObject(data) && Array.isArray(data.datasets)) {
      object = { type: 'bar', ...object };
      fixes.add('missing_type');
    }
    config = translateV2(object, fixes);
  }
  return { config, fixes: FIX_CODES.filter((code) => fixes.has(code)) };
}
