# Measuring

Each rule here keeps a run from reading faster
or slower than the page is.

## A fresh view per run

Every run opens a new view, since a reused one keeps fonts
and compiled code.
Chrome is one process for every view, and so is its HTTP cache,
so a cold run also turns the cache off.
WebKit gives each view its own cache, so a fresh view is cold.
`--repeat` loads the page once in the view,
then measures the second visit.

## Waiting for the page to settle

Nothing waits a fixed time.
A page is settled when no request has been in flight for 500 ms
and an idle callback has run; if that callback started a request,
such as an idle-time prefetch, the wait starts again.
A page that polls or streams never settles, so the wait ends after 15 s.
On WebKit, which can't report requests in flight,
a new Resource Timing entry stands in for a request.

## Interactions

A step's input is native, so the browser times it as a person's.
Event Timing entries arrive late, so each is matched to its step by
when its input happened, once the last step has run
and a few more frames have painted.
Latency is the longest entry sharing an interaction;
INP, under 50 interactions, is the worst one.
Layout shift counts every shift, the ones after input too,
which CLS leaves out.

## Comparing

`compare` loads each side once unrecorded, then alternates,
A B then B A, so neither side always goes first.
A difference within twice the larger side's median absolute deviation,
or under 2% of A, is marked `~`, as noise.

## Budgets

`load --budget`, or the config's `budget`, holds each median to a limit.
A limit fails only when the whole band,
the median ± its median absolute deviation, is over it;
a limit inside the band passes as "within noise of",
since another run could land on either side.
Bytes have no noise, so a size over its limit fails.
A budgeted metric the run didn't measure, such as TBT on WebKit,
fails with the reason, so a budget never passes unchecked.

## Related

- [glossary.md](glossary.md): each metric, and how it's measured
- [config.md](config.md): the keys and flags named here
