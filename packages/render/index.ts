// The public entry of @chartpng/render. The engine is the same source the hosted
// service draws with (src/lib), called the way src/pages/chart.ts calls it:
// parseRequest, then renderPng. The service decides the watermark; here none is passed.
import { LIMITS, parseRequest, renderPng, RenderError } from '../../src/lib/render.ts';
import type { ChartConfig } from '../../src/lib/render.ts';
import { FIX_CODES, repairConfig } from '../../src/lib/repair.ts';
import type { FixCode } from '../../src/lib/repair.ts';
import { OUTPUT_PRESET_NAMES, PRESET_NAMES } from '../../src/lib/presets.ts';
import { allowFamily, availableFamilies, checkRegistrable } from '../../src/lib/brand.ts';
import type { Brand } from '../../src/lib/brand.ts';
import { THEME_NAMES } from '../../src/lib/theme.ts';
import { GlobalFonts } from '@napi-rs/canvas';
import { parseTable, TABLE_CHART_TYPES, TABLE_MAX_ROWS, tableChartUrl } from '../../src/lib/table-chart.ts';
import type { TableChartType } from '../../src/lib/table-chart.ts';

export { FIX_CODES, LIMITS, OUTPUT_PRESET_NAMES, PRESET_NAMES, RenderError, THEME_NAMES, TABLE_MAX_ROWS };
export type { Brand, ChartConfig, FixCode, TableChartType };

/**
 * Registers a font for this process, so a config can name its family in
 * options.plugins.chartpng.brand.font. Call it from your own code, once per font file (one call
 * per weight: a regular and a semibold of the same family share the name). A config can never
 * register a font, and can only name a family registered here or the bundled IBM Plex Sans.
 * `source` is an absolute path to a .ttf, .otf, .woff or .woff2 file, or the file's bytes.
 * Throws RenderError with code 'bad_font' when the name is not valid, is a bundled family, or
 * the file is not a font.
 */
export function registerFont(source: string | Uint8Array, family: string): void {
  checkRegistrable(family);
  const loaded = typeof source === 'string' ? GlobalFonts.registerFromPath(source, family) : GlobalFonts.register(Buffer.from(source), family);
  if (!loaded) throw new RenderError(`could not read ${typeof source === 'string' ? JSON.stringify(source.slice(0, 80)) : 'the given bytes'} as a font file`, 'bad_font');
  allowFamily(family);
}

/** The font families a brand may name in this process: IBM Plex Sans and the ones registerFont added. */
export const fontFamilies = (): string[] => availableFamilies();

/** The chart types a table can be drawn as. */
export const TABLE_TYPES: TableChartType[] = TABLE_CHART_TYPES.map((t) => t.id);

export interface RenderOptions {
  /** Logical width in pixels, 50 to 2000. Default 600. */
  width?: number;
  /** Logical height in pixels, 50 to 2000. Default 360. */
  height?: number;
  /** Device pixel ratio, 1 or 2. Default 1. */
  dpr?: 1 | 2;
  /** Any CSS colour. Default white. */
  background?: string;
  /** One of THEME_NAMES, or 'false' to draw with Chart.js defaults. */
  theme?: string;
  /** Brand colours as hex, as a list or a comma-separated string. */
  palette?: string | string[];
  /** A report preset (PRESET_NAMES), an output preset (OUTPUT_PRESET_NAMES), or both, comma-separated. */
  preset?: string;
}

// An object is turned into data before the engine sees it: functions and getters do not
// survive JSON, so none can run as a Chart.js scriptable option. This is what the
// service's POST path sees too (the output of JSON.parse).
function toData(config: object | string): string {
  if (typeof config === 'string') return config;
  let text: string | undefined;
  try {
    text = JSON.stringify(config);
  } catch {
    text = undefined;
  }
  if (text === undefined) throw new RenderError('chart config must be valid JSON', 'bad_json');
  return text;
}

/**
 * Draws a Chart.js config as a PNG. The config is a plain object or the almost-JSON
 * text a language model writes; it is data and never code. Throws RenderError.
 */
export function render(config: object | string, options: RenderOptions = {}): Buffer {
  const request = parseRequest({
    c: toData(config),
    w: options.width,
    h: options.height,
    dpr: options.dpr,
    bkg: options.background,
    theme: options.theme,
    palette: options.palette,
    preset: options.preset,
  });
  return renderPng(request);
}

export interface Repair {
  config: ChartConfig;
  /** What was repaired; empty when the config was valid as sent. */
  fixes: FixCode[];
}

/** The config as render() reads it, with the list of fixes that were needed. Throws RenderError. */
export function repair(config: object | string): Repair {
  const repaired = repairConfig(toData(config), LIMITS.maxDepth);
  if (!repaired) throw new RenderError('chart config must be valid JSON', 'bad_json');
  return { config: repaired.config as ChartConfig, fixes: repaired.fixes };
}

export interface TableOptions {
  /** bar, horizontal, line, pie, doughnut or ranking. Default bar. */
  type?: TableChartType;
  /** Drawn above the chart, up to 60 characters. */
  title?: string;
  /** Keep only the last n rows under the first line, for a file that grows a row at a time. */
  last?: number;
}

export interface FromTable {
  config: ChartConfig;
  /** A description of the chart for the image's alt text. */
  alt: string;
  /** Every assumption made while reading: delimiter, header, decimal mark, skipped columns. */
  notes: string[];
}

/**
 * Turns a table (CSV, TSV, semicolons, or cells copied from a spreadsheet) into a Chart.js
 * config, with the same reader as chartpng.dev/make. The first column holds the labels and
 * every numeric column becomes a series. Throws RenderError with code 'bad_table'.
 */
export function fromTable(text: string, options: TableOptions = {}): FromTable {
  const type = options.type ?? 'bar';
  if (!TABLE_TYPES.includes(type)) throw new RenderError(`type must be one of ${TABLE_TYPES.join(', ')}`, 'bad_table');
  let input = text.replace(/\r\n?/g, '\n');
  if (options.last !== undefined) {
    if (!Number.isInteger(options.last) || options.last < 1 || options.last > TABLE_MAX_ROWS) {
      throw new RenderError(`last must be a whole number from 1 to ${TABLE_MAX_ROWS}`, 'bad_table');
    }
    const lines = input.split('\n').filter((line) => line.trim() !== '');
    input = [lines[0], ...lines.slice(1).slice(-options.last)].join('\n');
  }
  const parsed = parseTable(input);
  if (!parsed.ok) throw new RenderError(parsed.error, 'bad_table');
  const built = tableChartUrl(parsed.table, { type, title: options.title ?? '' });
  // A table too long for a GET URL is still drawn here: there is no URL, only the config.
  const result = built.ok ? built : built.long ? { config: built.long.config, alt: built.long.alt } : null;
  if (!result) throw new RenderError(built.ok ? '' : built.errors.map((e) => e.message).join(' '), 'bad_table');
  return { config: result.config as unknown as ChartConfig, alt: result.alt, notes: parsed.notes };
}
