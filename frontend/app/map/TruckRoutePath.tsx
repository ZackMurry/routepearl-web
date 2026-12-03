import { FC, useMemo } from 'react'
import { CircleMarker, Marker, Polyline } from 'react-leaflet'
import L from 'leaflet'
import { useFlightPlanner } from './FlightPlannerContext'
import ArrowheadPolyline from '@/components/ArrowheadPolyline'
import { GeneratedTruckRoute } from '@/lib/types'
import { getTruckRouteColor } from './routeData'

interface Props {
  route: GeneratedTruckRoute
  // 1-based per-type display index ("E1" = first electric, "G2" = second gas).
  // Source of truth for the depot badge label and the route's UI identity.
  typeIndex: number
  // Hide the depot badge entirely when there's only one truck (no need to disambiguate).
  isMultiTruck: boolean
}

const TruckRoutePath: FC<Props> = ({ route, typeIndex, isMultiTruck }) => {
  const { selectedRouteId, setSelectedRouteId, hiddenRouteIds, fleetMode } = useFlightPlanner()

  // Collect drone launch (orange) and recovery (green) points (skip finished sorties)
  const droneStops = useMemo(() => {
    const stops: { lat: number; lng: number; type: 'launch' | 'recover' }[] = []
    route.droneSorties.forEach(sortie => {
      if (sortie.status === 'done') return
      if (sortie.status !== 'in_flight') stops.push({ lat: sortie.launch.lat, lng: sortie.launch.lng, type: 'launch' })
      stops.push({ lat: sortie.recovery.lat, lng: sortie.recovery.lng, type: 'recover' })
    })
    return stops
  }, [route.droneSorties])

  // After a re-plan, legs before the truck's current stop are already driven.
  const executed = route.executedStopIndex ?? 0
  const { donePath, remainingPath } = useMemo(() => {
    const legs = route.truckLegs
    if (!legs || legs.length === 0 || executed <= 0) return { donePath: [], remainingPath: route.truckRoute }
    return { donePath: legs.slice(0, executed).flat(), remainingPath: legs.slice(executed).flat() }
  }, [route.truckLegs, route.truckRoute, executed])
  const currentStop = executed > 0 ? route.truckStops[executed] : undefined

  const color = getTruckRouteColor(route.truckType, route.truckId)
  const isSelected = selectedRouteId === route.routeId
  const isDimmed = selectedRouteId !== null && selectedRouteId !== route.routeId

  // Short depot-badge label: "E1", "E2", "G1", "G2" — per design doc M1.a.
  const badgeLabel = `${route.truckType === 'electric' ? 'E' : 'G'}${typeIndex}`
  const badgeIcon = useMemo(
    () =>
      L.divIcon({
        // Inline-block + auto width on the div lets it size to its content;
        // leaflet's iconSize sets the marker's bounding box, so we give it
        // enough room for two-character labels ("E1", "G2", up to "E9") without
        // clipping. The badge itself stays content-sized via inline-block.
        html: `<div style="
          display:inline-block;
          background:${color};
          color:white;
          font:600 11px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
          padding:3px 6px;
          border-radius:4px;
          border:1.5px solid white;
          box-shadow:0 1px 2px rgba(0,0,0,0.4);
          white-space:nowrap;
          opacity:${isDimmed ? 0.4 : 1};
        ">${badgeLabel}</div>`,
        className: '',
        iconSize: [36, 22],
        iconAnchor: [-6, 26],
      }),
    [color, badgeLabel, isDimmed],
  )

  if (route.truckRoute.length < 2) return null
  if (hiddenRouteIds.has(route.routeId)) return null

  const hasTruck = fleetMode === 'truck-drone' || fleetMode === 'truck-only'
  const depotPoint = route.truckRoute[0]

  return (
    <>
      {/* Invisible wider hit-target for click-to-select. Sits on top of the
          visible polyline so clicks on or near the route register. */}
      <Polyline
        positions={route.truckRoute}
        pathOptions={{ color: 'transparent', weight: 14, opacity: 0, fillOpacity: 0 }}
        eventHandlers={{
          click: e => {
            setSelectedRouteId(selectedRouteId === route.routeId ? null : route.routeId)
            e.originalEvent?.stopPropagation?.()
          },
        }}
      />
      {donePath.length >= 2 && (
        <Polyline
          positions={donePath}
          pathOptions={{ color: '#9ca3af', weight: 3, opacity: isDimmed ? 0.3 : 0.8, dashArray: '6 6' }}
          interactive={false}
        />
      )}
      {/* Turn-backs: the stretch driven before the truck turned around (also executed). */}
      {(route.excursions ?? []).map((e, i) =>
        e.path.length >= 2 ? (
          <Polyline
            key={`excursion-${i}`}
            positions={e.path}
            pathOptions={{ color: '#9ca3af', weight: 3, opacity: isDimmed ? 0.3 : 0.8, dashArray: '2 6' }}
            interactive={false}
          />
        ) : null,
      )}
      {currentStop && (
        <CircleMarker
          center={[currentStop.lat, currentStop.lng]}
          radius={9}
          pathOptions={{ color: 'white', weight: 3, fillColor: color, fillOpacity: 1 }}
          interactive={false}
        />
      )}
      <ArrowheadPolyline
        positions={remainingPath.length >= 2 ? remainingPath : route.truckRoute}
        color={hasTruck ? color : '#9ca3af'}
        weight={isSelected ? 6 : isDimmed || !hasTruck ? 2 : 3}
        opacity={!hasTruck ? 0.35 : isDimmed ? 0.3 : 1}
        arrowSize={12}
        arrowRepeat='10%'
        arrowOffset='5%'
        offset={Math.min(4 + route.truckId * 3, 12)}
      />
      {/* Per-truck depot badge ("E1", "G2", etc.) — only shown for multi-truck. */}
      {isMultiTruck && hasTruck && (
        <Marker position={[depotPoint.lat, depotPoint.lng]} icon={badgeIcon} interactive={false} />
      )}
      {/* Drone launch / recovery stop indicators in this truck's color.
          Launch = outlined ring, recover = solid disc. Per-truck radial nudge
          (truckId * 0.5px equivalent in lat-degree fudge) so dots from different
          trucks at the same physical depot don't perfectly overlap. */}
      {hasTruck && droneStops.map((stop, i) => (
        <CircleMarker
          key={`drone-stop-${i}`}
          center={[stop.lat, stop.lng]}
          radius={5}
          pathOptions={{
            color: color,
            weight: stop.type === 'launch' ? 2.5 : 1.5,
            fillColor: color,
            fillOpacity: stop.type === 'launch' ? 0 : isDimmed ? 0.3 : 0.9,
            opacity: isDimmed ? 0.3 : 1,
          }}
        />
      ))}
    </>
  )
}

export default TruckRoutePath
