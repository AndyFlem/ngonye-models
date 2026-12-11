# Ngonye Falls Hydropower Models

A Node.js modelling suite for simulating hydropower generation at Ngonye Falls, Zambia. It combines hydrological data, environmental flow requirements and physical plant constraints. From these it calculates the power and energy the plant would have generated over the historic flow record, under a range of plant configurations and climate scenarios.

## Table of Contents

- [Quick Start](#quick-start)
- [Project Overview](#project-overview)
- [Architecture](#architecture)
- [Getting Started](#getting-started)
- [Running Models](#running-models)
- [Project Structure](#project-structure)
- [Key Concepts](#key-concepts)
- [Common Tasks](#common-tasks)
- [Important Notes](#important-notes)
- [Known Issues](#known-issues)

## Quick Start

```bash
# Install dependencies
npm install

# (Only if the gauge data has changed) rebuild the hydrology
node lib/ngonyeFlow/syntheticFlowSeries.js
node lib/ngonyeFlow/flowStatistics.js

# Run the plant models defined in data/ngonyePlantModels/modelParameters.js
node lib/ngonyePlantModel/modelRunner.js
```

Scripts resolve their paths relative to their own file location, so they can be run from any directory.

## Project Overview

Ngonye Falls is a run-of-river hydropower site on the Zambezi River in Zambia. This suite simulates power generation by considering:

- **Historical river flows:** a synthetic daily series for Ngonye (1924 to date), derived from the Victoria Falls gauge record and correlated against the shorter Sioma (Ngonye) gauge record.
- **Environmental requirements:** minimum flows that must be maintained in each river channel for ecological reasons.
- **Physical constraints:** turbine efficiency, head losses, generator capacity and channel limits.
- **Operational scenarios:** plant configurations and settings used to compare performance.

The models produce daily power and energy results, plus weekly, monthly and annual aggregates, exceedance curves and summary statistics.

## Architecture

The modelling system is a **four-layer pipeline**. Each layer processes data and passes it to the next.

### 1. Hydrology Layer (`lib/ngonyeFlow/`)

Builds the synthetic daily river flow series for Ngonye.

- **Inputs** (`data/gaugeData/`):
  - `daily_gauge_vicfalls.csv`: Victoria Falls daily flow (m³/s), 1924 onwards
  - `daily_gauge_ngonye.csv`: Sioma gauge daily water level (m), 2005 onwards
- **`syntheticFlowSeries.js`**:
  - Converts Sioma levels to flow with the stage-discharge relation `flow = 1093.0355 × (level − 2.85)^1.659`.
  - Builds flow duration curves (FDCs) for Sioma, for Victoria Falls over the overlapping period, and for the full Victoria Falls record. It scales the Sioma FDC to a long-term Ngonye FDC and maps each Victoria Falls day onto it, applying an 11-day lag. See `syntheticFlowSeries.md` for the method.
  - Output: `data/syntheticFlowSeries/{cutoffWaterYear}/ngonyeFlowDaily.csv`
- **`flowStatistics.js`** (with `flowStatisticsLibrary.js`):
  - Adds water year, month, week and day, FDC percentiles and day-to-day flow change.
  - Writes weekly, monthly, yearly and calendar-month flow statistics and exceedance tables.
  - Output: `data/syntheticFlowSeries/{cutoffWaterYear}/processed/daily.csv` (+ other `processed/*.csv`)

### 2. Environmental Flows Layer

Determines the environmental flow that must be released into each channel.

- **`eFlowsSetup.js`** annotates the daily flow series with an Environmental Water Requirement (EWR) flow band:
  - On each measurement day (the 8th, 18th and 28th of each month, plus 1 October) the day's flow is ranked against the historic FDC for that calendar day. Where several percentiles share the same flow, the lowest exceedance is taken, matching the Sinohydro energy evaluation workbook.
  - The resulting exceedance sets the band for the following ~10-day period. See `eFlowsSetup.md`.
  - Fields added: `ewrMeasurementDate`, `ewrExceedance`, `ewrFlowBandNumber` (1–5) and `ewrFlowBand`, which is one of `Wet`, `Mod_Wet`, `Normal`, `Mod_Dry` or `Dry`.
- **`eFlowsModel.js`** returns the required flow for channels A, C, D, E and FG, plus a total, for a given month and flow band.
  - The required flows come from `lookups/eflows_channel_flows.csv`.
  - Each channel's assurance category (A, B, C…) comes from the selected `ewrCategorySet` row of `lookups/eflows_assurance_sets.csv`. For example, "Recommendation 1" = B, B, B, B, C.
  - If the eFlows exceed the river flow, they are scaled down in proportion.

### 3. Plant Operations Layer (`lib/ngonyePlantModel/model/`)

Core physics calculations for how the plant operates on a given day. They are orchestrated by `plantModel.js`.

#### Flows Model (`flowsModel.js`)
- Splits total river flow into:
  - Environmental flows (by channel)
  - Canal flow for generation, which is limited to `unitsAvailable × maximumFlowUnit`. It is set to zero (a low-flow shutoff) when it is below `minimumFlowUnit`.
  - Spill: the remainder, distributed across channels by `channel_splill_proportions.csv` and capped by `spill_limits.csv`. Channel FG takes whatever is left.
- Calculates total flow per channel, and the left-channel flow (A + C + D + canal) upstream of the intake.

#### Levels & Losses Model (`levelsAndLossesModel.js`)
- Headpond level: a piecewise-linear function of river flow (990.0 m ASL below 5,000 m³/s), plus `headpondLift`.
- Tailwater level: interpolated from `tailwater_levels.csv`. Gross head = headpond − tailwater.
- Head losses:
  - Left channel: a 2-D lookup on headpond level and left-channel flow
  - Supply canal: a lookup on canal flow
  - Turbine: a lookup on flow per unit
- Net head = gross head − all head losses. Flags low-head shutoffs (below `minimumHead`) and high-head shutoffs (above `maximumHead`, when `maximumHeadShutdown` is set).

#### Power & Energy Model (`powerAndEnergyModel.js`)
- Turbine efficiency comes from a 2-D hillchart lookup on (unit flow, net head).
- Unit power = Q × H × 9.81 × 999.7 × η / 10⁶ (MW). Generator efficiency is looked up from unit power ÷ `ratedTurbineCapacity`.
- For the Sinohydro (`sh`) design, output is reduced in the flood-flow region of the hillchart (high flow, low head).
- Generator output is capped at `maxGeneratorOutput` when `constrainFinalGeneratorOutput` is set.
- Plant power = generator power × units. Daily energy = plant power × 24 (MWh).
- Each day is calculated twice:
  - **calc1** uses the minimum number of units for the canal flow.
  - **calc2** may add a unit: for the `sh` design when calc1 is beyond the hillchart overload line, and for the `fs` design when the generators would exceed their rating.
  - **All reported results use calc2.**

### 4. Statistics & Output Layer (`lib/ngonyePlantModel/model/statistics.js`)

Aggregates daily results into output tables and a one-row summary per model.

- **Daily**: the full flattened detail for each day.
- **Weekly / Monthly / Yearly (water year) / Calendar-month aggregates**: flows, volumes, heads, efficiencies, energy, capacity factor and shutoff proportions.
- **Exceedance tables**: daily, monthly, annual and calendar-month energy exceedances, plus an FDC-ordered table and the variability of mean energy over 5 to 100 year periods.
- **Summary statistics**: mean and P50 annual energy (GWh), P95 power, mean capacity factor, shutoff proportions and skew.

## Getting Started

### Prerequisites

- Node.js 20+ (ES modules; the code uses `Array.prototype.toSorted`)
- npm
- `nodemon`, installed globally, only if you want the watch scripts in `scripts/` (`npm install -g nodemon`)

### Installation

```bash
git clone <repository-url>
cd ngonye-models
npm install
```

### Directory Structure

```
ngonye-models/
├── lib/                                  # Model code
│   ├── library.js                        # Shared utilities (interpolation, moving averages)
│   ├── dates.js                          # UTC date handling (imported by every script)
│   ├── ngonyeFlow/                       # Hydrology layer
│   │   ├── syntheticFlowSeries.js        # Synthetic Ngonye flow series builder
│   │   ├── flowStatistics.js             # Annotates and summarises the flow series
│   │   └── flowStatisticsLibrary.js
│   └── ngonyePlantModel/                 # Plant simulation layers
│       ├── modelRunner.js                # Standard model runner
│       ├── cciaSetup.js                  # Climate flow annotation
│       ├── cciaRunner.js                 # One plant model vs all climate flows
│       ├── cciaScenariosRunner.js        # Many plant models vs one climate flow
│       └── model/                        # Core physics models
│           ├── plantModel.js             # Daily orchestrator
│           ├── eFlowsSetup.js            # EWR flow band annotation
│           ├── eFlowsModel.js
│           ├── flowsModel.js
│           ├── levelsAndLossesModel.js
│           ├── powerAndEnergyModel.js
│           └── statistics.js
├── data/
│   ├── gaugeData/                        # Raw gauge measurements (CSV)
│   ├── syntheticFlowSeries/              # Hydrology sets: 2016, 2024
│   │   └── {year}/
│   │       ├── ngonyeFlowDaily.csv       # Synthetic daily flow
│   │       └── processed/daily.csv       # Annotated daily flow: plant model input
│   ├── ngonyePlantModels/
│   │   ├── modelParameters.js            # Scenario definitions
│   │   ├── cciaModelParameters.js        # Plant scenarios for cciaScenariosRunner
│   │   ├── day.js                        # Reference example of one fully annotated day
│   │   ├── lookups/                      # Reference tables (CSV)
│   │   │   ├── hillchart_*.csv           # Turbine efficiency curves
│   │   │   ├── eflows_*.csv              # Environmental flow rules
│   │   │   ├── generator_efficiency.csv  # Generator performance
│   │   │   └── ... other lookups
│   │   ├── models/                       # Model run outputs
│   │   │   ├── modelStatistics.csv       # One summary row per model
│   │   │   └── {modelRef}/{modelRef}_pe_*.csv
│   │   └── ccia/                         # Climate change inputs and outputs
│   │       ├── Ngonye_CC_flows_combined.csv  # Raw climate flow projections
│   │       ├── cciaModels_*.csv          # Summary statistics
│   │       ├── flowModels/               # Annotated flow inputs
│   │       └── plantModels/              # Detailed results
│   ├── other/, upstream/                 # Supporting datasets (not used by the code)
├── scripts/
│   ├── runner.sh                         # Watches and reruns modelRunner.js
│   └── cciaRunner.sh                     # Watches and reruns cciaRunner.js
└── README.md (this file)
```

## Running Models

### Hydrology

The hydrology only needs to be rebuilt when the gauge data changes. Set `cutoffWaterYear` at the top of **both** `syntheticFlowSeries.js` and `flowStatistics.js`. Then run:

```bash
node lib/ngonyeFlow/syntheticFlowSeries.js   # deletes all files in its output folder first
node lib/ngonyeFlow/flowStatistics.js
```

Each `cutoffWaterYear` creates a hydrology set (`data/syntheticFlowSeries/{year}/`), which scenarios refer to as `hydrologySet`.

### Standard Model Runs

Standard runs evaluate the base case and parameter variations using the historic hydrology.

```bash
node lib/ngonyePlantModel/modelRunner.js
```

For each scenario in `modelParameters.js`, the runner:
1. Skips the scenario unless it is missing from `models/modelStatistics.csv`, its `energyAnnualMean` there is empty, or the scenario has `force: true`.
2. Loads `data/syntheticFlowSeries/{hydrologySet}/processed/daily.csv`. If the series has not yet been annotated with EWR flow bands, it runs `eFlowsSetup` and writes the annotated series back to that file.
3. Runs the plant model and statistics.
4. Writes results to:
   - `data/ngonyePlantModels/models/{modelRef}/{modelRef}_pe_daily.csv`, plus `_pe_weekly`, `_pe_weeklyslim`, `_pe_monthly`, `_pe_yearly`, `_pe_calmonthly`, `_pe_calmonthlyenergyexceedances`, `_pe_dailyexceedances`, `_pe_monthlyexceedances`, `_pe_annualexceedances`, `_pe_fdc` and `_pe_durationvariability`
   - `data/ngonyePlantModels/models/modelStatistics.csv` (the summary: the scenario's parameters plus its headline statistics)

To rerun automatically whenever model code or parameters change:

```bash
cd scripts
./runner.sh     # requires nodemon; starts in the background
```

### Adding a New Scenario

1. Edit `data/ngonyePlantModels/modelParameters.js`.
2. Add an entry to the `models[]` array, with a **unique** `modelRef`:
```javascript
{
  modelRef: 'my_scenario',
  modelName: 'My Custom Scenario',
  description: 'Description of the scenario',
  minimumHead: 8.5,          // Override base parameters as needed
  maximumFlowUnit: 250,
  hydrologySet: '2024'       // Use 2016 or 2024 historic data
}
```
3. Run the model runner. It runs any scenario not yet in `modelStatistics.csv`. To rerun an existing scenario, add `force: true`.

### Climate Change Impact Assessment (CCIA)

CCIA runs assess how climate change scenarios affect hydropower generation. The climate flows cover 2 SSP scenarios × 2 periods (2050, 2085) × 10 climate models, plus a Historic baseline.

#### Stage 1: Setup & Flow Annotation

This stage processes raw climate model flow projections into the format expected by the plant model. Set `hydrologySet` at the top of `cciaSetup.js` (currently `'2016'`). That hydrology set provides the reference FDCs for the EWR flow bands.

```bash
node lib/ngonyePlantModel/cciaSetup.js
```

What it does:
- Loads climate flow projections from `data/ngonyePlantModels/ccia/Ngonye_CC_flows_combined.csv` (one column per scenario).
- For each climate scenario:
  - Calculates water years and FDC percentiles.
  - Annotates EWR flow bands with `eFlowsSetup`.
- Outputs to `data/ngonyePlantModels/ccia/flowModels/{hydrologySet}/{scenario}.csv`.
- **Resets `data/ngonyePlantModels/ccia/cciaModels_{hydrologySet}.csv`** to a list of scenario names. Any previous results in that file are lost.

#### Stage 2: Run Plant Model Against Climate Flows

Two options depending on your analysis goals.

**Option A: Single plant model, all climate scenarios** (`cciaRunner.js`)

```bash
node lib/ngonyePlantModel/cciaRunner.js
# or, to watch for changes: cd scripts && ./cciaRunner.sh
```

- Runs one plant model, set by `plantModelRef` at the top of `cciaRunner.js`, against every scenario in `cciaModels_{hydrologySet}.csv` (`hydrologySet` is set at the top of the file, currently `'2024'`).
- Compares each scenario with the Historic baseline and adds `meanVar` and `P50Var`, the fractional change in mean and P50 annual energy.
- Results:
  - `data/ngonyePlantModels/ccia/cciaModels_{hydrologySet}.csv`
  - `data/ngonyePlantModels/ccia/plantModels/{hydrologySet}/{scenario}/{plantModelRef}_pe_*.csv`

> **Note:** this script is currently out of date and will not run without fixes. See [Known Issues](#known-issues).

**Option B: Multiple plant models, specific climate scenario** (`cciaScenariosRunner.js`)

```bash
node lib/ngonyePlantModel/cciaScenariosRunner.js
```

- Runs every plant model in `cciaModelParameters.js` against a single climate scenario, which is useful for parameter sensitivity studies.
- Configure in `cciaScenariosRunner.js`:
```javascript
const cciaFlowSSPRef = 'ssp5'           // SSP scenario
const cciaForecastPeriod = '2050'       // 2050 or 2085
const cciaFlowModelRef = 'UKESM1-0-LL'  // Specific climate model
```
- Results:
  - `data/ngonyePlantModels/ccia/plantModels/{ssp}_{period}_{model}/modelStatistics.csv`
  - `data/ngonyePlantModels/ccia/plantModels/{ssp}_{period}_{model}/{hydrologySet}/{modelRef}/{modelRef}_pe_*.csv`

## Project Structure

### Key Files

| File | Purpose |
|------|---------|
| `lib/ngonyePlantModel/modelRunner.js` | Runner for standard model runs |
| `lib/ngonyePlantModel/model/plantModel.js` | Daily model calculations coordinator |
| `lib/ngonyePlantModel/model/statistics.js` | Aggregates and summary statistics |
| `data/ngonyePlantModels/modelParameters.js` | Scenario definitions (base and variants) and lookup filesets |
| `lib/library.js` | Shared utilities (interpolation, moving averages) |
| `data/syntheticFlowSeries/{year}/processed/daily.csv` | Input: daily flows with annotations |
| `data/ngonyePlantModels/models/modelStatistics.csv` | Output: summary statistics by scenario |

### Data Files

| Location | Contents |
|----------|----------|
| `data/gaugeData/` | Raw gauge measurements (CSV) |
| `data/syntheticFlowSeries/` | Synthetic and processed daily flow series, by hydrology set |
| `data/ngonyePlantModels/lookups/` | Reference tables for interpolation |
| `data/ngonyePlantModels/models/` | Model run outputs |
| `data/ngonyePlantModels/ccia/` | Climate change data and outputs |
| `data/other/`, `data/upstream/` | Supporting datasets (rainfall, Kariba, floods, backwater); not used by the code |

## Key Concepts

### Daily Record Structure

Each day flows through the pipeline as a JavaScript object that accumulates annotations. The example below is abridged from a real record (see `data/ngonyePlantModels/day.js` for the full object):

```javascript
{
  // Input data (from processed/daily.csv)
  date: '1924-10-01',
  datetime: DateTime,                    // Luxon DateTime, at midnight UTC (in memory only)
  flow: 136.46,                          // River flow in m³/s
  FDCPercentile: 0.998,                  // Exceedance probability (0–1) on the flow duration curve
  waterYear: 1924,                       // October–September water year, labelled by its starting year
  waterMonth: 1,                         // 1 = October
  waterWeek: 1,

  // Environmental requirements (added by eFlowsSetup)
  ewrExceedance: 0.97,
  ewrFlowBandNumber: 5,
  ewrFlowBand: 'Dry',                    // Wet | Mod_Wet | Normal | Mod_Dry | Dry

  // Flow allocations (added by flowsModel)
  flows: {
    river: 136.46,
    eFlows: { channelA: 30, channelC: 6, channelD: 4, channelE: 2, channelFG: 30, total: 72 },
    availableGenerationFlow: 64.46,
    canal: 64.46,                        // Flow through the turbines
    spill: { total: 0, channelA: 0, channelC: 0, channelD: 0, channelE: 0, channelFG: 0 },
    channels: { channelA: 30, channelC: 6, channelD: 4, channelE: 0, channelFG: 32, left: 104.46 }
  },

  // Water levels & losses (added by levelsAndLossesModel)
  levels: {
    headpond: 990,                       // Upstream water level (m ASL)
    tailwaterLevel: 964.5,               // Downstream water level (m ASL)
    grossHead: 25.5,                     // m
    headlosses: { leftchannel: 0.072, canal: 0.001, upstream: 0.074 }
  },

  // Power output (added by levelsAndLossesModel.unitHeadlosses and powerAndEnergyModel)
  generation: {
    // shutoffLowFlow / shutoffLowHead / shutoffHighHead flags appear here when triggered
    calc1: { units: 1, unitFlow: 64.46, headlossTurbine: 0.030, netHead: 25.40,
             unitEfficiency: 0.882, generatorEfficiency: 0.96, generatorPower: 13.6,
             plantPower: 13.6, plantEnergy: 326.4 },   // MW, MW, MWh
    calc2: { /* same fields; this is the result that is reported */ }
  }
}
```

### Model Parameters

Scenarios combine the base parameters with scenario-specific overrides (`{...baseParams, ...scenario}`):

```javascript
// Base parameters (shared by all models) – abridged
baseParams = {
  type: 'sh',                    // Plant design: 'sh' (Sinohydro bid) or 'fs' (feasibility study)
  hydrologySet: '2024',
  ewrCategorySet: 'Recommendation 1',
  headpondLift: 0,
  plantCapacity: 180,            // MW, used for capacity factor
  unitsAvailable: 4,
  minimumHead: 7.8,
  maximumHead: 25.4,
  minimumFlowUnit: 50,
  maximumFlowUnit: 275,
  ratedTurbineCapacity: 46.5,
  maxGeneratorOutput: 48.2,
  lookupsFileset: 'sh',          // Which set of lookup CSVs to use (see lookupFilesets)
  // ... see modelParameters.js for the rest
}

// Scenario variants override base parameters
models = [
  { modelRef: 'sh_2024_7.8mhead', modelName: 'Base Case - EPC Contract' /* inherits all baseParams */ },
  {
    modelRef: 'sh_2024_10mhead',
    minimumHead: 10,             // Override just this parameter
  }
]
```

### Water Year

The project uses a **water year** (October–September) rather than the calendar year, as is usual in the region.

Water years are **labelled by the calendar year in which they start**: water year 2024 runs from October 2024 to September 2025.

### Flow Duration Curve (FDC)

`FDCPercentile` is the **exceedance probability**, a fraction from 0 to 1, of a day's flow within the whole flow record:
- **FDCPercentile = 0.9**: flow exceeded 90% of the time (very low flow)
- **FDCPercentile = 0.5**: median flow
- **FDCPercentile = 0.1**: flow exceeded only 10% of the time (very high flow)

### Units

| Quantity | Unit |
|----------|------|
| Flow | m³/s |
| Levels | m ASL |
| Head, head loss | m |
| Power | MW |
| Energy: daily, weekly, monthly, calendar-month | MWh |
| Energy: yearly aggregates and summary statistics (e.g. `energyAnnualMean`) | GWh |
| Volumes: plant model outputs | km³ |
| Volumes: flow statistics | Mm³ |

## Common Tasks

### Modify Turbine Efficiency

Edit the efficiency lookup tables in `data/ngonyePlantModels/lookups/`:
- `hillchart_sh.csv`: Sinohydro/Andritz bid design
- `hillchart_fs.csv`: Feasibility study design
- `generator_efficiency.csv`: Generator performance curve

Hillcharts are 2-D tables: the first row holds net head values and the first column holds unit flow values. Then rerun the affected models (set `force: true`).

### Adjust Environmental Flow Rules

Edit environmental flow requirements in `data/ngonyePlantModels/lookups/`:
- `eflows_assurance_sets.csv`: named sets that give each channel an assurance category (A, B, C…)
- `eflows_channel_flows.csv`: required flow by category, channel, month and flow band

### Add a New Output Metric

1. Edit `lib/ngonyePlantModel/model/statistics.js`.
2. Add the calculation to the relevant mapping: `daily`, `aggregate()` (weekly and monthly), `aggregateYearly()`, or the summary `statistics` object.
3. If you add a new output table, add a matching `fs.writeFileSync(..., d3.csvFormat(...))` call in the runner(s).

### Change Base Hydrology Period

Scenarios reference a `hydrologySet` (e.g. '2016' or '2024'). To create a new one:
1. Set `cutoffWaterYear` in `lib/ngonyeFlow/syntheticFlowSeries.js` and `lib/ngonyeFlow/flowStatistics.js`.
2. Run both scripts (see [Hydrology](#hydrology)).
3. Set `hydrologySet` in the scenario definitions and rerun the models.

## Important Notes

### Water Year Boundary
The `waterYear` field is calculated as:
- Months Oct–Dec: waterYear = current calendar year
- Months Jan–Sep: waterYear = previous calendar year

So 1 October 2024 to 30 September 2025 is water year 2024. With `cutoffWaterYear = 2024`, the hydrology includes data up to 30 September 2025 (the end of water year 2024).

### DateTime Handling
- All dates are calendar days, handled as Luxon `DateTime`s at **midnight UTC**, so results do not depend on the timezone of the machine running the scripts.
- `lib/dates.js` sets Luxon's default zone to UTC and provides `parseDay()`, which converts dates parsed by `d3.autoType` and checks that they are at midnight. Every entry script imports it first. Any new script that works with dates should do the same.
- Dates in output CSVs are written as ISO dates (`YYYY-MM-DD`). Convert a `DateTime` with `.toISODate()` before writing: `d3.csvFormat` would otherwise write it as an epoch timestamp.
- `statistics.js` throws if any day in a series is not at midnight UTC.

### Spill Validation
The code throws `Spill is negative` if the spill is below −1 m³/s, which would indicate a flow conservation error. If you see this error, check:
- Environmental flow calculations
- Canal flow constraints
- Flow splitting logic in `flowsModel.js`

### Interpolation Range
`interpolate` and `interpolate2d` in `lib/library.js` throw when an input falls outside a lookup table's range. If a scenario pushes flows or heads beyond a table, extend the table.

### Generator Constraints
Several settings affect the power calculation. Review these in `powerAndEnergyModel.js` and `plantModel.js` if output changes unexpectedly:
- `constrainFinalGeneratorOutput`: limits each generator to `maxGeneratorOutput`
- `maximumHeadShutdown`: stops generation above `maximumHead`
- `unitLimits.overloadCfs` / `unitLimits.floodFlowCfs` (`sh` design only): define the hillchart overload line (adds a unit in calc2) and the flood-flow line (derates output)

### CSV Type Inference
The code uses `d3.autoType` to infer column types from CSV files. Watch for:
- Channel identifiers that might parse as numbers instead of strings
- Boolean values being converted unexpectedly
- If lookups aren't working, check the column types in the CSV

## Known Issues

- **`tailwaterLift` has no effect.** It is defined as a parameter but is not used in `levelsAndLossesModel.js`. The `sh_2024_25cmtailwater_lift` and `_drop` scenarios therefore give the same results as the base case. `ratedFlowUnit` is also unused.
- **`cciaRunner.js` is out of date:**
  - Its default `plantModelRef` (`'base_sh'`) no longer exists in `modelParameters.js`.
  - It uses the old statistic names `EnergyAnnual_mean` and `EnergyAnnual_P50` (now `energyAnnualMean` and `energyAnnualP50`).
  - Earlier runs left stray files named `base_shNaN` in `ccia/plantModels/2024/*/`.
- **CCIA outputs predate the date-handling fix.** The `_pe_weekly` and `_pe_monthly` files under `ccia/plantModels/` still have a `datetime` column of epoch timestamps (from a UTC+2 machine), not the ISO `date` column used elsewhere. They will be corrected when the CCIA runs are regenerated. The CCIA scripts themselves already use the fixed date handling.
- **`plantPowerMin`** in the weekly and monthly aggregates is calculated with `max` rather than `min`.

## Dependencies

- **d3** (v7.9.0): data parsing, transformation and statistics
- **d3-array** (v3.2.4): array utilities
- **luxon** (v3.5.0): date/time calculations
- **nodemon** (global, optional): used by the watch scripts in `scripts/`
- **node**: ES modules, with `"type": "module"` in package.json

## License

ISC

## Support

For issues, questions or contributions, please contact the project maintainers.
