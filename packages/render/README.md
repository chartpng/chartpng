# @chartpng/render

Draws a Chart.js v4 config as a PNG on the server, with no browser. It uses Chart.js and
[`@napi-rs/canvas`](https://github.com/Brooooooklyn/canvas), and ships its own font, so it works the
same on a laptop, in a container and in a serverless function. It is the engine behind the hosted
service at [chartpng.dev](https://chartpng.dev).

It draws bar, line, pie, doughnut, radar, polar area, scatter and bubble charts, with a default
look (IBM Plex, a blue and orange palette, values drawn on the chart) and a few report templates.

## Install

```sh
npm install @chartpng/render
```

Node 22 or later.

## Use it

```js
import { writeFileSync } from 'node:fs';
import { render } from '@chartpng/render';

const config = { type: 'bar', data: { labels: ['A', 'B', 'C'], datasets: [{ data: [3, 5, 2] }] } };
writeFileSync('chart.png', render(config, { width: 600, height: 360, dpr: 2 }));
```

`render(config, options)` takes the config as an object or as text, and returns the PNG bytes as a
`Buffer`. It throws a `RenderError` with a short `code` (`bad_json`, `bad_type`, `bad_size`,
`draw_failed` and so on) when it cannot draw.

| Option | Meaning | Default |
|---|---|---|
| `width`, `height` | logical size in pixels, 50 to 2000 | 600 by 360 |
| `dpr` | device pixel ratio, 1 or 2 | 1 |
| `background` | any CSS colour | white |
| `theme` | `default`, `editorial`, `mono`, `colorblind`, `vivid`, `ocean`, or `'false'` for plain Chart.js colours | `default` |
| `palette` | your own colours as hex, a list or a comma-separated string | the theme's |
| `preset` | a report template, an output preset, or both, comma-separated | none |

`repair(config)` returns the config as it will be drawn and the list of fixes it needed. The names
`registerFont`, `fontFamilies`, `RenderError`, `FIX_CODES`, `LIMITS`, `THEME_NAMES`, `PRESET_NAMES` and
`OUTPUT_PRESET_NAMES` are exported too.

## From a table

```js
import { fromTable, render } from '@chartpng/render';

const csv = 'Month,Signups,Trials\nJan,12,4\nFeb,19,7\nMar,7,3';
const { config, alt, notes } = fromTable(csv, { type: 'line', title: 'Signups', last: 30 });
writeFileSync('signups.png', render(config, { width: 800, height: 400, dpr: 2 }));
```

`fromTable(text, options)` reads CSV, TSV, semicolons or cells copied from a spreadsheet with the same
reader as [chartpng.dev/make](https://chartpng.dev/make): the first column holds the labels and every
numeric column becomes a series, up to 50 rows and 6 series. `type` is `bar`, `horizontal`, `line`,
`pie`, `doughnut` or `ranking`; `last` keeps the first line and the last n rows. It returns the
config, an alt text, and the notes on what it assumed (delimiter, header, decimal mark). It throws a
`RenderError` with code `bad_table`.

To keep a chart in a GitHub README up to date from a CSV, use the
[ChartPNG chart action](https://github.com/chartpng/chart-action), which runs this package.

No watermark is drawn. The hosted service adds one on its free plan; this library has no such code
path.

## Command line

```sh
chartpng-render config.json -o out.png --width 800 --height 400 --dpr 2 --theme mono
cat config.json | chartpng-render - -o out.png --preset kpi
chartpng-render data.csv --table line --title "Signups" --last 30 -o signups.png
```

Options: `--width`, `--height`, `--dpr`, `--bkg`, `--theme`, `--palette`, `--preset`. With
`--table <type>` the input is read as a table, `--title` and `--last` apply, and the alt text is
printed on standard output. An input of `-` is read from standard input. On a config that cannot be drawn it prints the message to standard
error and exits with code 1; a wrong command line exits with 2.

## Presets and themes

A report preset is set in the config, as `options.plugins.chartpng.preset`, or with the `preset`
option. It is a template for one kind of report chart:

| Preset | Chart type | Draws |
|---|---|---|
| `kpi` | line | one big number, a change chip against `previous`, a sparkline |
| `ranking` | bar | horizontal bars sorted by value, the first one highlighted |
| `comparison` | bar or line | the previous period in grey, the change over the current one |
| `funnel` | bar | centred stages as wide as their value, with the share of the stage before (up to 12) |
| `gauge` | doughnut | a half ring up to `max`, with the value in large type |

`prefix`, `suffix`, `previous` and `max` are set next to `preset`. `email` and `slack` are output
presets: they pick a size, a pixel ratio and an opaque background that suit an inbox or a chat, and
keep all text at 11 px or more. `"preset": "kpi,email"` combines one of each. A theme or a preset that
does not exist is a `RenderError`. [`examples/`](examples) has configs and the images the command
line made from them:

```sh
chartpng-render examples/kpi.json -o examples/kpi.png --width 600 --height 300 --dpr 2
chartpng-render examples/ranking.json -o examples/ranking.png --theme editorial
```

![kpi preset](examples/kpi.png)
![ranking preset](examples/ranking.png)

## Your own look: brand and fonts

A brand gives charts a product's own ink, plot area, font and footer mark. It is set in the config,
as `options.plugins.chartpng.brand`, over any theme:

```js
import { registerFont, render } from '@chartpng/render';

// Your own code registers fonts, once per file (one call per weight). A config cannot.
registerFont('/app/fonts/Archivo-Regular.ttf', 'Archivo');
registerFont('/app/fonts/Archivo-SemiBold.ttf', 'Archivo');

const config = {
  type: 'bar',
  data: { labels: ['A', 'B', 'C'], datasets: [{ data: [3, 5, 2], backgroundColor: '#f5a524' }] },
  options: {
    plugins: {
      chartpng: {
        source: 'Source: our database',
        brand: {
          text: '#f4f4f5', muted: '#8a8a93', grid: '#34343a', plot: '#151517',
          font: 'Archivo',
          mark: { text: 'example.com', color: '#f5a524' },
        },
      },
    },
  },
};
writeFileSync('chart.png', render(config, { background: '#0b0b0c' }));
```

| Key | Sets | Default |
|---|---|---|
| `text` | titles and the total in a doughnut | the theme's ink |
| `muted` | tick labels, legend, subtitle, value labels, the source line | the theme's |
| `grid` | gridlines and the category axis line | the theme's |
| `plot` | fill of the plot area only, behind the grid | none |
| `font` | a font family: `IBM Plex Sans` or one you registered | `IBM Plex Sans` |
| `mark` | `{ text, color }`: a short line (up to 40 characters) in bold at the bottom right | none |

Colours are hex (`#rgb`, `#rrggbb`, with or without alpha) or `rgb()`/`rgba()`; a key left out keeps the
theme's value. Series colours stay with `palette` and the datasets, the background with `background`,
and any Chart.js option you set yourself wins over the brand. With `theme: false` the theme's ink is
off, so `text`, `muted` and `grid` do nothing; `plot`, `font` and `mark` still apply. The brand's
font is tried first and the bundled IBM Plex fills in any glyph it lacks.

`registerFont(source, family)` takes an absolute path to a `.ttf`, `.otf`, `.woff` or `.woff2` file, or
its bytes, and a family name of letters, digits, spaces, dots, hyphens and underscores (up to 64).
`fontFamilies()` lists what a config may name in this process. A config that names a family nobody
registered is refused with `unknown_font`; that is also what the hosted service answers to any family
but IBM Plex Sans, since it registers none. Registering `IBM Plex Sans` itself is refused.

The mark never covers the watermark: the watermark stays at the right edge and the mark takes the
space to its left, cut short with an ellipsis if there is not enough. The source line, at the left, gives
way to both. Errors: `bad_brand` (not an object, an unknown key, a colour that is not hex or rgb, a mark
that is empty, too long or not plain text), `unknown_font`, and `bad_font` (from `registerFont`: a bad
name, a bundled family, a file that is not a font).

## Lenient parsing

Language models write almost-JSON. When the config is text, `render()` repairs what it can and
draws. The config can arrive wrapped in a code fence, with single quotes, unquoted keys and trailing
commas, as here (`examples/lenient.txt`):

````
```json
{
  type: 'line',
  data: {
    labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    datasets: [
      { label: 'This week', data: [40, 52, 49, 63, 71, 58, 80], },
      { label: 'Last week', data: [35, 48, 55, 50, 60, 66, 64], },
    ],
  },
  options: { plugins: { title: { display: true, text: 'Visits' } } },
}
```
````

`repair()` reports `trailing_comma`, `code_fence`, `single_quotes` and `unquoted_keys`, and the
image is the one below, drawn with `--theme editorial`. It also fixes double-encoded JSON, a missing
`type` (it becomes `bar`) and the common Chart.js v2 spellings (`xAxes`, `gridLines`, a top-level
`legend`). Function strings are removed, never run. Valid v4 JSON is not touched.

The cases the parser is held to are in [`corpus/almost-json.json`](corpus/README.md): what it
repairs, with the codes it reports, and what it refuses on purpose.

![lenient example](examples/lenient.png)

## Text on the chart

Three things draw text from the config alone, all as JSON.

### Per-point labels

`options.plugins.datalabels` (the [chartjs-plugin-datalabels](https://github.com/chartjs/chartjs-plugin-datalabels)
plugin, built in) writes a label by each point. It draws nothing until `display` is `true` or `"auto"`,
which hides a label that would overlap another. The text of a label is the `label` field of the point;
a point without one shows its value. `align`, `anchor`, `offset`, `clamp`, `font`, `color`, `padding` and
the other plugin options are plain values (a formatter or a listener cannot be sent), and a dataset can
set its own under `datalabels`. The font and colour follow the chart, light or dark, unless you set them.

```json
{
  "type": "bubble",
  "data": { "datasets": [{ "data": [
    { "x": 4, "y": 120, "r": 8, "label": "Zontes  +128 %" },
    { "x": 14, "y": 480, "r": 12, "label": "Honda  +9 %" }
  ] }] },
  "options": { "plugins": { "datalabels": { "display": "auto", "align": "right", "anchor": "end", "offset": 6 } } }
}
```

### Annotations

`options.plugins.annotation.annotations` (the [chartjs-plugin-annotation](https://github.com/chartjs/chartjs-plugin-annotation)
plugin, built in) draws lines, boxes and captions on the plot, as a list or as an object of named
annotations. Text is `content`, a string or a list of strings. At most 50 annotations; an image, a
`content` that is not text, and an event handler key (`click`, `enter`, `leave` and so on) are refused
with the codes `annotation_content` and `annotation_event`, more than 50 with `annotation_limit`.

```json
{
  "type": "scatter",
  "data": { "datasets": [{ "data": [{ "x": 5, "y": 300 }, { "x": 20, "y": 900 }] }] },
  "options": { "plugins": { "annotation": { "annotations": {
    "market": { "type": "line", "xMin": 11.1, "xMax": 11.1, "borderDash": [4, 4], "label": { "display": true, "content": "mercado +11,1 %" } },
    "leaders": { "type": "label", "xValue": 17, "yValue": 1000, "content": ["Leaders"], "color": "#13896f", "font": { "weight": "bold", "size": 13 } }
  } } } }
}
```

### Text on chosen ticks

`ticks.labels` on a linear or logarithmic scale maps a value to the text of its tick. The axis then
shows ticks at exactly those values, in that text, and no others; a value outside the axis is not
drawn, so set `min` and `max` to bring it in. At most 50 entries; a key that is not a number, a value
that is not text, or a scale of another type is a `RenderError` with the code `tick_labels`.

```json
{
  "type": "scatter",
  "data": { "datasets": [{ "data": [{ "x": 0, "y": 1 }, { "x": 2, "y": 3 }] }] },
  "options": { "scales": { "x": { "min": 0, "max": 2, "ticks": { "labels": { "0": "0", "0.69": "+100 %", "1.7": "+50 %" } } } } }
}
```

## Limits

The limits of the hosted service are the defaults, and they are not options:

- config of at most 16 KB, nested at most 16 levels;
- `ticks.count` and `ticks.maxTicksLimit` of at most 100;
- at most 50 annotations in a chart, 50 entries in one `ticks.labels`, and 4 label sets in one dataset's `datalabels`;
- 50 to 2000 pixels a side, dpr 1 or 2 (so up to 16 megapixels);
- a ceiling on how much a chart may fill, and no numbers too large to draw.

## What a config cannot do

A config is read as data, so you can draw one that a stranger or a language model wrote:

- **No code from the config runs.** A function written as text (`"callback": "function(v) {...}"`)
  is dropped before drawing and reported as the `function_string` fix. In an object config, function
  values never reach Chart.js and a getter is read as a plain value. The package contains no `eval`
  and no `new Function`.
- **No annotation can run or fetch.** An annotation takes text, never an image or a canvas, and an
  event handler key is refused; the labels' formatter is the engine's own.
- **No network.** Nothing in the package calls `fetch` or opens a connection.
- **No files and no environment.** The library reads neither, with one exception that is yours: a
  font file when your own code calls `registerFont` with a path. A config can only name a family
  that code registered, never a path. The command line reads the input you name and writes the file
  you give to `-o`.
- **Bounded work.** The limits above cap one render.

Each line is held by a test in the repository (`test/render-package.test.ts`): a function string
that would set a global if it ran, functions and getters in an object config, and a scan of the
built files for `eval`, `new Function`, `fetch`, `process.env` and file or network imports.

It is not a sandbox: Chart.js and the canvas library run in your process, and a bug in either could
still be reached by a config. If you draw configs from strangers, add a rate limit and a timeout,
and consider a separate process. The [security notes](SECURITY.md) go into more detail.

## Coming from chartjs-node-canvas

[chartjs-node-canvas](https://github.com/SeanSobey/ChartjsNodeCanvas) draws with Chart.js on
[node-canvas](https://github.com/Automattic/node-canvas); this package draws with Chart.js on
`@napi-rs/canvas`, which ships prebuilt binaries and needs no system libraries, and it brings its
own font. The config is the same Chart.js v4 config.

Before, as in the chartjs-node-canvas README:

```js
const { ChartJSNodeCanvas } = require('chartjs-node-canvas');

const chartJSNodeCanvas = new ChartJSNodeCanvas({ width: 400, height: 400, backgroundColour: 'white' });
const image = await chartJSNodeCanvas.renderToBuffer(configuration);
const dataUrl = await chartJSNodeCanvas.renderToDataURL(configuration);
```

After:

```js
import { render } from '@chartpng/render';

const image = render(configuration, { width: 400, height: 400, background: 'white', theme: 'false' });
const dataUrl = `data:image/png;base64,${image.toString('base64')}`;
```

| chartjs-node-canvas | @chartpng/render |
|---|---|
| `new ChartJSNodeCanvas({ width, height })` once, then reuse it | `render(config, { width, height })`; no instance to keep |
| `backgroundColour` | `background` (any CSS colour; white by default, not transparent) |
| `await renderToBuffer(config)` | `render(config)`, synchronous, returns a PNG `Buffer` |
| `renderToDataURL(config)` | `data:image/png;base64,` plus the buffer in base64 |
| `renderToStream(config)` | none; write the buffer |
| `type: 'svg'` or `'pdf'` | none; PNG only |
| plain Chart.js colours | `theme: 'false'`; leave it out for ChartPNG's default look |
| `registerFont(...)` | `registerFont(path, family)`, then `brand.font` in the config names it |
| `chartCallback`, `plugins` | none; the plugins are fixed, and datalabels and annotation are built in ([above](#text-on-the-chart)) |
| functions in the config (tick callbacks, scriptable options) | dropped; the config is read as data |
| a `time` axis with a date adapter | refused with a message; send the dates as labels |

What you give up is the reason to switch or not: if your charts depend on callbacks, plugins, your
SVG or PDF, stay with chartjs-node-canvas. If they are plain configs, often written by
someone else or by a language model, this package draws them with no native build step, refuses or
repairs what it cannot draw, and keeps the bounds in [Limits](#limits).

The "after" code is run by a test in this repository. chartjs-node-canvas itself was not installed or
run for this comparison; its column comes from its README.

## ChartPNG and QuickChart

[chartpng.dev](https://chartpng.dev) is the hosted service built on this engine: `GET /chart?c=` with
the config, plus `w`, `h`, `dpr`, `bkg`, `theme`, `palette` and `preset`. Its URL format is compatible with
that of [QuickChart](https://quickchart.io): the `c=` parameter and QuickChart's parameter names
(`chart`, `width`, `height`, `backgroundColor`, `devicePixelRatio`) are accepted. This
package has no HTTP side: it is the drawing code, for when you want the PNG inside your own
process.

## Licence

MIT, see [LICENSE](LICENSE). Chart.js, its two plugins (datalabels and annotation), `@napi-rs/canvas` and the embedded IBM Plex Sans font have
their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
