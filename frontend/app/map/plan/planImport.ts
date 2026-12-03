/**
 * Load a mission plan from a spreadsheet (.xlsx) or a .csv file.
 *
 * Workbook layout (sheet and column names are not case sensitive; see
 * public/examples/RoutePearl_plan_template.xlsx):
 *   Mission    two columns: Field | Value   (Mission name, Description)
 *   Depot      Name | Latitude | Longitude | Address          (one row)
 *   Customers  Name | Latitude | Longitude | Address          (one row per delivery)
 *   Fleet      Truck | Type (gas / electric) | Drones          (one row per truck)
 *   Stations   Name | Latitude | Longitude | Address          (optional, charging stations)
 *   Hazards    Name | Latitude | Longitude | Radius (m)       (optional, no-fly areas)
 * A location needs Latitude + Longitude, or an Address (looked up on the map).
 *
 * A .csv (or a workbook with a single sheet) holds the same data in one table with a
 * Type column per row: depot, customer, station, hazard or truck; trucks use the
 * Truck type and Drones columns.
 */
import type { MissionSite } from '@/lib/types'

export type Cell = string | number | boolean | Date | null | undefined
export interface Table {
  name: string
  rows: Cell[][]
}

export interface PlanSite {
  type: 'depot' | 'order' | 'station' | 'hazard'
  name?: string
  lat?: number
  lng?: number
  address?: string
  radiusM?: number
  where: string // "Customers row 4", for messages
}

export interface ParsedPlan {
  missionName?: string
  missionGoal?: string
  sites: PlanSite[]
  trucks: { powerType: 'gas' | 'electric'; drones: number }[]
  problems: string[] // rows that were skipped, and why
}

const norm = (v: Cell) =>
  String(v ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-()]+/g, ' ')
    .trim()
const text = (v: Cell) => (v === null || v === undefined ? '' : String(v).trim())
const num = (v: Cell): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined
  const t = text(v)
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

// Column aliases -> field
const COLUMNS: Record<string, string[]> = {
  type: ['type', 'kind', 'node type', 'node tag', 'role'],
  name: ['name', 'label', 'customer', 'order', 'site', 'id', 'station'],
  lat: ['latitude', 'lat'],
  lng: ['longitude', 'lng', 'lon', 'long'],
  address: ['address', 'location', 'street address'],
  radius: ['radius m', 'radius', 'radius meters', 'radius metres'],
  truckType: ['truck type', 'power', 'power type', 'fuel', 'type'],
  drones: ['drones', 'number of drones', 'drone count', 'drones on truck'],
  truck: ['truck', 'truck name', 'vehicle'],
}

function columnIndex(header: Cell[], field: string, exclude: number[] = []): number {
  const h = header.map(norm)
  for (const alias of COLUMNS[field]) {
    const i = h.findIndex((c, k) => c === alias && !exclude.includes(k))
    if (i >= 0) return i
  }
  return -1
}

/** Index of the header row: the first row with at least two non-empty cells. */
function headerRow(rows: Cell[][]): number {
  return rows.findIndex(r => r.filter(c => text(c) !== '').length >= 2)
}

const SHEETS: Record<string, string[]> = {
  mission: ['mission', 'plan', 'info', 'about'],
  depot: ['depot', 'depots', 'warehouse'],
  customers: ['customers', 'customer', 'orders', 'deliveries', 'order'],
  fleet: ['fleet', 'trucks', 'vehicles'],
  stations: ['stations', 'charging stations', 'charging'],
  hazards: ['hazards', 'no fly zones', 'no fly', 'hazard zones'],
}

function siteRows(table: Table, type: PlanSite['type'], sheetLabel: string, problems: string[]): PlanSite[] {
  const hi = headerRow(table.rows)
  if (hi < 0) return []
  const header = table.rows[hi]
  const c = {
    name: columnIndex(header, 'name'),
    lat: columnIndex(header, 'lat'),
    lng: columnIndex(header, 'lng'),
    address: columnIndex(header, 'address'),
    radius: columnIndex(header, 'radius'),
  }
  const out: PlanSite[] = []
  table.rows.slice(hi + 1).forEach((row, k) => {
    if (row.every(cell => text(cell) === '')) return
    const where = `${sheetLabel} row ${hi + k + 2}`
    const site = readSite(row, c, type, where, problems)
    if (site) out.push(site)
  })
  return out
}

function readSite(
  row: Cell[],
  c: { name: number; lat: number; lng: number; address: number; radius: number },
  type: PlanSite['type'],
  where: string,
  problems: string[],
): PlanSite | null {
  const lat = c.lat >= 0 ? num(row[c.lat]) : undefined
  const lng = c.lng >= 0 ? num(row[c.lng]) : undefined
  const address = c.address >= 0 ? text(row[c.address]) || undefined : undefined
  const name = c.name >= 0 ? text(row[c.name]) || undefined : undefined
  const hasCoords = lat !== undefined && lng !== undefined
  if (hasCoords && (Math.abs(lat!) > 90 || Math.abs(lng!) > 180)) {
    problems.push(`${where}: latitude / longitude out of range`)
    return null
  }
  if (!hasCoords && !address) {
    problems.push(`${where}: needs Latitude and Longitude, or an Address`)
    return null
  }
  const site: PlanSite = { type, name, lat: hasCoords ? lat : undefined, lng: hasCoords ? lng : undefined, address, where }
  if (type === 'hazard') {
    const r = c.radius >= 0 ? num(row[c.radius]) : undefined
    if (!r || r <= 0) {
      problems.push(`${where}: a hazard needs a Radius (m) above 0`)
      return null
    }
    site.radiusM = r
  }
  return site
}

const powerType = (v: Cell): 'gas' | 'electric' | null => {
  const t = norm(v)
  if (!t || t.startsWith('gas') || t.startsWith('diesel') || t.startsWith('petrol') || t === 'g') return 'gas'
  if (t.startsWith('elec') || t === 'ev' || t === 'e' || t.startsWith('battery')) return 'electric'
  return null
}

function fleetRows(table: Table, sheetLabel: string, problems: string[], typeCol?: number) {
  const hi = headerRow(table.rows)
  if (hi < 0) return []
  const header = table.rows[hi]
  const tc = typeCol ?? columnIndex(header, 'truckType')
  const dc = columnIndex(header, 'drones')
  const out: ParsedPlan['trucks'] = []
  table.rows.slice(hi + 1).forEach((row, k) => {
    if (row.every(cell => text(cell) === '')) return
    const where = `${sheetLabel} row ${hi + k + 2}`
    const p = powerType(tc >= 0 ? row[tc] : '')
    const d = dc >= 0 ? num(row[dc]) ?? 0 : 0
    if (!p) problems.push(`${where}: truck type must be gas or electric`)
    else if (d < 0 || !Number.isInteger(d)) problems.push(`${where}: Drones must be a whole number`)
    else out.push({ powerType: p, drones: d })
  })
  return out
}

/** One table with a Type column per row (the .csv form). */
function parseCombined(table: Table, problems: string[]): ParsedPlan {
  const plan: ParsedPlan = { sites: [], trucks: [], problems }
  const hi = headerRow(table.rows)
  if (hi < 0) {
    problems.push('The file is empty')
    return plan
  }
  const header = table.rows[hi]
  const typeCol = columnIndex(header, 'type')
  if (typeCol < 0) {
    problems.push('Missing a "Type" column (depot, customer, station, hazard or truck)')
    return plan
  }
  // "Truck type" must not be the generic Type column.
  const truckTypeCol = columnIndex(header, 'truckType', [typeCol])
  const c = {
    name: columnIndex(header, 'name'),
    lat: columnIndex(header, 'lat'),
    lng: columnIndex(header, 'lng'),
    address: columnIndex(header, 'address'),
    radius: columnIndex(header, 'radius'),
  }
  const dronesCol = columnIndex(header, 'drones')
  table.rows.slice(hi + 1).forEach((row, k) => {
    if (row.every(cell => text(cell) === '')) return
    const where = `row ${hi + k + 2}`
    const t = norm(row[typeCol])
    if (t === 'mission' || t === 'mission name') {
      plan.missionName = text(row[c.name >= 0 ? c.name : typeCol + 1]) || plan.missionName
      return
    }
    if (t === 'truck' || t === 'vehicle') {
      const p = powerType(truckTypeCol >= 0 ? row[truckTypeCol] : '')
      const d = dronesCol >= 0 ? num(row[dronesCol]) ?? 0 : 0
      if (!p) problems.push(`${where}: truck type must be gas or electric`)
      else if (d < 0 || !Number.isInteger(d)) problems.push(`${where}: Drones must be a whole number`)
      else plan.trucks.push({ powerType: p, drones: d })
      return
    }
    const type: PlanSite['type'] | null =
      t === 'depot' || t === 'warehouse'
        ? 'depot'
        : ['customer', 'order', 'delivery'].includes(t)
          ? 'order'
          : t.includes('station') || t === 'charging'
            ? 'station'
            : t === 'hazard' || t.includes('no fly')
              ? 'hazard'
              : null
    if (!type) {
      problems.push(`${where}: unknown type "${text(row[typeCol])}"`)
      return
    }
    const site = readSite(row, c, type, where, problems)
    if (site) plan.sites.push(site)
  })
  return plan
}

export function parsePlanTables(tables: Table[]): ParsedPlan {
  const problems: string[] = []
  const find = (key: string) => tables.find(t => SHEETS[key].includes(norm(t.name)))
  const depot = find('depot')
  const customers = find('customers')
  if (!depot && !customers) {
    if (tables.length >= 1) return finish(parseCombined(tables[0], problems))
    return { sites: [], trucks: [], problems: ['No Depot or Customers sheet found'] }
  }

  const plan: ParsedPlan = { sites: [], trucks: [], problems }
  const mission = find('mission')
  if (mission) {
    for (const row of mission.rows) {
      const key = norm(row[0])
      if (key === 'mission name' || key === 'name' || key === 'mission') plan.missionName = text(row[1]) || plan.missionName
      if (key === 'description' || key === 'goal' || key === 'notes') plan.missionGoal = text(row[1]) || plan.missionGoal
    }
  }
  if (depot) plan.sites.push(...siteRows(depot, 'depot', depot.name, problems))
  if (customers) plan.sites.push(...siteRows(customers, 'order', customers.name, problems))
  const stations = find('stations')
  if (stations) plan.sites.push(...siteRows(stations, 'station', stations.name, problems))
  const hazards = find('hazards')
  if (hazards) plan.sites.push(...siteRows(hazards, 'hazard', hazards.name, problems))
  const fleet = find('fleet')
  if (fleet) plan.trucks.push(...fleetRows(fleet, fleet.name, problems))
  return finish(plan)
}

function finish(plan: ParsedPlan): ParsedPlan {
  const depots = plan.sites.filter(s => s.type === 'depot')
  if (depots.length === 0) plan.problems.unshift('No depot: add one row to the Depot sheet')
  if (depots.length > 1) plan.problems.push(`${depots.length} depots given; the first one is used`)
  if (!plan.sites.some(s => s.type === 'order')) plan.problems.unshift('No customers: add rows to the Customers sheet')
  if (depots.length > 1) {
    const keep = depots[0]
    plan.sites = plan.sites.filter(s => s.type !== 'depot' || s === keep)
  }
  return plan
}

/** Minimal CSV reader (quoted fields, commas / semicolons, CRLF). */
export function parseCsv(content: string): Cell[][] {
  const firstLine = content.split(/\r?\n/, 1)[0] ?? ''
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ','
  const rows: Cell[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < content.length; i++) {
    const ch = content[i]
    if (quoted) {
      if (ch === '"' && content[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === sep) {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && content[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

/** Read an .xlsx / .csv file (or the bytes of one) into tables. */
export async function readPlanTables(file: Blob, fileName: string): Promise<Table[]> {
  if (/\.csv$/i.test(fileName) || file.type === 'text/csv') {
    return [{ name: fileName.replace(/\.csv$/i, ''), rows: parseCsv(await file.text()) }]
  }
  const { default: readXlsxFile } = await import('read-excel-file/browser')
  const sheets = await readXlsxFile(file)
  return sheets.map(s => ({ name: s.sheet, rows: s.data as Cell[][] }))
}

/** Mission sites for the planner, once every site has coordinates. */
export function toMissionSites(sites: (PlanSite & { lat: number; lng: number })[]): MissionSite[] {
  const stamp = Date.now()
  return sites.map((s, i) => ({
    id: `node-${stamp}-${i}`,
    type: s.type,
    lat: s.lat,
    lng: s.lng,
    label: s.name,
    address: s.address,
    ...(s.type === 'hazard' ? { radius: s.radiusM, severity: 'medium' as const } : {}),
  }))
}
