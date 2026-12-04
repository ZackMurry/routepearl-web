# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run dev        # Start development server (http://localhost:3000)
npm run build      # Production build (uses Turbopack)
npm run start      # Start production server
npm run lint       # Run ESLint
```

No test framework is configured.

## Architecture

This is a **Next.js 15 App Router** app for a logistics mission planner (drone + truck route optimization). The entire application lives at the `/map` route.

### State Management

All application state lives in `app/map/FlightPlannerContext.tsx`. This is a large React Context that holds:
- Mission nodes (orders, depot, stations, hazards; new mission sites default to stations — there is no untyped "waypoint" type)
- Fleet configuration (drone/truck counts and specs)
- Computed routes returned from the backend
- UI state (active tabs, sidebar, selections)

Almost every component consumes this context — understand it before modifying component behavior.

### Data Flow

1. User creates/edits `MissionSite` nodes in the UI
2. User triggers route generation → POST to `http://localhost:8000/api/routes/generate` (with a `progress_id`; the context
   polls `/api/routes/progress/{id}` into `generateProgress`, shown by `GenerateProgressCard.tsx` over the map)
3. Backend returns `MissionConfig` with truck routes + drone sorties with timing
4. Map visualizes routes; Timeline/Gantt tabs generate displays from timing data

### Key Files

| File | Purpose |
|------|---------|
| `app/map/FlightPlannerContext.tsx` | Central state (22KB) — start here |
| `app/map/BottomPanel.tsx` | Large control panel with all tabs (152KB) |
| `app/map/MapWithWaypoints.tsx` | Main map container; dynamically imported with `ssr: false` |
| `lib/types.d.ts` | All TypeScript types (`MissionSite`, `MissionConfig`, `RouteTiming`, etc.) |
| `lib/geocoding.ts` | Nominatim geocoding with rate-limiting and address cache |
| `lib/constants.ts` | Color mappings for node types and hazards |

### Backend URL

The routing backend (FastAPI `server.py` in the truck-drone-time-risk-optimization repo) defaults to
`http://localhost:8000`. Override with `NEXT_PUBLIC_API_URL` (see `lib/api.ts`); always build URLs with `apiUrl()`.

### Dynamic re-planning (`app/map/replan/`)

Updates the current plan after a disruption instead of planning again from the depot.

- `generateRoute` stores the request's node set on the routes (`routes.requestNodes`). `routeData.ts` keeps each truck's
  `stopIds`, per-leg geometry (`truckLegs`, one leg per consecutive stop pair) and sortie `launchId/customerId/recoveryId`.
  `replanSupported` in the context is true only when all of these are present.
- `ReplanPanel.tsx` (floating, top-left; opened by the **Re-plan** button next to Launch/Pause/Stop): the operator picks
  each truck's current stop, airborne drones' minutes to landing, and disruptions — drone unavailable, weather (trucks
  only), road closures placed by clicking the map (`placingClosure` → `ClickHandler`).
- `replanClient.ts` builds the `POST /api/routes/replan` request and splices the executed part of the old routes (legs
  before the current stop, finished / airborne sorties) onto the new remaining routes. Merged routes carry
  `executedStopIndex`, `dronesCarried` (lost drones removed) and sortie `status` (`done` / `in_flight` / `planned`);
  `TruckRoutePath` / `SortieFlightPath` grey out the executed part.
- On the road, the sim reports `legProgress` / truck position / drone positions (`schedule.observeTruck`); the backend
  may turn the truck back to the previous stop (merged as a `TruckExcursion` on the route: out and back along the old
  leg, used by `truckPositionAt` and drawn grey) or land an airborne drone at the start stop (its path is re-pointed).
- Re-plans chain: lost drones and weather carry forward via `dronesCarried`; road closures stay in `roadClosures` and are
  re-sent every time. `undoReplan` restores the routes and closures before the last re-plan. History is in
  `routes.replanHistory`.

### Map Rendering

- **Leaflet** (not Mapbox) via `react-leaflet` — all map components must be client-only
- Any component using Leaflet must be wrapped in `dynamic(..., { ssr: false })` or be a child of one
- `components/` holds reusable Leaflet primitives: `ArrowheadPolyline`, `ArrowheadArcPolyline`, `NumberedMarker`, `TextMarker`
- `MissionSiteMarker.tsx` renders different marker types based on `MissionSite.type`

### Visualization Tabs

- `gantt/` — Itinerary (Gantt) for truck/driver/drone schedules. For backend plans (every truck has `stopIds`) rows come
  from `scheduleGantt.ts`, built on the same `sim/schedule.ts` timetable the live simulation animates; the legacy
  `useGanttData.ts` path (frontend timeline estimate) is only a fallback.
- `sim/schedule.ts` — the mission timetable. Uses the optimizer's planned times (`route.stopTimes`, `sortie.times`,
  from the backend's `schedule`) so the sim, Itinerary, order ETAs and mission duration match the optimizer's cost;
  re-plans place the new plan's times on the mission clock (`replanClient.mergeTruck`, `ReplanInput.atS`). The red bar
  on the Itinerary is the sim clock.
- Step-through (button next to Launch): the same simulation, paused; Prev / Next (in the live panel, and in the
  bottom bar while the mission runs, which replaces the Launch / Step-through buttons) move between
  `missionEvents` (context, from `schedule.missionEvents`); clicking an Itinerary stop or a map marker seeks there
  (`seekSim` / `seekToNode`). Disruptions injected while paused re-plan and stay paused. While paused, the Itinerary
  highlights the items at the current moment (`GanttChart` `highlightTime`, `isStopAt`).
- `plan/` — Load Plan menu (`LoadPlanMenu.tsx`): .json missions, or spreadsheets (.xlsx / .csv) parsed by
  `planImport.ts` (sheets Mission, Depot, Customers, Fleet, optional Stations, Hazards; or one table with a Type
  column) and applied with the context's `loadPlan` (sites + fleet). Example cities and the blank template are in
  `public/examples/`, generated by `scripts/make_plan_examples.py` (coordinates cached in
  `scripts/plan_example_locations.json`).
- `timeline/` — Mission event timeline, data generated by `useTimelineGenerator.ts`
- `routes/` — Route details; `useRouteDetails.ts`
- `tables/` — Editable data tables for mission sites, orders, routes, vehicles

### Styling

- **Tailwind CSS 4** (using `@tailwindcss/postcss`)
- **Radix UI Themes** wraps the root layout — use Radix components for UI primitives
- **Lucide React** for icons
- Prettier config: 125 char line width, single quotes, trailing commas
