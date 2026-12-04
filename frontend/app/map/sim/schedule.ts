/**
 * The mission timetable: when each truck reaches and leaves each stop, and when
 * each drone launches, delivers and lands. One TruckSchedule per truck is the
 * single source of truth for the map animation, the Itinerary (Gantt), order
 * ETAs and the mission duration, so they always agree.
 *
 * Times come from the optimizer's own schedule (route.stopTimes / sortie.times,
 * the timeline its cost model assumes) when the backend sent one. Otherwise a
 * fallback with the same rules is computed here:
 *  - The truck drives each road leg at TRUCK_KMH, spends TRUCK_SERVICE_S at each
 *    customer it delivers to, and leaves a stop only once every drone landing
 *    there has arrived.
 *  - A drone launches when the truck arrives at its launch stop (when the
 *    drone has just landed there, when the truck leaves), flies its path at
 *    DRONE_KMH and spends DRONE_SERVICE_S at the customer.
 */
import { GeneratedTruckRoute, Point } from '@/lib/types'
import { sortiePositions } from '../replan/replanClient'

// Same parameters as the optimizer (config.yml: truck_speed_kmh, alpha_kmh, S = 0.10 h).
export const TRUCK_KMH = 40
export const DRONE_KMH = 60
export const TRUCK_SERVICE_S = 360
export const DRONE_SERVICE_S = 360

const R = 6371000
const distM = (a: Point, b: Point) => {
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(b.lat - a.lat)
  const dLng = toRad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

export interface Path {
  pts: Point[]
  cum: number[] // cumulative metres
  total: number
}

const makePath = (pts: Point[]): Path => {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + distM(pts[i - 1], pts[i]))
  return { pts, cum, total: cum[cum.length - 1] ?? 0 }
}

const pointAt = (p: Path, metres: number): Point => {
  if (p.pts.length === 0) return { lat: 0, lng: 0 }
  if (metres <= 0 || p.total === 0) return p.pts[0]
  if (metres >= p.total) return p.pts[p.pts.length - 1]
  let i = 1
  while (i < p.cum.length && p.cum[i] < metres) i++
  const seg = p.cum[i] - p.cum[i - 1] || 1
  const f = (metres - p.cum[i - 1]) / seg
  const a = p.pts[i - 1]
  const b = p.pts[i]
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f }
}

export interface SortieTiming {
  droneId: number
  sortieIndex: number // index into route.droneSorties
  launchIdx: number
  recoveryIdx: number
  launchT: number
  atCustomerT: number
  leaveCustomerT: number
  landT: number
  outbound: Path
  inbound: Path
  customerId?: string
}

interface Excursion {
  stopIndex: number
  leftAt: number
  turnAt: number
  backAt: number
  path: Path
}

export interface TruckSchedule {
  truckId: number
  excursions: Excursion[] // turn-backs (see GeneratedTruckRoute.excursions)
  arrive: number[] // per stop, seconds from mission start
  depart: number[]
  served: number[] // when the truck's delivery at the stop is complete (= arrive at non-customers)
  legs: Path[]
  sorties: SortieTiming[]
  endT: number
  fromOptimizer: boolean // times are the optimizer's planned schedule
}

export function buildSchedule(route: GeneratedTruckRoute): TruckSchedule {
  const stops = route.stopIds ?? []
  const n = stops.length
  const legs: Path[] = (route.truckLegs && route.truckLegs.length === n - 1
    ? route.truckLegs
    : route.truckStops.slice(1).map((p, i) => [route.truckStops[i], p])
  ).map(makePath)

  const positions = sortiePositions(route)
  const sorties: SortieTiming[] = positions.flatMap((p, sortieIndex) => {
    if (p.launchIdx < 0 || p.recoveryIdx <= p.launchIdx) return []
    const s = p.sortie
    const path = s.path && s.path.length >= 2 ? s.path : [s.launch, s.customer, s.recovery]
    const ci = s.customerIdx !== undefined && s.customerIdx > 0 && s.customerIdx < path.length ? s.customerIdx : 1
    return [
      {
        droneId: s.droneId,
        sortieIndex,
        launchIdx: p.launchIdx,
        recoveryIdx: p.recoveryIdx,
        launchT: s.times?.launch ?? 0,
        atCustomerT: s.times?.atCustomer ?? 0,
        leaveCustomerT: s.times?.leaveCustomer ?? 0,
        landT: s.times?.land ?? 0,
        outbound: makePath(path.slice(0, ci + 1)),
        inbound: makePath(path.slice(ci)),
        customerId: s.customerId,
      },
    ]
  })
  const customerStop = (i: number) => i > 0 && i < n - 1
  const excursions: Excursion[] = (route.excursions ?? []).map(e => ({ ...e, path: makePath(e.path) }))

  const st = route.stopTimes
  const fromOptimizer =
    !!st && st.arrive.length === n && st.depart.length === n && route.droneSorties.every(s => !!s.times)
  if (fromOptimizer && st) {
    const arrive = [...st.arrive]
    const depart = [...st.depart]
    const served = arrive.map((a, i) => (customerStop(i) ? Math.min(a + TRUCK_SERVICE_S, depart[i]) : a))
    const endT = Math.max(depart[n - 1] ?? 0, ...sorties.map(s => s.landT))
    return { truckId: route.truckId, excursions, arrive, depart, served, legs, sorties, endT, fromOptimizer }
  }

  const truckMps = (TRUCK_KMH * 1000) / 3600
  const droneMps = (DRONE_KMH * 1000) / 3600
  const arrive: number[] = new Array(n).fill(0)
  const depart: number[] = new Array(n).fill(0)
  const served: number[] = new Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    arrive[i] = i === 0 ? 0 : depart[i - 1] + (legs[i - 1]?.total ?? 0) / truckMps
    served[i] = arrive[i] + (customerStop(i) ? TRUCK_SERVICE_S : 0)
    let d = served[i]
    const landedHere = new Set<number>()
    for (const s of sorties)
      if (s.recoveryIdx === i) {
        d = Math.max(d, s.landT)
        landedHere.add(s.droneId)
      }
    depart[i] = d
    for (const s of sorties) {
      if (s.launchIdx !== i) continue
      s.launchT = landedHere.has(s.droneId) ? depart[i] : arrive[i]
      s.atCustomerT = s.launchT + s.outbound.total / droneMps
      s.leaveCustomerT = s.atCustomerT + DRONE_SERVICE_S
      s.landT = s.leaveCustomerT + s.inbound.total / droneMps
    }
    // A drone launched here may land at a later stop only, so recovery waits
    // at stop i only depend on launches at earlier stops.
  }
  const endT = Math.max(depart[n - 1] ?? 0, ...sorties.map(s => s.landT))
  return { truckId: route.truckId, excursions, arrive, depart, served, legs, sorties, endT, fromOptimizer: false }
}

const stopPoint = (s: TruckSchedule, i: number): Point | null => {
  if (i < s.legs.length) return s.legs[i].pts[0] ?? null
  const prev = s.legs[i - 1]
  return prev ? prev.pts[prev.pts.length - 1] : null
}

/** The part of a path from its start up to `metres` along it. */
export const pathUpTo = (p: Path, metres: number): Point[] => {
  if (p.pts.length === 0) return []
  const out = [p.pts[0]]
  for (let i = 1; i < p.pts.length && p.cum[i] < metres; i++) out.push(p.pts[i])
  out.push(pointAt(p, Math.min(metres, p.total)))
  return out
}

export function truckPositionAt(s: TruckSchedule, t: number): Point | null {
  const n = s.arrive.length
  if (n === 0) return null
  // Turned back to a stop it had left: out along the excursion path and back.
  for (const e of s.excursions) {
    if (t < e.leftAt || t >= e.backAt) continue
    const out = t < e.turnAt
    const f = out ? (t - e.leftAt) / (e.turnAt - e.leftAt || 1) : 1 - (t - e.turnAt) / (e.backAt - e.turnAt || 1)
    return pointAt(e.path, f * e.path.total)
  }
  for (let i = 0; i < n; i++) {
    if (i > 0 && t < s.arrive[i]) {
      // driving leg i-1 -> i
      const leg = s.legs[i - 1]
      const span = s.arrive[i] - s.depart[i - 1] || 1
      return pointAt(leg, ((t - s.depart[i - 1]) / span) * leg.total)
    }
    if (t <= s.depart[i]) return stopPoint(s, i) // parked at stop i
  }
  return stopPoint(s, n - 1)
}

export interface DroneState {
  droneId: number
  pos: Point
  phase: 'outbound' | 'delivering' | 'inbound'
  landsInS: number
  flownS: number // time in the air on this sortie, not counting the stop at the customer
  sortieIndex: number
  customerId?: string
}

export function airborneDronesAt(s: TruckSchedule, t: number): DroneState[] {
  const out: DroneState[] = []
  for (const so of s.sorties) {
    if (t < so.launchT || t >= so.landT) continue
    const base = { droneId: so.droneId, landsInS: so.landT - t, customerId: so.customerId, sortieIndex: so.sortieIndex }
    const flownS = t - so.launchT - Math.max(0, Math.min(t, so.leaveCustomerT) - so.atCustomerT)
    if (t < so.atCustomerT) {
      const f = (t - so.launchT) / (so.atCustomerT - so.launchT || 1)
      out.push({ ...base, flownS, pos: pointAt(so.outbound, f * so.outbound.total), phase: 'outbound' })
    } else if (t < so.leaveCustomerT) {
      out.push({ ...base, flownS, pos: so.outbound.pts[so.outbound.pts.length - 1], phase: 'delivering' })
    } else {
      const f = (t - so.leaveCustomerT) / (so.landT - so.leaveCustomerT || 1)
      out.push({ ...base, flownS, pos: pointAt(so.inbound, f * so.inbound.total), phase: 'inbound' })
    }
  }
  return out
}

/**
 * Stop index to report to the re-planner at time t: the stop the truck is
 * parked at, or - while driving - the stop it is driving to (it will finish
 * the leg). Returns null when the truck is on its way back to the depot or done.
 */
export function currentStopAt(s: TruckSchedule, t: number, executed = 0): number | null {
  const n = s.arrive.length
  let c = 0
  for (let i = 0; i < n; i++) {
    if (t >= s.arrive[i]) c = t <= s.depart[i] ? i : i + 1
  }
  // The re-planner treats sorties that launch at the current stop as not yet
  // flown. Once a drone has left the stop the truck is parked at, report the
  // next stop instead (as while driving), so that drone counts as airborne.
  if (c < n && t >= s.arrive[c] && s.sorties.some(so => so.launchIdx === c && t > so.launchT)) c += 1
  c = Math.max(c, executed)
  return c >= n - 1 ? null : c
}

export interface TruckObservation {
  c: number | null // stop index to report (see currentStopAt); null = nothing left to re-plan
  // Set while the truck is on the road to stop c (or still parked at c - 1 after a drone
  // left it): the fraction of leg c-1 -> c driven. The re-planner may then turn it back.
  legProgress?: number
  position: Point | null
  inFlight: {
    droneId: number
    minutesUntilLanding: number // from now
    delivered: boolean
    lat: number
    lon: number
    minutesFlown: number
  }[]
}

/** What the re-planner needs to know about one truck and its drones at time t. */
export function observeTruck(s: TruckSchedule, t: number, executed = 0): TruckObservation {
  const c = currentStopAt(s, t, executed)
  let legProgress: number | undefined
  if (c !== null && c >= 1 && t < s.arrive[c]) {
    const from = s.depart[c - 1]
    legProgress = t <= from ? 0 : Math.min(0.999, (t - from) / (s.arrive[c] - from || 1))
  }
  const inFlight = airborneDronesAt(s, t).map(d => ({
    droneId: d.droneId,
    minutesUntilLanding: Math.max(0, d.landsInS) / 60,
    delivered: d.phase === 'inbound', // already dropped the package and flying back
    lat: d.pos.lat,
    lon: d.pos.lng,
    minutesFlown: Math.max(0, d.flownS) / 60,
  }))
  return { c, legProgress, position: truckPositionAt(s, t), inFlight }
}

/** Minutes until each airborne drone lands, keyed `${truckId}:${droneId}`. */
export function landingMinutesAt(s: TruckSchedule, t: number): Record<string, number> {
  const out: Record<string, number> = {}
  for (const d of airborneDronesAt(s, t)) out[`${s.truckId}:${d.droneId}`] = Math.max(0, d.landsInS / 60)
  return out
}

/** Customers delivered by time t (truck stops departed + drones that left the customer). */
export function deliveredBy(s: TruckSchedule, stopIds: string[], t: number): Set<string> {
  const done = new Set<string>()
  for (let i = 1; i < stopIds.length - 1; i++) if (t >= s.served[i]) done.add(stopIds[i])
  for (const so of s.sorties) if (so.customerId && t >= so.leaveCustomerT) done.add(so.customerId)
  return done
}

export const fmtClock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = s % 60
  return `${h > 0 ? `${h}:` : ''}${String(m).padStart(h > 0 ? 2 : 1, '0')}:${String(ss).padStart(2, '0')}`
}

export type MissionEventKind = 'arrive' | 'depart' | 'launch' | 'deliver' | 'land'

/** One moment the step-through mode can stop at. */
export interface MissionEvent {
  t: number
  kind: MissionEventKind
  truckId: number
  text: string
  nodeId?: string // the stop or customer the event happens at
  // A Next / Prev stop, i.e. an item on the Itinerary. A truck leaving a stop it delivered or waited at is not
  // its own Itinerary item (the stop's bar ends there): it is listed when it coincides with a step, but not
  // stepped to on its own.
  step: boolean
}

/**
 * Every event of the mission in time order: trucks arriving at / leaving stops,
 * drones launching, delivering and landing. Drives the Next / Prev buttons.
 */
export function missionEvents(
  items: { route: GeneratedTruckRoute; schedule: TruckSchedule }[],
  truckLabel: (truckId: number) => string,
  nodeLabel: (nodeId: string) => string,
): MissionEvent[] {
  const out: MissionEvent[] = []
  const multi = items.length > 1
  for (const { route, schedule: s } of items) {
    const ids = route.stopIds ?? []
    const n = ids.length
    const truck = multi ? truckLabel(route.truckId) : 'Truck'
    const drone = (d: number) => (multi ? `${truckLabel(route.truckId)} drone ${d}` : `Drone ${d}`)
    const add = (t: number, kind: MissionEventKind, text: string, nodeId?: string, step = true) =>
      out.push({ t, kind, truckId: route.truckId, text, nodeId, step })
    for (let i = 0; i < n; i++) {
      const at = nodeLabel(ids[i])
      if (i > 0) {
        const customer = i < n - 1 && s.served[i] > s.arrive[i]
        add(s.arrive[i], 'arrive', i === n - 1 ? `${truck} returns to ${at}` : `${truck} arrives at ${at}${customer ? ' and delivers' : ''}`, ids[i])
      }
      if (i < n - 1) add(s.depart[i], 'depart', `${truck} leaves ${at}`, ids[i], i === 0)
    }
    for (const t of s.sorties) {
      const customer = t.customerId ? nodeLabel(t.customerId) : 'customer'
      add(t.launchT, 'launch', `${drone(t.droneId)} launches from ${nodeLabel(ids[t.launchIdx])} → ${customer}`, ids[t.launchIdx])
      add(t.atCustomerT, 'deliver', `${drone(t.droneId)} delivers ${customer}`, t.customerId)
      add(t.landT, 'land', `${drone(t.droneId)} lands on the truck at ${nodeLabel(ids[t.recoveryIdx])}`, ids[t.recoveryIdx])
    }
  }
  const order: Record<MissionEventKind, number> = { land: 0, arrive: 1, deliver: 2, launch: 3, depart: 4 }
  return out.sort((a, b) => a.t - b.t || order[a.kind] - order[b.kind])
}

/** Events within half a second of each other happen "at the same moment" for stepping. */
export const SAME_MOMENT_S = 0.5
