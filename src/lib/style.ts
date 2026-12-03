// theme=, palette= and preset= as request fields: the same settings as options.plugins.chartpng.theme,
// .palette and .preset, for callers that would rather not edit the config (a model writing a URL,
// a spreadsheet formula). The config wins: a setting it makes is never replaced by the request's.
// The output presets (email, slack) also decide the size, pixel ratio and background of the image.
import { readPresets } from './presets.ts';
import type { OutputPresetName } from './presets.ts';
import { paletteFor, readPalette } from './theme.ts';
import type { ChartConfig } from './render.ts';

// The request fields as text, the way they travel in a URL. Absent means not sent.
export interface StyleFields {
  theme?: string;
  palette?: string;
  preset?: string;
}

// Defaults an output preset gives to what the request did not send. Conventions, not limits of
// the clients: email shows 600 px wide drawn at twice that (the layout of the charts-in-email guide),
// slack the 800 x 400 of the charts-in-slack guide's image block. Slack's block documents no size.
export const OUTPUT_DEFAULTS: Record<OutputPresetName, { width: number; height: number; dpr: 1 | 2 }> = {
  email: { width: 600, height: 360, dpr: 2 },
  slack: { width: 800, height: 400, dpr: 2 },
};
// The smallest type an output preset leaves on the image, in CSS pixels.
export const OUTPUT_MIN_FONT = 11;

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

// The raw request values as text. A JSON body may send theme: false, and palette or preset as a list.
export function styleFields(raw: { theme?: unknown; palette?: unknown; preset?: unknown }): StyleFields {
  const fields: StyleFields = {};
  for (const name of ['theme', 'palette', 'preset'] as const) {
    const value = raw[name];
    if (value == null || value === '') continue;
    if (typeof value === 'string') fields[name] = value;
    else if (name === 'theme' && value === false) fields.theme = 'false';
    else fields[name] = Array.isArray(value) && name !== 'theme' ? value.join(',') : JSON.stringify(value);
  }
  return fields;
}

// Refuses a theme, palette or preset that does not exist or is not well formed.
export function checkStyle(fields: StyleFields): void {
  if (fields.theme !== undefined && fields.theme !== 'false') paletteFor(fields.theme, '#ffffff');
  if (fields.palette !== undefined) readPalette(fields.palette);
  if (fields.preset !== undefined) readPresets(fields.preset);
}

const settingsOf = (config: ChartConfig): Record<string, any> => {
  const settings = isObject(config.options) && isObject(config.options.plugins) ? config.options.plugins.chartpng : undefined;
  return isObject(settings) ? settings : {};
};

// The output preset in force: the config's, else the request's. A preset setting in the config
// that is not valid is left for the drawing to refuse, as it always has been.
export function outputPreset(config: ChartConfig, fields: StyleFields): OutputPresetName | undefined {
  let own: OutputPresetName | undefined;
  try {
    own = readPresets(settingsOf(config).preset).output;
  } catch {
    return undefined;
  }
  return own ?? (fields.preset === undefined ? undefined : readPresets(fields.preset).output);
}

// The config with the request's settings filled in under options.plugins.chartpng wherever the
// config made none. A report preset and an output preset are separate settings: the config's
// kpi leaves the request's email in force. The config given is not changed.
export function withStyle(config: ChartConfig, fields: StyleFields): ChartConfig {
  if (fields.theme === undefined && fields.palette === undefined && fields.preset === undefined) return config;
  const options = isObject(config.options) ? config.options : {};
  const plugins = isObject(options.plugins) ? options.plugins : {};
  const settings = settingsOf(config);
  const next: Record<string, unknown> = { ...settings };
  if (fields.theme !== undefined && settings.theme == null) next.theme = fields.theme === 'false' ? false : fields.theme;
  if (fields.palette !== undefined && settings.palette == null) next.palette = readPalette(fields.palette);
  if (fields.preset !== undefined) {
    const own = readPresets(settings.preset);
    const asked = readPresets(fields.preset);
    next.preset = [own.report ?? asked.report, own.output ?? asked.output].filter(Boolean).join(',');
  }
  return { ...config, options: { ...options, plugins: { ...plugins, chartpng: next } } };
}

// False for what draws with transparency: transparent, an empty value (the canvas ignores it),
// #rgba and #rrggbbaa with alpha below 1, and rgba(), hsla() or "/ alpha" forms with alpha below 1.
export function isOpaque(background: string): boolean {
  const bg = background.trim().toLowerCase();
  if (bg === '' || bg === 'transparent') return false;
  if (/^#[0-9a-f]{4}$/.test(bg)) return bg[4] === 'f';
  if (/^#[0-9a-f]{8}$/.test(bg)) return bg.slice(7) === 'ff';
  // Three components, then the alpha: rgb(0,0,0) has no alpha, its last 0 is the blue channel.
  const alpha = /^(?:rgb|hsl)a?\(\s*[^,\s/]+[\s,]+[^,\s/]+[\s,]+[^,\s/]+\s*[,/]\s*([0-9.]+)(%?)\s*\)$/.exec(bg);
  return !alpha || Number(alpha[1]) / (alpha[2] ? 100 : 1) >= 1;
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

// The options with every font size under the floor raised to it. A copy: the options given are
// not changed, and anything that is not a plain object or array is kept as it is.
export function floorFonts<T>(value: T, min = OUTPUT_MIN_FONT): T {
  if (Array.isArray(value)) return value.map((item) => floorFonts(item, min)) as T;
  if (!isPlain(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === '__proto__') continue; // Dropped: as an own key it would break Chart.js.
    const size = isPlain(child) ? child.size : undefined;
    const small = key === 'font' && (typeof size === 'number' || (typeof size === 'string' && size.trim() !== '')) && Number(size) < min;
    out[key] = floorFonts(small ? { ...(child as object), size: min } : child, min);
  }
  return out as T;
}
