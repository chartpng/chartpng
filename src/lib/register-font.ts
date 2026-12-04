// Registers a font file under a family name so a config can name it in
// options.plugins.chartpng.brand.font. The one way a family becomes nameable: @chartpng/render's
// registerFont calls it for the library's user, and src/lib/service-fonts.ts for the hosted service.
import { GlobalFonts } from '@napi-rs/canvas';
import { allowFamily, checkRegistrable } from './brand.ts';
import { RenderError } from './errors.ts';

/** `source` is an absolute path to a .ttf, .otf, .woff or .woff2 file, or the file's bytes. Throws bad_font. */
export function registerFontSource(source: string | Uint8Array, family: string): void {
  checkRegistrable(family);
  const loaded = typeof source === 'string' ? GlobalFonts.registerFromPath(source, family) : GlobalFonts.register(Buffer.from(source), family);
  if (!loaded) throw new RenderError(`could not read ${typeof source === 'string' ? JSON.stringify(source.slice(0, 80)) : 'the given bytes'} as a font file`, 'bad_font');
  allowFamily(family);
}
