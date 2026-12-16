# trivium

Measure a page's load, interactions and UX in a real browser, from Bun.

trivium is a command line for people and coding agents.
It drives Chrome, or WebKit on macOS, through `Bun.WebView`,
under Lighthouse's throttling, and reports medians with their run-to-run
noise, so two runs compare.
It needs no npm dependencies and no browser download.
When the page never gets ready, or the browser can't measure what you
asked for, it says which, and exits 2.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/load-dark.png">
  <img alt="trivium load on TodoMVC's React example at mobile throttling: LCP 2.02 s, CLS 0.030 and TBT 121 ms, all good, with each median's noise, bytes by type and how each request was answered, ending Vitals pass" src="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/load-light.png">
</picture>

That's TodoMVC's React example, live,
loaded five times on a phone profile.
While a run is in flight, one line says where it is:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/measuring-dark.svg">
  <img alt="A recording of trivium load on TodoMVC, played at 2.5 times its speed: a progress line counts load 1 to 5 of 5 with the LCP so far, then gives way to the result, LCP 1.91 s, CLS 0.030 and TBT 79 ms, all good, ending Vitals pass, measured in 24.8 s" src="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/measuring-light.svg">
</picture>

The same app's seven interactions, scripted in a config
and run with native input:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/interactions-dark.png">
  <img alt="trivium interactions on TodoMVC: INP 136 ms, good, over seven steps, from focusing the input to clearing completed todos, each with its latency, noise and layout shift" src="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/interactions-light.png">
</picture>

## Quick start

```sh
bunx trivium load https://example.com
```

Every setting is optional.
To script interactions, install trivium so a config can import
its types:

```sh
bun add -d trivium
```

```ts
// trivium.config.ts
import { defineConfig } from "trivium";

export default defineConfig({
  url: "http://localhost:4790/",
  readyMark: "hydrated",
  loaders: [".spinner"],
  steps: [{ label: "open panel", run: (view) => view.click("#open") }],
});
```

Then `bunx trivium interactions`.
It exits 0 once it has measured, 1 when `cache` finds a failing header
or `load --budget lcp=2.5s,js=60kB` goes over a limit,
2 when it's called wrong or can't measure, and 130 when Ctrl-C stops it.

## For agents

Run with `--json`, read `ok` and `summary`, change the code,
and run again.
Without `--json`, a coding agent gets one labeled line per row,
counts first:

```
1 of 4 files failed · 0 warned
https://example.com/
fail /assets/panel-hn4vc8xs.js: hashed but max-age=600: every visit asks again (cache-control: public, max-age=600)
ok: 3 more; --format human lists them
For hashed assets, send `Cache-Control: public, max-age=31536000, immutable`.
```

Each command's JSON fields, the exit codes and the error codes are
in
[agents.md](https://github.com/metonym/trivium/blob/master/docs/agents.md).

## Common tasks

```sh
# cold-load vitals, median of 5
bunx trivium load https://example.com

# a second visit with a warm cache
bunx trivium load --repeat

# two builds against each other, alternating, with a noise column
bunx trivium compare dist-main dist

# what immutable asset headers would save on a repeat visit
bunx trivium compare dist dist --repeat --immutable

# latency, loader time and layout shift for each config step
bunx trivium interactions

# raw, gzip and brotli per file, against the last build
bunx trivium bundle dist --base dist-main

# fail CI when hashed assets aren't cached a year and immutable
bunx trivium cache https://example.com
```

## Commands

| Command | Measures | Browser |
| :--- | :--- | :--- |
| `load [url]` | TTFB, FCP, LCP, CLS, TBT, the longest task, the ready mark, the config's element, bytes by type, and how each request was answered | Chrome, WebKit |
| `compare <a> <b>` | the same for two build directories or URLs, alternating A B then B A; `~` marks a difference within twice the noise | Chrome, WebKit |
| `interactions [url]` | per config step: Event Timing latency, loader time, layout shift, and the element that moved most; INP | Chrome, WebKit |
| `bundle [dir]` | raw, gzip and brotli per file, initial against lazy, what `index.html` carries inline; `--base` adds a delta | none |
| `cache [url]` | `Cache-Control` of the page and every same-origin asset it can load | none |

On a Vite React starter, before and after swapping moment for
`Intl.DateTimeFormat`, `bundle` shows what the swap saved:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/bundle-dark.png">
  <img alt="trivium bundle dist --base dist-main: 71.9 kB gzip on first load, the entry chunk 19.4 kB smaller" src="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/bundle-light.png">
</picture>

`compare` loads both builds in turns and marks what's within the noise:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/compare-dark.png">
  <img alt="trivium compare dist-main dist: B is better on 4 of 8 metrics and worse on none, LCP 64 ms faster, the rest marked as within the noise" src="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/compare-light.png">
</picture>

`cache` crawls the page and every asset it can load,
and passes when each hashed file is cached for good
and the HTML revalidates:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/cache-dark.png">
  <img alt="trivium cache on the starter served with production headers: 6 of 6 files pass, every hashed asset immutable for a year" src="https://raw.githubusercontent.com/metonym/trivium/master/.github/assets/cache-light.png">
</picture>

WebKit has no DevTools protocol, so it can't throttle,
and it reports no layout shifts or long tasks: on WebKit, CLS, TBT,
the longest task and layout shift read `—` with the reason,
and `--throttle mobile` exits 2.

## Docs

- [agents.md](https://github.com/metonym/trivium/blob/master/docs/agents.md):
  the loop, each command's JSON, exit and error codes
- [glossary.md](https://github.com/metonym/trivium/blob/master/docs/glossary.md):
  each metric and term, and how trivium measures it
- [measuring.md](https://github.com/metonym/trivium/blob/master/docs/measuring.md):
  how a run is made fair: fresh views, settling, alternation and noise
- [name.md](https://github.com/metonym/trivium/blob/master/docs/name.md):
  three roads, one measure: what the name means for the tool
- [config.md](https://github.com/metonym/trivium/blob/master/docs/config.md):
  every key, flag and environment variable
