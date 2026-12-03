# Security

## Reporting a problem

Email hola@chartpng.dev with what you found and a config that shows it. Please do not open a public
issue for something that lets a config crash, hang or exhaust the memory of a process. You will get
an answer, not a bounty.

## What the library does with an untrusted config

`render()` and the command line treat the config as data.

- It never runs code from a config. Function strings (`"function(v) { ... }"`) are dropped by the
  repair step and counted as the `function_string` fix; nothing calls `eval` or `new Function`. An object config is
  converted with `JSON.stringify` before drawing, so function values are discarded and never reach
  Chart.js, and a getter is read once as plain data.
- It never fetches a URL. Nothing in the built package calls `fetch` or opens a network connection.
- It reads no file and no environment variable. The command line reads the config you point it at
  (or standard input) and writes the file you give to `-o`, and nothing else.
- It bounds the work a config can ask for: 16 KB of config, nesting of at most 16 levels, at most
  100 ticks per axis, images from 50 to 2000 pixels a side at dpr 1 or 2 (up to 16 megapixels), a
  ceiling on how much a chart may fill, and a refusal of numbers too large to draw. These are the
  limits of the hosted service. They are in `LIMITS` and are not options.

## What it does not do

- It does not run in a sandbox. It is Chart.js and a native canvas library in your process. A bug
  in either could still be reached by a config; keep both up to date.
- The limits bound the work of one render, not the number of renders. If you accept configs from
  strangers, put a rate limit and a timeout in front of it, and consider a separate process.
- A render is synchronous and blocks the event loop while it draws. The hosted service measures
  about 30 ms for an ordinary chart; a large one takes longer.
- It does not clean text drawn into the image. Titles and labels are drawn as given.
- Chart.js and the canvas library are third-party code with their own advisories.
