# For agents

How a coding agent drives trivium: the loop,
the JSON each command prints, the exit codes and the errors.

## The loop

1. Run a command with `--json`; read `ok` and `summary`.
2. Read the per-item fields below to find what to change.
3. Change the code, rebuild, and run the same command again.
   For a before and after, `compare` the two builds instead of reading
   two `load` runs side by side: it alternates them and marks noise.

Without `--json`, a coding agent gets the `agent` format,
one labeled line per row, and stderr says so.
Neither it nor JSON is ever colored, `--color` included.
`--format human` or `TRIVIUM_FORMAT` sets another.

## Exit codes

| Code | Means |
| :--- | :--- |
| 0 | measured; for `cache`, nothing failed; for `load`, every budget held |
| 1 | `cache` found a failing header, or `load` went over a budget |
| 2 | called wrong, a bad config, or the browser couldn't measure |
| 130 | stopped by Ctrl-C (143 by `SIGTERM`); it printed the runs that finished |

## JSON

Every output is one object with `schemaVersion`, `ok` and `command`,
and `elapsedMs`, how long the command took.
A field is added without a bump; `schemaVersion` changes only
when one is dropped or retyped.
Times are milliseconds and sizes bytes,
as the names say (`inpMs`, `gzipBytes`);
a value the browser can't measure is `null` with a `reason`, never 0.

| Command | Fields |
| :--- | :--- |
| `load` | `url`, `browser`, `throttle`, `visit` (`cold`, `repeat`), `runs`, `config`; `metrics[]`: `key`, `label`, `unit` (`ms`, `score`), `median`, `noise`, `samples`, `rating` (`good`, `needs-improvement`, `poor`, where a threshold is published), `reason`; `bytesByType`, `transferredBytes`; `requests`: `network`, `revalidated`, `cache`; `budget[]`: `key`, `label`, `unit` (`ms`, `score`, `bytes`), `limit`, `value`, `noise`, `verdict` (`within`, `near`, `over`, `unmeasured`), `reason`; `ok` is false over a budget |
| `compare` | `a` and `b`: `target`, `url`; `summary`: `compared`, `changed`; `metrics[]`: `key`, `a`, `b`, `delta`, `deltaPercent`, `noise`, `withinNoise`, `reason`; `transferredBytes` and `requests`, each by side |
| `interactions` | `url`, `inpMs`, `inpNoiseMs`, `inpRating`, `loaderBeforeFirstMs`; `steps[]`: `label`, `latencyMs`, `latencyNoiseMs`, `loaderMs`, `shift`, `movedMost` (`element`, `shift`); `unavailable` names what the browser lacks. A `latencyMs` of 0 is an interaction under 16 ms, which Event Timing doesn't report |
| `bundle` | `dir`, `base`; `summary`: `files`, `initialFiles`, `initialGzipBytes`, `lazyGzipBytes`; `assets[]`, every file, `--all` or not: `path`, `load` (`initial`, `lazy`), `rawBytes`, `gzipBytes`, `brotliBytes`, `baseGzipBytes`, `change` (`new`, `removed`, `changed`, `same`); `totals`, `baseTotals`, `inline[]` |
| `cache` | `url`; `summary`: `files`, `failed`, `warned`; `files[]`: `path`, `verdict` (`ok`, `warn`, `fail`), `status`, `cacheControl`, `encoding`, `edge`, `problems[]` |

`compare`'s `withinNoise: false` is a change worth reading;
`true` is noise, however large `delta` looks.

A `load`, `compare` or `interactions` run stopped by Ctrl-C
or `SIGTERM` prints what finished, with `ok: false`,
`stopped: true` and `runsRequested`: `runs` is how many finished,
and every median is of those.
One stopped before a run finished has no metrics: `runs` is 0.

## Errors

Under `--json`, an error is JSON too:

```json
{ "schemaVersion": 1, "ok": false, "error": { "kind": "usage", "code": "TV_USAGE", "message": "trivium load: unknown option --jsno (did you mean --json?); see trivium load --help" } }
```

Branch on `code`; the message is for a person and can change.

| Code | Kind | Cause | Fix |
| :--- | :--- | :--- | :--- |
| `TV_USAGE` | `usage` | an unknown option or command, a missing argument, a bad value, or a flag another command takes | the message names it, with a suggestion |
| `TV_CONFIG` | `config` | the config didn't load, has an unknown key or bad value, or a step failed | the message names the file, the key or the step |
| `TV_UNSUPPORTED` | `browser` | the browser didn't start, or can't do what was asked, such as throttling on WebKit | pass `--browser chrome`, or install Chrome |
| `TV_TIMEOUT` | `browser` | the page never became ready | check the URL and `readyMark` |
| `TV_INPUT` | `input` | a build directory without `index.html`, or a URL that didn't answer | pass the build's output directory, or a reachable URL |
| `TV_INTERNAL` | `other` | a bug in trivium | report it with the command and output |

## Related

- [glossary.md](glossary.md): what each metric means
  and how it's measured
- [config.md](config.md): every key, flag and environment variable
