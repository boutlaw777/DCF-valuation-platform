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
"did this model's conclusion change when it was last refreshed". Save a version to set
the comparison point.

---

## Bulk create and deep links

**Bulk create** (`/model/new` → *Bulk Create*): paste a coverage list, one ticker per
line or comma separated. Models build one at a time so a single bad ticker cannot fail
the batch; each row reports success, failure, or warnings as it completes.

**Deep links** — for handing off from BOE Analytics:

```
/model/new?ticker=AAPL            prefills the ticker
/model/new?ticker=AAPL&build=1    builds immediately
```

**Duplicate warning:** creating a model for a ticker that already has one shows the
existing models with their last-updated dates before letting you proceed. Two models for
one company is legitimate for separate scenarios — the warning just makes it deliberate.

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
  badge — there is nothing to compare against.
- **DCF and BOE Analytics do not share a data feed.** DCF pulls from Financial Modeling
  Prep (`src/lib/fmp.ts`); Analytics ingests SEC XBRL and cross-references it against
  SimFin. The Issue #1 fix made DCF consistent with *its own* displayed actuals, not with
  Analytics — the two can still show different figures for the same company without
  either being wrong. Full write-up and the open decision: `PDR/docs/data-lineage.md`.
