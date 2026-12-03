# Almost-JSON corpus

The chart configs that language models write are often almost JSON: wrapped in a code fence, with
single quotes, unquoted keys or a trailing comma. `almost-json.json` is the set of such configs the
lenient parser is held to. The tests of the engine read this file, so a case here is a promise.

It has 31 cases under `repaired` and 17 under `refused`.

- `repaired`: each has a `name`, the `text` as a model would send it, and `fixes`, the exact codes
  the parser must report, in order. Every one must also draw.
- `refused`: text the parser must keep refusing with `chart config must be valid JSON`. Guessing
  here would draw a chart the sender did not ask for: a config cut off halfway, prose with no
  fence around the JSON, comments, `NaN`, Python literals, a function that is code and not a string.

The fix codes: `code_fence`, `double_encoded`, `single_quotes`, `unquoted_keys`, `trailing_comma`,
`function_string` (a callback written as a string is removed and never run) and `missing_type`
(a config with datasets and no `type` becomes a bar chart).

## What it is not

The cases were written by hand, one per slip. They are not a sample
of what any one model produces, and no repair rate per model is claimed from them. The Chart.js v2
translations have their own fixtures.

## Adding a case

Add an entry with a new `name`. If the parser should repair it, put it under `repaired` with the
codes you expect; if it should stay an error, under `refused`. Run the tests: a case the parser
handles differently fails by name.
