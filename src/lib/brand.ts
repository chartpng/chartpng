// A brand: the colours and the font a product draws its charts with, set in the config as
// options.plugins.chartpng.brand. It replaces the theme's ink (text, muted text, grid), fills the plot
// area, names a font family and puts a short mark in the footer. Series colours stay with the
// palette and the datasets, the image background with bkg. Explicit Chart.js options still win.
//
// A config can only NAME a font family. Which families exist is decided by code that runs in the
// process: the engine bundles IBM Plex Sans, and registerFont (register-font.ts) adds the others: the
// library's user calls it from @chartpng/render, the hosted service calls it for Archivo, Inter and
// Nunito (service-fonts.ts). Any other family is refused (unknown_font).
import { RenderError } from './errors.ts';

// Registered in render.ts from src/fonts/plex.ts. Skia takes one face per family and weight, so
// the latin-ext glyphs live under a second family and every font string lists both.
export const FONT_FAMILY = 'IBM Plex Sans';
export const FONT_EXT = 'IBM Plex Sans Ext';
export const FONT_STACK = `"${FONT_FAMILY}", "${FONT_EXT}"`;

export interface Brand {
  text?: string;
  muted?: string;
  grid?: string;
  plot?: string;
  font?: string;
  mark?: { text: string; color?: string };
}

export const BRAND_KEYS = ['text', 'muted', 'grid', 'plot', 'font', 'mark'] as const;
export const MARK_MAX = 40;
export const FAMILY_MAX = 64;

// --- fonts ---

const registered = new Map<string, string>(); // lowercase -> family as registered

/** The families a config may name, in this process: the bundled one, then the registered ones. */
export function availableFamilies(): string[] {
  return [FONT_FAMILY, ...registered.values()];
}

const FAMILY = /^[A-Za-z0-9][A-Za-z0-9 ._-]*$/;

/** A family name that is safe to put in a CSS font string: no quotes, commas or semicolons. */
export function checkFamilyName(family: unknown): string {
  if (typeof family !== 'string' || family.length > FAMILY_MAX || !FAMILY.test(family)) {
    throw new RenderError(`a font family is 1 to ${FAMILY_MAX} letters, digits, spaces, dots, hyphens or underscores; got ${JSON.stringify(String(family).slice(0, 40))}`, 'bad_font');
  }
  return family;
}

/** For the library's registerFont, before it loads anything: the name is valid and not a bundled family. */
export function checkRegistrable(family: unknown): string {
  const name = checkFamilyName(family);
  if (name.toLowerCase() === FONT_FAMILY.toLowerCase() || name.toLowerCase() === FONT_EXT.toLowerCase()) {
    throw new RenderError(`${name} is bundled and cannot be replaced; register your font under another family name`, 'bad_font');
  }
  return name;
}

/** Called by the library's registerFont once the font file is loaded; never reachable from a config. */
export function allowFamily(family: string): void {
  registered.set(family.toLowerCase(), family);
}

// --- colours ---

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const CHANNEL = String.raw`\s*\d{1,3}(?:\.\d+)?%?\s*`;
const ALPHA = String.raw`\s*(?:0?\.\d+|[01]|\d{1,3}%)\s*`;
const RGB = new RegExp(`^rgb\\(${CHANNEL},${CHANNEL},${CHANNEL}\\)$|^rgba\\(${CHANNEL},${CHANNEL},${CHANNEL},${ALPHA}\\)$`, 'i');

function colour(value: unknown, key: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text.length > 40 || !(HEX.test(text) || RGB.test(text))) {
    throw new RenderError(`brand.${key} must be a hex colour (#rgb, #rrggbb) or rgb()/rgba(); got ${JSON.stringify(String(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 40))}`, 'bad_brand');
  }
  return text.toLowerCase();
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The brand in a config's chartpng settings, validated; undefined when it has none.
 * Throws bad_brand for a shape, key, colour or mark that is not valid, and unknown_font for a
 * family nobody registered in this process.
 */
export function readBrand(settings: unknown): Brand | undefined {
  const raw = isObject(settings) ? settings.brand : undefined;
  if (raw === undefined || raw === null) return undefined;
  if (!isObject(raw)) throw new RenderError('brand must be an object', 'bad_brand');
  for (const key of Object.keys(raw)) {
    if (!(BRAND_KEYS as readonly string[]).includes(key)) throw new RenderError(`unknown brand key ${JSON.stringify(key.slice(0, 40))}; valid keys: ${BRAND_KEYS.join(', ')}`, 'bad_brand');
  }
  const brand: Brand = {};
  for (const key of ['text', 'muted', 'grid', 'plot'] as const) if (raw[key] !== undefined) brand[key] = colour(raw[key], key);
  if (raw.font !== undefined) {
    const family = checkFamilyName(raw.font);
    const known = family.toLowerCase() === FONT_FAMILY.toLowerCase() ? FONT_FAMILY : registered.get(family.toLowerCase());
    if (!known) {
      throw new RenderError(`brand.font ${JSON.stringify(family)} is not available here; available: ${availableFamilies().join(', ')}`, 'unknown_font');
    }
    brand.font = known;
  }
  if (raw.mark !== undefined) {
    const mark = raw.mark;
    if (!isObject(mark) || Object.keys(mark).some((k) => k !== 'text' && k !== 'color')) {
      throw new RenderError('brand.mark must be an object with text and, optionally, color', 'bad_brand');
    }
    const text = typeof mark.text === 'string' ? mark.text.replace(/\s+/g, ' ').trim() : '';
    // eslint-disable-next-line no-control-regex
    if (!text || text.length > MARK_MAX || /[\u0000-\u001f\u007f]/.test(text)) {
      throw new RenderError(`brand.mark.text must be 1 to ${MARK_MAX} characters of plain text`, 'bad_brand');
    }
    brand.mark = { text, ...(mark.color !== undefined && { color: colour(mark.color, 'mark.color') }) };
  }
  return brand;
}

// --- the brand in force while one chart is drawn ---
// Drawing is synchronous, so a render sets the brand before it builds the chart and clears it after:
// the ink, the font stack and the footer read it through these functions instead of through every
// plugin's options.
let active: Brand | undefined;

export function withBrand<T>(brand: Brand | undefined, draw: () => T, setDefaultFont: (stack: string) => void): T {
  const before = active;
  active = brand;
  setDefaultFont(fontStack());
  try {
    return draw();
  } finally {
    active = before;
    setDefaultFont(fontStack());
  }
}

export const activeBrand = (): Brand | undefined => active;

/** The font stack to draw with: the brand's family first, then the bundled fonts, glyph by glyph. */
export function fontStack(): string {
  return active?.font && active.font !== FONT_FAMILY ? `"${active.font}", ${FONT_STACK}` : FONT_STACK;
}
