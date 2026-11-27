# The name

*Trivium* is Latin for the place where three roads meet: *tri-*, three,
and *via*, road.
Its motto, *Tres viae, una mensura*, is "three roads, one measure",
and both halves describe the tool.

## Three roads

A page reaches a person by three roads, and trivium measures each:

| Road | What it measures | Commands |
| :--- | :--- | :--- |
| Loading | how soon the page appears, and what it costs | `load`, `compare`, `bundle` |
| Interacting | how fast it answers a click or a key | `interactions` |
| Delivery | whether it comes from the cache or the network | `cache` |

## One measure

Every road is measured the same way: a fresh view per run,
the same throttling, and the median of several runs with its run-to-run
noise beside it.
So a number from one run compares with a number from the next,
and `compare` can say when a difference is only noise.

## Three arts

In the medieval schools, the trivium was the first three of the liberal
arts: grammar, logic and rhetoric.
They map onto the three Core Web Vitals:

| Art | What it's about | Vital | Why it fits |
| :--- | :--- | :--- | :--- |
| Grammar | structure and form | CLS | things stay where the page put them |
| Logic | reasoning and response | INP, or TBT in a load | how the page thinks when asked something |
| Rhetoric | the case made to an audience | LCP | the page's main argument arriving |

The output keeps the vitals' own names,
which are what Lighthouse and the field data use;
the arts are a way to remember what each one means.

## Trivial

*Trivial* comes from *trivium*: what was talked over
where the roads met, so the everyday.
That's the aim for measuring a page: one command, no dependencies,
and a verdict on the first line.

## The inscription

The README's screenshots are framed like a Roman milestone.
TRIVIVM is spelled with a V, as inscriptions spelled it,
since classical Latin had no separate U.
TRES VIAE · VNA MENSVRA is the motto, and MMXXVI, 2026,
the year of the first release.
trivium has a sibling, bivium, where two roads meet:
it picks which tests a change needs to run.

## Related

- [glossary.md](glossary.md): each metric, and how trivium measures it
- [measuring.md](measuring.md): what makes one measure fair
