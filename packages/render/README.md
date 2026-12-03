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
`RenderError`, `FIX_CODES`, `LIMITS`, `THEME_NAMES`, `PRESET_NAMES` and `OUTPUT_PRESET_NAMES` are
exported too.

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

## Limits

The limits of the hosted service are the defaults, and they are not options:

- config of at most 16 KB, nested at most 16 levels;
- `ticks.count` and `ticks.maxTicksLimit` of at most 100;
- 50 to 2000 pixels a side, dpr 1 or 2 (so up to 16 megapixels);
- a ceiling on how much a chart may fill, and no numbers too large to draw.

## What a config cannot do

A config is read as data, so you can draw one that a stranger or a language model wrote:

- **No code from the config runs.** A function written as text (`"callback": "function(v) {...}"`)
  is dropped before drawing and reported as the `function_string` fix. In an object config, function
  values never reach Chart.js and a getter is read as a plain value. The package contains no `eval`
  and no `new Function`.
- **No network.** Nothing in the package calls `fetch` or opens a connection.
- **No files and no environment.** The library reads neither; the command line reads the input you
  name and writes the file you give to `-o`.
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
| `registerFont(...)` | none; IBM Plex Sans is built in |
| `chartCallback`, `plugins` | none; the chart types, scales and plugins are fixed |
| functions in the config (tick callbacks, scriptable options) | dropped; the config is read as data |
| a `time` axis with a date adapter | refused with a message; send the dates as labels |

What you give up is the reason to switch or not: if your charts depend on callbacks, plugins, your
own fonts, SVG or PDF, stay with chartjs-node-canvas. If they are plain configs, often written by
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

MIT, see [LICENSE](LICENSE). Chart.js, `@napi-rs/canvas` and the embedded IBM Plex Sans font have
their own licences, listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
