/**
 * Client side of dynamic re-planning (POST /api/routes/replan).
 *
 * The backend re-plans each truck from the stop it is at now (or, on the road,
 * from the next stop or - turning back - the previous one) and returns routes
 * that START at that stop. This module
 *   1. builds the request from the routes currently on screen, and
 *   2. splices the executed part of the old routes (legs, stops, finished
 *      sorties) onto the new remaining routes, so the map shows the whole
 *      mission with the executed part greyed out.
 */
import {
  DisruptionInput,
  EnhancedRouteData,
  GeneratedDroneSortie,
  GeneratedTruckRoute,
  Point,
  ReplanRecord,
  ReplanStrategy,
  ReplanTruckSummary,
  RoadClosure,
  RouteCost,
  RouteRequestNodes,
} from '@/lib/types'
import { apiUrl } from '@/lib/api'
import { ApiRouteResponse, normalizeTruckRoute } from '../routeData'
import { airborneDronesAt, buildSchedule, pathUpTo, TRUCK_SERVICE_S, truckPositionAt } from '../sim/schedule'

// ---------------------------------------------------------------------------
// Backend payload types
// ---------------------------------------------------------------------------

interface ApiPlannedSortie {
  drone_id: number
  launch: string
  customer: string
  recovery: string
}

interface ApiTruckPlan {
  truck_id: number
  truck_type: 'gas' | 'electric'
  stops: string[]
  sorties: ApiPlannedSortie[]
  drones: number[]
}

interface ApiReplanTruckMeta {
  truck_id: number
  reoptimized: boolean
  reasons: string[]
  strategy: string
  current_stop: string
  completed_customers: string[]
  remaining_customers: string[]
  reassigned_customers: string[]
  drones_available: number[]
  drones_lost: number[]
  repair_method: string
  initial_cost: RouteCost
  cost: RouteCost
  pareto_size: number
  rerouted_legs: number
  blocked_legs: string[][]
  alns_error: string | null
  runtime_s: number
  in_flight?: (ApiPlannedSortie & { planned_recovery?: string; recovery_changed?: boolean; minutes_until_landing: number })[]
  start?: {
    direction: 'at_stop' | 'continue' | 'turn_back'
    stop: string
    stop_index: number
    drive_h: number
    service_h: number
    route_starts_in_h: number // hours from now to time 0 of the returned route
  }
}

interface ApiReplanResponse extends ApiRouteResponse {
  replan: {
    trucks: ApiReplanTruckMeta[]
    warnings: string[]
    next_plan: ApiTruckPlan[]
    next_progress: { truck_id: number; current_stop_index: number }[]
    runtime_s: number
  }
}

export interface ReplanInput {
  requestNodes: RouteRequestNodes
  routes: GeneratedTruckRoute[]
  // truckId -> index into that truck's stopIds of the stop it is at now
  // (it has delivered there; drones launching there have not left yet).
  progress: Record<number, number>
  // `${truckId}:${droneId}` -> minutes until an airborne drone lands
  minutesUntilLanding?: Record<string, number>
  // Airborne drones as observed (live simulation). Overrides the plan-based guess and
  // says whether each drone already dropped its package, so a failed drone's
  // undelivered package is re-assigned.
  // With legProgress set for that truck, minutesUntilLanding counts from now.
  inFlight?: InFlightObservation[]
  // truckId -> fraction of the leg to stop progress[truckId] already driven (the truck is on
  // the road; the re-planner may turn it back to the previous stop). Absent = at the stop.
  legProgress?: Record<number, number>
  truckPositions?: Record<number, Point>
  disruptions: DisruptionInput[]
  closures: RoadClosure[]
  strategy: ReplanStrategy
  maxIterations?: number
  // Mission clock (seconds) when the disruption happened. The new plan's times
  // are placed on the mission timeline from here. Omitted = not running (0).
  atS?: number
}

export interface InFlightObservation {
  truckId: number
  droneId: number
  minutesUntilLanding: number
  delivered: boolean
  lat?: number
  lon?: number
  minutesFlown?: number // in the air on this sortie, not counting the stop at the customer
}

export interface ReplanOutput {
  routes: EnhancedRouteData
  record: ReplanRecord
}

// ---------------------------------------------------------------------------
// Plan bookkeeping helpers (also used by the panel)
// ---------------------------------------------------------------------------

export function routeSupportsReplan(route: GeneratedTruckRoute): boolean {
  if (!route.stopIds || route.stopIds.length < 2) return false
  return route.droneSorties.every(s => s.launchId && s.customerId && s.recoveryId)
}

/** Drone ids this truck can still dispatch (1..n unless reduced by an earlier re-plan). */
export function dronesCarried(route: GeneratedTruckRoute, fallbackCount = 0): number[] {
  if (route.dronesCarried) return route.dronesCarried
  const fromSorties = route.droneSorties.map(s => s.droneId)
  const n = Math.max(route.dronesAllocated ?? 0, fallbackCount, ...fromSorties, 0)
  return Array.from({ length: n }, (_, i) => i + 1)
}

/** Index of the first occurrence of `id` in `stops` at or after `from`. */
function indexFrom(stops: string[], id: string, from: number): number {
  for (let i = from; i < stops.length; i++) if (stops[i] === id) return i
  return -1
}

export interface SortiePosition {
  sortie: GeneratedDroneSortie
  launchIdx: number
  recoveryIdx: number
}

/** Launch / recovery stop positions of each sortie (the same rule the backend uses). */
export function sortiePositions(route: GeneratedTruckRoute): SortiePosition[] {
  const stops = route.stopIds ?? []
  return route.droneSorties.map(sortie => {
    const launchIdx = indexFrom(stops, sortie.launchId ?? '', 0)
    const recoveryIdx = indexFrom(stops, sortie.recoveryId ?? '', launchIdx + 1)
    return { sortie, launchIdx, recoveryIdx }
  })
}

/** Sorties airborne when the truck is at stop index `c` (launched before c, landing after c). */
export function inFlightAt(route: GeneratedTruckRoute, c: number): SortiePosition[] {
  return sortiePositions(route).filter(p => p.launchIdx < c && c < p.recoveryIdx)
}

function toApiPlan(route: GeneratedTruckRoute, fallbackDrones: number): ApiTruckPlan {
  return {
    truck_id: route.truckId,
    truck_type: route.truckType,
    stops: route.stopIds ?? [],
    sorties: route.droneSorties.map(s => ({
      drone_id: s.droneId,
      launch: s.launchId ?? '',
      customer: s.customerId ?? '',
      recovery: s.recoveryId ?? '',
    })),
    drones: dronesCarried(route, fallbackDrones),
  }
}

export function describeDisruption(d: DisruptionInput, closures: RoadClosure[], truckLabel: (id: number) => string): string {
  if (d.type === 'drone_unavailable') return `Drone ${d.droneId} on ${truckLabel(d.truckId)} unavailable`
  if (d.type === 'trucks_only') return 'Weather: trucks only (all drones grounded)'
  const c = closures.find(z => z.id === d.closureId)
  return c ? `Road blocked near ${c.lat.toFixed(5)}, ${c.lng.toFixed(5)} (${Math.round(c.radiusM)} m)` : 'Road blocked'
}

// ---------------------------------------------------------------------------
// Request / response
// ---------------------------------------------------------------------------

export async function requestReplan(input: ReplanInput, fallbackDrones = 0): Promise<ApiReplanResponse> {
  const plan = input.routes.map(r => toApiPlan(r, fallbackDrones))
  const in_flight = input.inFlight
    ? input.inFlight.map(f => ({
        truck_id: f.truckId,
        drone_id: f.droneId,
        minutes_until_landing: Math.max(0, f.minutesUntilLanding),
        delivered: f.delivered,
        ...(f.lat !== undefined && f.lon !== undefined ? { lat: f.lat, lon: f.lon } : {}),
        ...(f.minutesFlown !== undefined ? { minutes_flown: Math.max(0, f.minutesFlown) } : {}),
      }))
    : input.routes.flatMap(route =>
        inFlightAt(route, input.progress[route.truckId] ?? 0).map(p => ({
          truck_id: route.truckId,
          drone_id: p.sortie.droneId,
          minutes_until_landing: Math.max(0, input.minutesUntilLanding?.[`${route.truckId}:${p.sortie.droneId}`] ?? 0),
        })),
      )
  // Lost drones and "trucks only" are carried forward in each plan's `drones`
  // list, so a chained re-plan only needs this round's disruptions. Road
  // closures stay in force, so every active closure is sent every time.
  const disruptions = [
    ...input.disruptions
      .filter(d => d.type !== 'road_blocked')
      .map(d =>
        d.type === 'drone_unavailable' ? { type: d.type, truck_id: d.truckId, drone_id: d.droneId } : { type: d.type },
      ),
    ...input.closures.map(c => ({ type: 'road_blocked', lat: c.lat, lon: c.lng, radius_m: c.radiusM })),
  ]
  const body = {
    ...input.requestNodes,
    plan,
    progress: input.routes.map(r => {
      const leg = input.legProgress?.[r.truckId]
      const pos = input.truckPositions?.[r.truckId]
      return {
        truck_id: r.truckId,
        current_stop_index: input.progress[r.truckId] ?? 0,
        ...(leg !== undefined ? { leg_progress: leg, ...(pos ? { lat: pos.lat, lon: pos.lng } : {}) } : {}),
      }
    }),
    disruptions,
    in_flight,
    strategy: input.strategy,
    ...(input.maxIterations ? { max_iterations: input.maxIterations } : {}),
  }
  const res = await fetch(apiUrl('/api/routes/replan'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    let detail = await res.text()
    try {
      detail = JSON.parse(detail).detail ?? detail
    } catch {
      /* not JSON */
    }
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail))
  }
  return res.json()
}

const sortieKey = (droneId: number, launch: string, customer: string, recovery: string) =>
  `${droneId}|${launch}|${customer}|${recovery}`

/**
 * Splice old route (executed part) + new remaining route. The new route starts at
 * stop `s` of the old one: the current stop c, or c - 1 when the truck turned back.
 */
function mergeTruck(
  old: GeneratedTruckRoute,
  fresh: GeneratedTruckRoute,
  c: number,
  next: ApiTruckPlan | undefined,
  atS: number,
  meta?: ApiReplanTruckMeta,
  onLeg = false,
): GeneratedTruckRoute {
  const start = meta?.start
  const s = start && start.stop_index >= 0 && start.stop_index <= c ? start.stop_index : c
  const turnBack = s < c
  const oldLegs = old.truckLegs ?? []
  const legs = [...oldLegs.slice(0, s), ...(fresh.truckLegs ?? [])]
  const stopIds = next?.stops ?? [...(old.stopIds ?? []).slice(0, s), ...(fresh.stopIds ?? [])]
  const truckStops = [...old.truckStops.slice(0, s), ...fresh.truckStops]
  const oldSched = buildSchedule(old)

  // Sorties that already finished or are airborne come from the old plan (they
  // keep their geometry); the new remaining sorties come from the response. An
  // airborne drone may have been sent to land at the start stop instead.
  const oldKey = (x: GeneratedDroneSortie) => sortieKey(x.droneId, x.launchId ?? '', x.customerId ?? '', x.recoveryId ?? '')
  const oldByKey = new Map<string, GeneratedDroneSortie>()
  old.droneSorties.forEach(x => oldByKey.set(oldKey(x), x))
  const freshKeys = new Set(fresh.droneSorties.map(oldKey))
  const moved = new Map((meta?.in_flight ?? []).filter(f => f.recovery_changed).map(f => [f.drone_id, f]))
  const carried: GeneratedDroneSortie[] = []
  const carriedTimes: (GeneratedDroneSortie['times'] | undefined)[] = []
  const oldTimes = new Map(oldSched.sorties.map(t => [t.sortieIndex, t]))
  const airborne = new Map(airborneDronesAt(oldSched, atS).map(d => [d.sortieIndex, d]))
  for (const ns of next?.sorties ?? []) {
    const key = sortieKey(ns.drone_id, ns.launch, ns.customer, ns.recovery)
    if (freshKeys.has(key)) continue
    const mv = moved.get(ns.drone_id)
    const prev =
      oldByKey.get(key) ??
      (mv && mv.recovery === ns.recovery
        ? old.droneSorties.find(
            x => x.droneId === ns.drone_id && x.launchId === ns.launch && x.customerId === ns.customer && x.recoveryId === mv.planned_recovery,
          )
        : undefined)
    if (!prev) continue
    const idx = old.droneSorties.indexOf(prev)
    const t = oldTimes.get(idx)
    let times = t ? { launch: t.launchT, atCustomer: t.atCustomerT, leaveCustomer: t.leaveCustomerT, land: t.landT } : undefined
    let sortie = prev
    if (prev.recoveryId !== ns.recovery && t && times && mv) {
      // New landing stop: fly from where the drone is now (or from the customer) to it.
      const to = fresh.truckStops[0]
      const now = airborne.get(idx)
      const outbound = t.outbound.pts
      const inbound = now && now.phase === 'inbound' ? pathUpTo(t.inbound, ((atS - t.leaveCustomerT) / (t.landT - t.leaveCustomerT || 1)) * t.inbound.total) : [outbound[outbound.length - 1]]
      const path = [...outbound, ...inbound.slice(1), to]
      times = { ...times, land: atS + mv.minutes_until_landing * 60 }
      sortie = { ...prev, recoveryId: ns.recovery, recovery: to, path, customerIdx: outbound.length - 1 }
    }
    carried.push(sortie)
    carriedTimes.push(times)
  }

  // --- Times on the mission clock ---------------------------------------
  // Executed stops and carried (finished / airborne) sorties keep the times of
  // the plan being replaced. The new plan's schedule starts at 0 at its first
  // stop: on the road, route_starts_in_h from now (after driving there and
  // delivering); at a stop, when the truck is there.
  let stopTimes: GeneratedTruckRoute['stopTimes']
  let excursions = (old.excursions ?? []).filter(e => e.stopIndex < s || e.backAt <= atS)
  let freshSorties = fresh.droneSorties
  const ft = fresh.stopTimes
  if (ft && c < oldSched.arrive.length && ft.arrive.length + s === stopIds.length && carriedTimes.every(Boolean)) {
    const t0 = onLeg && start ? atS + start.route_starts_in_h * 3600 : Math.max(atS, oldSched.arrive[c])
    const arrive = [...oldSched.arrive.slice(0, s), oldSched.arrive[s], ...ft.arrive.slice(1).map(x => x + t0)]
    const depart = [...oldSched.depart.slice(0, s), ...ft.depart.map(x => x + t0)]
    if (turnBack && atS > oldSched.depart[s]) {
      // Out along the old leg to where the truck is now, then back to stop s.
      const back = atS + (start?.drive_h ?? 0) * 3600
      const leg = oldSched.legs[s]
      const frac = (atS - oldSched.depart[s]) / (oldSched.arrive[s + 1] - oldSched.depart[s] || 1)
      excursions = [
        ...excursions,
        { stopIndex: s, leftAt: oldSched.depart[s], turnAt: atS, backAt: back, path: pathUpTo(leg, frac * leg.total) },
      ]
    }
    // The truck finishes its delivery at stop c before leaving (at a stop; on the road
    // route_starts_in_h already includes it).
    const serviceEnd = !onLeg && !turnBack && c > 0 && c < stopIds.length - 1 ? oldSched.arrive[c] + TRUCK_SERVICE_S : 0
    freshSorties = fresh.droneSorties.map(x =>
      x.times
        ? {
            ...x,
            times: {
              launch: x.times.launch + t0,
              atCustomer: x.times.atCustomer + t0,
              leaveCustomer: x.times.leaveCustomer + t0,
              land: x.times.land + t0,
            },
          }
        : x,
    )
    // Drones still in the air keep their real landing times: the truck waits
    // for them, and everything after that wait moves later by the same amount.
    for (let i = s; i < stopIds.length; i++) {
      const landings = carried
        .map((x, k) => ({ x, t: carriedTimes[k]!.land }))
        .filter(({ x }) => indexFrom(stopIds, x.recoveryId ?? '', indexFrom(stopIds, x.launchId ?? '', 0) + 1) === i)
        .map(({ t }) => t)
      const shift = Math.max(0, i === s ? serviceEnd : 0, ...landings) - depart[i]
      if (shift <= 0) continue
      const leftAt = depart[i]
      depart[i] += shift
      for (let j = i + 1; j < stopIds.length; j++) {
        arrive[j] += shift
        depart[j] += shift
      }
      freshSorties = freshSorties.map(x => {
        const l = indexFrom(stopIds, x.launchId ?? '', s)
        if (!x.times || l < i || (l === i && x.times.launch < leftAt)) return x
        const y = x.times
        return {
          ...x,
          times: { launch: y.launch + shift, atCustomer: y.atCustomer + shift, leaveCustomer: y.leaveCustomer + shift, land: y.land + shift },
        }
      })
    }
    stopTimes = { arrive, depart }
  }
  const carriedWithTimes = carried.map((x, k) => (carriedTimes[k] ? { ...x, times: carriedTimes[k] } : x))

  const all = [...carriedWithTimes, ...freshSorties]
  const droneSorties = all.map((x, i) => {
    const l = indexFrom(stopIds, x.launchId ?? '', 0)
    const r = indexFrom(stopIds, x.recoveryId ?? '', l + 1)
    const status: GeneratedDroneSortie['status'] = x.times
      ? x.times.land <= atS
        ? 'done'
        : x.times.launch < atS
          ? 'in_flight'
          : 'planned'
      : r >= 0 && r <= c
        ? 'done'
        : l >= 0 && l < c
          ? 'in_flight'
          : 'planned'
    return {
      ...x,
      routeId: `${old.routeId}-sortie-${i + 1}`,
      localSortieIndex: i,
      truckRouteId: old.routeId,
      status,
    }
  })

  return {
    ...old,
    truckRoute: legs.flat(),
    truckLegs: legs,
    truckStops,
    stopIds,
    droneSorties,
    droneRoutes: droneSorties.map(x => [x.launch, x.customer, x.recovery]),
    cost: fresh.cost ?? old.cost,
    dronesAllocated: next?.drones.length ?? fresh.dronesAllocated,
    dronesCarried: next?.drones ?? old.dronesCarried,
    executedStopIndex: s,
    stopTimes,
    excursions: excursions.length ? excursions : undefined,
  }
}

const toSummary = (m: ApiReplanTruckMeta): ReplanTruckSummary => ({
  truckId: m.truck_id,
  reoptimized: m.reoptimized,
  reasons: m.reasons,
  strategy: m.strategy,
  currentStop: m.current_stop,
  completedCustomers: m.completed_customers,
  remainingCustomers: m.remaining_customers,
  reassignedCustomers: m.reassigned_customers,
  dronesAvailable: m.drones_available,
  dronesLost: m.drones_lost,
  repairMethod: m.repair_method,
  initialCost: m.initial_cost,
  cost: m.cost,
  paretoSize: m.pareto_size,
  reroutedLegs: m.rerouted_legs,
  blockedLegs: m.blocked_legs,
  alnsError: m.alns_error,
  runtimeS: m.runtime_s,
  startDirection: m.start?.direction,
  movedLandings: (m.in_flight ?? [])
    .filter(f => f.recovery_changed && f.planned_recovery)
    .map(f => ({ droneId: f.drone_id, from: f.planned_recovery!, to: f.recovery })),
})

export function applyReplanResponse(
  previous: EnhancedRouteData,
  oldRoutes: GeneratedTruckRoute[],
  input: ReplanInput,
  response: ApiReplanResponse,
  disruptionLabels: string[],
): ReplanOutput {
  const freshTrucks = response.routes?.trucks ?? []
  let sortieOffset = 0
  const merged = oldRoutes.map(old => {
    const apiTruck = freshTrucks.find(t => t.truck_id === old.truckId)
    if (!apiTruck) return old
    const fresh = normalizeTruckRoute(apiTruck, old.truckId, old.truckType, 0)
    const next = response.replan.next_plan.find(p => p.truck_id === old.truckId)
    const meta = response.replan.trucks.find(m => m.truck_id === old.truckId)
    const onLeg = input.legProgress?.[old.truckId] !== undefined
    const out = mergeTruck(old, fresh, input.progress[old.truckId] ?? 0, next, input.atS ?? 0, meta, onLeg)
    out.droneSorties = out.droneSorties.map((s, i) => ({ ...s, sortieIndex: sortieOffset + i + 1 }))
    sortieOffset += out.droneSorties.length
    return out
  })

  const record: ReplanRecord = {
    at: new Date().toISOString(),
    disruptions: disruptionLabels,
    trucks: response.replan.trucks.map(toSummary),
    warnings: response.replan.warnings,
    runtimeS: response.replan.runtime_s,
    costAfter: response.routes?.cost,
  }

  return {
    routes: {
      ...previous,
      truckRoute: merged.flatMap(r => r.truckRoute),
      droneRoutes: merged.flatMap(r => r.droneRoutes),
      truckStops: merged.flatMap(r => r.truckStops),
      generatedTruckRoutes: merged,
      cost: response.routes?.cost ?? previous.cost,
      isMultiTruck: merged.length > 1,
      replanHistory: [...(previous.replanHistory ?? []), record],
      generatedAt: new Date().toISOString(),
      computedOnBackend: true,
    },
    record,
  }
}
