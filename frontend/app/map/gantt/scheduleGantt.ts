/**
 * Itinerary (Gantt) rows built from the mission schedules (sim/schedule.ts):
 * the same timetable the live simulation animates, so a stop on the chart
 * happens exactly when the vehicle gets there on the map, and the mission
 * duration is the optimizer's planned completion time.
 *
 * Rows per truck: route (stops, launches, landings), driver instructions, and
 * one row per drone that flies, with its launch / delivery / landing.
 */
import { GeneratedTruckRoute, MissionSite } from '@/lib/types'
import { getDroneColor, getTruckRouteColor } from '../routeData'
import { TruckSchedule } from '../sim/schedule'
import { GANTT_COLORS, GanttData, GanttStop, GanttVehicle } from './gantt.types'

export interface ScheduledRoute {
  route: GeneratedTruckRoute
  schedule: TruckSchedule
}

const pathLength = (pts: { lat: number; lng: number }[]) => {
  const R = 6371000
  const toRad = (d: number) => (d * Math.PI) / 180
  let m = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const h =
      Math.sin(toRad(b.lat - a.lat) / 2) ** 2 +
      Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(toRad(b.lng - a.lng) / 2) ** 2
    m += 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
  }
  return m
}

const minutes = (s: number) => `${Math.max(1, Math.round(s / 60))} min`

export function buildScheduleGanttData(items: ScheduledRoute[], nodes: MissionSite[]): GanttData {
  const byId = new Map(nodes.map(n => [n.id, n]))
  const label = (id?: string) => {
    const n = id ? byId.get(id) : undefined
    if (!n) return id ?? '?'
    if (n.type === 'depot') return n.label || 'Depot'
    if (n.type === 'order' && n.orderId != null) return `Order ${n.orderId}`
    return n.label || n.id
  }
  const site = (id?: string) => {
    const n = id ? byId.get(id) : undefined
    return n
      ? {
          nodeId: n.id,
          lat: n.lat,
          lng: n.lng,
          address: n.address,
          orderId: n.type === 'order' ? n.orderId : undefined,
          locationBadge: n.type === 'depot' ? 'D' : n.type === 'order' && n.orderId != null ? String(n.orderId) : undefined,
        }
      : { nodeId: id }
  }

  const multi = items.length > 1
  const vehicles: GanttVehicle[] = []
  let totalDistance = 0
  let duration = 0
  let elec = 0
  let gas = 0

  items.forEach(({ route, schedule: s }) => {
    const stopIds = route.stopIds ?? []
    const n = stopIds.length
    const typeIndex = route.truckType === 'electric' ? ++elec : ++gas
    const base = multi ? `${route.truckType === 'electric' ? 'Electric' : 'Gas'} Truck #${typeIndex}` : ''
    const truckColor = multi ? getTruckRouteColor(route.truckType, route.truckId) : GANTT_COLORS.truck
    const groupId = route.truckId + 1
    const groupLabel = (i: number) => (i === 0 ? 'Start' : i === n - 1 ? 'Return to Depot' : `Stop ${i}`)

    // Cumulative truck distance at each stop (for the distance axis).
    const cum: number[] = [0]
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + (s.legs[i - 1]?.total ?? 0))
    totalDistance += cum[n - 1] ?? 0
    duration = Math.max(duration, s.endT)

    const droneIds = Array.from(new Set(s.sorties.map(t => t.droneId))).sort((a, b) => a - b)
    const truckStops: GanttStop[] = []
    const driverStops: GanttStop[] = []
    const push = (stop: GanttStop, driverLabel: string, driverDescription?: string) => {
      truckStops.push(stop)
      driverStops.push({ ...stop, id: `driver-${stop.id}`, label: driverLabel, description: driverDescription })
    }

    for (let i = 0; i < n; i++) {
      const id = stopIds[i]
      const common = { stopGroup: i, stopGroupLabel: groupLabel(i), cumulativeDistance: cum[i], ...site(id) }
      const wait = s.depart[i] - s.served[i]
      if (i === 0) {
        push(
          { id: `${route.routeId}-s0`, type: 'depot', time: s.depart[0], duration: 0, label: `Depart ${label(id)}`, ...common },
          'Depart from depot',
          'Begin mission — pull out of the depot and head to the first stop',
        )
      } else if (i === n - 1) {
        push(
          {
            id: `${route.routeId}-s${i}`,
            type: 'depot',
            time: s.arrive[i],
            duration: Math.max(0, s.depart[i] - s.arrive[i]),
            label: `Return to ${label(id)}`,
            distance: s.legs[i - 1]?.total,
            ...common,
          },
          'Return to depot',
          wait > 1 ? `Mission complete once the last drone lands (${minutes(wait)} wait)` : 'Mission complete',
        )
      } else {
        const node = byId.get(id)
        const isOrder = node?.type === 'order'
        push(
          {
            id: `${route.routeId}-s${i}`,
            type: isOrder ? 'delivery' : node?.type === 'station' ? 'charging' : 'travel',
            time: s.arrive[i],
            duration: Math.max(0, s.depart[i] - s.arrive[i]),
            label: isOrder ? `Deliver ${label(id)}` : `Stop at ${label(id)}`,
            description:
              wait > 1 ? `Leaves at ${fmt(s.depart[i])} after waiting ${minutes(wait)} for a drone to land` : undefined,
            orderName: isOrder ? label(id) : undefined,
            distance: s.legs[i - 1]?.total,
            ...common,
          },
          isOrder ? `Deliver package at ${label(id)}` : `Stop at ${label(id)}`,
          isOrder ? `Park and complete the delivery — approx ${minutes(s.served[i] - s.arrive[i])}` : undefined,
        )
      }
      // Drones launched and recovered at this stop.
      s.sorties.forEach(t => {
        const customer = label(t.customerId)
        if (t.launchIdx === i)
          push(
            {
              id: `${route.routeId}-l${t.sortieIndex}`,
              type: 'launch',
              time: t.launchT,
              duration: 0,
              label: `Launch Drone ${t.droneId} → ${customer}`,
              sortieNumber: t.droneId,
              ...common,
            },
            `Launch Drone ${t.droneId} for ${customer}`,
            'Load the package and launch the drone',
          )
        if (t.recoveryIdx === i)
          push(
            {
              id: `${route.routeId}-r${t.sortieIndex}`,
              type: 'return',
              time: t.landT,
              duration: 0,
              label: `Drone ${t.droneId} lands ← ${customer}`,
              sortieNumber: t.droneId,
              ...common,
            },
            `Recover Drone ${t.droneId} (back from ${customer})`,
            'Drone lands on the truck — secure and stow',
          )
      })
    }
    const byTime = (a: GanttStop, b: GanttStop) => a.time - b.time || (a.stopGroup ?? 0) - (b.stopGroup ?? 0)
    truckStops.sort(byTime)
    driverStops.sort(byTime)

    vehicles.push({
      id: route.routeId,
      name: multi ? `${base} Route` : 'Truck 1',
      type: 'truck',
      color: truckColor,
      stops: truckStops,
      groupId,
    })
    vehicles.push({
      id: `${route.routeId}-driver`,
      name: multi ? `${base} Driver` : 'Driver 1',
      type: 'driver',
      color: multi ? truckColor : GANTT_COLORS.driver,
      stops: driverStops,
      groupId,
    })

    droneIds.forEach((droneId, droneIndex) => {
      const flights = s.sorties.filter(t => t.droneId === droneId).sort((a, b) => a.launchT - b.launchT)
      const stops: GanttStop[] = []
      let dist = 0
      flights.forEach((t, k) => {
        const out = t.outbound.total || pathLength(t.outbound.pts)
        const back = t.inbound.total || pathLength(t.inbound.pts)
        const customer = label(t.customerId)
        const launchSite = site(stopIds[t.launchIdx])
        const landSite = site(stopIds[t.recoveryIdx])
        stops.push({
          id: `${route.routeId}-d${droneId}-${t.sortieIndex}-launch`,
          type: 'launch',
          time: t.launchT,
          duration: 0,
          label: `Sortie ${k + 1}: launch from ${label(stopIds[t.launchIdx])}`,
          sortieNumber: droneId,
          stopGroup: stops.length,
          stopGroupLabel: k === 0 ? 'Start' : 'Re-Launch',
          cumulativeDistance: dist,
          ...launchSite,
        })
        dist += out
        stops.push({
          id: `${route.routeId}-d${droneId}-${t.sortieIndex}-delivery`,
          type: 'delivery',
          time: t.atCustomerT,
          duration: t.leaveCustomerT - t.atCustomerT,
          label: `Sortie ${k + 1}: deliver ${customer}`,
          orderName: customer,
          sortieNumber: droneId,
          distance: out,
          stopGroup: stops.length,
          stopGroupLabel: `Order: ${customer}`,
          cumulativeDistance: dist,
          ...site(t.customerId),
        })
        dist += back
        stops.push({
          id: `${route.routeId}-d${droneId}-${t.sortieIndex}-return`,
          type: 'return',
          time: t.landT,
          duration: 0,
          label: `Sortie ${k + 1}: land on truck at ${label(stopIds[t.recoveryIdx])}`,
          sortieNumber: droneId,
          distance: back,
          stopGroup: stops.length,
          stopGroupLabel: t.recoveryIdx === n - 1 ? 'Return to Depot' : 'Rendezvous',
          cumulativeDistance: dist,
          ...landSite,
        })
        const next = flights[k + 1]
        if (next && next.launchT - t.landT > 30)
          stops.push({
            id: `${route.routeId}-d${droneId}-${t.sortieIndex}-transit`,
            type: 'travel',
            time: (t.landT + next.launchT) / 2,
            duration: next.launchT - t.landT,
            label: 'On truck — transit to next launch',
            description: 'Drone is aboard the truck being driven to the next launch point',
            stopGroupLabel: 'On Truck',
            cumulativeDistance: dist,
            ...site(stopIds[next.launchIdx]),
          })
      })
      totalDistance += dist
      vehicles.push({
        id: `${route.routeId}-drone-${droneId}`,
        name: multi ? `${base} Drone ${droneId}` : `Drone ${droneId}`,
        type: 'drone',
        color: getDroneColor(multi ? truckColor : getTruckRouteColor('gas', 0), droneIndex),
        stops,
        sortieNumber: droneId,
        groupId,
      })
    })
  })

  // "All" row: truck stops (launches / landings are on the drone rows) + drone events.
  const all: GanttStop[] = vehicles
    .filter(v => v.type === 'truck' || v.type === 'drone')
    .flatMap(v =>
      v.stops
        .filter(s => (v.type === 'truck' ? s.type !== 'launch' && s.type !== 'return' : s.stopGroupLabel !== 'On Truck'))
        .map(s => ({ ...s, vehicleName: v.name, vehicleColor: v.color })),
    )
    .sort((a, b) => a.time - b.time)
  // Side-by-side icons for simultaneous events.
  for (let i = 0; i < all.length; ) {
    let j = i + 1
    while (j < all.length && Math.abs(all[j].time - all[i].time) < 1) j++
    if (j - i > 1) for (let k = i; k < j; k++) all[k].pixelOffset = (k - i) * 28
    i = j
  }
  let cumAll = 0
  all.forEach(s => {
    cumAll += s.distance || 0
    s.cumulativeDistance = cumAll
  })
  vehicles.unshift({ id: 'all', name: 'All', type: 'all', color: GANTT_COLORS.all, stops: all })

  return {
    vehicles,
    totalDuration: duration > 0 ? duration : 3600,
    wallClockDuration: duration,
    totalDistance,
    startTime: new Date(),
  }
}

const fmt = (sec: number) => {
  const s = Math.max(0, Math.round(sec))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`
}
