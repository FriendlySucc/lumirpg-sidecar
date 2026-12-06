export type Scale = 'local' | 'region' | 'world'

export type TileKind =
  | 'room'
  | 'hallway'
  | 'street'
  | 'shop'
  | 'landmark'
  | 'settlement'
  | 'district'
  | 'region'
  | 'kingdom'
  | 'mountain'
  | 'water'
  | 'forest'
  | 'desert'
  | 'marsh'
  | 'ruin'
  | 'exit'
  | 'other'

export type TileStatus =
  | 'current'
  | 'visited'
  | 'known'
  | 'rumored'
  | 'locked'
  | 'unexplored'

export interface ConnectionOption {
  id: string
  name: string
  model: string
  provider: string
}

export type PinPresence = 'confirmed' | 'last_known' | 'simulated'

export interface Pin {
  presence?: PinPresence
  id: string
  name: string
  /** Tile-local normalized X in [0..1] */
  x: number
  /** Tile-local normalized Y in [0..1] */
  y: number
  note?: string
  color?: string
  isPlayer?: boolean
}

export interface Road {
  basis?: 'charted'
  from: string
  to: string
  kind: 'road' | 'path' | 'door' | 'stairs' | 'transit' | 'sea_route'
  label?: string
}

export interface Tile {
  basis?: 'charted'
  id: string
  name: string
  kind: TileKind
  status: TileStatus
  x: number
  y: number
  w: number
  h: number
  floor: number
  sizeLabel: string
  color?: string
  summary: string
  features: string[]
  pins: Pin[]
  connections: string[]
}

export interface MapLayer {
  id: string
  name: string
  scale: Scale
  currentTileId: string | null
  activeFloor: number
  tiles: Tile[]
  roads: Road[]
}

export interface AtlasState {
  version: 1
  chatId: string
  updatedAt: string
  analyzedMessageId: string | null
  analyzedMessageCount: number
  lastTurnChanges?: string[]
  stale: boolean
  staleReason: string
  currentLocation: string
  maps: Record<Scale, MapLayer>
  /** Saved local plans and inactive locations; never the active local layer. */
  chartedZones?: MapLayer[]
  notes: string[]
}

export interface ChatConfig {
  enabled: boolean
  autoUpdate: boolean
}

import type { InternalState } from './internal-state.js'
import type { StoryWindow } from './light-rebuild.js'

export interface UserConfig {
  connectionId: string | null
  rebuildConnectionId?: string | null
  reasoningMode?: 'inherit' | 'off'
}

export interface EffectiveConfig {
  enabled: boolean
  autoUpdate: boolean
  connectionId: string | null
  rebuildConnectionId?: string | null
  reasoningMode: 'inherit' | 'off'
}

/** Runtime/UI view. On disk schema 2 encodes internalState with state-storage.ts. */
export interface ChatRecord {
  config: ChatConfig
  state: AtlasState
  archives: Record<Scale, MapLayer[]>
  internalState?: InternalState
  sourceRevision?: { id: string; role: string; swipe_id: number; content: string }
  processedGenerationId?: string
  previousTurn?: TurnCheckpoint
  storyWindow?: StoryWindow
  lightBlocked?: boolean
  lightReconciled?: boolean
}

/** Stable base for all alternatives of targetId. Never nested. */
export interface TurnCheckpoint {
  targetId: string
  inputHash: string
  state: AtlasState
  archives: ChatRecord['archives']
  internalState: InternalState
}

export type BackendToFrontendMessage =
  | {
      type: 'init'
      requestId: string | null
      activeChatId: string | null
      config: EffectiveConfig
      connections: ConnectionOption[]
      state: AtlasState | null
      archives?: Record<Scale, MapLayer[]>
      internalState?: InternalState
      busy: boolean
      statusMessage: string
      error: string | null
    }
  | {
      type: 'status'
      chatId: string | null
      status: 'idle' | 'updating' | 'ready' | 'stale' | 'error'
      message: string
      state?: AtlasState | null
      archives?: Record<Scale, MapLayer[]>
      internalState?: InternalState
      config?: EffectiveConfig
    }
  | {
      type: 'stream'
      chatId: string
      phase: 'thinking' | 'writing'
      reasoning: string
      outputChars: number
      outputTail: string
    }

export type FrontendToBackendMessage =
  | { type: 'init'; requestId?: string | null; chatId?: string | null }
  | { type: 'set_connection'; connectionId: string | null; target?: 'rebuild' }
  | { type: 'set_reasoning_mode'; reasoningMode: 'inherit' | 'off' }
  | { type: 'set_chat_config'; chatId: string; enabled?: boolean; autoUpdate?: boolean }
  | { type: 'analyze'; chatId: string; mode: 'update' | 'light' | 'rebuild' }
  | { type: 'analyze'; chatId: string; mode: 'edit'; instruction: string }
  | { type: 'cancel'; chatId: string }
