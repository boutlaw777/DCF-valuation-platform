# BOE DCF

Institutional DCF modelling for equity research. Build a discounted cash flow model
from a company's reported filings, stress it across bear/base/bull, defend it, and
export the whole thing as a linked Excel workbook.

Ratings are withheld — not guessed — when the assumptions behind them contradict the
filings. See [docs/FEATURES.md](docs/FEATURES.md) for the reasoning behind that and
the rest of the model workflow.

---

## Requirements

- **Node 20+**
- **Two API keys.** Neither has a usable default:
  - [Financial Modeling Prep](https://site.financialmodelingprep.com/developer/docs) —
    every model is grounded in filings pulled from here. Without it, model creation
    fails outright rather than falling back to generic constants.
  - [DeepSeek](https://platform.deepseek.com) — assumption adjustment, narrative,
    MD Interview, investment view, QC review. Without it, models still build from
    reported financials but are marked `derived` instead of `ai-adjusted`, and the
    AI features return errors.

## Setup

```bash
npm install
cp .env.example .env    # then fill in FMP_API_KEY, DEEPSEEK_API_KEY, AUTH_SECRET
npm run db:generate
npm run db:push
npm run dev
```

Open http://localhost:3000 and register an account. Every route except `/login` and
`/register` requires a session.

`.env.example` documents each variable and what breaks without it. Generate
`AUTH_SECRET` with `npx auth secret`.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Development server |
| `npm run build` | Production build |
| `npm run start` | Serve the production build |
| `npm test` | Run the test suite once |
| `npm run test:watch` | Tests in watch mode |
| `npm run lint` | ESLint over the whole project |
| `npm run db:generate` | Regenerate the Prisma client |
| `npm run db:push` | Apply `prisma/schema.prisma` to the database |
| `npm run db:studio` | Prisma Studio |
| `npm run db:inspect` | Run every stored model through the validation gate and the valuation engine, and print what the dashboard would show for each |

`db:inspect` is the fastest way to see whether a change moved any real model's rating.

## Architecture

```
src/
  app/
    api/                  route handlers — all authenticated, all model-scoped
    dashboard/            Coverage Universe
    model/new/            single and bulk model creation
    model/[id]/           the model itself: output, assumptions, financials,
                          comps, charts, versions, trace, interview, memo, QC
  components/model/       one component per tab, plus the warning/alert surfaces
  lib/
    projection.ts         THE valuation engine — three linked statements + DCF
    valuation.ts          the guarded entry point every surface calls
    assumptionDefaults.ts filings-derived baseline; AI reconciliation
    assumptionValidation.ts  the confidence gate that withholds ratings
    rating.ts             BUY/HOLD/SELL bands and drift detection
    excel/                workbook builder — live formulas, not pasted values
    authz.ts              model-ownership checks for the API routes
```

### One valuation engine

`src/lib/projection.ts` contains the only DCF. Everything that displays an intrinsic
value goes through `src/lib/valuation.ts`, which wraps it and returns `null` — never
`0`, never `NaN` — for a model that cannot support a valuation.

This is load-bearing. Each surface used to carry its own copy of the model, all of
which omitted the working-capital change that the engine included; on a
working-capital heavy grower they disagreed by ~40% on the same saved model. If you
add a surface that needs a price, call `modelIVPS` or `modelValuation`. Do not
re-derive it locally.

### Testing

```bash
npm test
```

The suite covers the assumption baseline, the AI reconciliation guards, the
projection engine (losses, tax, balance-sheet integrity, legacy models saved before
fields existed), the valuation entry point, the rating bands, and the Excel export's
cell wiring. It is the regression net for the valuation logic specifically — there
are no component or route tests yet.

## Notes for contributors

Read [`AGENTS.md`](AGENTS.md) first: this is Next.js 16, where several conventions
differ from older versions — middleware is `src/proxy.ts` and exports `proxy`, and
route `params` are async.
