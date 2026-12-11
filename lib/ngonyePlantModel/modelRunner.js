import { parseDay } from '../dates.js'
import * as d3 from 'd3'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { DateTime } from 'luxon'

import plantModel from './model/plantModel.js'
import eFlowsSetup from './model/eFlowsSetup.js'
import calcPEStatistics from './model/statistics.js'
import { baseParams, models, lookupFilesets }  from '../../data/ngonyePlantModels/modelParameters.js'

const folder = path.dirname(fileURLToPath(import.meta.url + '/../../') ) + '/data/'

// *****************************************************
// Runs each model defined in the modelParameters.js file
// *****************************************************


// Check if the modelStatistics output file exists
let modelsReport = []
if (fs.existsSync(folder + 'ngonyePlantModels/models/modelStatistics.csv')) {
  modelsReport=d3.csvParse(fs.readFileSync(folder + 'ngonyePlantModels/models/modelStatistics.csv', 'utf-8'), d3.autoType)    
}

// For each model definition
models.forEach(model=>{
  const modelRef = model.modelRef


  // Determine whether to rerun the model
  let runModel = false
  const modelsReportIndx = modelsReport.findIndex(v=>v.modelRef==modelRef)
  if (modelsReportIndx == -1) {
    runModel = true
  } else {
    if (modelsReport[modelsReportIndx].energyAnnualMean==null) {
      runModel = true
    }

    if (model.force) {
      runModel = true
    }
  }
  //runModel=true
  if (runModel) {
    let start = DateTime.now()
  
    // create the output folder if it does not exist
    if (!fs.existsSync(folder + 'ngonyePlantModels/models/' + modelRef)) {
      fs.mkdirSync(folder + 'ngonyePlantModels/models/' + modelRef, { recursive: true })
    }

    // *****************************************************
    // ** Load model params based on the modelRef
    const modelParams = models.find(v=>v.modelRef==modelRef)
    if (!modelParams) { throw new Error(`Model not found with ref '${modelRef}'`) }
    const params = {...baseParams,...modelParams}
    params.lookupFileset = lookupFilesets.find(v=>v.ref == params.lookupsFileset)
    //console.log(params)

    // ********************
    // Load daily flow data
    let daily = d3.csvParse(fs.readFileSync(folder + '/syntheticFlowSeries/' + params.hydrologySet + '/processed/daily.csv', 'utf-8'), d3.autoType).map(v=> {
      v.datetime = parseDay(v.date)
      return v
    })  
    daily.map((v,i)=>v.index=i) 

    // *******************************************************************************
    // Recalculate the eFlows exceedance values for the daily flow series (if needed)
    const recalculateEFlows = false
    if (!daily[0].ewrExceedance || recalculateEFlows) {
      // Calculate the eFlows setup values
      daily = eFlowsSetup(daily, daily)
      // Save the annotated daily flow data, without the in-memory datetime and index,
      // and with the measurement date as an ISO date
      const annotated = daily.map(({datetime, index, ...rest}) => ({...rest, ewrMeasurementDate: rest.ewrMeasurementDate.toISODate()}))
      fs.writeFileSync(folder + '/syntheticFlowSeries/' + params.hydrologySet + '/processed/daily.csv', d3.csvFormat(annotated))
    }    

    // *******************************************************************************
    // Run the model
    daily= plantModel(params, daily)
    //console.log(daily[0])
    console.log(`Ran model ${modelRef} in ${DateTime.now().diff(start).as('milliseconds')} ms.`)
    start = DateTime.now()

    // ***********************
    // ** Calculate statistics
    let stats = calcPEStatistics(params, daily)
    console.log(`Calculated stats for model ${modelRef} in ${DateTime.now().diff(start).as('milliseconds')} ms.`)

    // **********************
    // ** Save the results
    const report = {...params,...stats.statistics}
    delete report.lookupFileset
    delete report.unitLimits
    if (modelsReportIndx==-1) {
      modelsReport.push((report))
    } else {
      modelsReport[modelsReportIndx]=report
    }
  
    console.log(stats.statistics)
    // Save daily as json
    //fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_daily.json', JSON.stringify(daily, null, 2))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/modelStatistics.csv', d3.csvFormat(modelsReport))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_daily.csv', d3.csvFormat(stats.daily))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_yearly.csv', d3.csvFormat(stats.yearly))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_monthly.csv', d3.csvFormat(stats.monthly))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_weekly.csv', d3.csvFormat(stats.weekly))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_weeklyslim.csv', d3.csvFormat(stats.weeklySlim))

    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_calmonthly.csv', d3.csvFormat(stats.calMonthly))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_calmonthlyenergyexceedances.csv', d3.csvFormat(stats.calMonthlyEnergyExceedances))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_dailyexceedances.csv', d3.csvFormat(stats.dailyExceedances))

    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_monthlyexceedances.csv', d3.csvFormat(stats.monthlyExceedances))
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_annualexceedances.csv', d3.csvFormat(stats.annualExceedances)) 
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_fdc.csv', d3.csvFormat(stats.fdc)) 
    fs.writeFileSync(folder + 'ngonyePlantModels/models/' + params.modelRef + '/' + params.modelRef + '_pe_durationvariability.csv', d3.csvFormat(stats.durationVariability)) 
  } else {
    console.log(`Not running model ${modelRef}`)
  }
})
