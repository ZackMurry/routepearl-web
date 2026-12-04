'use client'

import React, { createContext, useContext, useState, ReactNode } from 'react'
import {
  DisruptionInput,
  EnhancedRouteData,
  GeneratedTruckRoute,
  Mission,
  MissionConfig,
  MissionSite,
  HazardZone,
  Point,
  ReplanRecord,
  ReplanStrategy,
  RoadClosure,
  RouteCost,
  RouteRequestNodes,
} from '@/lib/types'
import { pointMatchesNode } from '@/lib/util'
import { apiUrl } from '@/lib/api'
import { getGeneratedTruckRoutes, normalizeRouteResponse } from './routeData'
import { applyReplanResponse, describeDisruption, InFlightObservation, requestReplan, routeSupportsReplan } from './replan/replanClient'
import { buildSchedule, MissionEvent, missionEvents as buildMissionEvents, SAME_MOMENT_S, TruckSchedule } from './sim/schedule'

export interface GenerateProgress {
  fraction: number // 0..1, elapsed / (elapsed + estimated time left)
  label: string // the optimizer's current phase
  secondsLeft: number | null
}

export interface RunReplanArgs {
  progress: Record<number, number>
  minutesUntilLanding?: Record<string, number>
  inFlight?: InFlightObservation[]
  legProgress?: Record<number, number> // trucks on the road: fraction of the current leg driven
  truckPositions?: Record<number, Point>
  disruptions: DisruptionInput[]
  strategy: ReplanStrategy
  maxIterations?: number
  atS?: number // mission clock at the disruption
}

export interface Truck {
  id: string
  powerType: 'gas' | 'electric'
  drones: number
}

const createTruck = (powerType: 'gas' | 'electric' = 'gas', drones: number = 2): Truck => ({
  id: `truck-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  powerType,
  drones,
})

interface FlightPlannerContextType {
  // Mission state
  currentMission: Mission | null
  setCurrentMission: (mission: Mission | null) => void

  // Configuration state
  missionConfig: MissionConfig
  updateMissionConfig: (updates: Partial<MissionConfig>) => void

  // Node management
  addNode: (node: MissionSite) => void
  updateNode: (id: string, updates: Partial<MissionSite>) => void
  removeNode: (id: string) => void

  // Hazard zone management
  addHazardZone: (zone: HazardZone) => void
  updateHazardZone: (id: string, updates: Partial<HazardZone>) => void
  removeHazardZone: (id: string) => void

  // Route state (derived from missionConfig.routes)
  generatedTruckRoutes: GeneratedTruckRoute[]
  truckRoute: Point[]
  droneRoutes: Point[][]
  truckStops: Point[]
  routeCost: RouteCost | null

  // UI state
  activePanelTab: 'overview' | 'nodes' | 'advanced'
  setActivePanelTab: (tab: 'overview' | 'nodes' | 'advanced') => void
  sidebarCollapsed: boolean
  setSidebarCollapsed: (collapsed: boolean) => void
  bottomPanelExpanded: boolean
  setBottomPanelExpanded: (expanded: boolean) => void
  bottomPanelHeight: number
  setBottomPanelHeight: (height: number) => void
  isFlightPlannerMode: boolean
  setIsFlightPlannerMode: (mode: boolean) => void
  plotModeOrder: boolean
  setPlotModeOrder: (mode: boolean) => void
  plotModeNodes: boolean
  setPlotModeNodes: (mode: boolean) => void
  selectedNodeId: string | null
  setSelectedNodeId: (id: string | null) => void
  focusNodeId: string | null
  focusNodeCounter: number
  requestFocusNode: (id: string) => void
  selectedRouteId: string | null // 'truck', 'drone-1', 'drone-2', etc.
  setSelectedRouteId: (id: string | null) => void
  hiddenRouteIds: Set<string>
  toggleRouteHidden: (id: string) => void
  clearHiddenRoutes: () => void

  // Mission actions
  createNewMission: () => void
  saveMission: () => void
  loadMission: (mission: Mission) => void
  exportMission: () => void
  importMission: (data: string) => void

  // Fleet configuration
  fleetMode: 'truck-drone' | 'truck-only' | 'drones-only'
  trucks: Truck[]
  addTruck: () => void
  addTruckOfType: (powerType: 'gas' | 'electric', drones?: number) => void
  removeTruck: (id: string) => void
  updateTruck: (id: string, updates: Partial<Omit<Truck, 'id'>>) => void
  // Derived aggregates
  truckCount: number
  gasTruckCount: number
  electricTruckCount: number
  droneCount: number

  // Map state
  mapCenter: Point
  setMapCenter: (center: Point) => void
  fitBoundsCounter: number

  // Route generation
  generateRoute: () => Promise<void>
  isGeneratingRoute: boolean
  // Progress of the running /generate (from GET /api/routes/progress/{id}); null when idle.
  generateProgress: GenerateProgress | null
  hasUnroutedNodes: boolean

  // Mission launch
  missionLaunched: boolean
  missionPaused: boolean
  launchMission: () => void
  pauseMission: () => void
  stopMission: () => void

  // Dynamic re-planning
  replanSupported: boolean // current routes carry the stop/sortie ids /replan needs
  replanPanelOpen: boolean
  setReplanPanelOpen: (open: boolean) => void
  roadClosures: RoadClosure[]
  addRoadClosure: (closure: Omit<RoadClosure, 'id'>) => void
  updateRoadClosure: (id: string, updates: Partial<Omit<RoadClosure, 'id'>>) => void
  removeRoadClosure: (id: string) => void
  placingClosure: boolean
  setPlacingClosure: (placing: boolean) => void
  isReplanning: boolean
  runReplan: (args: RunReplanArgs) => Promise<ReplanRecord>
  canUndoReplan: boolean
  undoReplan: () => void
  replanHistory: ReplanRecord[]
  truckLabel: (truckId: number) => string
  nodeLabel: (nodeId: string) => string

  // Live mission simulation (mission clock in seconds of mission time)
  simTimeS: number
  simSpeed: number
  setSimSpeed: (speed: number) => void
  setMissionPausedState: (paused: boolean) => void

  // Step-through mode: the same simulation, paused, moved event by event.
  missionSchedules: { route: GeneratedTruckRoute; schedule: TruckSchedule }[]
  missionEvents: MissionEvent[]
  startStepThrough: () => void
  seekSim: (t: number) => void // jump the mission clock (pauses)
  stepSim: (direction: 1 | -1) => void // next / previous event
  seekToNode: (nodeId: string) => void // jump to when a stop is reached / an order delivered

  // Replace the mission sites and the fleet (Load Plan from a spreadsheet / example).
  loadPlan: (plan: { missionName: string; missionGoal?: string; nodes: MissionSite[]; trucks: Omit<Truck, 'id'>[] }) => void
}

const FlightPlannerContext = createContext<FlightPlannerContextType | undefined>(undefined)

const defaultMissionConfig: MissionConfig = {
  missionName: '',
  missionGoal: '',
  nodes: [],
  algorithm: 'negar',
  hazardZones: [],
  routes: undefined,
}

export function FlightPlannerProvider({ children }: { children: ReactNode }) {
  // Mission state
  const [currentMission, setCurrentMission] = useState<Mission | null>(null)
  const [missionConfig, setMissionConfig] = useState<MissionConfig>(defaultMissionConfig)

  // Route state (computed from missionConfig.routes)
  const generatedTruckRoutes = getGeneratedTruckRoutes(missionConfig.routes)
  const truckRoute = React.useMemo(() => missionConfig.routes?.truckRoute || [], [missionConfig.routes?.truckRoute])
  const droneRoutes = React.useMemo(() => missionConfig.routes?.droneRoutes || [], [missionConfig.routes?.droneRoutes])
  const truckStops = React.useMemo(() => missionConfig.routes?.truckStops || [], [missionConfig.routes?.truckStops])
  const routeCost = missionConfig.routes?.cost || null

  // UI state
  const [activePanelTab, setActivePanelTab] = useState<'overview' | 'nodes' | 'advanced'>('overview')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [bottomPanelExpanded, setBottomPanelExpanded] = useState(true)
  const [bottomPanelHeight, setBottomPanelHeight] = useState(() => {
    if (typeof window !== 'undefined') {
      return Math.min(400, Math.round(window.innerHeight * 0.4))
    }
    return 400
  })
  const [isFlightPlannerMode, setIsFlightPlannerModeInternal] = useState(false) // Default to mission management mode
  const [isGeneratingRoute, setIsGeneratingRoute] = useState(false)
  const [generateProgress, setGenerateProgress] = useState<GenerateProgress | null>(null)
  const [plotModeOrder, setPlotModeOrderInternal] = useState(false)
  const [plotModeNodes, setPlotModeNodesInternal] = useState(false)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null)
  const [hiddenRouteIds, setHiddenRouteIds] = useState<Set<string>>(() => new Set())

  const toggleRouteHidden = (id: string) => {
    setHiddenRouteIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const clearHiddenRoutes = () => {
    setHiddenRouteIds(prev => (prev.size === 0 ? prev : new Set()))
  }
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null)
  const [focusNodeCounter, setFocusNodeCounter] = useState(0)

  const requestFocusNode = (id: string) => {
    setSelectedNodeId(id)
    setFocusNodeId(id)
    setFocusNodeCounter(c => c + 1)
  }
  // Per-truck fleet configuration. Each card represents a dispatched truck
  // with its own power type and allocated drone count.
  const [trucks, setTrucks] = useState<Truck[]>(() => [createTruck('gas', 2)])

  const truckCount = trucks.length
  const gasTruckCount = trucks.reduce((n, t) => n + (t.powerType === 'gas' ? 1 : 0), 0)
  const electricTruckCount = trucks.reduce((n, t) => n + (t.powerType === 'electric' ? 1 : 0), 0)
  const droneCount = trucks.reduce((sum, t) => sum + t.drones, 0)

  const addTruck = () => {
    setTrucks(prev => [...prev, createTruck('gas', 0)])
  }

  const addTruckOfType = (powerType: 'gas' | 'electric', drones: number = 2) => {
    setTrucks(prev => [...prev, createTruck(powerType, drones)])
  }

  const removeTruck = (id: string) => {
    setTrucks(prev => (prev.length <= 1 ? prev : prev.filter(t => t.id !== id)))
  }

  const updateTruck = (id: string, updates: Partial<Omit<Truck, 'id'>>) => {
    setTrucks(prev => prev.map(t => (t.id === id ? { ...t, ...updates } : t)))
  }

  // Derive fleetMode from aggregate drone count — trucks always >= 1, drones optional
  const fleetMode: 'truck-drone' | 'truck-only' | 'drones-only' = droneCount > 0 ? 'truck-drone' : 'truck-only'
  // --- Dynamic re-planning state ---
  const [replanPanelOpen, setReplanPanelOpen] = useState(false)
  const [roadClosures, setRoadClosures] = useState<RoadClosure[]>([])
  const [placingClosure, setPlacingClosure] = useState(false)
  const [isReplanning, setIsReplanning] = useState(false)
  // Routes + closures before each applied re-plan, for undo.
  const [replanUndoStack, setReplanUndoStack] = useState<{ routes: MissionConfig['routes']; closures: RoadClosure[] }[]>(
    [],
  )
  const [missionLaunched, setMissionLaunched] = useState(false)
  // Live simulation clock: advances while the mission is launched and not paused.
  const [simTimeS, setSimTimeS] = useState(0)
  const [simSpeed, setSimSpeed] = useState(30)
  const [missionPaused, setMissionPaused] = useState(false)
  React.useEffect(() => {
    if (!missionLaunched || missionPaused) return
    const TICK_MS = 100
    const id = setInterval(() => setSimTimeS(t => t + (TICK_MS / 1000) * simSpeed), TICK_MS)
    return () => clearInterval(id)
  }, [missionLaunched, missionPaused, simSpeed])
  const [mapCenter, setMapCenter] = useState<Point>({ lat: 38.9404, lng: -92.3277 })
  const [fitBoundsCounter, setFitBoundsCounter] = useState(0)

  // Debug logging for route changes
  React.useEffect(() => {
    console.log('Truck routes updated:', generatedTruckRoutes.length, 'vehicles', truckRoute.length, 'points')
  }, [generatedTruckRoutes, truckRoute])

  React.useEffect(() => {
    console.log('Drone routes updated:', droneRoutes.length, 'paths')
  }, [droneRoutes])

  const setIsFlightPlannerMode = (mode: boolean) => {
    if (!mode) {
      setPlotModeOrderInternal(false)
      setPlotModeNodesInternal(false)
    }
    setIsFlightPlannerModeInternal(mode)
  }

  // Wrapper functions to ensure mutual exclusivity
  const setPlotModeOrder = (mode: boolean) => {
    if (mode) {
      setPlotModeNodesInternal(false) // Turn off nodes mode
    }
    setPlotModeOrderInternal(mode)
  }

  const setPlotModeNodes = (mode: boolean) => {
    if (mode) {
      setPlotModeOrderInternal(false) // Turn off order mode
    }
    setPlotModeNodesInternal(mode)
  }

  // Update mission config
  const updateMissionConfig = (updates: Partial<MissionConfig>) => {
    setMissionConfig(prev => ({ ...prev, ...updates }))
  }

  // Helper function to get the next available Order ID for orders
  // Reuses IDs from deleted orders (finds the lowest available ID)
  const getNextAvailableAddressId = (nodes: MissionSite[]): number => {
    const orderNodes = nodes.filter(n => n.type === 'order')
    const usedIds = new Set(orderNodes.map(n => n.orderId).filter((id): id is number => id !== undefined))

    // Find the lowest available ID starting from 1
    let nextId = 1
    while (usedIds.has(nextId)) {
      nextId++
    }
    return nextId
  }

  // Helper function to get the next available Mission Site ID for non-order nodes
  // Reuses IDs from deleted mission sites (finds the lowest available ID)
  const getNextAvailableMissionSiteId = (nodes: MissionSite[]): number => {
    const missionSites = nodes.filter(n => n.type !== 'order')
    const usedIds = new Set(missionSites.map(n => n.siteId).filter((id): id is number => id !== undefined))

    // Find the lowest available ID starting from 1
    let nextId = 1
    while (usedIds.has(nextId)) {
      nextId++
    }
    return nextId
  }

  // Helper function to assign missing IDs to nodes
  // Used when loading/importing missions that may have nodes without IDs
  const assignMissingNodeIds = (nodes: MissionSite[]): MissionSite[] => {
    const usedOrderIds = new Set<number>()
    const usedMissionSiteIds = new Set<number>()

    // First pass: collect all existing IDs
    nodes.forEach(node => {
      if (node.type === 'order' && node.orderId !== undefined) {
        usedOrderIds.add(node.orderId)
      } else if (node.type !== 'order' && node.siteId !== undefined) {
        usedMissionSiteIds.add(node.siteId)
      }
    })

    // Second pass: assign IDs to nodes without one
    return nodes.map(node => {
      if (node.type === 'order' && node.orderId === undefined) {
        // Find the lowest available order ID
        let nextId = 1
        while (usedOrderIds.has(nextId)) {
          nextId++
        }
        usedOrderIds.add(nextId)
        return {
          ...node,
          orderId: nextId,
        }
      } else if (node.type !== 'order' && node.siteId === undefined) {
        // Find the lowest available mission site ID
        let nextId = 1
        while (usedMissionSiteIds.has(nextId)) {
          nextId++
        }
        usedMissionSiteIds.add(nextId)
        return {
          ...node,
          siteId: nextId,
        }
      }
      return node
    })
  }

  // Node management
  const addNode = (node: MissionSite) => {
    setMissionConfig(prev => {
      // If it's an order node, auto-assign the next available Order ID
      if (node.type === 'order' && node.orderId === undefined) {
        const orderId = getNextAvailableAddressId(prev.nodes)
        const nodeWithAddressId = {
          ...node,
          orderId,
        }
        return {
          ...prev,
          nodes: [...prev.nodes, nodeWithAddressId],
        }
      }
      // If it's a non-order node, auto-assign the next available Mission Site ID
      if (node.type !== 'order' && node.siteId === undefined) {
        const siteId = getNextAvailableMissionSiteId(prev.nodes)
        const nodeWithMissionSiteId = {
          ...node,
          siteId,
        }
        return {
          ...prev,
          nodes: [...prev.nodes, nodeWithMissionSiteId],
        }
      }
      return {
        ...prev,
        nodes: [...prev.nodes, node],
      }
    })
  }

  const updateNode = (id: string, updates: Partial<MissionSite>) => {
    setMissionConfig(prev => ({
      ...prev,
      nodes: prev.nodes.map(node => (node.id === id ? { ...node, ...updates } : node)),
    }))
  }

  const removeNode = (id: string) => {
    setMissionConfig(prev => ({
      ...prev,
      nodes: prev.nodes.filter(node => node.id !== id),
    }))
  }

  // Hazard zone management
  const addHazardZone = (zone: HazardZone) => {
    setMissionConfig(prev => ({
      ...prev,
      hazardZones: [...prev.hazardZones, zone],
    }))
  }

  const updateHazardZone = (id: string, updates: Partial<HazardZone>) => {
    setMissionConfig(prev => ({
      ...prev,
      hazardZones: prev.hazardZones.map(zone => (zone.id === id ? { ...zone, ...updates } : zone)),
    }))
  }

  const removeHazardZone = (id: string) => {
    setMissionConfig(prev => ({
      ...prev,
      hazardZones: prev.hazardZones.filter(zone => zone.id !== id),
    }))
  }

  // Mission actions
  const createNewMission = () => {
    const newMission: Mission = {
      id: `mission-${Date.now()}`,
      config: { ...defaultMissionConfig },
      status: 'idle',
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    setCurrentMission(newMission)
    setMissionConfig(defaultMissionConfig)
  }

  const saveMission = () => {
    if (typeof window === 'undefined') return

    // Create a new mission if one doesn't exist
    let missionToSave = currentMission
    if (!missionToSave) {
      missionToSave = {
        id: `mission-${Date.now()}`,
        config: missionConfig,
        status: 'idle',
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      setCurrentMission(missionToSave)
    }

    const updatedMission: Mission = {
      ...missionToSave,
      config: missionConfig,
      updatedAt: new Date(),
    }
    setCurrentMission(updatedMission)

    // Save to localStorage
    try {
      const savedMissions = JSON.parse(localStorage.getItem('missions') || '[]')
      const existingIndex = savedMissions.findIndex((m: Mission) => m.id === missionToSave!.id)

      if (existingIndex >= 0) {
        savedMissions[existingIndex] = updatedMission
      } else {
        savedMissions.push(updatedMission)
      }

      localStorage.setItem('missions', JSON.stringify(savedMissions))
      console.log('Mission saved successfully:', updatedMission.config.missionName)
      console.log('Route data saved:', {
        truckRoutePoints: missionConfig.routes?.truckRoute?.length || 0,
        droneRoutePaths: missionConfig.routes?.droneRoutes?.length || 0,
        truckRoutes: missionConfig.routes?.generatedTruckRoutes?.length || 0,
        hasRoute:
          (missionConfig.routes?.truckRoute?.length || 0) > 0 || (missionConfig.routes?.droneRoutes?.length || 0) > 0,
      })
    } catch (error) {
      console.error('Failed to save mission:', error)
    }
  }

  const loadMission = (mission: Mission) => {
    // Older missions may contain untyped "waypoint" sites: they load as stations.
    const nodes = mission.config.nodes.map(n =>
      (n.type as string) === 'waypoint'
        ? { ...n, type: 'station' as const, label: n.label?.replace(/^Waypoint/, 'Station') }
        : n,
    )
    // Assign missing IDs to any nodes that don't have them
    const nodesWithIds = assignMissingNodeIds(nodes)
    const configWithIds = {
      ...mission.config,
      nodes: nodesWithIds,
    }
    const missionWithIds = {
      ...mission,
      config: configWithIds,
    }

    setCurrentMission(missionWithIds)
    setMissionConfig(configWithIds)
    setFitBoundsCounter(c => c + 1)
    console.log('Mission loaded:', mission.config.missionName)
    console.log('Route data loaded:', {
      truckRoutePoints: mission.config.routes?.truckRoute?.length || 0,
      droneRoutePaths: mission.config.routes?.droneRoutes?.length || 0,
      truckRoutes: mission.config.routes?.generatedTruckRoutes?.length || 0,
      hasRoute:
        (mission.config.routes?.truckRoute?.length || 0) > 0 || (mission.config.routes?.droneRoutes?.length || 0) > 0,
    })
  }

  const exportMission = () => {
    // Create a new mission if one doesn't exist
    let missionToExport = currentMission
    if (!missionToExport) {
      missionToExport = {
        id: `mission-${Date.now()}`,
        config: missionConfig,
        status: 'idle',
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      setCurrentMission(missionToExport)
    }

    const missionData = {
      ...missionToExport,
      config: missionConfig,
      updatedAt: new Date(),
    }

    console.log('Exporting mission:', missionConfig.missionName)
    console.log('Route data exported:', {
      truckRoutePoints: missionConfig.routes?.truckRoute?.length || 0,
      droneRoutePaths: missionConfig.routes?.droneRoutes?.length || 0,
      truckRoutes: missionConfig.routes?.generatedTruckRoutes?.length || 0,
      hasRoute: (missionConfig.routes?.truckRoute?.length || 0) > 0 || (missionConfig.routes?.droneRoutes?.length || 0) > 0,
    })

    const dataStr = JSON.stringify(missionData, null, 2)
    const dataBlob = new Blob([dataStr], { type: 'application/json' })
    const url = URL.createObjectURL(dataBlob)
    const link = document.createElement('a')
    link.href = url
    link.download = `${missionConfig.missionName.replace(/\s+/g, '_')}_${Date.now()}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  const importMission = (data: string) => {
    try {
      const mission: Mission = JSON.parse(data)
      console.log('Importing mission:', mission.config?.missionName)
      console.log('Mission data:', mission)
      console.log('Route data in import:', {
        hasTruckRoute: !!mission.config.routes?.truckRoute,
        truckRouteLength: mission.config.routes?.truckRoute?.length || 0,
        hasDroneRoutes: !!mission.config.routes?.droneRoutes,
        droneRoutesLength: mission.config.routes?.droneRoutes?.length || 0,
        truckRoutesLength: mission.config.routes?.generatedTruckRoutes?.length || 0,
      })
      loadMission(mission)
    } catch (error) {
      console.error('Failed to import mission:', error)
    }
  }

  // Launch mission
  const launchMission = () => {
    if (!currentMission) {
      // Create a new mission if one doesn't exist
      const newMission: Mission = {
        id: `mission-${Date.now()}`,
        config: missionConfig,
        status: 'active',
        createdAt: new Date(),
        updatedAt: new Date(),
      }
      setCurrentMission(newMission)
    } else {
      // Update existing mission status
      setCurrentMission({
        ...currentMission,
        status: 'active',
        updatedAt: new Date(),
      })
    }
    setMissionLaunched(true)
    setMissionPaused(false)
    console.log('Mission launched:', missionConfig.missionName)
  }

  const loadPlan: FlightPlannerContextType['loadPlan'] = plan => {
    stopMission()
    setRoadClosures([])
    setReplanUndoStack([])
    if (plan.trucks.length > 0) setTrucks(plan.trucks.map(t => createTruck(t.powerType, t.drones)))
    const now = new Date()
    loadMission({
      id: `mission-${now.getTime()}`,
      config: {
        missionName: plan.missionName,
        missionGoal: plan.missionGoal ?? '',
        nodes: plan.nodes,
        algorithm: missionConfig.algorithm,
        hazardZones: [],
        routes: undefined,
      },
      status: 'idle',
      createdAt: now,
      updatedAt: now,
    })
  }

  // Step-through: launch paused at the start; Next / Prev move between events.
  const startStepThrough = () => {
    launchMission()
    setSimTimeS(0)
    setMissionPaused(true)
  }

  const seekSim = (t: number) => {
    if (!missionLaunched) launchMission()
    setMissionPaused(true)
    setSimTimeS(Math.max(0, t))
  }

  const stepSim = (direction: 1 | -1) => {
    const times = missionEvents.filter(e => e.step).map(e => e.t)
    const target =
      direction > 0
        ? times.find(t => t > simTimeS + SAME_MOMENT_S)
        : [...times].reverse().find(t => t < simTimeS - SAME_MOMENT_S)
    seekSim(target ?? (direction > 0 ? Math.max(simTimeS, ...times) : 0))
  }

  // Map / itinerary click: the moment an order is delivered, or the truck reaches the stop
  // (the next visit after now, for a stop visited twice such as the depot).
  const seekToNode = (nodeId: string) => {
    const hits = missionEvents.filter(e => e.nodeId === nodeId && (e.kind === 'deliver' || e.kind === 'arrive'))
    const pool = hits.length ? hits : missionEvents.filter(e => e.nodeId === nodeId)
    if (!pool.length) return
    const delivery = pool.find(e => e.kind === 'deliver' || e.text.endsWith('and delivers'))
    const next = pool.find(e => e.t > simTimeS + SAME_MOMENT_S)
    seekSim((delivery ?? next ?? pool[0]).t)
  }

  // Pause/resume mission
  const pauseMission = () => {
    if (!missionLaunched) return
    const newPaused = !missionPaused
    if (currentMission) {
      setCurrentMission({
        ...currentMission,
        status: newPaused ? 'paused' : 'active',
        updatedAt: new Date(),
      })
    }
    setMissionPaused(newPaused)
    console.log(newPaused ? 'Mission paused' : 'Mission resumed')
  }

  // Stop mission
  const stopMission = () => {
    if (currentMission) {
      setCurrentMission({
        ...currentMission,
        status: 'idle',
        updatedAt: new Date(),
      })
    }
    setMissionLaunched(false)
    setMissionPaused(false)
    setSimTimeS(0)
    console.log('Mission stopped')
  }

  // Generate route using backend API

  // Check if any routable nodes aren't covered by the current routes
  const hasUnroutedNodes = React.useMemo(() => {
    const hasRoute = truckRoute.length > 0 || droneRoutes.length > 0
    if (!hasRoute) return false // No route yet — not "unrouted", just not generated

    // Use truckStops (original coordinates) when available for reliable matching
    const truckMatchPoints = truckStops.length > 0 ? truckStops : truckRoute

    // All route points (truck + drone delivery points)
    const routableNodes = missionConfig.nodes.filter(n => n.type === 'order' || n.type === 'depot' || n.type === 'station')

    return routableNodes.some(node => {
      // Check truck route
      const inTruck = truckMatchPoints.some(pt => pointMatchesNode(pt, node))
      if (inTruck) return false

      // Check drone routes (delivery point is index 1 in each sortie)
      const inDrone = droneRoutes.some(sortie => sortie.some(pt => pointMatchesNode(pt, node)))
      if (inDrone) return false

      return true // This node is unrouted
    })
  }, [missionConfig.nodes, truckStops, truckRoute, droneRoutes])

  const generateRoute = async () => {
    if (missionConfig.nodes.length < 2) {
      updateMissionConfig({ routes: undefined })
      return
    }

    // Separate nodes by type
    const depots = missionConfig.nodes.filter(n => n.type === 'depot')
    const orders = missionConfig.nodes.filter(n => n.type === 'order')
    const stations = missionConfig.nodes.filter(n => n.type === 'station')

    // If no explicit depots, use the first node
    const finalDepots = depots.length > 0 ? depots : [missionConfig.nodes[0]]
    const finalOrders =
      orders.length > 0 ? orders : missionConfig.nodes.filter(n => !finalDepots.includes(n) && n.type !== 'hazard')

    setIsGeneratingRoute(true)
    // The backend reports how far the optimizer is under this id; poll it until the route arrives.
    const progressId =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`
    setGenerateProgress({ fraction: 0, label: 'Sending the mission', secondsLeft: null })
    let polling = true
    const poll = async () => {
      while (polling) {
        await new Promise(r => setTimeout(r, 400))
        if (!polling) break
        try {
          const r = await fetch(apiUrl(`/api/routes/progress/${encodeURIComponent(progressId)}`))
          if (r.ok && polling) {
            const p = await r.json()
            setGenerateProgress({ fraction: p.fraction ?? 0, label: p.label ?? '', secondsLeft: p.seconds_left ?? null })
          }
        } catch {
          // progress is optional; keep waiting for the route
        }
      }
    }
    void poll()
    try {
      const requestedAlgorithm = truckCount > 1 && missionConfig.algorithm === 'negar' ? 'negar_multi' : missionConfig.algorithm
      // Kept with the generated routes so a later re-plan sends exactly the same node set.
      const requestNodes: RouteRequestNodes = {
        depots: finalDepots.map(n => ({ id: n.id, lat: n.lat, lon: n.lng })),
        customers: finalOrders.map(n => ({ id: n.id, lat: n.lat, lon: n.lng })),
        stations: stations.map(n => ({ id: n.id, lat: n.lat, lon: n.lng })),
        hazards: missionConfig.nodes
          .filter(it => it.type === 'hazard')
          .map((it, index) => ({
            id: `${index + 1}`,
            lat: it.lat,
            lon: it.lng,
            radius: (it.radius || 100) / 1000,
          })),
        provider: 'OSRM-Online',
      }
      const res = await fetch(apiUrl('/api/routes/generate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...requestNodes,
          algorithm: requestedAlgorithm,
          D: droneCount,
          K: truckCount,
          num_electric: electricTruckCount,
          num_gas: gasTruckCount,
          electric_drones: trucks.filter(t => t.powerType === 'electric').map(t => t.drones),
          gas_drones: trucks.filter(t => t.powerType === 'gas').map(t => t.drones),
          progress_id: progressId,
        }),
      })

      if (!res.ok) {
        console.error('Backend error', await res.text())
        return
      }

      const data = await res.json()
      const normalizedRoutes = normalizeRouteResponse(data, trucks[0]?.powerType ?? 'gas')
      // Single-truck responses don't say how many drones the truck carries; use the fleet config.
      if (normalizedRoutes.generatedTruckRoutes?.length === 1 && trucks.length === 1) {
        const only = normalizedRoutes.generatedTruckRoutes[0]
        only.dronesAllocated = only.dronesAllocated ?? trucks[0].drones
      }
      console.log('Normalized routes:', normalizedRoutes)
      updateMissionConfig({ routes: { ...normalizedRoutes, requestNodes } })
      // A fresh plan starts with no disruptions and a reset mission clock.
      setRoadClosures([])
      setReplanUndoStack([])
      setSimTimeS(0)
      setMissionLaunched(false)
      setMissionPaused(false)
    } catch (err) {
      console.error(err)
    } finally {
      polling = false
      setGenerateProgress(null)
      setIsGeneratingRoute(false)
    }
  }

  // ---------------------------------------------------------------------------
  // Dynamic re-planning
  // ---------------------------------------------------------------------------
  const routesData = missionConfig.routes as EnhancedRouteData | undefined
  const replanSupported =
    !!routesData?.requestNodes && generatedTruckRoutes.length > 0 && generatedTruckRoutes.every(routeSupportsReplan)
  const replanHistory = routesData?.replanHistory ?? []

  const truckLabel = (truckId: number) => {
    const route = generatedTruckRoutes.find(r => r.truckId === truckId)
    if (!route) return `Truck ${truckId + 1}`
    const sameType = generatedTruckRoutes.filter(r => r.truckType === route.truckType)
    const idx = sameType.findIndex(r => r.truckId === truckId) + 1
    return `${route.truckType === 'electric' ? 'Electric' : 'Gas'} truck ${idx}`
  }

  const nodeLabel = (nodeId: string) => {
    const node = missionConfig.nodes.find(n => n.id === nodeId)
    if (!node) return nodeId
    if (node.type === 'depot') return node.label || 'Depot'
    if (node.type === 'order' && node.orderId !== undefined) return `Order ${node.orderId}`
    return node.label || nodeId
  }

  // One timetable per truck (sim/schedule.ts): the simulation, the itinerary and stepping all use it.
  const missionSchedules = React.useMemo(
    () =>
      generatedTruckRoutes
        .filter(r => r.stopIds && r.stopIds.length >= 2)
        .map(r => ({ route: r, schedule: buildSchedule(r) })),
    [generatedTruckRoutes],
  )
  const missionEvents = React.useMemo(
    () => buildMissionEvents(missionSchedules, truckLabel, nodeLabel),
    // labels only depend on the routes and the nodes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [missionSchedules, missionConfig.nodes],
  )

  const addRoadClosure = (closure: Omit<RoadClosure, 'id'>) =>
    setRoadClosures(prev => [...prev, { ...closure, id: `closure-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` }])
  const updateRoadClosure = (id: string, updates: Partial<Omit<RoadClosure, 'id'>>) =>
    setRoadClosures(prev => prev.map(c => (c.id === id ? { ...c, ...updates } : c)))
  const removeRoadClosure = (id: string) => setRoadClosures(prev => prev.filter(c => c.id !== id))

  const runReplan = async (args: RunReplanArgs): Promise<ReplanRecord> => {
    if (!routesData?.requestNodes || !replanSupported) {
      throw new Error('This plan was not generated with re-planning support. Generate the route again first.')
    }
    setIsReplanning(true)
    try {
      const input = { ...args, requestNodes: routesData.requestNodes, routes: generatedTruckRoutes, closures: roadClosures }
      const fallbackDrones = trucks.length === 1 ? trucks[0].drones : 0
      const response = await requestReplan(input, fallbackDrones)
      const labels = [
        ...args.disruptions.filter(d => d.type !== 'road_blocked').map(d => describeDisruption(d, roadClosures, truckLabel)),
        ...roadClosures.map(c => describeDisruption({ type: 'road_blocked', closureId: c.id }, roadClosures, truckLabel)),
      ]
      const { routes, record } = applyReplanResponse(routesData, generatedTruckRoutes, input, response, labels)
      setReplanUndoStack(prev => [...prev, { routes: missionConfig.routes, closures: roadClosures }])
      updateMissionConfig({ routes })
      return record
    } finally {
      setIsReplanning(false)
    }
  }

  const undoReplan = () => {
    const last = replanUndoStack[replanUndoStack.length - 1]
    if (!last) return
    updateMissionConfig({ routes: last.routes })
    setRoadClosures(last.closures)
    setReplanUndoStack(prev => prev.slice(0, -1))
  }

  const value: FlightPlannerContextType = {
    currentMission,
    setCurrentMission,
    missionConfig,
    updateMissionConfig,
    addNode,
    updateNode,
    removeNode,
    addHazardZone,
    updateHazardZone,
    removeHazardZone,
    generatedTruckRoutes,
    truckRoute,
    droneRoutes,
    truckStops,
    routeCost,
    activePanelTab,
    setActivePanelTab,
    sidebarCollapsed,
    setSidebarCollapsed,
    bottomPanelExpanded,
    setBottomPanelExpanded,
    bottomPanelHeight,
    setBottomPanelHeight,
    isFlightPlannerMode,
    setIsFlightPlannerMode,
    plotModeOrder,
    setPlotModeOrder,
    plotModeNodes,
    setPlotModeNodes,
    selectedNodeId,
    setSelectedNodeId,
    focusNodeId,
    focusNodeCounter,
    requestFocusNode,
    selectedRouteId,
    setSelectedRouteId,
    hiddenRouteIds,
    toggleRouteHidden,
    clearHiddenRoutes,
    fleetMode,
    trucks,
    addTruck,
    addTruckOfType,
    removeTruck,
    updateTruck,
    truckCount,
    gasTruckCount,
    electricTruckCount,
    droneCount,
    createNewMission,
    saveMission,
    loadMission,
    exportMission,
    importMission,
    mapCenter,
    setMapCenter,
    fitBoundsCounter,
    generateRoute,
    isGeneratingRoute,
    generateProgress,
    hasUnroutedNodes,
    missionLaunched,
    missionPaused,
    launchMission,
    pauseMission,
    stopMission,
    replanSupported,
    replanPanelOpen,
    setReplanPanelOpen,
    roadClosures,
    addRoadClosure,
    updateRoadClosure,
    removeRoadClosure,
    placingClosure,
    setPlacingClosure,
    isReplanning,
    runReplan,
    canUndoReplan: replanUndoStack.length > 0,
    undoReplan,
    replanHistory,
    truckLabel,
    nodeLabel,
    simTimeS,
    simSpeed,
    setSimSpeed,
    setMissionPausedState: (paused: boolean) => setMissionPaused(paused),
    missionSchedules,
    missionEvents,
    startStepThrough,
    seekSim,
    stepSim,
    seekToNode,
    loadPlan,
  }

  return <FlightPlannerContext.Provider value={value}>{children}</FlightPlannerContext.Provider>
}

export function useFlightPlanner() {
  const context = useContext(FlightPlannerContext)
  if (context === undefined) {
    throw new Error('useFlightPlanner must be used within a FlightPlannerProvider')
  }
  return context
}
