# BOE DCF — Feature Guide

Reference for the parts of the platform whose purpose isn't obvious from the UI. Written
in response to the Aug 2026 QA review (improvement #6), which flagged **MD Interview**
and **Generate Investment View** as valuable but unclear during testing.

---

## Assumption sourcing and the confidence gate

Every model starts from a **grounded baseline** derived from the company's own reported
financials — trailing EBIT margin, revenue CAGR, working-capital days, opening balance
sheet, and current/non-current debt split. The AI layer then *adjusts* that baseline for
forward outlook; it never authors it from scratch.

**Reported facts are never AI-authored.** Share count, net debt, and every opening
balance-sheet figure (cash, receivables, inventory, payables, debt, PP&E, equity,
other assets and liabilities) are taken from the filings and pinned. The AI is asked
only for forward-looking judgements; if a response tries to restate one of these, the
filing value wins and the attempt is reported as a rejection rather than dropped
silently. A hallucinated opening balance sheet breaks the projected balance-sheet tie
and can satisfy the zero-opening-debt check that exists to catch exactly that.

**Provenance** is recorded on each model:

| Value | Meaning |
|---|---|
| `ai-adjusted` | Derived from filings, then adjusted by the AI assumption service |
| `derived` | Derived from filings only — the AI service was unavailable |
| `template` | Generic constants, no usable filings. **Not a valuation.** |

**The confidence gate.** Before a rating is shown, assumptions are checked against the
filings (`src/lib/assumptionValidation.ts`). If anything critical fails — base margin
more than 500bps from the trailing actual, a bull case below the actual margin, terminal
growth at or above bear WACC, zeroed opening debt against a company that reports debt —
then:

- the model page shows **NOT RATED** instead of BUY/HOLD/SELL
- the Coverage Universe shows a **REVIEW** badge
- **Generate Investment View** is disabled

This is deliberate. A rating computed from assumptions that contradict the filings looks
like a conclusion but is an artifact. Reconcile the flagged assumptions, or press
**Re-derive from Filings** in the Assumptions tab to rebuild from reported actuals.

> Historical note: the platform previously fell back to a hardcoded 15% EBIT margin for
> *every* company whenever the assumption service failed, with no indication anything had
> gone wrong. That produced confident SELL ratings on companies earning twice that. The
> gate above exists so a silent failure can never again look like a finished valuation.

---

## One valuation engine

Every surface that shows an intrinsic value — the model header, the Coverage
Universe rating, the executive summary, the memo, MD Interview, QC Review, comps,
the formula trace and the Excel export — calls `src/lib/valuation.ts`, which wraps
the single DCF in `src/lib/projection.ts`.

This is worth stating because it was not true until recently. Each of those surfaces
carried its own copy of the model, and all of them omitted the working-capital change
from unlevered FCF while the engine included it. On a working-capital heavy grower
that is a ~40% gap on the same saved model — comfortably enough to move a name across
the ±10% rating band — and the Financials tab disagreed with the header of the page it
sits on. The copies also read growth arrays without bounds, so an AI growth path
shorter than the projection horizon produced a NaN share price.

`valuation()` returns **null**, not zero, when a model cannot support a DCF: no
reported financials, no share count, or terminal growth at or above the discount rate.
A screen showing `$0.00` reads as a valuation; the absence of one should read as an
absence.

If you add a surface that needs an intrinsic value, call `modelIVPS` or
`modelValuation`. Do not re-derive it locally.

---

## Refreshing a model

**Refresh Data** (model page, next to Save) reloads this model's *facts* from the data
feed: market price, reported fiscal periods, net debt and share count. It does not
touch a single analyst assumption — the point of a refresh is to re-score an existing
view against new information, not to regenerate the view.

**It snapshots first.** A version is saved before anything is overwritten, and the
refresh aborts if that snapshot fails. That snapshot is the comparison point the drift
badges use, so refreshing is now the normal way rating drift gets a baseline; you no
longer have to remember to save a version by hand.

**What it tells you afterwards**

- whether the rating moved, comparing the old rating *at the old price* against the new
  rating *at the new price*
- the price move, and the move in base intrinsic value
- whether the base fiscal year advanced

**The base-year warning matters.** When a new fiscal year is reported, opening balance
sheet assumptions — opening debt, cash, PP&E, working capital, equity — still reference
the previous base year. Refresh deliberately leaves them alone rather than silently
discarding analyst overrides. Use **Re-derive from Filings** in the Assumptions tab to
rebuild them, accepting that it discards manual edits.

**Why the rating change is reported here and not by the drift badge.**
`RatingDriftAlert` scores both intrinsic values against the *current* price, which
isolates valuation drift and deliberately ignores price moves. A name that crossed
HOLD → BUY purely because the stock fell will never trip it — and that is exactly the
case a refresh exists to surface. So the refresh reports it directly, in the banner.
The banner is per-session: reload the page and it is gone, and the Coverage Universe
still compares at a single price because version snapshots do not record the price they
were taken at.

---

## MD Interview

**What it is:** a pressure test. It simulates a Managing Director interrogating you on
the model you just built, then grades how well you defended it.

**What it does not do:** it does not change the model, the assumptions, or the rating. It
is a rehearsal tool, not part of the valuation.

**How it works**

1. It generates questions from *your* model's actual numbers — e.g. "Your base IVPS is
   $124.72 against a market price of $308.63. How do you defend that?" or "Why is the
   bear case only 12% below base? Isn't that too narrow?"
2. You type your answer in your own words.
3. The AI grades it **A–F** and returns: what you got right, what you missed, an ideal
   answer, and a follow-up question the MD would ask next.
4. Answering multiple questions builds a **session grade** — the average across them.

**When to use it**

- Before presenting a name to an IC or a client
- After building a model with an unintuitive output (a large downside on a well-liked
  company), to check whether you can actually defend the assumptions
- Training new analysts — the graded feedback names the specific gap

**How to read the grade.** A low grade means your *defence* was thin, not that the model
is wrong. Read the "missed" list: if it names an assumption you hadn't consciously
chosen, that is the real finding.

---

## Generate Investment View

**What it is:** turns the finished model into the prose top-sheet of a research note.

**Input:** the computed model — bear/base/bull IVPS, upside vs market price, WACC,
terminal growth, EBIT margin, revenue growth, and the trailing actuals.

**Output:**

- **Investment view** — a paragraph stating the thesis and what the valuation implies
- **Recommendation** — BUY / HOLD / SELL
- **Conviction** — High / Medium / Low
- **Key drivers** — what has to go right for the base case
- **Key risks** — what breaks it

**When to use it:** once the assumptions are settled. Running it earlier just produces
prose you will have to discard.

**Constraints**

- Disabled while any critical assumption warning is open — it would generate a confident
  thesis on inputs that contradict the filings.
- It describes the model; it does not validate it. If the assumptions are wrong but not
  wrong enough to trip the gate, the prose will confidently explain a wrong number.
- Regenerating overwrites the previous view. Save a model version first if you want to
  keep it.

---

## Coverage Universe signals

| Badge | Meaning |
|---|---|
| **BUY / HOLD / SELL** | Rating from base IVPS vs market price, ±10% band |
| **REVIEW** (amber) | Rating withheld — assumptions contradict the filings |
| **was HOLD** (amber, next to rating) | Rating moved since the last saved version |
| **moved** (blue) | Intrinsic value moved ≥20% but stayed in the same rating band |

Rating-drift badges compare against the most recent **saved version**, so they answer
"did this model's conclusion change when it was last refreshed". **Refresh Data** takes
that snapshot automatically, so the comparison point is set for you; saving a version by
hand still works and is worth doing before a deliberate re-cut of the assumptions.

Both intrinsic values are scored against the current price, so these badges show
*valuation* drift. A rating that moved because the stock moved is reported by the
refresh banner on the model page instead — see **Refreshing a model** above.

---

## Bulk create and deep links

**Bulk create** (`/model/new` → *Bulk Create*): paste a coverage list, one ticker per
line or comma separated. Models build one at a time so a single bad ticker cannot fail
the batch; each row reports success, failure, or warnings as it completes.

Names in the list that already have a model are flagged before anything is built, with
a choice: skip them and build the rest, or build all of them anyway. Bulk create used
to de-duplicate only *within* the pasted list, so pasting a coverage list twice quietly
produced a second model for every name in it.

**Deep links** — for handing off from BOE Analytics:

```
/model/new?ticker=AAPL            prefills the ticker
/model/new?ticker=AAPL&build=1    builds immediately
```

**Duplicate warning:** creating a model for a ticker that already has one shows the
existing models with their last-updated dates before letting you proceed. Two models for
one company is legitimate for separate scenarios — the warning just makes it deliberate.

---

## Regression cover

`npm test` covers the parts of this document that are load-bearing: the filings-derived
baseline, the AI reconciliation guards (including the pinned reported facts), the
projection engine, the confidence gate, the rating bands, and the Excel export's cell
wiring. `npm run db:inspect` runs every stored model through the gate and the valuation
engine and prints what the dashboard would show — the quickest way to see whether a
change moved a real name's rating.

Two behaviours are pinned deliberately and should not be "fixed" without reading why:

- **An unbalanced opening balance sheet stays unbalanced.** The projection is an
  identity over its opening balances. Plugging the gap would hide the very thing the
  confidence gate exists to surface.
- **Rating-drift badges ignore price moves.** They score both intrinsic values against
  the current price to isolate valuation drift; the refresh banner reports price-driven
  rating changes instead.

---

## Known limitations

- **WACC is an estimate.** Cost of equity uses CAPM with an assumed **beta of 1.0**;
  there is no beta feed. Weights use market cap where available, book equity otherwise.
  Every model flags this under "Not grounded in filings" — analysts should override with
  a bottom-up cost of capital for any name that matters.
- **Market inputs are static.** Risk-free rate and equity risk premium are constants in
  `src/lib/assumptionDefaults.ts` (`MARKET_INPUTS`), with a `reviewedOn` date. Review
  quarterly.
- **Other assets and liabilities are held flat** across the projection.
- **Rating drift needs a saved version.** Models with no version history show no drift
  badge — there is nothing to compare against. Pressing **Refresh Data** creates one.
- **Version snapshots do not record the market price** they were taken at, so the
  Coverage Universe cannot distinguish a rating that moved on price from one that moved
  on the model. The model page reports it at refresh time; persisting it would need a
  column on `ModelVersion`.
- **Refresh does not re-derive opening balances.** When the base fiscal year advances,
  the opening balance sheet still references the prior year until an analyst presses
  **Re-derive from Filings**. This is deliberate — the alternative silently discards
  analyst overrides — but it means a refreshed model can carry a stale opening balance
  sheet, and the banner says so.
- **DCF and BOE Analytics do not share a data feed.** DCF pulls from Financial Modeling
  Prep (`src/lib/fmp.ts`); Analytics ingests SEC XBRL and cross-references it against
  SimFin. The Issue #1 fix made DCF consistent with *its own* displayed actuals, not with
  Analytics — the two can still show different figures for the same company without
  either being wrong. Reconciling them is an open product decision, not a bug to fix in
  this repo.
- **Terminal value is discounted at year *n*, while the explicit forecast uses the
  mid-year convention.** Strictly, a perpetuity of mid-year flows would discount at
  *n* − 0.5, so this is mildly conservative. Both the app and the exported workbook use
  the same convention, so they agree with each other.
- **Terminal-year capex does not equal D&A.** Both are percentages of revenue derived
  from history, so the perpetuity is not a true steady state. Override the capex or D&A
  percentage on any name where the gap is material.
- **Losses claim no tax benefit.** A projected loss pays no tax and receives no
  carry-back or carry-forward credit, so stressed scenarios are conservative on tax.
