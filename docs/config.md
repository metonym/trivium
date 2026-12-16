# Config

`trivium.config.ts` holds what's specific to one page;
every key is optional, and a flag beats the config.
trivium finds the file by walking up from the working directory,
stopping at the first `package.json`; `--config <path>` names another.
A `trivium.config.json` works too, for keys that are plain data.

```ts
import { defineConfig } from "trivium";

export default defineConfig({
  url: "https://example.com/",
  readyMark: "hydrated",
  assets: { path: "/assets/", hash: /-[\w-]{8}(?=\.\w+$)/ },
  element: { label: "results shown", selector: ".results li" },
  loaders: [".spinner", "[aria-busy=true]"],
  steps: [
    { label: "open menu", run: (view) => view.click("#menu") },
    { label: "type a letter", run: (view) => view.press("a") },
  ],
});
```

An unknown key is an error that names the closest known one,
and every problem in the file is reported at once.

## Keys

| Key | Type | Default | Used by |
| :--- | :--- | :--- | :--- |
| `url` | string | none: pass one | `load`, `interactions`, `cache` |
| `readyMark` | string | `load` | `load`, `compare`, `interactions` |
| `assets.path` | string | `/assets/` | `compare --immutable`, `cache` |
| `assets.hash` | RegExp | `/-[\w-]{8}(?=\.\w+$)/`, Vite's | `bundle`, `cache` |
| `element` | `{ label, selector }` | none | `load`, `compare` (Chrome) |
| `loaders` | CSS selectors | none | `interactions` |
| `steps` | `{ label, run(view) }[]` | none | `interactions` |
| `budget` | `{ [key]: limit }` | none | `load` |

`readyMark` is the `performance.mark()` the page sets once it's
interactive, such as right after `hydrate()`;
without one, trivium waits for `load`.
A step's `run` gets the `Bun.WebView`, whose `click`,
`press` and `type` send native input,
so Event Timing records it as a person's.

## Flags

| Flag | Values | Default | Commands |
| :--- | :--- | :--- | :--- |
| `--browser` | `chrome`, `webkit` | `chrome` | `load`, `compare`, `interactions` |
| `--throttle` | `mobile`, `desktop`, `none` | `mobile` on Chrome, `none` on WebKit | `load`, `compare`, `interactions` |
| `--runs` | a whole number | 5, 7 for `compare`, 3 for `interactions` | `load`, `compare`, `interactions` |
| `--repeat` | | off | `load`, `compare` |
| `--budget` | `key=limit,…` | none | `load` |
| `--immutable` | | off | `compare` |
| `--early` | | off | `interactions` |
| `--base` | a build directory | none | `bundle` |
| `--all` | | off: the 20 largest | `bundle` |
| `--config` | a path | found walking up | all |
| `--format` | `human`, `agent`, `json` | `human`, or `agent` for a coding agent | all |
| `--json` | | off | all |
| `--color`, `--no-color` | | on in a terminal, unless `NO_COLOR` is set; never in `agent` or `json` | all |

A budget's keys are the metrics `load` reports
(`ttfb`, `fcp`, `lcp`, `cls`, `tbt`, `longestTask`, `ready`, `element`,
`load`) and the bytes it transfers
(`html`, `js`, `css`, `font`, `image`, and `total`).
A limit is a time (`2.5s`, `200ms`), a score for `cls` (`0.1`),
or a size (`60kB`, `1.2MB`); in the config,
a bare number is milliseconds, a score, or bytes.
`--budget` beats the config's `budget` key by key,
and `measuring.md` says when a limit fails.

`mobile` is Lighthouse's mobile preset as its devtools throttling
applies it: 562.5 ms of request latency, 1,474.56 kbit/s down,
675 kbit/s up and a 4x slower CPU.
`desktop` is Lighthouse's Dense 4G through the same adjustment:
150 ms and 9,216 kbit/s each way, at full CPU speed.
A kbit is 1,024 bits, as Lighthouse counts it.

## Environment

| Variable | Does |
| :--- | :--- |
| `TRIVIUM_FORMAT` | the format when no flag names one |
| `NO_COLOR` | turns color off when set to anything but empty; `--color` still turns it on |
| `BUN_CHROME_PATH` | the Chrome binary, when Bun doesn't find it |

## Related

- [measuring.md](measuring.md): what each command waits for
