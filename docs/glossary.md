# Glossary

The terms trivium's output uses, what each means,
and how trivium measures it.

- [Web Vitals](#web-vitals)
- [Interactions](#interactions)
- [A fair run](#a-fair-run)
- [Bytes](#bytes)
- [Caching](#caching)
- [Browsers](#browsers)

## Web Vitals

| Term | Meaning | How trivium measures it |
| :--- | :--- | :--- |
| **Rating** | Whether a value is good, needs improvement or poor, by a published threshold. | web.dev's thresholds for TTFB (800 and 1,800 ms), FCP (1,800 and 3,000 ms), LCP (2,500 and 4,000 ms), CLS (0.1 and 0.25) and INP (200 and 500 ms), and Lighthouse's mobile scoring for TBT (200 and 600 ms). A metric without one, such as Load, has no rating. |
| **Core Web Vitals** | Google's three user-experience metrics: LCP for loading, INP for responsiveness, CLS for visual stability. "Good" is LCP ≤ 2.5 s, INP ≤ 200 ms and CLS ≤ 0.1, at the 75th percentile of real visits. | As lab measurements, the median of `--runs`. A lab median isn't a field p75: compare a change against the last run, not against the thresholds alone. |
| **LCP: Largest Contentful Paint** | When the largest image or text block in the viewport painted, from the start of navigation. | The last `largest-contentful-paint` entry, read once the page settles. The observer is in place before the page's own scripts, and nothing is clicked during a load, which would stop LCP early. |
| **FCP: First Contentful Paint** | When the browser first painted any text, image or SVG. | The `first-contentful-paint` paint entry. A load waits for it before it starts waiting for the page to settle. |
| **CLS: Cumulative Layout Shift** | A unitless score for content that moved without input: the worst burst of shifts under 1 s apart, at most 5 s long. | The same session windows over `layout-shift` entries, leaving out shifts within 500 ms of input. It covers the load until the page settles, so it reads lower than a whole visit's CLS. Chrome only. |
| **TTFB: Time to First Byte** | When the first byte of the page's response arrived, redirects and connection setup included. | The navigation entry's `responseStart`. Under `--throttle mobile` it includes the preset's 562.5 ms of request latency. |
| **TBT: Total Blocking Time** | A lab metric for startup work that would delay input: each main-thread task's time over 50 ms, summed. An 80 ms task adds 30 ms. | Over `longtask` entries from FCP until the page settles; Lighthouse stops at Time to Interactive, so the two can differ. Chrome only. |
| **Longest task** | The single longest main-thread task during the load. | The longest `longtask` entry, before FCP included. It names the one task to split when TBT is high. Chrome only. |
| **Ready** | When the page is interactive, which only the page knows: for an app, right after hydration. | The config's `readyMark`, a `performance.mark()` the page sets, by its `startTime`; without one, the `load` event's end. The row is named after the mark. |
| **Element** | When the config's `element` first matched its selector, such as the first search result. | A `MutationObserver` from before the page's scripts, stopping at the first match. It times when the element entered the DOM, not when it painted. Chrome only. |
| **Load** | When the `load` event finished: every image, script and stylesheet the HTML named had arrived. | The navigation entry's `loadEventEnd`. |

- [Web Vitals](https://web.dev/articles/vitals)
- [LCP](https://web.dev/articles/lcp)
- [CLS](https://web.dev/articles/cls)
- [TBT](https://web.dev/articles/tbt)
- [TTFB](https://web.dev/articles/ttfb)

## Interactions

| Term | Meaning | How trivium measures it |
| :--- | :--- | :--- |
| **INP: Interaction to Next Paint** | A visit's responsiveness: its slowest click, tap or key press, from input to the next frame, input delay and event handlers included. Good is ≤ 200 ms; poor is over 500 ms. | The worst step's latency over the config's `steps`, as a page with under 50 interactions counts it. |
| **Event Timing** | The browser's own timing of each input event, the source of INP. It groups the events one input fires under an `interactionId`. | One `event` observer with a 16 ms threshold. A step's latency is the longest entry sharing an `interactionId`. The browser rounds durations to 8 ms and drops those under 16 ms, so `0 ms` means under 16 ms. |
| **Native input** | Input the browser treats as a person's (`isTrusted`), so Event Timing records it. Script-dispatched events and filling a field's value directly record nothing. | Steps run through `Bun.WebView`'s `click`, `press` and `type`, which send native input. |
| **Step** | One scripted interaction in the config, with a label. | Each Event Timing entry and layout shift goes to the step whose input came before it, once every step has run. Read per step, a late entry would count for the next one. |
| **Loader time** | How long a loading indicator stayed visible after a step. INP stops at the next frame, so a click that shows a spinner while a chunk loads can score well. | A `MutationObserver` on the config's `loaders`, counting the time any of them has a box on screen, within each step's window. |
| **Layout shift, per step** | How far content moved during a step, and which element moved most. | Every `layout-shift` in the step's window, the ones after input too, which CLS leaves out. The element that moved most is the shift source with the largest box, averaged over runs. Chrome only. |

- [INP](https://web.dev/articles/inp)
- [Event Timing](https://developer.mozilla.org/en-US/docs/Web/API/PerformanceEventTiming)

## A fair run

| Term | Meaning | How trivium measures it |
| :--- | :--- | :--- |
| **Lab and field data** | Lab data comes from controlled runs: one machine, a set network and CPU, a known cache. Field data comes from real visits. Lab runs find what changed; field data says how visitors fare. | Lab only. Every report names its browser, throttling, run count and whether the loads were cold or repeat visits. |
| **Throttling** | Slowing the network and CPU toward a target device. | Lighthouse's presets as it applies them with `--throttling-method=devtools`, so trivium's numbers match that run's: `mobile` is 562.5 ms of request latency, 1,474.56 kbit/s down, 675 kbit/s up and a 4x slower CPU. Lighthouse's default instead simulates a 150 ms round trip and 1,638.4 kbit/s from an unthrottled run, so its numbers differ. `desktop` is Lighthouse's Dense 4G through the same adjustment, 150 ms and 9,216 kbit/s each way at full CPU speed; Lighthouse itself applies no network throttling on desktop. The CPU slowdown divides this machine's speed, so a fast laptop at 4x isn't a phone. Chrome only. |
| **Cold load** | A first visit: nothing cached. | A new view each run, since a reused one keeps fonts and compiled code. Chrome shares one HTTP cache across views, so trivium also turns it off over CDP; WebKit gives each view its own. |
| **Repeat visit** | A second visit with a warm cache, as a returning visitor makes. | `--repeat` loads the page once in the view, waits for it to settle, then measures a second load in the same view. |
| **Settled** | When the page has stopped loading: no requests, and nothing scheduled for idle time. | No request in flight for 500 ms, then an idle callback; if that callback started a request, such as a prefetch, the wait starts again. It never sleeps a fixed time, and gives up after 15 s for a page that polls or streams. |
| **Median** | The middle value of the runs, which one slow run can't move. | Every metric is the median of `--runs`. |
| **Noise** | How much a metric moves between identical runs. | The median absolute deviation, shown as `±`. In `compare`, the larger of the two sides'. |
| **Within the noise (`~`)** | A difference too small to be the change. | `compare` marks one inside twice the noise, or under 2% of A. A same-build comparison reads 9 ms faster without the rule. |
| **Alternation** | Running A and B in turns, so drift in the machine or network hits both. | One unrecorded load of each side, then A B, B A, A B, …, so neither side always goes first. |

- [Lab and field data](https://web.dev/articles/lab-and-field-data-differences)
- [Lighthouse throttling](https://github.com/GoogleChrome/lighthouse/blob/main/docs/throttling.md)

## Bytes

| Term | Meaning | How trivium measures it |
| :--- | :--- | :--- |
| **Transferred** | What crossed the network for a load, compressed, headers included. | On Chrome, CDP's `encodedDataLength` per request, grouped by resource type. On WebKit, Resource Timing's `transferSize`, same-origin only, since a cross-origin entry without `Timing-Allow-Origin` reads 0. A kB is 1,000 bytes. |
| **Requests** | How each request was answered: downloaded, revalidated with a `304`, or from the cache with no request. | On Chrome, from CDP's response events. On WebKit, a same-origin entry with 0 bytes transferred came from the cache. |
| **Prefetched** | A file fetched at low priority for later, by `<link rel="prefetch">`. | A prefetch Chrome reports as type "Other" with a `.js` URL is counted as `Script (prefetched)`. |
| **Raw, gzip and brotli** | A file's size as built, and compressed as a server would send it. | `bundle` compresses each file at the highest settings, gzip level 9 and brotli quality 11. A server compressing on the fly uses lower settings and sends more. |
| **Initial and lazy** | Initial files load with the page; lazy ones load when something asks for them. | `index.html`, plus what it links with `<script src>` or `<link rel>` as `modulepreload`, `stylesheet` or `icon`, is initial. Every other file in the build is lazy, an `<img>` in the HTML included. |
| **Inline** | Styles and scripts inside `index.html`, which no file row counts. | `bundle` sizes each `<style>` and `<script>` block of 100 bytes or more. |

## Caching

| Term | Meaning | How trivium measures it |
| :--- | :--- | :--- |
| **Content hash** | A digest of a file's bytes in its name, such as `app-dq3rt9wz.js`, so a changed file gets a new URL. | The config's `assets.hash`, by default Vite's 8 characters before the extension. `bundle --base` strips it to match a file across two builds. |
| **Immutable asset** | A hashed file can be cached for good, as its URL never serves other bytes: `Cache-Control: public, max-age=31536000, immutable`. | `cache` fails a hashed file under a year's `max-age`, and warns on one without `immutable`, which a reload revalidates. |
| **Revalidation, ETag and `304`** | Asking whether a cached copy is still current: the browser sends the ETag it has, and the server answers `304 Not Modified` without the body. | Counted as revalidated in `load` and `compare`. `compare` serves a build directory with an ETag and `max-age=0`, so every repeat visit revalidates. |
| **HTML freshness** | The page itself has to revalidate, or a deploy stays hidden behind the cached copy. | `cache` fails HTML marked `immutable` or cached an hour or more. |
| **Compression** | `Content-Encoding: br` or `gzip` on text. | `cache` asks with `Accept-Encoding: br, gzip`, and warns on text sent without an encoding. |
| **Edge** | A CDN's copy of a response, which can differ from the origin's. | `cache` shows Cloudflare's `cf-cache-status`. It checks only the page's own origin, since a CDN's files follow that CDN's headers. |

[HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)

## Browsers

| Term | Meaning | How trivium measures it |
| :--- | :--- | :--- |
| **`Bun.WebView`** | Bun's browser driver: macOS's WebKit, or an installed Chrome. | Every browser command opens one 1400 × 900 view per run. |
| **CDP: Chrome DevTools Protocol** | Chrome's instrumentation: network events, throttling, cache control. | trivium's Chrome runs use it for requests, bytes, throttling and the cache switch. WebKit has none. |
| **Init script** | Code that runs in each new document before the page's own scripts. | On Chrome, the observers go in as one, so nothing early is missed. WebKit can't run one, so they start right after navigation and read the entries the browser buffered; `element` can't be timed there. |
| **Buffered entries** | Performance entries the browser kept from before an observer started. | Every observer asks for them, which is what lets WebKit runs read paint, LCP and Event Timing at all. |

[CDP](https://chromedevtools.github.io/devtools-protocol/)

## Related

- [measuring.md](measuring.md): the rules a run follows, in prose
- [config.md](config.md): the keys and flags named here
