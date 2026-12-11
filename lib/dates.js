import { DateTime, Settings } from 'luxon'

// ************************************************
// Date handling
//
// All dates in this project are calendar days with no time-of-day. They are
// handled as Luxon DateTimes at midnight UTC so that results never depend on
// the timezone of the machine running the scripts.
//
// Importing this module sets Luxon's default zone to UTC for the whole process,
// so DateTime.fromJSDate, DateTime.fromObject, startOf etc. all work in UTC.
// Every entry script must import this module before creating any DateTime.
//
// When writing CSVs, convert DateTimes to text with .toISODate() first:
// d3.csvFormat writes a raw DateTime as epoch milliseconds.

Settings.defaultZone = 'utc'

// Convert a JS Date parsed by d3.autoType (a date-only string such as
// '1924-10-01' parses to UTC midnight) to a Luxon DateTime at UTC midnight.
export function parseDay(jsDate) {
  const dt = DateTime.fromJSDate(jsDate)
  if (!dt.isValid) {
    throw new Error(`Invalid date: ${jsDate}`)
  }
  if (!dt.equals(dt.startOf('day'))) {
    throw new Error(`Date is not at midnight UTC: ${dt.toISO()}`)
  }
  return dt
}
