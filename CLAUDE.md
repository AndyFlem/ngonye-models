# CLAUDE.md

Guidance for working in this repository. It covers how the code is structured and how it runs. `README.md` is the user-facing guide and has been checked against the code. If you change behaviour described in either file (outputs, parameters, water-year handling, known issues), update both files.

## What this is

This is a Node.js (ES modules) power and energy model for the Ngonye Falls run-of-river hydropower plant on the Zambezi (Zambia). It does two things:

1. **Hydrology:** builds a long synthetic daily flow series for Ngonye (WY1924 to the cutoff year) from the Victoria Falls gauge record, correlated against the shorter Sioma/Ngonye gauge record.
2. **Plant model:** for each historic day it allocates river flow to environmental flows, spill and the generation canal. It then works out headpond and tailwater levels and head losses, and turbine/generator output, before aggregating the energy statistics.

There is no build step, test suite or linter. Scripts are plain `node` files whose configuration is held in constants at the top of each file. They read and write CSVs under `data/`. The committed outputs under `data/` are the project's results: regenerating them changes tracked files.

## Setup and commands

```bash
npm install          # d3, d3-array, luxon (node_modules is not committed)
# nodemon is used by scripts/*.sh but is NOT a dependency: install globally if needed
```

All scripts resolve paths relative to their own file (`fileURLToPath(import.meta.url)`), so they can be run from any working directory.

| Step | Command | Reads | Writes |
|---|---|---|---|
| 1. Synthetic flow series | `node lib/ngonyeFlow/syntheticFlowSeries.js` | `data/gaugeData/daily_gauge_{vicfalls,ngonye}.csv` | `data/syntheticFlowSeries/{cutoffWaterYear}/ngonyeFlowDaily.csv`, `ngonyeFDCs.csv`, `vicFallsDaily_*.csv`, `sioma_*.csv` |
| 2. Flow statistics | `node lib/ngonyeFlow/flowStatistics.js` | `.../{year}/ngonyeFlowDaily.csv` | `.../{year}/processed/*.csv` (incl. `daily.csv`) |
| 3. Plant models | `node lib/ngonyePlantModel/modelRunner.js` | `processed/daily.csv`, `modelParameters.js`, `lookups/` | `data/ngonyePlantModels/models/{modelRef}/{modelRef}_pe_*.csv`, `models/modelStatistics.csv` |
| CCIA setup | `node lib/ngonyePlantModel/cciaSetup.js` | `ccia/Ngonye_CC_flows_combined.csv`, `syntheticFlowSeries/{set}/processed/daily.csv` | `ccia/flowModels/{set}/{scenario}.csv`, **overwrites** `ccia/cciaModels_{set}.csv` |
| CCIA, one plant vs all climate flows | `node lib/ngonyePlantModel/cciaRunner.js` | `ccia/cciaModels_{set}.csv`, `ccia/flowModels/{set}/` | `ccia/cciaModels_{set}.csv`, `ccia/plantModels/{set}/{scenario}/` |
| CCIA, many plants vs one climate flow | `node lib/ngonyePlantModel/cciaScenariosRunner.js` | `cciaModelParameters.js`, one flow file | `ccia/plantModels/{flowName}/...` |
| Watch mode | `cd scripts && ./runner.sh` (or `./cciaRunner.sh`) | | nodemon reruns the runner on model or parameter changes; it is started with `&`, so it runs in the background |

Configuration constants to check before running:
- `syntheticFlowSeries.js` and `flowStatistics.js`: `cutoffWaterYear` (currently `2024`). This picks the `data/syntheticFlowSeries/{year}/` folder.
- `cciaSetup.js`: `hydrologySet` (currently `'2024'`). `cciaRunner.js`: `hydrologySet` (`'2024'`) and `plantModelRef` (`'sh_2024_7.8mhead'`, the EPC contract base case). Keep the two `hydrologySet` values in step: `cciaRunner` reads the flow files `cciaSetup` writes.
- `cciaScenariosRunner.js`: `cciaFlowSSPRef`, `cciaForecastPeriod`, `cciaFlowModelRef`.

Warning: `syntheticFlowSeries.js` deletes every file in its output folder before writing.

## Code layout

```
lib/
  dates.js                       Sets Luxon default zone to UTC; parseDay() for d3.autoType dates. Import first in every entry script
  library.js                     movingAverage, movingAverage2, interpolate (1-D, throws out of range),
                                 interpolate2d (bilinear on a 2-D table, throws out of range)
  ngonyeFlow/
    syntheticFlowSeries.js       Vic Falls -> Ngonye FDC-scaling method (see syntheticFlowSeries.md)
    flowStatistics.js            Entry point: loads ngonyeFlowDaily.csv, writes processed/*
    flowStatisticsLibrary.js     processDailyFlow(): FDC percentiles, water year/month/week/day,
                                 weekly/monthly/yearly aggregates, exceedance tables
  ngonyePlantModel/
    modelRunner.js               Main runner: every model in modelParameters.js
    cciaSetup.js / cciaRunner.js / cciaScenariosRunner.js   Climate change impact assessment (CCIA)
    model/
      plantModel.js              Daily loop; orchestrates the sub-models below
      eFlowsSetup.js             Annotates a flow series with EWR exceedance and flow band (see eFlowsSetup.md)
      eFlowsModel.js             eFlow per channel for (month, flow band), scaled down if > river flow
      flowsModel.js              eFlows, canal flow, spill split by channel, channel totals
      levelsAndLossesModel.js    Headpond, tailwater, gross head, left-channel/canal/turbine head losses
      powerAndEnergyModel.js     Hillchart efficiency, unit/generator/plant power, daily energy
      statistics.js              Flattens daily results and builds all aggregates and summary stats
data/
  gaugeData/                     Raw inputs: Vic Falls daily flow (1924-), Sioma daily level (2005-)
  syntheticFlowSeries/{2016,2024}/   Hydrology sets ("hydrologySet"); processed/daily.csv feeds the plant model
  ngonyePlantModels/
    modelParameters.js           baseParams, models[], lookupFilesets[] (used by modelRunner, cciaRunner)
    cciaModelParameters.js       Same shape, used by cciaScenariosRunner
    day.js                       Reference dump of one fully-annotated day object (not imported)
    lookups/                     CSV tables (hillcharts, head losses, tailwater, eFlows, spill)
    models/                      Outputs of modelRunner
    ccia/                        CCIA inputs and outputs
  other/, upstream/              Supporting datasets (rainfall, Kariba, floods, backwater): not used by the code
```

## How the plant model works

### Parameters
`modelRunner` merges `{...baseParams, ...modelEntry}` and then attaches `params.lookupFileset = lookupFilesets.find(ref == params.lookupsFileset)`. That fileset maps logical table names to CSVs in `lookups/`. Two plant designs are in use, selected by `type` and `lookupsFileset`:
- `sh`: the Sinohydro/Andritz EPC bid (default). It uses `unitLimits.overloadCfs` and `floodFlowCfs`, which are straight lines in head/flow space on the hillchart.
- `fs`: the feasibility-study design.

`hydrologySet` (`'2016'` or `'2024'`) picks which synthetic flow series is used.

### Re-run logic
`modelRunner` reads `models/modelStatistics.csv`. A model runs only if its `modelRef` is missing there, its `energyAnnualMean` is null, or it has `force: true`. To rerun a model after a code change, set `force: true` on it or delete its row.

### eFlows annotation
If `processed/daily.csv` has no `ewrExceedance`, `modelRunner` calls `eFlowsSetup(daily, daily)` and **writes the annotated series back over `processed/daily.csv`**. Re-running `flowStatistics.js` strips these columns, and they are rebuilt on the next model run. EWR method: on each "measurement day" (8th, 18th and 28th of each month, plus 1 Oct) the flow's exceedance is computed against that calendar day's FDC (1% steps). Where several percentiles share the same flow, the lowest exceedance is taken, matching Excel `MATCH(…,-1)` in the Sinohydro energy evaluation workbook (the `.xlsm` in `data/`). That exceedance sets the flow band for the following ~10-day period. Bands: `Wet` (<0.099), `Mod_Wet`, `Normal`, `Mod_Dry`, `Dry` (>=0.899).

### Daily pipeline (`plantModel.js`)
Each day is a mutable object that the sub-models annotate in place:
1. `flowsModel(day)` → `day.flows`
   - eFlows for channels A, C, D, E and FG come from `eflows_channel_flows.csv`. The category for each channel is taken from the `ewrCategorySet` row of `eflows_assurance_sets.csv` (e.g. "Recommendation 1" = B,B,B,B,C), indexed by month and flow band.
   - Canal flow = min(river − eFlows, `unitsAvailable × maximumFlowUnit`). It is set to 0 with `shutoffLowFlow` if below `minimumFlowUnit`.
   - Spill = river − eFlows − canal, split by channel using `channel_splill_proportions.csv` (sic) and capped by `spill_limits.csv`. FG takes the remainder. A spill below −1 throws `Spill is negative`.
   - `channels.left` = A + C + D + canal (flow upstream of the intake, used for left-channel head loss).
2. `levelsAndLossesModel.upstream(day)` → `day.levels`
   - Headpond is piecewise-linear in river flow (hard-coded: 990.0 m below 5000 m³/s), plus `headpondLift`.
   - Tailwater is interpolated from `tailwater_levels.csv`, plus `tailwaterLift`. Gross head = headpond − tailwater; a negative gross head throws.
   - Left-channel head loss is a 2-D lookup on (headpond, left-channel flow). Canal head loss is a 1-D lookup on canal flow.
3. **calc1**: units = ceil(canal / `maximumFlowUnit`). `unitHeadlosses` gives unit flow (canal split equally across units), turbine head loss and net head, and sets `shutoffLowHead` and `shutoffHighHead` (the latter only if `maximumHeadShutdown`). `powerAndEnergyModel` then gives the power.
4. **calc2**: a second pass with possibly one more unit:
   - `sh`: if calc1 is above the overload line, use +1 unit. calc2 is always recomputed.
   - `fs`: if generator power > `maxGeneratorOutput`, use +1 unit; otherwise calc2 = calc1.
5. Power: hillchart efficiency `interpolate2d(hillchart, unitFlow, netHead)`. Unit power = Q·H·9.81·999.7·η / 1e6 (MW). Generator efficiency is looked up on unit power / `ratedTurbineCapacity`. For `sh`, output is derated when above the flood-flow line. It is clipped to `maxGeneratorOutput` if `constrainFinalGeneratorOutput`. Plant power = generator × units; energy = power × 24 (MWh/day). Any shutoff flag zeroes the output.

**All reported results use `generation.calc2`.**

### Statistics (`statistics.js`)
`statistics(params, daily, fast)` returns `{daily, fdc, weekly, weeklySlim, monthly, yearly (water year), calendarYearly, calMonthly, calMonthlyEnergyExceedances, dailyExceedances (skipped if fast), monthlyExceedances, annualExceedances, durationVariability, statistics}`.
- The summary `statistics` object becomes the row in `modelStatistics.csv`: `energyAnnualMean` and `energyAnnualP50` (in **GWh**, because `aggregateYearly` divides MWh by 1000 even though its comment says MWh), `capFactorMean`, `p95Power`, shutoff proportions, `Skew`, and so on.
- It uses water years if the series starts in October, otherwise calendar years. It throws if any datetime is not at midnight UTC.
- To add an output column, add it to the relevant `daily`/`aggregate`/`aggregateYearly` mapping. To add an output file, also add a `writeFileSync` in the runner(s).

## Conventions

- ES modules only (`"type": "module"`). Import style: `import * as d3 from 'd3'`, `import { DateTime } from 'luxon'`.
- **Dates are UTC.** Every entry script starts with `import { parseDay } from '../dates.js'`, which sets `Settings.defaultZone = 'utc'`. Parse rows with `v.datetime = parseDay(v.date)`. Never use `.minus({hours})` or `startOf('day')` workarounds. Library code that builds dates passes `{ zone: 'utc' }` explicitly (see `eFlowsSetup.js`).
- **Write dates as ISO strings.** Before writing a CSV, convert any `DateTime` with `.toISODate()`, or drop it. `d3.csvFormat` writes a raw `DateTime` as epoch ms, and `.toISO()` adds a time and offset. Date columns are named `date` (`fromDate`/`toDate` in `flowStatistics.csv`).
- CSVs are parsed with `d3.csvParse(..., d3.autoType)` and written with `d3.csvFormat`. 2-D tables (hillcharts, left-channel head loss) are read with `csvParseRows`. Row 0 holds the column axis (head or level) and column 0 holds the row axis (flow).
- Each sub-model is a `setup(params)` factory that loads its lookups once and returns a per-day closure.
- Numbers are trimmed with a local `toP(num, precision)` (toPrecision) helper, which is duplicated in several files.
- `interpolate`/`interpolate2d` throw when the input is out of the table's range. Input flows or heads beyond a lookup's range are a common cause of crashes; extend the table rather than catching the error.
- Units: flow m³/s, levels m ASL, head m, power MW, energy MWh (daily, weekly and monthly aggregates) but GWh in yearly aggregates and summary stats, volumes km³ in plant stats and Mm³ in flow stats.
- **Water year** runs Oct–Sep and is **labelled by its starting calendar year**: `month >= 10 ? year : year - 1`. WY2024 = Oct 2024 – Sep 2025. `cutoffWaterYear = 2024` keeps data up to 30 Sep 2025 (`syntheticFlowSeries.js` filters `datetime < 1 Oct of cutoff+1`).
- `FDCPercentile` / `exceedance` values are fractions from 0 to 1 (exceedance probability), not 0–100.

## Gotchas and known issues

Check these before trusting or changing results:

- **Check results across timezones after touching dates.** Outputs must be byte-identical under `TZ=UTC`, `TZ=Africa/Lusaka` and `TZ=America/Sao_Paulo`. West-of-UTC zones are the sensitive case: a local-time conversion turns 1 Oct into 30 Sep and shifts water years and eFlow measurement days.
- **Floating-point noise in hydrology files.** Regenerating `data/syntheticFlowSeries/` on a different Node version changes trailing digits (relative differences around 1e-16). Plant outputs are rounded and stay identical. Compare numerically with a tolerance, not with a text diff.
- **CCIA rerun order.** After a model or lookup change, run `cciaSetup.js` first, because eFlows annotation changes alter the flow files. Then run `cciaRunner.js`. `cciaRunner` always reruns `Historic`, because the `meanVar` / `P50Var` comparisons need its stats in the same process.
- **`cciaRunner` skips scenarios that already have results.** Apart from `Historic`, it runs a scenario only if its `energyAnnualMean` is empty or its row has a `force` column set to true in `cciaModels_{set}.csv`. After a change to the model or statistics, force every row, or rerun `cciaSetup.js`, which clears the summary.
- **Outputs before `9656ebb` (15 Dec 2026)** had `plantPowerMin` = `plantPowerMax` in the weekly and monthly files, and `tailwaterLift` was ignored. All committed outputs have since been regenerated.
- **Windows git on the WSL repo.** VS Code opened through `\\wsl.localhost` uses Windows git, which has a separate identity and sees `scripts/*.sh` as mode 644. Keep `core.fileMode false` set in the clone, and never commit mode-only changes to the scripts.
- **`cciaSetup.js` resets the summary.** It rewrites `cciaModels_{set}.csv` with only a `ModelName` column, which wipes earlier CCIA results for that set.
- `cciaScenariosRunner` writes to `ccia/plantModels/{flowName}/{hydrologySet}/{modelRef}/`. `cciaRunner` writes to `ccia/plantModels/{hydrologySet}/{scenario}/`. The layouts differ.
- The constant `cutoffWaterYear` is duplicated in `syntheticFlowSeries.js` and `flowStatistics.js`. Keep them in sync.
