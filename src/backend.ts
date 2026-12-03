import { createHash } from 'node:crypto'
import {
  cleanText,
  emptyAtlasState,
} from './geometry.js'
import { migrateLastInternalState, applyStateDelta, type InternalState } from './internal-state.js'
import { applyAnalyzeState, validateInventorySection } from './analyze-state.js'
import { summarizeTurn } from './turn-recap.js'
import { applyMapDelta } from './map-delta.js'
import { sameMapZone } from './map-identity.js'
import { assessGeneration, isReplacementGeneration, sameSourceRevision, type GenerationStart } from './generation-policy.js'
import { buildRebuildPrompt, extractUnifiedDelta, REBUILD_SYSTEM_PROMPT } from './unified-prompt.js'
import { ANALYZE_SYSTEM_PROMPT, EDIT_SYSTEM_PROMPT, prepareAtlasEdit, prepareAnalyze, finishAnalyze, turnStart, sameStoryInput, type StoryRevision } from './analyze-turn.js'
import { encodeStoredState, decodeStoredState, type StoredStateV2 } from './state-storage.js'
import { prepareSimulationInterceptorResult } from './context-bridge.js'
import type { PromptMessage } from './prompt.js'
import type {
  AtlasState,
  BackendToFrontendMessage,
  ChatConfig,
  ConnectionOption,
  EffectiveConfig,
  FrontendToBackendMessage,
  MapLayer,
  Scale,
  ChatRecord,
  TurnCheckpoint,
  UserConfig,
} from './types.js'

declare const spindle: import('lumiverse-spindle-types').SpindleAPI

const STORAGE_ROOT = 'lumi-atlas-v1'
const MAX_ARCHIVES = 20
const ANALYSIS_IDLE_TIMEOUT_MS = 180_000
const ANALYSIS_MAX_TIMEOUT_MS = 600_000
const MESSAGE_TAIL = 14
const STREAM_THROTTLE_MS = 140

interface Origin {
  sessionId?: string
}

interface ActiveGeneration {
  id: string
  sessionId?: string
  start: GenerationStart
}

interface ChatRuntime {
  userId: string
  chatId: string
  epoch: number
  queue: Promise<void>
  record?: ChatRecord
  busy: boolean
  controller?: AbortController
  timer?: ReturnType<typeof setTimeout>
  generation?: ActiveGeneration
  analysisTargetId?: string
  swipeSelection?: StoryRevision
  swipeRecovery?: {targetId:string; prefixHash:string; base:TurnCheckpoint}
}

const runtimes = new Map<string, ChatRuntime>()
let generationUnsubs: Array<() => void> = []
let interceptorUnsub: (() => void) | null = null

function validUserId(userId: unknown): userId is string {
  return typeof userId === 'string' && userId.length > 0 && userId.length <= 256 && !/[\u0000-\u001f]/.test(userId)
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
}

function getRuntime(userId: string, chatId: string): ChatRuntime {
  const key = `${userId}::${chatId}`
  let rt = runtimes.get(key)
  if (!rt) {
    rt = { userId, chatId, epoch: 0, queue: Promise.resolve(), busy: false }
    runtimes.set(key, rt)
  }
  return rt
}

function enqueue<T>(rt: ChatRuntime, fn: () => Promise<T>): Promise<T> {
  const next = rt.queue.then(fn, fn)
  rt.queue = next.then(() => undefined, () => undefined)
  return next
}

function userConfigPath(): string {
  return `${STORAGE_ROOT}/config.json`
}

function chatRecordPath(chatId: string): string {
  return `lumi-atlas-v2/chats/${chatId}.json`
}

type DiskTurn = Omit<TurnCheckpoint, 'internalState'> & {internalState: StoredStateV2}
type DiskChat = Omit<ChatRecord, 'internalState' | 'previousTurn'> & {previousTurn?: DiskTurn} & (
  {schema: 1; internalState?: InternalState} | {schema: 2; internalState?: StoredStateV2}
)

async function readDiskChat(path: string, userId: string): Promise<DiskChat | null> {
  // Only a missing file permits fallback. A corrupt current file must never
  // resurrect an older checkpoint. The real Spindle API distinguishes existence.
  if (typeof spindle.userStorage.exists === 'function') {
    if (!await spindle.userStorage.exists(path, userId)) return null
    const data = await spindle.userStorage.getJson<DiskChat>(path, {userId})
    if (!data) throw new Error('Stored chat is empty.')
    return data
  }
  return spindle.userStorage.getJson<DiskChat | null>(path, {userId, fallback:null})
}

function defaultChatRecord(chatId: string): ChatRecord {
  return {
    config: { enabled: true, autoUpdate: true },
    state: emptyAtlasState(chatId),
    archives: { local: [], region: [], world: [] },
  }
}

function validCheckpointLayer(layer: MapLayer | undefined, scale: Scale): boolean {
  const strings = (values: unknown): boolean => Array.isArray(values) && values.every(v => typeof v === 'string')
  return Boolean(layer && layer.scale === scale && typeof layer.id === 'string' && typeof layer.name === 'string' &&
    Number.isFinite(layer.activeFloor) && (layer.currentTileId === null || typeof layer.currentTileId === 'string') &&
    Array.isArray(layer.tiles) && layer.tiles.every(t => t && typeof t.id === 'string' && typeof t.name === 'string' &&
      typeof t.kind === 'string' && typeof t.status === 'string' && typeof t.summary === 'string' && typeof t.sizeLabel === 'string' &&
      [t.x,t.y,t.w,t.h,t.floor].every(Number.isFinite) && t.w > 0 && t.h > 0 && strings(t.features) && strings(t.connections) &&
      Array.isArray(t.pins) && t.pins.every(p => p && typeof p.id === 'string' && typeof p.name === 'string' &&
        Number.isFinite(p.x) && Number.isFinite(p.y))) &&
    Array.isArray(layer.roads) && layer.roads.every(r => r && typeof r.from === 'string' && typeof r.to === 'string' && typeof r.kind === 'string'))
}

function validChartedZones(state: AtlasState): boolean {
  const zones = state.chartedZones
  return zones === undefined || (Array.isArray(zones) && zones.every(layer =>
    validCheckpointLayer(layer, 'local') && layer.currentTileId === null && layer.id !== state.maps.local.id &&
    !layer.tiles.some(t => t.pins.some(p => p.isPlayer))) && new Set(zones.map(z => z.id)).size === zones.length)
}

function normalizeReasoningMode(raw: unknown): 'inherit' | 'off' {
  return raw === 'off' ? 'off' : 'inherit'
}

async function readUserConfig(userId: string): Promise<UserConfig> {
  try {
    const raw = await spindle.userStorage.getJson<Partial<UserConfig>>(userConfigPath(), {
      userId,
      fallback: { connectionId: null, reasoningMode: 'inherit' },
    })
    const connectionId = typeof raw?.connectionId === 'string' && raw.connectionId.trim() ? raw.connectionId.trim() : null
    const rebuildConnectionId = typeof raw?.rebuildConnectionId === 'string' ? raw.rebuildConnectionId.trim() || null : null
    return { connectionId, rebuildConnectionId, reasoningMode: normalizeReasoningMode(raw?.reasoningMode) }
  } catch {
    return { connectionId: null, reasoningMode: 'inherit' }
  }
}

async function writeUserConfig(userId: string, config: UserConfig): Promise<void> {
  await spindle.userStorage.setJson(userConfigPath(), config, { userId, indent: 2 })
}

class RejectedCheckpoint extends Error {
  constructor(readonly current: DiskChat | null) {
    super('Could not read the saved Atlas. Rebuild can recover it from the story; the old checkpoint will be kept as a backup.')
  }
}

async function loadChatRecord(rt: ChatRuntime): Promise<ChatRecord> {
  if (rt.record) return rt.record
  let v2: DiskChat | null = null
  let checkpointRead = false
  try {
    v2 = await readDiskChat(chatRecordPath(rt.chatId), rt.userId)
    const raw = v2 ?? await readDiskChat(`${STORAGE_ROOT}/chats/${rt.chatId}.json`, rt.userId)
    if (raw !== null) {
      checkpointRead = true
      const s = raw.state
      if (raw.schema !== (v2 === null ? 1 : 2) || s?.chatId !== rt.chatId || s.version !== 1 || !s.maps ||
          !(['local','region','world'] as const).every(scale => Array.isArray(s.maps[scale]?.tiles) && Array.isArray(s.maps[scale]?.roads)) ||
          !validChartedZones(s) || (raw.schema === 2 && Boolean(s.analyzedMessageId) && !raw.internalState)) {
        throw new Error('Stored chat record is malformed; refusing to replace it.')
      }
      const record: ChatRecord = {
        config: {
          enabled: typeof raw.config?.enabled === 'boolean' ? raw.config.enabled : true,
          autoUpdate: raw.config?.autoUpdate !== false,
        },
        state: raw.state,
        archives: {
          local: Array.isArray(raw.archives?.local) ? raw.archives.local : [],
          region: Array.isArray(raw.archives?.region) ? raw.archives.region : [],
          world: Array.isArray(raw.archives?.world) ? raw.archives.world : [],
        },
        internalState: raw.internalState === undefined ? undefined
          : raw.schema === 2 ? decodeStoredState(raw.internalState) : applyStateDelta(raw.internalState, {}),
        sourceRevision: raw.sourceRevision,
        processedGenerationId: raw.processedGenerationId,
      }
      const previous = raw.previousTurn
      if (raw.schema === 2 && previous && previous.targetId === s.analyzedMessageId &&
          previous.state?.chatId === rt.chatId && previous.state.version === 1 && !previous.state.stale &&
          previous.state.analyzedMessageId !== previous.targetId && /^[a-f0-9]{64}$/.test(previous.inputHash) &&
          (['local','region','world'] as const).every(scale => validCheckpointLayer(previous.state.maps?.[scale], scale) &&
            Array.isArray(previous.archives?.[scale]) && previous.archives[scale].every(layer => validCheckpointLayer(layer, scale))) && validChartedZones(previous.state)) {
        try { record.previousTurn = {...previous, internalState: decodeStoredState(previous.internalState)} }
        catch { spindle.log.warn('LumiAtlas: invalid swipe checkpoint; the current save is unaffected.') }
      }
      rt.record = record
      return record
    }
  } catch (err) {
    spindle.log.warn(`LumiAtlas: failed loading record for ${rt.chatId}: ${err instanceof Error ? err.message : String(err)}`)
    if (checkpointRead) throw new RejectedCheckpoint(v2)
    throw new Error('Could not read the saved Atlas; no changes were made.')
  }
  const fresh = defaultChatRecord(rt.chatId)
  rt.record = fresh
  return fresh
}

async function saveChatRecord(rt: ChatRuntime, record: ChatRecord, publish = true): Promise<DiskChat> {
  const {internalState, previousTurn, ...rest} = record
  const disk: DiskChat = { ...rest, schema:2, ...(internalState ? {internalState:encodeStoredState(internalState)} : {}),
    ...(previousTurn ? {previousTurn: {...previousTurn, internalState:encodeStoredState(previousTurn.internalState)}} : {}) }
  await spindle.userStorage.setJson(chatRecordPath(rt.chatId), disk, {
    userId: rt.userId,
    indent: 0,
  })
  if (publish) rt.record = record
  return disk
}

async function listConnections(userId: string): Promise<ConnectionOption[]> {
  if (!spindle.permissions.has('generation')) return []
  try {
    const list = await spindle.connections.list(userId)
    if (!Array.isArray(list)) return []
    return list
      .filter((c) => c && typeof c.id === 'string' && c.id)
      .map((c) => ({
        id: c.id,
        name: cleanText(c.name, 80) || c.id,
        model: cleanText(c.model, 80),
        provider: cleanText(c.provider, 40),
      }))
  } catch {
    return []
  }
}

async function getActiveChatId(userId: string): Promise<string | null> {
  if (!spindle.permissions.has('chats')) return null
  try {
    const active = await spindle.chats.getActive(userId)
    return active && typeof active.id === 'string' ? active.id : null
  } catch {
    return null
  }
}

function sendToUI(userId: string, payload: BackendToFrontendMessage, origin?: Origin): void {
  const canRouteSession = (spindle.host.capabilities['frontend-session-routing-v1'] ?? 0) >= 1
  if (origin?.sessionId && canRouteSession) {
    spindle.sendToFrontend(payload, userId, { frontendSessionId: origin.sessionId })
    return
  }
  spindle.sendToFrontend(payload, userId)
}

function emitStatus(
  userId: string,
  chatId: string | null,
  status: 'idle' | 'updating' | 'ready' | 'stale' | 'error',
  message: string,
  state?: AtlasState | null,
  config?: EffectiveConfig,
  origin?: Origin,
  archives?: Record<Scale, MapLayer[]>,
  internalState?: InternalState,
): void {
  sendToUI(userId, { type: 'status', chatId, status, message, state, archives, internalState, config }, origin)
}

function emitStream(
  userId: string,
  chatId: string,
  phase: 'thinking' | 'writing',
  reasoning: string,
  outputChars: number,
  outputTail: string,
  origin?: Origin,
): void {
  sendToUI(
    userId,
    {
      type: 'stream',
      chatId,
      phase,
      reasoning: reasoning.slice(-8000),
      outputChars,
      outputTail: outputTail.slice(-320),
    },
    origin,
  )
}

function cancelRuntime(rt: ChatRuntime, notifyMessage?: string, origin?: Origin): void {
  rt.epoch += 1
  if (rt.timer) {
    clearTimeout(rt.timer)
    rt.timer = undefined
  }
  if (rt.controller) {
    rt.controller.abort()
    rt.controller = undefined
  }
  const wasBusy = rt.busy
  rt.analysisTargetId = undefined
  rt.busy = false
  if (wasBusy && notifyMessage) {
    emitStatus(rt.userId, rt.chatId, 'idle', notifyMessage, rt.record?.state ?? null, undefined, origin)
  }
}

/** Strip noisy <style>/<script> blocks from messages while keeping prose & map/location data. */
export function prepareMessageText(raw: string): string {
  return raw
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<details\s+class=["']ldg-source["'][^>]*>[\s\S]*?<\/details>/gi, '')
    .replace(/<internal_states\b[^>]*>[\s\S]*?<\/internal_states\s*>/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

interface StoryRead {
  sources: StoryRevision[]
  latestSource: StoryRevision | undefined
  totalRead: number
  tailMayBePartial: boolean
}

async function readRecentMessages(chatId: string, full = false, throughId?: string): Promise<StoryRead> {
  const useLean = (spindle.host.capabilities['chat-lean-messages-v1'] ?? 0) >= 1
  const rawList = useLean
    ? await spindle.chat.getMessages(chatId, { ...(full ? {} : {tail: MESSAGE_TAIL}), light:true, includeExtra:false, ownMetadataOnly:true })
    : await spindle.chat.getMessages(chatId)
  if (!Array.isArray(rawList)) throw new Error('Could not read the chat transcript.')
  const tail = full ? rawList : rawList.slice(-MESSAGE_TAIL)
  const partial = !full && tail.length === MESSAGE_TAIL
  const end = throughId ? tail.findIndex(m => m.id === throughId) : tail.length - 1
  if (throughId && end < 0 && partial) return readRecentMessages(chatId, true, throughId)
  // Ignore a newer appended turn, but never substitute that turn for a missing source.
  const slice = throughId ? tail.slice(0, end + 1) : tail
  const visible = slice.filter(m => m && !m.hidden && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
  const sources: StoryRevision[] = visible.map(m => {
    if (!m.id) throw new Error('Cannot identify a visible chat message; previous simulation kept.')
    return {id:m.id, role:m.role, swipe_id:Number.isInteger(m.swipe_id) ? m.swipe_id : 0, content:m.content, ...(m.name ? {name:m.name} : {})}
  })
  // Legacy deleted-message reconciliation compares visible counts within the
  // recent raw tail, so a long full Rebuild must not store a full-history count.
  const tailCount = full ? slice.slice(-MESSAGE_TAIL).filter(m => m && !m.hidden && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').length : sources.length
  return {sources, latestSource:sources.at(-1), totalRead:tailCount, tailMayBePartial:partial}
}

function promptMessages(sources: readonly StoryRevision[], clean = true): PromptMessage[] {
  return sources.flatMap(m => {
    const content = clean ? prepareMessageText(m.content) : m.content
    return content ? [{role:m.role as 'user'|'assistant', content, ...(m.name?.trim() ? {name:m.name.trim()} : {})}] : []
  })
}

function turnInputHash(sources: StoryRevision[]): string {
  return createHash('sha256').update(JSON.stringify(sources.slice(Math.max(0, turnStart(sources) - 1), -1))).digest('hex')
}

function pendingSwipeState(record: ChatRecord): AtlasState {
  return {...record.state, stale:true, staleReason:'The selected reply is not simulated yet. Use Analyze to retry; no Rebuild is needed.'}
}

function replacementBase(record: ChatRecord, sources: StoryRevision[]): TurnCheckpoint | undefined {
  const base = record.previousTurn
  const target = sources.at(-1)
  if (!record.state.stale && base && target?.role === 'assistant' && target.id === base.targetId &&
      target.id === record.state.analyzedMessageId && turnInputHash(sources) === base.inputHash) return base
}

/** Read character card, active persona, and attached lorebook context when permissions are granted. */
async function readStoryBackground(
  chatId: string,
  userId: string,
  characterId?: string,
  attachedBookIds?: unknown,
  cancelled: () => boolean = () => false,
  historical = false,
): Promise<{ context: string; personaName: string | null; attachedCount: number; attachedIncomplete: boolean; boundCount: number; boundIncomplete: boolean }> {
  const parts: string[] = []
  const attachedIds = new Set(Array.isArray(attachedBookIds)
    ? attachedBookIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [])
  const attached: {title: string; keys?: string[]; text: string}[] = []
  const bound: typeof attached = []
  const completeBooks = new Set<string>()
  const bookEntryIds = new Set<string>()
  const bookRecords = new Set<string>()
  let attachedIncomplete = false
  let boundIncomplete = false
  let personaName: string | null = null
  const clip = (raw: unknown, max: number): string =>
    typeof raw === 'string' ? raw.trim().slice(0, max) : ''

  let charWorldBookIds: string[] = []
  if (characterId && spindle.permissions.has('characters') && typeof spindle.characters?.get === 'function') {
    try {
      const char = await spindle.characters.get(characterId, userId)
      if (char) {
        const charLines: string[] = []
        if (char.name) charLines.push(`Name: ${char.name}`)
        const desc = typeof char.description === 'string' ? char.description.trim() : ''
        if (desc) charLines.push(`Description:\n${desc}`)
        const pers = typeof char.personality === 'string' ? char.personality.trim() : ''
        if (pers) charLines.push(`Personality:\n${pers}`)
        const scen = typeof char.scenario === 'string' ? char.scenario.trim() : ''
        if (scen) charLines.push(`Scenario:\n${scen}`)
        if (charLines.length) parts.push(`[CHARACTER CARD]\n${charLines.join('\n')}`)
        if (Array.isArray(char.world_book_ids)) charWorldBookIds = char.world_book_ids.filter((id): id is string => typeof id === 'string' && Boolean(id))
      }
    } catch (err) {
      spindle.log.warn(`LumiAtlas: could not read character card: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  if (spindle.permissions.has('personas') && typeof spindle.personas?.getActive === 'function') {
    try {
      const persona = (await spindle.personas.getActive(userId)) ?? (typeof spindle.personas.getDefault === 'function' ? await spindle.personas.getDefault(userId) : null)
      if (persona) {
        if (typeof persona.name === 'string' && persona.name.trim()) personaName = persona.name.trim()
        const pLines: string[] = []
        if (personaName) pLines.push(`Name: ${personaName}`)
        const title = clip(persona.title, 200)
        if (title) pLines.push(`Title: ${title}`)
        const desc = clip(persona.description, 2500)
        if (desc) pLines.push(`Description:\n${desc}`)
        if (pLines.length) parts.push(`[PLAYER PERSONA]\n${pLines.join('\n')}`)
      }
    } catch (err) {
      spindle.log.warn(`LumiAtlas: could not read active persona: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const boundIds = new Set(charWorldBookIds.filter(id => !attachedIds.has(id)))
  const fullBookIds = new Set([...attachedIds, ...boundIds])
  if (spindle.permissions.has('world_books') && spindle.world_books) {
    if (typeof spindle.world_books.entries?.list === 'function') {
      for (const bookId of fullBookIds) {
        if (cancelled()) break
        const isAttached = attachedIds.has(bookId)
        const target = isAttached ? attached : bound
        try {
          const seen = new Set<string>()
          for (let offset = 0; ;) {
            if (cancelled()) break
            const {data, total} = await spindle.world_books.entries.list(bookId, {limit: 100, offset, userId})
            if (!Array.isArray(data) || !Number.isSafeInteger(total) || total < 0 || (!data.length && offset < total)) throw new Error('Incomplete lorebook page')
            if (offset === 0 && total === 0 && !data.length && !cancelled()) {
              if (typeof spindle.world_books.get !== 'function' || !(await spindle.world_books.get(bookId, userId))) throw new Error('Missing lorebook')
            }
            for (const entry of data) {
              if (!entry?.id || seen.has(entry.id)) throw new Error('Invalid or repeated lorebook entry')
              seen.add(entry.id)
              bookEntryIds.add(entry.id)
              if (entry.disabled) continue
              const text = typeof entry.content === 'string' ? prepareMessageText(entry.content) : ''
              if (!text) continue
              const title = clip(entry.comment, 120) || 'Lore entry'
              const keys = [...new Set([entry.key, entry.keysecondary].flatMap(value =>
                Array.isArray(value) ? value.filter((k): k is string => typeof k === 'string' && Boolean(k.trim())) : [],
              ))].sort()
              const record = {title, ...(keys.length ? {keys} : {}), text}
              const signature = JSON.stringify(record)
              if (bookRecords.has(signature)) continue
              bookRecords.add(signature)
              target.push(record)
            }
            offset += data.length
            if (offset >= total || !data.length) break
          }
          if (!cancelled()) completeBooks.add(bookId)
        } catch {
          if (isAttached) attachedIncomplete = true
          else boundIncomplete = true
          spindle.log.warn(`LumiAtlas: could not read every entry in a ${isAttached ? 'chat-attached' : 'character-bound'} lorebook.`)
        }
      }
    } else {
      attachedIncomplete = attachedIds.size > 0
      boundIncomplete = boundIds.size > 0
    }
    try {
      const loreLines: string[] = []
      let budget = 6000
      const seenEntryIds = new Set(bookEntryIds)
      if (!historical && !cancelled() && typeof spindle.world_books.getActivated === 'function' && typeof spindle.world_books.entries?.get === 'function') {
        const activated = await spindle.world_books.getActivated(chatId, userId)
        let lookupsLeft = 12
        for (const item of Array.isArray(activated) ? activated : []) {
          if (cancelled() || lookupsLeft <= 0 || budget <= 200) break
          if (!item?.id || seenEntryIds.has(item.id) || (item.bookId && completeBooks.has(item.bookId))) continue
          seenEntryIds.add(item.id)
          lookupsLeft--
          const entry = await spindle.world_books.entries.get(item.id, userId)
          if (entry?.disabled || (entry?.world_book_id && completeBooks.has(entry.world_book_id))) continue
          const body = clip(entry?.content, Math.min(1200, budget))
          if (!body) continue
          const label = clip(entry?.comment || item.comment, 80) || 'Lore'
          const keys = clip((entry?.key?.length ? entry.key : item.keys)?.join(', '), 200)
          loreLines.push(`- ${label}${keys ? ` [keywords: ${keys}]` : ''}: ${body}`)
          budget -= loreLines.at(-1)!.length + 1
        }
      }

      if (loreLines.length) parts.push(`[WORLD LORE]\n${loreLines.join('\n')}`)
    } catch (err) {
      spindle.log.warn(`LumiAtlas: could not read world books: ${err instanceof Error ? err.message : String(err)}`)
    }
  } else {
    attachedIncomplete = attachedIds.size > 0
    boundIncomplete = boundIds.size > 0
  }

  if (attached.length) parts.push(`[CHAT-ATTACHED LOREBOOKS]\n${JSON.stringify(attached)}`)
  if (bound.length) parts.push(`[CHARACTER-BOUND LOREBOOKS]\n${JSON.stringify(bound)}`)
  return { context: parts.join('\n\n'), personaName,
    attachedCount: attached.length, attachedIncomplete, boundCount: bound.length, boundIncomplete }
}

function archiveLayerIfChanged(record: ChatRecord, nextState: AtlasState, rebuilding: boolean): Record<Scale, MapLayer[]> {
  const archives: Record<Scale, MapLayer[]> = {
    local: [...record.archives.local],
    region: [...record.archives.region],
    world: [...record.archives.world],
  }

  for (const scale of ['local', 'region', 'world'] as Scale[]) {
    if (scale === 'local' && nextState.chartedZones) {
      const currentIds = new Set([nextState.maps.local.id, ...nextState.chartedZones.map(z => z.id)])
      archives.local = archives.local.filter(layer => !currentIds.has(layer.id))
      if (currentIds.has(record.state.maps.local.id)) continue
    }
    const prevLayer = record.state.maps[scale]
    const nextLayer = nextState.maps[scale]
    if (prevLayer.tiles.length > 0 && prevLayer.id !== nextLayer.id && !(rebuilding && sameMapZone(prevLayer, nextLayer))) {
      archives[scale] = [prevLayer, ...archives[scale].filter((l) => l.id !== prevLayer.id)].slice(0, MAX_ARCHIVES)
    }
  }
  return archives
}

/** A blank but fully-shaped simulation record for chats without legacy state. */
function blankInternalState(): InternalState {
  return {
    sections: {
      world: '<state:world></state:world>',
      onscreen: '<state:onscreen></state:onscreen>',
      offscreen_agendas: '<state:offscreen_agendas></state:offscreen_agendas>',
      locations: '<state:locations></state:locations>',
      entityMem: '<state:entityMem></state:entityMem>',
      entity_state: '<state:entity_state></state:entity_state>',
      thoughts: '<state:thoughts></state:thoughts>',
      dam: '<state:dam></state:dam>',
      pair: '<state:pair></state:pair>',
      reputation: '<state:reputation></state:reputation>',
      tracks: '<state:tracks></state:tracks>',
      arc: '<state:arc></state:arc>',
      chekhov: '<state:chekhov></state:chekhov>',
      leads: '<state:leads></state:leads>',
      inv: '<state:inv></state:inv>',
      story_notes: '<state:story_notes></state:story_notes>',
      notebook: '<state:notebook></state:notebook>',
      vent: '<state:vent></state:vent>',
    },
  }
}

function checkCompletion(reason: unknown): void {
  if (typeof reason === 'string' && /^(length|max_tokens|max_output_tokens|content_filter|error|cancelled|canceled|tool_calls)$/i.test(reason)) {
    throw new Error(`Sidecar did not finish the patch (${reason}). Previous Atlas kept.`)
  }
}

function extractResponseContent(result: unknown): string {
  if (typeof result === 'string') return result
  if (!result || typeof result !== 'object') return ''
  const obj = result as Record<string, unknown>
  checkCompletion(obj.finish_reason)
  if (Array.isArray(obj.choices)) checkCompletion(obj.choices[0]?.finish_reason)
  if (typeof obj.content === 'string') return obj.content
  if (typeof obj.text === 'string') return obj.text
  if (Array.isArray(obj.choices)) {
    const first = obj.choices[0] as Record<string, unknown> | undefined
    const msg = first?.message as Record<string, unknown> | undefined
    if (typeof msg?.content === 'string') return msg.content
  }
  return ''
}

function decodeRebuild(content: string, baseMap: AtlasState, seedState: InternalState) {
  const parsed = extractUnifiedDelta(content)
  const { inv, ...rest } = parsed.statePatch
  let nextInternalState = applyStateDelta(seedState, rest)
  if (inv !== undefined) {
    if (inv && typeof inv === 'object' && !Array.isArray(inv) && !Object.keys(inv).some(key => ['fields', 'ops', 'operations'].includes(key))) {
      nextInternalState = applyAnalyzeState(nextInternalState, {inv})
    } else {
      const before = nextInternalState.sections.inv
      nextInternalState = applyStateDelta(nextInternalState, {inv})
      const after = nextInternalState.sections.inv
      if (after && after !== before) validateInventorySection(after, false)
    }
  }
  return {state:nextInternalState,map:applyMapDelta(baseMap, parsed.mapPatch)}
}

async function runAnalysis(
  rt: ChatRuntime,
  mode: 'update' | 'rebuild',
  trigger: 'auto' | 'manual',
  origin?: Origin,
  expected?: { messageId: string; generationId?: string; swipeId?: number; source?: StoryRevision; replacement?: boolean },
  editInstruction?: string,
): Promise<void> {
  const myEpoch = rt.epoch
  let controller: AbortController | null = null
  let fallbackState: AtlasState | null = rt.record?.state ?? null
  let runId = `run_${Date.now()}`
  let timedOut = false
  let startedAt = Date.now()
  let heavy = mode === 'rebuild'

  try {
    if (!spindle.permissions.has('generation')) {
      if (trigger === 'manual') {
        emitStatus(rt.userId, rt.chatId, 'error', 'Grant the "generation" permission in Extensions to analyze maps.', fallbackState, undefined, origin)
      }
      return
    }
    if (!spindle.permissions.has('chats')) {
      if (trigger === 'manual') {
        emitStatus(rt.userId, rt.chatId, 'error', 'Grant the "chats" permission in Extensions to access chats.', fallbackState, undefined, origin)
      }
      return
    }
    if (!spindle.permissions.has('chat_mutation')) {
      if (trigger === 'manual') {
        emitStatus(rt.userId, rt.chatId, 'error', 'Grant the "chat_mutation" permission in Extensions so LumiAtlas can read chat messages.', fallbackState, undefined, origin)
      }
      return
    }

    const userConfig = await readUserConfig(rt.userId)
    let recovery: RejectedCheckpoint | undefined
    const record = await loadChatRecord(rt).catch(err => {
      if (mode !== 'rebuild' || trigger !== 'manual' || !(err instanceof RejectedCheckpoint)) throw err
      recovery = err
      return defaultChatRecord(rt.chatId)
    })
    fallbackState = record.state
    const effectiveConfig: EffectiveConfig = {
      ...record.config,
      ...userConfig,
      reasoningMode: userConfig.reasoningMode ?? 'inherit',
    }

    if (trigger === 'auto' && (!record.config.enabled || !record.config.autoUpdate)) return

    // Empty sections alone do not make a saved chat uninitialized.
    heavy = heavy || !record.internalState || !record.state.analyzedMessageId
    const connectionId = heavy ? userConfig.rebuildConnectionId ?? userConfig.connectionId : userConfig.connectionId
    if (!connectionId) {
      emitStatus(rt.userId, rt.chatId, 'error', heavy ? 'Pick a Rebuild or Update connection in Settings first.' : 'Pick an Update connection in Settings first.', record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }

    const connections = await listConnections(rt.userId)
    const chosen = connections.find((c) => c.id === connectionId)
    if (!chosen) {
      emitStatus(rt.userId, rt.chatId, 'error', `Selected ${heavy && userConfig.rebuildConnectionId ? 'Rebuild' : 'Update'} connection is unavailable. Pick another in Settings.`, record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }

    const chatMeta = await spindle.chats.get(rt.chatId, rt.userId)
    if (!chatMeta) throw new Error('Chat is unavailable for this user.')
    if ((!expected && rt.generation) || myEpoch !== rt.epoch) {
      if (trigger === 'manual') emitStatus(rt.userId, rt.chatId, 'idle', 'Wait for the current RP reply to finish before analyzing.', record.state, effectiveConfig, origin)
      return
    }
    if (record.state.stale && mode !== 'rebuild') {
      emitStatus(rt.userId, rt.chatId, 'stale', record.state.staleReason || 'Chat history diverged. Use Rebuild.', record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }
    const editing = editInstruction !== undefined
    if (editing && heavy) throw new Error('Analyze or Rebuild this chat before requesting an Atlas edit.')
    let fullRead = heavy
    let history = await readRecentMessages(rt.chatId, fullRead, expected?.messageId)
    if (!heavy && history.tailMayBePartial && turnStart(history.sources) === 0) {
      fullRead = true // e.g. many hidden messages or several consecutive user actions
      history = await readRecentMessages(rt.chatId, true, expected?.messageId)
    }
    const {latestSource, sources} = history
    if (!latestSource || latestSource.role !== 'assistant' || !prepareMessageText(latestSource.content)) {
      emitStatus(rt.userId, rt.chatId, 'error', 'No current assistant reply to simulate yet.', record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }
    if (expected && latestSource.id !== expected.messageId) throw new Error('Reply changed before simulation started. Previous state kept.')
    if (expected?.swipeId !== undefined && expected.swipeId !== latestSource.swipe_id &&
        !(rt.swipeSelection && sameSourceRevision(rt.swipeSelection, latestSource))) return
    if (expected?.source && !sameSourceRevision(expected.source, latestSource)) return
    if (expected?.replacement) {
      const current = await readRecentMessages(rt.chatId)
      const lastAssistant = current.sources.filter(row => row.role === 'assistant').at(-1)
      if (!lastAssistant || !sameSourceRevision(latestSource, lastAssistant)) return
    }
    let replacement = !editing && !heavy ? replacementBase(record, sources) : undefined
    const needsSwipeRecovery = Boolean(!editing && !heavy && !record.previousTurn && record.sourceRevision &&
      latestSource.id === record.state.analyzedMessageId && !sameSourceRevision(record.sourceRevision, latestSource) &&
      (trigger === 'manual' || record.sourceRevision.swipe_id !== latestSource.swipe_id || expected?.replacement || expected?.source))
    if (needsSwipeRecovery && !fullRead) {
      history = await readRecentMessages(rt.chatId, true, latestSource.id)
      if (!history.latestSource || !sameSourceRevision(latestSource, history.latestSource)) return
      fullRead = true
    }
    const recoverySource = needsSwipeRecovery ? history.sources : undefined
    if ((replacement || needsSwipeRecovery) && record.sourceRevision && !sameSourceRevision(record.sourceRevision, latestSource)) fallbackState = pendingSwipeState(record)
    if (trigger === 'auto' && expected?.generationId && record.processedGenerationId === expected.generationId) return
    if (editing && (!record.sourceRevision || !sameSourceRevision(record.sourceRevision, latestSource))) {
      throw new Error('Analyze the latest reply or Rebuild before requesting an Atlas edit.')
    }
    if (!editing && !heavy && record.sourceRevision && sameSourceRevision(record.sourceRevision, latestSource)) {
      if (trigger === 'manual' || expected?.source) emitStatus(rt.userId, rt.chatId, 'ready', 'This reply has already been analyzed; no model call needed.', record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }
    const start = heavy ? 0 : turnStart(sources)
    if (!editing && !heavy && !replacement && !needsSwipeRecovery) {
      const prior = sources[start - 1]
      if (!prior || prior.id !== record.state.analyzedMessageId || (record.sourceRevision && !sameSourceRevision(record.sourceRevision, prior))) {
        await markStale(rt, 'There are unprocessed or changed replies between this turn and the saved Atlas. Use Rebuild to include them; your last Atlas is kept.', origin)
        return
      }
    }
    const messages = promptMessages((recoverySource ?? sources).slice(recoverySource ? turnStart(recoverySource) : start))
    let baseMap = mode === 'rebuild' ? emptyAtlasState(rt.chatId) : replacement?.state ?? record.state
    let seedState = mode === 'rebuild' ? undefined : replacement?.internalState ?? record.internalState
    if (!seedState) {
      try {
        const migrated = migrateLastInternalState(promptMessages(sources, false))
        seedState = Object.keys(migrated.sections).length || migrated.ledger ? migrated : blankInternalState()
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        if (mode !== 'rebuild') throw new Error(`Could not import legacy transcript state (${reason}). Use Rebuild to regenerate it from the story.`)
        // An explicit Rebuild may start from prose when legacy markup is invalid.
        // Do not repair, import, or edit the malformed block itself.
        spindle.log.warn(`LumiAtlas: Rebuild skipped malformed legacy transcript state (${reason}).`)
        seedState = blankInternalState()
      }
    }
    const background = heavy ? await readStoryBackground(rt.chatId, rt.userId, chatMeta.character_id ?? undefined, chatMeta.metadata?.chat_world_book_ids,
      () => myEpoch !== rt.epoch || (!expected && Boolean(rt.generation))) : null
    if (myEpoch !== rt.epoch || (!expected && rt.generation)) return
    let update = editing ? prepareAtlasEdit(editInstruction, baseMap, seedState) : heavy || recoverySource ? null : prepareAnalyze(messages, baseMap, seedState)
    const name = background?.personaName || [...messages].reverse().find(m => m.role === 'user' && m.name)?.name
    let userPrompt = recoverySource ? '' : update?.prompt ?? buildRebuildPrompt(messages, baseMap, seedState, name, background?.context)
    const loreStatus = `${background?.attachedCount ? ` + ${background.attachedCount} attached lorebook entries` : ''}${background?.boundCount ? ` + ${background.boundCount} character-bound lorebook entries` : ''}${background?.attachedIncomplete ? ' (some attached lore missing)' : ''}${background?.boundIncomplete ? ' (some character-bound lore missing)' : ''}`

    // Runs are serialized by enqueue. Only an actual cancellation should advance
    // the epoch; starting this job must not invalidate already queued turns.
    controller = new AbortController()
    rt.controller = controller
    rt.analysisTargetId = latestSource.id
    rt.busy = true
    const activeController = controller
    timedOut = false
    startedAt = Date.now()
    const armIdleTimer = () => {
      if (rt.timer) clearTimeout(rt.timer)
      const remaining = ANALYSIS_MAX_TIMEOUT_MS - (Date.now() - startedAt)
      const waitMs = Math.max(1_000, Math.min(ANALYSIS_IDLE_TIMEOUT_MS, remaining))
      rt.timer = setTimeout(() => {
        timedOut = true
        activeController.abort()
      }, waitMs)
    }
    armIdleTimer()

    runId = (spindle.host.capabilities['uuid-v1'] ?? 0) >= 1 ? await spindle.uuid.v7() : `run_${Date.now()}`
    spindle.log.info(`LumiAtlas: starting ${heavy ? 'seed/rebuild' : 'turn diff'} (${runId}) on chat ${rt.chatId} via ${chosen.name} (${chosen.model})`)

    emitStatus(
      rt.userId,
      rt.chatId,
      'updating',
      editing ? `Applying your Atlas instruction with ${chosen.name}…` : heavy ? `Building the Atlas from ${messages.length} story messages${loreStatus} with ${chosen.name}…` : `Checking the newest turn with ${chosen.name}…`,
      fallbackState,
      effectiveConfig,
      origin,
      replacement?.archives ?? record.archives,
    )

    const generate = async (profile: ConnectionOption, systemPrompt: string, prompt: string, maxTokens: number): Promise<string> => {
      const effectiveModel = profile.model.trim()
      const genParams: Record<string, unknown> = { temperature: 0.2, max_tokens: maxTokens }
      if (effectiveModel) genParams.model = effectiveModel
      const genRequest = {
        type: 'raw' as const,
        connection_id: profile.id,
        ...(profile.provider ? { provider: profile.provider } : {}),
        ...(effectiveModel ? { model: effectiveModel } : {}),
        userId: rt.userId,
        messages: [
          { role: 'system' as const, content: systemPrompt },
          { role: 'user' as const, content: prompt },
        ],
        parameters: genParams,
        reasoning: effectiveConfig.reasoningMode === 'off' ? { source: 'off' as const } : { source: 'inherit' as const },
        signal: activeController.signal,
      } as Parameters<typeof spindle.generate.raw>[0]

      let content = ''
      if (typeof spindle.generate.rawStream === 'function') {
        let reasoningAcc = ''
        let contentAcc = ''
        let lastEmit = 0
        let completed = false
        emitStream(rt.userId, rt.chatId, 'thinking', '', 0, '', origin)
        for await (const chunk of spindle.generate.rawStream(genRequest)) {
          if (activeController.signal.aborted || myEpoch !== rt.epoch) throw new DOMException('Analysis cancelled', 'AbortError')
          armIdleTimer()
          if (chunk.type === 'reasoning') {
            reasoningAcc += chunk.token
          } else if (chunk.type === 'token') {
            contentAcc += chunk.token
          } else if (chunk.type === 'done') {
            checkCompletion(chunk.finish_reason)
            completed = true
            content = chunk.content || contentAcc
            if (chunk.reasoning && !reasoningAcc) reasoningAcc = chunk.reasoning
            emitStream(rt.userId, rt.chatId, 'writing', reasoningAcc, content.length, content, origin)
            break
          }
          const now = Date.now()
          if (now - lastEmit >= STREAM_THROTTLE_MS) {
            lastEmit = now
            emitStream(
              rt.userId,
              rt.chatId,
              contentAcc.length > 0 ? 'writing' : 'thinking',
              reasoningAcc,
              contentAcc.length,
              contentAcc,
              origin,
            )
          }
        }
        if (!completed) throw new Error('Sidecar stream ended before completion. Previous Atlas kept.')
      } else {
        const rawResult = await spindle.generate.raw(genRequest)
        if (activeController.signal.aborted || myEpoch !== rt.epoch) throw new DOMException('Analysis cancelled', 'AbortError')
        content = extractResponseContent(rawResult)
      }

      if (!content.trim()) throw new Error(`${profile.name} returned an empty response.`)
      return content
    }

    if (recoverySource) {
      const prior = recoverySource.slice(0, turnStart(recoverySource))
      const prefixHash = createHash('sha256').update(JSON.stringify(recoverySource.slice(0, -1))).digest('hex')
      const cached = rt.swipeRecovery
      if (cached?.targetId === latestSource.id && cached.prefixHash === prefixHash) {
        replacement = cached.base
      } else {
        const base = emptyAtlasState(rt.chatId)
        const priorMessages = promptMessages(prior)
        let rebuilt = {state:blankInternalState(),map:base}
        if (priorMessages.length) {
          const profile = userConfig.rebuildConnectionId ? connections.find(c => c.id === userConfig.rebuildConnectionId) : chosen
          if (!profile) throw new Error('Selected Rebuild connection is unavailable for one-time swipe recovery. Pick another in Settings, then retry Analyze.')
          emitStatus(rt.userId, rt.chatId, 'updating', 'Restoring the checkpoint before this reply (one time)…', fallbackState, effectiveConfig, origin)
          const bg = await readStoryBackground(rt.chatId, rt.userId, chatMeta.character_id ?? undefined, chatMeta.metadata?.chat_world_book_ids,
            () => activeController.signal.aborted || myEpoch !== rt.epoch, true)
          if (activeController.signal.aborted || myEpoch !== rt.epoch) return
          const input = buildRebuildPrompt(priorMessages, base, rebuilt.state, bg.personaName, bg.context)
          rebuilt = decodeRebuild(await generate(profile, REBUILD_SYSTEM_PROMPT, input, 16384), base, rebuilt.state)
        }
        if (activeController.signal.aborted || myEpoch !== rt.epoch) return
        replacement = {targetId:latestSource.id,inputHash:turnInputHash(recoverySource),
          state:{...rebuilt.map, analyzedMessageId:prior.at(-1)?.id ?? null},
          archives:{local:[],region:[],world:[]},internalState:rebuilt.state}
      }
      const selected = await readRecentMessages(rt.chatId, true, latestSource.id)
      if (selected.latestSource?.id === latestSource.id && sameStoryInput(recoverySource.slice(0,-1), selected.sources.slice(0,-1))) {
        rt.swipeRecovery = {targetId:latestSource.id,prefixHash,base:replacement}
      }
      if (!sameStoryInput(recoverySource, selected.sources)) {
        emitStatus(rt.userId, rt.chatId, 'idle', 'The chat changed during swipe recovery. Nothing saved; select the reply and Analyze again.', fallbackState, effectiveConfig, origin)
        return
      }
      baseMap = replacement.state
      seedState = replacement.internalState
      update = prepareAnalyze(messages, baseMap, seedState)
      userPrompt = update.prompt
    }
    const content = await generate(chosen, editing ? EDIT_SYSTEM_PROMPT : heavy ? REBUILD_SYSTEM_PROMPT : ANALYZE_SYSTEM_PROMPT,
      userPrompt, editing ? 8192 : 16384)
    if (activeController.signal.aborted || myEpoch !== rt.epoch) return

    let nextInternalState: InternalState
    let patchedAtlas: AtlasState
    let noStoryChanges = false
    if (update) {
      const next = finishAnalyze(content, baseMap, seedState, update.nextCt)
      nextInternalState = next.state
      patchedAtlas = next.map
      noStoryChanges = next.noStoryChanges
    } else {
      const next = decodeRebuild(content, baseMap, seedState)
      nextInternalState = next.state
      patchedAtlas = next.map
    }
    const nextState: AtlasState = {
      ...patchedAtlas,
      updatedAt: new Date().toISOString(),
      analyzedMessageId: latestSource.id,
      analyzedMessageCount: editing ? record.state.analyzedMessageCount : history.totalRead,
      lastTurnChanges: editing ? record.state.lastTurnChanges : update ? summarizeTurn(seedState, nextInternalState, baseMap, patchedAtlas) : undefined,
      stale: false,
      staleReason: '',
    }
    const nextRecord: ChatRecord = {
      ...record,
      state: nextState,
      internalState: nextInternalState,
      sourceRevision: editing ? record.sourceRevision : latestSource,
      processedGenerationId: editing ? record.processedGenerationId : expected?.generationId,
      archives: archiveLayerIfChanged(replacement ? {...record, state:replacement.state, archives:replacement.archives} : record, nextState, mode === 'rebuild'),
      previousTurn: editing ? record.previousTurn : replacement ?? (!heavy ? {
        targetId: latestSource.id, inputHash: turnInputHash(sources), state: record.state,
        archives: record.archives, internalState: seedState,
      } : undefined),
    }

    if (controller.signal.aborted || myEpoch !== rt.epoch) return
    let latest = await readRecentMessages(rt.chatId, fullRead, editing ? undefined : latestSource.id)
    if (!heavy && latest.tailMayBePartial && turnStart(latest.sources) === 0) latest = await readRecentMessages(rt.chatId, true, editing ? undefined : latestSource.id)
    const verifyStart = heavy ? 0 : Math.max(0, turnStart(latest.sources) - 1)
    if (recoverySource ? !sameStoryInput(recoverySource, latest.sources) :
        !sameStoryInput(sources.slice(Math.max(0, start - 1)), latest.sources.slice(verifyStart))) {
      if (editing) throw new Error('The chat changed during the Atlas edit. No edit was saved; check the latest turn and try again.')
      const reason = 'The transcript changed during simulation. Previous Atlas kept; use Rebuild to reconcile.'
      const selected = latest.latestSource
      if (selected?.id === latestSource.id &&
          (replacement || (rt.swipeSelection && sameSourceRevision(rt.swipeSelection, selected))) &&
          (recoverySource ? sameStoryInput(recoverySource.slice(0,-1), latest.sources.slice(0,-1)) :
            sameStoryInput(sources.slice(heavy ? 0 : Math.max(0, start - 1), -1), latest.sources.slice(verifyStart, -1)))) {
        const view = !record.state.stale && record.sourceRevision?.id === latestSource.id &&
          !sameSourceRevision(record.sourceRevision, selected) ? pendingSwipeState(record) : fallbackState
        emitStatus(rt.userId, rt.chatId, 'idle', 'A newer swipe replaced this proposal. No changes saved.',
          view, effectiveConfig, origin)
        return
      }
      if (record.state.analyzedMessageId) await markStale(rt, reason, origin)
      else emitStatus(rt.userId, rt.chatId, 'error', 'The transcript changed during initialization. Nothing was saved; retry Analyze.', record.state, effectiveConfig, origin)
      return
    }
    if (controller.signal.aborted || myEpoch !== rt.epoch) return
    if (editing && (rt.generation || noStoryChanges)) {
      if (rt.generation) throw new Error('RP generation started; Atlas edit was not saved.')
      emitStatus(rt.userId, rt.chatId, 'ready', 'No Atlas changes applied. Try a more specific instruction.', record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }
    if (recovery) {
      // Do not touch the checkpoint until the replacement passes storage validation.
      encodeStoredState(nextInternalState)
      const path = chatRecordPath(rt.chatId)
      const current = await readDiskChat(path, rt.userId)
      if (JSON.stringify(current) !== JSON.stringify(recovery.current)) throw new Error('Saved Atlas changed during recovery. No changes were made; reload before retrying.')
      if (current !== null) {
        const storage = spindle.userStorage
        const suffix = (spindle.host.capabilities['uuid-v1'] ?? 0) >= 1 ? await spindle.uuid.v7() : String(Date.now())
        const backup = `lumi-atlas-v2/recovery/${rt.chatId}-${suffix}.json`
        await storage.setJson(backup, current, { userId: rt.userId, indent: 0 })
        const copied = await storage.getJson<DiskChat>(backup, { userId: rt.userId })
        if (JSON.stringify(copied) !== JSON.stringify(current)) throw new Error('Could not verify the Atlas backup. The original checkpoint was not replaced.')
        const latestCheckpoint = await readDiskChat(path, rt.userId)
        if (JSON.stringify(latestCheckpoint) !== JSON.stringify(current)) throw new Error('Saved Atlas changed during recovery. Reload before retrying.')
      }
      if (controller.signal.aborted || myEpoch !== rt.epoch) return
    }
    let rollback: {current: DiskChat | null} | undefined
    if (recoverySource) {
      // Recovery reconstructs rather than copies the old ending's state. Keep
      // the original on disk in case it held Atlas-only corrections.
      encodeStoredState(nextInternalState)
      const current = await readDiskChat(chatRecordPath(rt.chatId), rt.userId)
      const original = current ?? await readDiskChat(`${STORAGE_ROOT}/chats/${rt.chatId}.json`, rt.userId)
      if (!original || !original.sourceRevision || !record.sourceRevision ||
          !sameSourceRevision(record.sourceRevision, original.sourceRevision) ||
          JSON.stringify(original.state) !== JSON.stringify(record.state)) {
        throw new Error('Saved Atlas changed during swipe recovery. Reload before retrying Analyze.')
      }
      const encoded = JSON.stringify(original)
      const fingerprint = createHash('sha256').update(encoded).digest('hex')
      const path = `lumi-atlas-v2/swipe-backups/${rt.chatId}-${fingerprint}.json`
      await spindle.userStorage.setJson(path, original, {userId:rt.userId,indent:0})
      const copied = await spindle.userStorage.getJson<DiskChat>(path, {userId:rt.userId})
      if (JSON.stringify(copied) !== encoded ||
          JSON.stringify(await readDiskChat(chatRecordPath(rt.chatId), rt.userId)) !== JSON.stringify(current)) {
        throw new Error('Could not verify the swipe recovery backup. Previous Atlas kept; reload before retrying Analyze.')
      }
      const afterBackup = await readRecentMessages(rt.chatId, true, latestSource.id)
      if (controller.signal.aborted || myEpoch !== rt.epoch) return
      if (!sameStoryInput(recoverySource, afterBackup.sources)) {
        emitStatus(rt.userId, rt.chatId, 'idle', 'The chat changed during swipe recovery. Previous Atlas kept.', fallbackState, effectiveConfig, origin)
        return
      }
      rollback = {current}
    }
    try {
      const written = await saveChatRecord(rt, nextRecord, !rollback)
      if (rollback && recoverySource) {
        const path = chatRecordPath(rt.chatId)
        let selection: StoryRead | undefined
        try {
          selection = await readRecentMessages(rt.chatId, true, latestSource.id)
        } catch {
          // If we cannot confirm the selected revision, don't finalize it.
        }
        if (!selection || !sameStoryInput(recoverySource, selection.sources) || controller.signal.aborted || myEpoch !== rt.epoch) {
          const onDisk = await readDiskChat(path, rt.userId)
          if (JSON.stringify(onDisk) !== JSON.stringify(written)) throw new Error('Saved Atlas changed during swipe rollback.')
          if (rollback.current) await spindle.userStorage.setJson(path, rollback.current, {userId:rt.userId,indent:0})
          else await spindle.userStorage.delete(path, rt.userId)
          if (!selection) throw new Error('Could not confirm the selected reply. Previous Atlas restored.')
          emitStatus(rt.userId, rt.chatId, 'idle', 'The selected reply changed while saving. Previous Atlas kept; use Analyze to retry.', fallbackState, effectiveConfig, origin)
          return
        }
        rt.record = nextRecord
      }
      rt.swipeRecovery = undefined
    } catch {
      rt.record = recovery ? undefined : { ...record, state: { ...record.state, stale: true, staleReason: 'Simulation save could not be confirmed.' } }
      throw new Error('Simulation save could not be confirmed. Refresh before retrying.')
    }
    if (controller.signal.aborted || myEpoch !== rt.epoch) {
      // The queued history event checks the just-written source. A replacement
      // generation can still reuse that source's pre-turn checkpoint.
      if (!nextRecord.previousTurn) await markStale(rt, 'Chat changed while simulation was being saved. Verify or rebuild.', origin)
      return
    }

    const counts = `${nextState.maps.local.tiles.length} local · ${nextState.maps.region.tiles.length} region · ${nextState.maps.world.tiles.length} world`
    emitStatus(
      rt.userId,
      rt.chatId,
      'ready',
      `${editing ? 'Atlas edit saved' : heavy ? `Atlas built from ${messages.length} story messages${loreStatus} (${counts})` : noStoryChanges ? 'Turn checked — no story changes' : 'Turn changes saved'} · ${((Date.now() - startedAt) / 1000).toFixed(1)}s · ${content.length} JSON chars.`,
      nextState,
      effectiveConfig,
      origin,
      nextRecord.archives,
      nextRecord.internalState,
    )
  } catch (err) {
    if (controller && myEpoch !== rt.epoch) return
    const isAbort = Boolean(controller?.signal.aborted) || (err instanceof Error && err.name === 'AbortError')
    const reason = err instanceof Error ? err.message : String(err)
    const contextHint = heavy && /context[_ -](?:length|window)|too many (?:input )?tokens|prompt (?:is )?too long/i.test(reason)
      ? ' Choose a Rebuild connection with a larger context window. Previous Atlas kept.' : ''
    const detail = timedOut
      ? `Atlas update timed out after ${Math.round((Date.now() - startedAt) / 1000)}s. Previous map kept.`
      : isAbort
        ? 'Atlas update was cancelled. Previous map kept.'
        : `Atlas update failed: ${reason}${contextHint}`
    spindle.log.warn(`LumiAtlas (${runId}): ${detail}`)
    emitStatus(rt.userId, rt.chatId, 'error', detail, fallbackState, undefined, origin)
  } finally {
    if (rt.timer) {
      clearTimeout(rt.timer)
      rt.timer = undefined
    }
    if (controller && rt.controller === controller) {
      rt.controller = undefined
      rt.analysisTargetId = undefined
      rt.busy = false
    }
  }
}

async function markStale(rt: ChatRuntime, reason: string, origin?: Origin): Promise<void> {
  const record = await loadChatRecord(rt)
  if (!record.state.analyzedMessageId) return
  if (record.state.stale && record.state.staleReason === reason) return
  const next: ChatRecord = {
    ...record,
    state: {
      ...record.state,
      stale: true,
      staleReason: reason,
    },
  }
  await saveChatRecord(rt, next)
  emitStatus(rt.userId, rt.chatId, 'stale', reason, next.state, undefined, origin, next.archives, next.internalState)
}

function eventRuntime(payload: unknown, userId?: string): ChatRuntime | null {
  if (!validUserId(userId) || !payload || typeof payload !== 'object') return null
  const chatId = (payload as Record<string, unknown>).chatId
  if (!validId(chatId)) return null
  return getRuntime(userId, chatId)
}

function eventOrigin(payload: unknown): Origin | undefined {
  if (!payload || typeof payload !== 'object') return undefined
  const sid = (payload as Record<string, unknown>).frontendSessionId
  return typeof sid === 'string' && sid.length > 0 && sid.length <= 256 ? { sessionId: sid } : undefined
}

function registerGenerationEvents(): void {
  if (generationUnsubs.length > 0 || !spindle.permissions.has('generation')) return

  generationUnsubs.push(
    spindle.on('GENERATION_STARTED', (payload, userId) => {
      const rt = eventRuntime(payload, userId)
      if (!rt) return
      const row = payload as unknown as Record<string, unknown>
      if (row.backgroundSwipe === true || row.extensionId || typeof row.generationId !== 'string' || !row.generationId) return
      // Normal turns append. Keep a previous pinned diff running; its successor
      // queues behind the atomic commit. Only history-replacing runs invalidate it.
      rt.generation = { id: row.generationId, sessionId: eventOrigin(payload)?.sessionId, start: row }
      if (isReplacementGeneration(row.generationType) && rt.analysisTargetId === row.targetMessageId && rt.controller) {
        cancelRuntime(rt, 'Waiting for the replacement reply…', eventOrigin(payload))
      } else if (row.generationType === 'continue') {
        cancelRuntime(rt)
        void enqueue(rt, () => markStale(rt, 'A previous reply was regenerated or changed. Simulation must be reconciled.', eventOrigin(payload)))
      }
    }),
  )

  generationUnsubs.push(
    spindle.on('GENERATION_ENDED', (payload, userId) => {
      const rt = eventRuntime(payload, userId)
      if (!rt) return
      const row = payload as unknown as Record<string, unknown>
      if (!rt.generation || rt.generation.id !== row.generationId) return
      const active = rt.generation
      rt.generation = undefined
      const decision = assessGeneration(active.start, row)
      if (!decision.eligible || !decision.messageId) return
      const epochAtCompletion = rt.epoch
      void enqueue(rt, async () => {
        if (rt.epoch !== epochAtCompletion) return
        await runAnalysis(rt, 'update', 'auto', active.sessionId ? { sessionId: active.sessionId } : undefined,
          { messageId: decision.messageId!, generationId: active.id,
            replacement: isReplacementGeneration(active.start.generationType),
            swipeId: isReplacementGeneration(active.start.generationType) && typeof active.start.targetSwipeId === 'number'
              ? active.start.targetSwipeId : undefined })
      })
    }),
  )

  generationUnsubs.push(
    spindle.on('GENERATION_STOPPED', (payload, userId) => {
      const rt = eventRuntime(payload, userId)
      if (!rt) return
      const row = payload as unknown as Record<string, unknown>
      if (rt.generation && rt.generation.id === row.generationId) {
        rt.generation = undefined
      }
    }),
  )
}

function registerSimulationInterceptor(): void {
  if (interceptorUnsub || !spindle.permissions.has('interceptor')) return
  interceptorUnsub = spindle.registerInterceptor(async (messages, context) => {
    if (!context || !validUserId(context.userId) || !validId(context.chatId)) return messages
    try {
      if (!await spindle.chats.get(context.chatId, context.userId)) return messages
      const rt = getRuntime(context.userId, context.chatId)
      const record = await loadChatRecord(rt)
      if (!record.config.enabled || record.state.stale || !record.internalState) return messages
      let snapshot = record.internalState
      let atlas = record.state
      const target = context.excludeMessageId ??
        (rt.generation?.id === context.generationId ? rt.generation?.start.targetMessageId : undefined)
      if (isReplacementGeneration(context.generationType) && target === record.state.analyzedMessageId) {
        let history = await readRecentMessages(rt.chatId)
        if (history.tailMayBePartial && turnStart(history.sources) === 0) history = await readRecentMessages(rt.chatId, true)
        const base = replacementBase(record, history.sources)
        if (!base) return messages
        snapshot = base.internalState
        atlas = base.state
      } else if (record.sourceRevision && spindle.permissions.has('chat_mutation')) {
        const active = await readRecentMessages(rt.chatId, false, record.sourceRevision.id)
        if (!active.latestSource || !sameSourceRevision(record.sourceRevision, active.latestSource)) return messages
        if (isReplacementGeneration(context.generationType) && typeof target === 'string' && active.sources.some(row => row.id === target)) return messages
      }
      const prepared = prepareSimulationInterceptorResult(messages, snapshot, atlas)
      if (!prepared.compatible) {
        spindle.log.warn(`LumiAtlas interceptor skipped chat ${context.chatId}: ${prepared.reason}`)
        return messages
      }
      return prepared.output
    } catch (err) {
      spindle.log.warn(`LumiAtlas context unavailable: ${err instanceof Error ? err.message : String(err)}`)
      return messages
    }
  }, 60)
}

registerGenerationEvents()
registerSimulationInterceptor()

spindle.permissions.onChanged(({ permission, granted }) => {
  if (permission === 'interceptor') {
    if (granted) registerSimulationInterceptor()
    else { interceptorUnsub?.(); interceptorUnsub = null }
    return
  }
  if (permission !== 'generation') return
  if (granted) {
    registerGenerationEvents()
  } else {
    for (const off of generationUnsubs) off()
    generationUnsubs = []
    for (const rt of runtimes.values()) {
      cancelRuntime(rt)
      rt.generation = undefined
    }
  }
})

function eventMessageId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const row = payload as Record<string, unknown>
  if (typeof row.messageId === 'string' && row.messageId) return row.messageId
  const msg = row.message
  if (msg && typeof msg === 'object' && typeof (msg as Record<string, unknown>).id === 'string') {
    const id = (msg as Record<string, unknown>).id as string
    if (id) return id
  }
  return null
}

async function reconcileHistoryEvent(
  rt: ChatRuntime,
  eventName: 'MESSAGE_EDITED' | 'MESSAGE_DELETED' | 'MESSAGE_SWIPED' | 'SWIPE_EDITED',
  payload: unknown,
): Promise<void> {
  const record = await loadChatRecord(rt)
  const analyzedId = record.sourceRevision?.id ?? record.state.analyzedMessageId
  if (!analyzedId) return

  let history = await readRecentMessages(rt.chatId)
  if (history.tailMayBePartial && turnStart(history.sources) === 0) history = await readRecentMessages(rt.chatId, true)
  const { sources, totalRead } = history
  const analyzedIdx = sources.findIndex((s) => s.id === analyzedId)
  const msgId = eventMessageId(payload)

  if (eventName === 'MESSAGE_DELETED') {
    const analyzedIntact =
      analyzedIdx >= 0 &&
      (!record.sourceRevision || sameSourceRevision(record.sourceRevision, sources[analyzedIdx])) &&
      totalRead >= record.state.analyzedMessageCount
    if (analyzedIntact) return
    cancelRuntime(rt)
    await markStale(rt, 'Chat history changed (edit, delete, or swipe). Use Rebuild to re-simulate from the current transcript.', eventOrigin(payload))
    return
  }

  if (analyzedIdx >= 0) {
    if (record.sourceRevision && !sameSourceRevision(record.sourceRevision, sources[analyzedIdx])) {
      const exactLatest = analyzedIdx === sources.length - 1 && msgId === analyzedId && !record.state.stale
      const target = sources[analyzedIdx]
      const replacing = rt.generation && isReplacementGeneration(rt.generation.start.generationType)
      const action = (payload as {action?: unknown}).action
      const swipeChange = eventName !== 'MESSAGE_EDITED' || target.swipe_id !== record.sourceRevision.swipe_id ||
        (replacing && rt.generation?.start.targetMessageId === analyzedId) ||
        (rt.swipeSelection && sameSourceRevision(rt.swipeSelection, target))
      const recoverable = exactLatest && swipeChange && (!record.previousTurn || replacementBase(record, sources))
      if (recoverable) {
        if (!record.config.enabled) return
        const pending = pendingSwipeState(record)
        const ready = Boolean(prepareMessageText(target.content))
        emitStatus(rt.userId, rt.chatId, 'idle', replacing || !ready ? 'Waiting for the replacement reply…' : pending.staleReason,
          pending, undefined, eventOrigin(payload))
        // The generation end event handles completed generation writes; an edit
        // or navigation of the latest saved reply is also replayable.
        const replayNow = eventName !== 'MESSAGE_SWIPED' || (action !== 'updated' && action !== 'added')
        if (ready && !replacing && replayNow && record.config.autoUpdate) {
          await runAnalysis(rt, 'update', 'auto', eventOrigin(payload), {messageId:target.id,source:target})
        }
        return
      }
      cancelRuntime(rt)
      await markStale(rt, 'Chat history changed (edit, delete, or swipe). Use Rebuild to re-simulate from the current transcript.', eventOrigin(payload))
      return
    }
    // Metadata-only update or background swipe on the analyzed message without changing active text/swipe
    if (msgId && msgId === analyzedId) {
      if (eventName === 'MESSAGE_SWIPED' && (payload as {action?: unknown}).action === 'navigated' && !record.state.stale) {
        emitStatus(rt.userId, rt.chatId, 'ready', 'Selected reply matches the saved Atlas.', record.state, undefined, eventOrigin(payload), record.archives, record.internalState)
      }
      return
    }
    // Edit/update on a newer message after the last analyzed turn (e.g. normal reply finalization)
    const eventIdx = msgId ? sources.findIndex((s) => s.id === msgId) : -1
    if (eventIdx > analyzedIdx) {
      if (eventName === 'MESSAGE_SWIPED' && (payload as {action?: unknown}).action === 'navigated' &&
          eventIdx === sources.length - 1 && sources[turnStart(sources) - 1]?.id === analyzedId &&
          !rt.generation && record.config.enabled && record.config.autoUpdate && prepareMessageText(sources[eventIdx].content)) {
        await runAnalysis(rt, 'update', 'auto', eventOrigin(payload), {messageId:sources[eventIdx].id, source:sources[eventIdx]})
      }
      return
    }
    // If a normal generation is actively running and payload omitted messageId, ignore until GENERATION_ENDED
    if (!msgId && rt.generation && (rt.generation.start.generationType === undefined || rt.generation.start.generationType === 'normal')) return
  } else if (msgId && sources.some((s) => s.id === msgId)) {
    // Analyzed message is older than the recent tail, while the edited message is in the recent tail (newer)
    return
  }

  cancelRuntime(rt)
  await markStale(rt, 'Chat history changed (edit, delete, or swipe). Use Rebuild to re-simulate from the current transcript.', eventOrigin(payload))
}

for (const ev of ['MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED', 'SWIPE_EDITED'] as const) {
  spindle.on(ev, (payload, userId) => {
    const rt = eventRuntime(payload, userId)
    if (!rt) return
    if (ev === 'MESSAGE_SWIPED') {
      const {action, message} = payload as {action?: unknown; message?: StoryRevision}
      if (action === 'navigated' && message?.role === 'assistant') rt.swipeSelection = message
    }
    void enqueue(rt, () => reconcileHistoryEvent(rt, ev, payload))
  })
}

spindle.onFrontendMessage(async (payload: unknown, userId: string, frontendSessionId?: string) => {
  if (!validUserId(userId) || !payload || typeof payload !== 'object') return
  const msg = payload as FrontendToBackendMessage
  const origin: Origin | undefined =
    typeof frontendSessionId === 'string' && frontendSessionId.length > 0 && frontendSessionId.length <= 256
      ? { sessionId: frontendSessionId }
      : undefined

  try {
    if (msg.type === 'init') {
      const activeChatId =
        (typeof msg.chatId === 'string' && validId(msg.chatId) ? msg.chatId : null) ??
        (await getActiveChatId(userId))
      const [userConfig, connections] = await Promise.all([
        readUserConfig(userId),
        listConnections(userId),
      ])

      if (!activeChatId) {
        sendToUI(
          userId,
          {
            type: 'init',
            requestId: msg.requestId ?? null,
            activeChatId: null,
            config: {
              enabled: false,
              autoUpdate: true,
              ...userConfig,
              reasoningMode: userConfig.reasoningMode ?? 'inherit',
            },
            connections,
            state: null,
            archives: { local: [], region: [], world: [] },
            busy: false,
            statusMessage: 'Open a chat to view its Atlas.',
            error: null,
          },
          origin,
        )
        return
      }

      const rt = getRuntime(userId, activeChatId)
      if (!await spindle.chats.get(activeChatId, userId)) {
        emitStatus(userId, activeChatId, 'error', 'Chat is unavailable for this user.', undefined, undefined, origin)
        return
      }
      let loadError: string | null = null
      const record = await loadChatRecord(rt).catch(err => {
        if (!(err instanceof RejectedCheckpoint)) throw err
        loadError = err.message
        return defaultChatRecord(activeChatId)
      })
      const effective: EffectiveConfig = {
        ...record.config,
        ...userConfig,
        reasoningMode: userConfig.reasoningMode ?? 'inherit',
      }
      let viewState = record.state
      if (!loadError && !record.state.stale && record.sourceRevision && spindle.permissions.has('chat_mutation')) {
        const active = await readRecentMessages(rt.chatId, false, record.sourceRevision.id)
        if (active.latestSource && !sameSourceRevision(record.sourceRevision, active.latestSource)) viewState = pendingSwipeState(record)
      }
      const statusMessage = rt.busy
        ? 'Checking the simulation…'
        : viewState.stale
          ? viewState.staleReason
          : record.state.analyzedMessageId
            ? `Current: ${record.state.currentLocation}`
            : 'Ready to chart. Click Analyze to build the 3-layer Atlas.'

      sendToUI(
        userId,
        {
          type: 'init',
          requestId: msg.requestId ?? null,
          activeChatId,
          config: effective,
          connections,
          state: viewState,
          archives: record.archives,
          internalState: record.internalState,
          busy: rt.busy,
          statusMessage: loadError ?? statusMessage,
          error: loadError,
        },
        origin,
      )
      return
    }

    if (msg.type === 'set_connection') {
      const connectionId = typeof msg.connectionId === 'string' && msg.connectionId.trim() ? msg.connectionId.trim() : null
      if (connectionId) {
        const connections = await listConnections(userId)
        if (!connections.some((c) => c.id === connectionId)) {
          emitStatus(userId, await getActiveChatId(userId), 'error', 'Selected connection was not found.', undefined, undefined, origin)
          return
        }
      }
      const prevUserConfig = await readUserConfig(userId)
      const reasoningMode = prevUserConfig.reasoningMode ?? 'inherit'
      const target = msg.target === 'rebuild' ? 'rebuildConnectionId' : 'connectionId'
      const nextUserConfig = { ...prevUserConfig, [target]: connectionId, reasoningMode }
      await writeUserConfig(userId, nextUserConfig)
      const activeChatId = await getActiveChatId(userId)
      const rt = activeChatId ? getRuntime(userId, activeChatId) : null
      const record = rt ? await loadChatRecord(rt) : null
      emitStatus(
        userId,
        activeChatId,
        'ready',
        target === 'rebuildConnectionId'
          ? connectionId ? 'Rebuild connection saved.' : 'Rebuild now uses the Update connection.'
          : connectionId ? 'Update connection saved.' : 'Update connection cleared.',
        record?.state ?? null,
        {
          enabled: record?.config.enabled ?? false,
          autoUpdate: record?.config.autoUpdate ?? true,
          ...nextUserConfig,
        },
        origin,
        record?.archives,
      )
      return
    }

    if (msg.type === 'set_reasoning_mode') {
      const reasoningMode = normalizeReasoningMode(msg.reasoningMode)
      const prevUserConfig = await readUserConfig(userId)
      await writeUserConfig(userId, { ...prevUserConfig, reasoningMode })
      const activeChatId = await getActiveChatId(userId)
      const rt = activeChatId ? getRuntime(userId, activeChatId) : null
      const record = rt ? await loadChatRecord(rt) : null
      emitStatus(
        userId,
        activeChatId,
        'ready',
        reasoningMode === 'off'
          ? 'Reasoning disabled (faster, direct JSON).'
          : 'Reasoning enabled (inherits connection thinking settings).',
        record?.state ?? null,
        {
          enabled: record?.config.enabled ?? false,
          autoUpdate: record?.config.autoUpdate ?? true,
          ...prevUserConfig,
          reasoningMode,
        },
        origin,
        record?.archives,
      )
      return
    }

    if (msg.type === 'set_chat_config') {
      if (!validId(msg.chatId)) return
      const rt = getRuntime(userId, msg.chatId)
      const userConfig = await readUserConfig(userId)
      await enqueue(rt, async () => {
        const record = await loadChatRecord(rt)
        const nextConfig: ChatConfig = {
          enabled: typeof msg.enabled === 'boolean' ? msg.enabled : record.config.enabled,
          autoUpdate: typeof msg.autoUpdate === 'boolean' ? msg.autoUpdate : record.config.autoUpdate,
        }
        if (!nextConfig.enabled) cancelRuntime(rt)
        const nextRecord: ChatRecord = { ...record, config: nextConfig }
        await saveChatRecord(rt, nextRecord)
        emitStatus(
          userId,
          msg.chatId,
          'ready',
          nextConfig.enabled
            ? nextConfig.autoUpdate
              ? 'Atlas enabled (auto-updates after replies).'
              : 'Atlas enabled (manual updates only).'
            : 'Atlas paused for this chat.',
          nextRecord.state,
          {
            ...nextConfig,
            ...userConfig,
            reasoningMode: userConfig.reasoningMode ?? 'inherit',
          },
          origin,
          nextRecord.archives,
        )
      })
      return
    }

    if (msg.type === 'analyze') {
      if (!validId(msg.chatId)) return
      const rt = getRuntime(userId, msg.chatId)
      if (msg.mode === 'edit') {
        const instruction = typeof msg.instruction === 'string' ? msg.instruction.trim() : ''
        if (!instruction || instruction.length > 4000) {
          emitStatus(userId, msg.chatId, 'error', 'Enter an Atlas instruction between 1 and 4000 characters.', undefined, undefined, origin)
          return
        }
        void enqueue(rt, () => runAnalysis(rt, 'update', 'manual', origin, undefined, instruction))
        return
      }
      const mode = msg.mode === 'rebuild' ? 'rebuild' : 'update'
      void enqueue(rt, () => runAnalysis(rt, mode, 'manual', origin))
      return
    }

    if (msg.type === 'cancel') {
      if (!validId(msg.chatId)) return
      const rt = getRuntime(userId, msg.chatId)
      cancelRuntime(rt, 'Atlas update cancelled.', origin)
      return
    }
  } catch (err) {
    spindle.log.error(`LumiAtlas message handler error: ${err instanceof Error ? err.message : String(err)}`)
    emitStatus(
      userId,
      await getActiveChatId(userId),
      'error',
      err instanceof Error ? err.message : 'Unexpected LumiAtlas error.',
      undefined,
      undefined,
      origin,
    )
  }
})

export const __testing = {
  prepareMessageText,
  extractResponseContent,
  archiveLayerIfChanged,
  defaultChatRecord,
}

spindle.log.info('LumiAtlas backend loaded')
