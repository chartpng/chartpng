# AGENTS.md

Notes for coding agents (and people) working in this repository.

## What this repository is

The open parts of [ChartPNG](https://chartpng.dev), a service that turns a Chart.js v4 config into a PNG at a URL:

- `packages/chartpng`: `@chartpng/client`, plain ES module JavaScript with hand-written types in `index.d.ts`. No dependencies and no build step; keep it that way.
- `packages/chartpng-mcp`: `@chartpng/mcp`, an MCP server over stdio with the tools `chart_url` and `render_chart`. Its only dependency is the client. `server.json` is its MCP Registry entry.
- `templates/n8n`: n8n workflow templates, imported by URL from `https://chartpng.dev/templates/n8n/<file>`.
- `.github/charts` and `.github/workflows/star-history.yml`: this repository's own star chart, redrawn by [`chartpng/chart-action`](https://github.com/chartpng/chart-action).

- `packages/render` and `src/`: `@chartpng/render`, the drawing engine (MIT). `src/` holds exactly the files the package is built from; `node packages/render/build.mjs` compiles them into `packages/render/dist`. `.github/workflows/render.yml` builds it on every push and publishes a tag `render-v<version>` to npm with trusted publishing.

The hosted service around the engine (watermark, keys, limits, dashboard) is not public.

## How changes land

This repository is generated from a private one, which holds the tests and is the source of truth. A pull request here is welcome, and the maintainer applies it upstream; the next sync then replaces these files, so edits made only here are overwritten. `.github/charts` is the exception: it is this repository's own data and survives a sync.

## Trying things locally

Node 22 or later, then `pnpm install` at the root (a pnpm workspace links the client into the MCP server).

- Engine: `node packages/render/build.mjs`, then `node packages/render/bin/chartpng-render.js some.csv --table bar -o out.png`.

- Client: `node -e "import('./packages/chartpng/index.js').then(m => console.log(Object.keys(m)))"`, then build a URL with it and open it.
- MCP server: `node packages/chartpng-mcp/index.js` speaks MCP on stdio. `CHARTPNG_API_KEY` (a Pro key, optional) removes the watermark; `CHARTPNG_BASE_URL` points it at another host.
- n8n templates: import the file in n8n and run it with its sample data.

## Rules

- Never put a key, token or real customer data in code, examples or tests. Examples use made-up numbers and say so.
- The API accepts JSON only: no functions in configs (the engine drops them and never runs them), and no time axes (there is no date adapter; send dates as labels).
- Claims about the service in a README must match what https://chartpng.dev/docs says today. In particular, there is no uptime promise; current numbers are at https://chartpng.dev/status.
- Words: a **Pro key** is the secret a paying customer gets (not "API key" or "license key"); a **short URL** is `/c/{id}.png`; free images carry a **watermark**.

## Reference

- API: https://chartpng.dev/docs (Markdown: https://chartpng.dev/docs.md), OpenAPI: https://chartpng.dev/openapi.json
- Every chart type with its config: https://chartpng.dev/gallery
- Options (title, legend, axes, colors, size): https://chartpng.dev/reference
- For language models: https://chartpng.dev/llms.txt
