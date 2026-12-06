import { createHash } from 'node:crypto'
import {
  cleanText, extractJsonObject,
  emptyAtlasState,
} from './geometry.js'
import { branchLedger, migrateLastInternalState, applyStateDelta, isEmptySection, sectionRoot, type InternalState } from './internal-state.js'
import { projectAnalyzeState, validateOffscreenAgendas, applyAnalyzeFields, applyAnalyzeState, onscreenThoughts, validateInventorySection } from './analyze-state.js'
import { summarizeTurn } from './turn-recap.js'
import { applyMapDelta } from './map-delta.js'
import { sameMapZone } from './map-identity.js'
import { assessGeneration, isReplacementGeneration, sameSourceRevision, type GenerationStart } from './generation-policy.js'
import { buildRebuildPrompt, extractUnifiedDelta, REBUILD_SYSTEM_PROMPT } from './unified-prompt.js'
import { needsStagedRebuild, REBUILD_PROTOCOL, runRebuildPipeline, SMALL_REBUILD_TOKENS, type Reconstruction } from './rebuild-pipeline.js'
import { buildLedgerStage } from './rebuild-ledger.js'
import { applyAnalyzeMap } from './analyze-map.js'
import { CATCHUP_NOTICE, HISTORY_NOTICE, lightEvidence, LIGHT_SYSTEM_PROMPT, prepareLightRebuild, readStoryWindow, reconcileLightLedger, rememberStory, matchesCommittedStory, validateLightMaps } from './light-rebuild.js'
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
  diskRevision?: {v2: string; legacy?: string}
  commitChecked?: boolean
  commitInFlight?: boolean
  commitRecovery?: Promise<void>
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

interface PendingCommit {
  version: 1
  before: DiskChat | null
  beforeHash: string
  candidateHash: string
}

function commitPath(chatId: string): string {
  return `lumi-atlas-v2/rebuild-commits/${chatId}.json`
}

function diskHash(value: DiskChat | null): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

async function recoverPendingCommit(rt: ChatRuntime): Promise<void> {
  const storage = spindle.userStorage
  const marker = commitPath(rt.chatId)
  const entry = typeof storage.exists === 'function'
    ? await storage.exists(marker,rt.userId) ? await storage.getJson<PendingCommit>(marker,{userId:rt.userId}) : null
    : await storage.getJson<PendingCommit | null>(marker,{userId:rt.userId,fallback:null})
  if (entry === null) return
  if (entry?.version !== 1 || !/^[a-f0-9]{64}$/.test(entry.candidateHash) ||
      !Object.hasOwn(entry,'before') || typeof entry.beforeHash !== 'string' || diskHash(entry.before) !== entry.beforeHash) {
    throw new Error('Invalid pending Atlas commit; refusing to read an unverified save.')
  }
  const path = chatRecordPath(rt.chatId)
  const current = await readDiskChat(path,rt.userId)
  if (current !== null && diskHash(current) === entry.candidateHash) {
    if (entry.before) await writeRebuildJson(rt,path,entry.before)
    else await storage.delete(path,rt.userId)
  } else if (diskHash(current) !== diskHash(entry.before)) {
    throw new Error('Atlas checkpoint changed outside the pending commit; refusing to overwrite it.')
  }
  if (diskHash(await readDiskChat(path,rt.userId)) !== diskHash(entry.before)) {
    throw new Error('Could not confirm restoration of the previous Atlas.')
  }
  await storage.delete(marker,rt.userId)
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

function playerPinName(state: AtlasState): string | undefined {
  for (const layer of Object.values(state.maps)) {
    for (const tile of layer.tiles) {
      const player = tile?.pins?.find(pin => pin?.isPlayer && pin.name)
      if (player) return player.name
    }
  }
}

function latestPlayerName(source: readonly StoryRevision[]): string | undefined {
  return [...source].reverse().find(row => row.role === 'user' && row.name?.trim())?.name?.trim()
}

async function loadChatRecord(rt: ChatRuntime): Promise<ChatRecord> {
  if (rt.commitInFlight) {
    // Readers may continue using the last committed in-memory record. They
    // must never open the on-disk candidate or roll back a live writer.
    if (rt.record) return rt.record
    throw new Error('Atlas commit is being verified; try again shortly.')
  }
  if (!rt.commitChecked) {
    const pending = rt.commitRecovery ??= recoverPendingCommit(rt)
    try {
      await pending
      rt.commitChecked = true
    } finally {
      if (rt.commitRecovery === pending) rt.commitRecovery = undefined
    }
  }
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
          : onscreenThoughts(raw.schema === 2 ? decodeStoredState(raw.internalState) : applyStateDelta(raw.internalState, {}), playerPinName(s)),
        sourceRevision: raw.sourceRevision,
        processedGenerationId: raw.processedGenerationId,
        storyWindow: readStoryWindow(raw.storyWindow, raw.sourceRevision),
        lightBlocked: raw.lightBlocked === true || undefined,
        lightReconciled: raw.lightReconciled === true || undefined,
      }
      const previous = raw.previousTurn
      if (raw.schema === 2 && previous && previous.targetId === s.analyzedMessageId &&
          previous.state?.chatId === rt.chatId && previous.state.version === 1 && !previous.state.stale &&
          previous.state.analyzedMessageId !== previous.targetId && /^[a-f0-9]{64}$/.test(previous.inputHash) &&
          (['local','region','world'] as const).every(scale => validCheckpointLayer(previous.state.maps?.[scale], scale) &&
            Array.isArray(previous.archives?.[scale]) && previous.archives[scale].every(layer => validCheckpointLayer(layer, scale))) && validChartedZones(previous.state)) {
        try { record.previousTurn = {...previous, internalState: onscreenThoughts(decodeStoredState(previous.internalState), playerPinName(previous.state))} }
        catch { spindle.log.warn('LumiAtlas: invalid swipe checkpoint; the current save is unaffected.') }
      }
      const veto = await spindle.userStorage.getJson<{v2:string;legacy:string} | null>(`lumi-atlas-v2/repair-veto/${rt.chatId}.json`,{userId:rt.userId,fallback:null})
      if (veto?.v2 === diskHash(v2) && (v2 !== null || veto.legacy === diskHash(raw))) {
        record.state = {...record.state,stale:true,staleReason:HISTORY_NOTICE}
      }
      rt.diskRevision = {v2:diskHash(v2), ...(v2 === null ? {legacy:diskHash(raw)} : {})}
      rt.record = record
      return record
    }
  } catch (err) {
    spindle.log.warn(`LumiAtlas: failed loading record for ${rt.chatId}: ${err instanceof Error ? err.message : String(err)}`)
    if (checkpointRead) throw new RejectedCheckpoint(v2)
    throw new Error('Could not read the saved Atlas; no changes were made.')
  }
  const fresh = defaultChatRecord(rt.chatId)
  rt.diskRevision = {v2:diskHash(null),legacy:diskHash(null)}
  rt.record = fresh
  return fresh
}

// On hosts with storage.move, publish a complete sibling file by rename instead
// of truncating the old checkpoint while the replacement is being written.
async function writeRebuildJson(rt: ChatRuntime, path: string, value: unknown): Promise<void> {
  const storage = spindle.userStorage
  const options = {userId:rt.userId,indent:0}
  if (typeof storage.move !== 'function') return storage.setJson(path,value,options)
  const pending = `${path}.pending`
  try {
    await storage.setJson(pending,value,options)
    await storage.move(pending,path,rt.userId)
  } catch (err) {
    await storage.delete(pending,rt.userId).catch(() => {})
    throw err
  }
}

function encodeChatRecord(record: ChatRecord): DiskChat {
  const {internalState, previousTurn, ...rest} = record
  return { ...rest, schema:2, ...(internalState ? {internalState:encodeStoredState(internalState)} : {}),
    ...(previousTurn ? {previousTurn: {...previousTurn, internalState:encodeStoredState(previousTurn.internalState)}} : {}) }
}

async function saveChatRecord(rt: ChatRuntime, record: ChatRecord): Promise<void> {
  const encoded = encodeChatRecord(record)
  await spindle.userStorage.setJson(chatRecordPath(rt.chatId),encoded,{userId:rt.userId,indent:0})
  rt.diskRevision = {v2:diskHash(encoded)}
  rt.record = record
}

async function commitReconstruction(rt: ChatRuntime, next: ChatRecord, before: DiskChat | null,
  verify: () => Promise<boolean>, draftPath?: string): Promise<boolean> {
  const candidate = encodeChatRecord(next)
  const marker = commitPath(rt.chatId)
  const path = chatRecordPath(rt.chatId)
  const entry: PendingCommit = {version:1,before,beforeHash:diskHash(before),candidateHash:diskHash(candidate)}
  rt.commitInFlight = true
  rt.commitChecked = false
  try {
    // Persist the previous bytes before touching the live path. On any restart
    // before verification finishes, the marker makes the candidate uncommitted.
    await writeRebuildJson(rt,marker,entry)
    const durable = await spindle.userStorage.getJson<PendingCommit>(marker,{userId:rt.userId})
    if (JSON.stringify(durable) !== JSON.stringify(entry)) throw new Error('Could not verify the Atlas commit journal.')
    if (!await verify()) {
      await recoverPendingCommit(rt)
      rt.commitChecked = true
      return false
    }
    if (diskHash(await readDiskChat(path,rt.userId)) !== entry.beforeHash) throw new Error('Saved Atlas changed before publication.')
    await writeRebuildJson(rt,path,candidate)
    if (diskHash(await readDiskChat(path,rt.userId)) !== entry.candidateHash) throw new Error('Could not verify the Atlas candidate on disk.')
    if (!await verify()) {
      await recoverPendingCommit(rt)
      rt.commitChecked = true
      return false
    }
    if (draftPath) await spindle.userStorage.delete(draftPath,rt.userId).catch(() => {
      spindle.log.warn('LumiAtlas: could not clear a completed Rebuild draft.')
    })
    await spindle.userStorage.delete(marker,rt.userId)
    // Closing the journal is another host I/O boundary. Re-arm recovery
    // before restoring if final verification fails.
    let confirmed = false
    try {
      confirmed = await verify()
    } finally {
      if (!confirmed) {
        await writeRebuildJson(rt,marker,entry)
        await recoverPendingCommit(rt)
        rt.commitChecked = true
      }
    }
    if (!confirmed) return false
    rt.diskRevision = {v2:entry.candidateHash}
    rt.record = next
    rt.commitChecked = true
    return true
  } finally {
    rt.commitInFlight = false
  }
}


async function persistLightFailure(rt: ChatRuntime, before: {v2: DiskChat | null; legacy: DiskChat | null} | null, reason: string): Promise<void> {
  if (!before || (!before.v2 && !before.legacy)) return
  // A separate veto is bound to the exact seed bytes. Never rewrite a possibly
  // externally replaced checkpoint just to mark it stale.
  await writeRebuildJson(rt,`lumi-atlas-v2/repair-veto/${rt.chatId}.json`,
    {v2:diskHash(before.v2),legacy:diskHash(before.legacy)})
  rt.record = undefined
  spindle.log.warn(`LumiAtlas: ${reason}`)
}

type HostProfile = Awaited<ReturnType<typeof spindle.connections.list>>[number]
const profileRevisions = new WeakMap<ConnectionOption, {routing: string; bound: string | null}>()

function resumeProfile(profile: HostProfile): {routing: string; bound: string | null} | null {
  const meta = profile.metadata ?? {}
  if (!profile.model?.trim() || !profile.provider?.trim() || !Number.isFinite(profile.updated_at) ||
      profile.provider === 'model_roulette' || meta.connection_roulette) return null
  let endpoint = ''
  if (typeof profile.api_url !== 'string') return null
  if (profile.api_url) {
    try {
      const url = new URL(profile.api_url)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
      endpoint = url.origin + url.pathname
    } catch { return null }
  }
  // Complex provider options can change dispatch and may contain private data.
  // Do not persist them, or reuse a draft when these options apply.
  if ([meta.openrouter, meta.nanogpt].some(v => v && typeof v === 'object' && Object.keys(v).length)) return null
  const routing = JSON.stringify([profile.id,profile.updated_at,profile.provider,profile.model,profile.preset_id,endpoint,
    meta.use_responses_api === true,meta.use_subscription_api === true,meta.use_coding_plan_endpoint === true,
    ...[meta.vertex_region,meta.region,meta.bedrock_endpoint].map(v => typeof v === 'string' && /^[a-z0-9-]{1,40}$/i.test(v) ? v : null),
    typeof meta.thinkingBudget === 'number' && Number.isFinite(meta.thinkingBudget) ? meta.thinkingBudget : null])
  const asObject = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : {}
  const raw = asObject(asObject(meta.reasoningBindings).settings)
  const bound = profile.reasoning_bindings?.settings as (NonNullable<HostProfile['reasoning_bindings']>['settings'] & {clearThinking?: boolean; replayThoughtSignatures?: boolean}) | undefined
  const safeBound = !bound || typeof bound.apiReasoning !== 'boolean' || asObject(raw.customBody).enabled ? null : JSON.stringify([
    bound.apiReasoning, bound.reasoningEffort, bound.thinkingDisplay, bound.clearThinking, bound.replayThoughtSignatures,
  ])
  return {routing, bound:safeBound}
}

function reconstructionProfile(profile: ConnectionOption, mode: EffectiveConfig['reasoningMode']): string | null {
  const revision = profileRevisions.get(profile)
  if (!revision || (mode !== 'off' && revision.bound === null)) return null
  return createHash('sha256').update(JSON.stringify([revision.routing, mode === 'off' ? 'off' : revision.bound])).digest('hex')
}

async function listConnections(userId: string): Promise<ConnectionOption[]> {
  if (!spindle.permissions.has('generation')) return []
  try {
    const list = await spindle.connections.list(userId)
    if (!Array.isArray(list)) return []
    return list
      .filter((c) => c && typeof c.id === 'string' && c.id)
      .map((c) => {
        const option = {
          id: c.id,
          name: cleanText(c.name, 80) || c.id,
          model: cleanText(c.model, 80),
          provider: cleanText(c.provider, 40),
        }
        const revision = resumeProfile(c)
        if (revision) profileRevisions.set(option, revision)
        return option
      })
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
    .replace(/<details\b(?=[^>]*\bclass\s*=\s*(?:"[^"]*\bldg-source\b[^"]*"|'[^']*\bldg-source\b[^']*'))[^>]*>[\s\S]*?<\/details\s*>/gi, '')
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

/** Use the RP-owned snapshot verbatim: its totals already include this reply's transactions. */
function updateLedgerFromReplies(state: InternalState, sources: readonly StoryRevision[]): InternalState {
  const ledger = branchLedger(sources)
  if (ledger === undefined || ledger === state.ledger) return state
  if (ledger !== null) return {...state, ledger}
  if (state.ledger === undefined) return state
  const {ledger: _invalid, ...withoutLedger} = state
  return withoutLedger
}

function recordedTurn(state?: InternalState): string | undefined {
  const xml = state?.sections.world
  if (!xml) return undefined
  const ct = projectAnalyzeState({sections:{world:xml}}).world.ct
  return typeof ct === 'string' ? ct.trim() || undefined : undefined
}

/** Count the selected branch, using an explicit legacy counter as an offset. */
function branchTurn(source: readonly StoryRevision[], record?: ChatRecord): string {
  let later = 0
  for (let i = source.length - 1; i >= 0; i--) {
    const row = source[i]
    if (row.role !== 'assistant') continue
    let anchor = record?.sourceRevision && sameSourceRevision(record.sourceRevision,row) && !record.state.stale
      ? recordedTurn(record.internalState) : undefined
    if (anchor === undefined && row.content.includes('<internal_states')) {
      try { anchor = recordedTurn(migrateLastInternalState([row])) } catch { /* Malformed legacy markup is not an anchor. */ }
    }
    if (anchor && /^\d+$/.test(anchor) && Number.isSafeInteger(Number(anchor) + later)) return String(Number(anchor) + later)
    if (anchor && !later) return anchor
    if (prepareMessageText(row.content)) later++
  }
  return String(later)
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
    const message = `Sidecar did not finish the patch (${reason}). Previous Atlas kept.`
    if (/^(length|max_tokens|max_output_tokens)$/i.test(reason)) throw new IncompleteRebuildOutput(message)
    throw new Error(message)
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

function hasAtlasContent(state: InternalState | undefined, map: AtlasState): boolean {
  return Object.entries(state?.sections ?? {}).some(([name, xml]) => {
    if (isEmptySection(xml,name)) return false
    const children = sectionRoot(xml,name).children
    return name !== 'world' || children.length !== 1 || children[0].name !== 'ct'
  }) ||
    Object.values(map.maps).some(layer => layer.tiles.length > 0) || Boolean(map.chartedZones?.length)
}

function applyRebuildProposal({state:seedState,map:baseMap}: Reconstruction,
  parsed: ReturnType<typeof extractUnifiedDelta>, staged = false): Reconstruction {
  if (staged) {
    const state = applyAnalyzeState(seedState,parsed.statePatch)
    if ('offscreen_agendas' in parsed.statePatch || state.sections.offscreen_agendas !== seedState.sections.offscreen_agendas) validateOffscreenAgendas(state, seedState)
    return {state,map:applyAnalyzeMap(baseMap,parsed.mapPatch)}
  }
  const { inv, locations, arc, chekhov, ...rest } = parsed.statePatch
  let nextInternalState = applyStateDelta(seedState, rest)
  for (const [key, value] of Object.entries({arc, chekhov})) {
    if (value === undefined) continue
    const sparse = value && typeof value === 'object' && !Array.isArray(value) &&
      !['ops','operations'].some(op => Object.hasOwn(value, op))
    nextInternalState = sparse ? applyAnalyzeFields(nextInternalState, {[key]:value}) : applyStateDelta(nextInternalState, {[key]:value})
  }
  if (locations !== undefined) {
    const legacy = typeof locations === 'string' || (locations && typeof locations === 'object' &&
      ['ops', 'operations'].some(key => Object.hasOwn(locations, key)))
    nextInternalState = legacy ? applyStateDelta(nextInternalState, {locations}) : applyAnalyzeFields(nextInternalState, {locations})
  }
  if (inv !== undefined) {
    if (inv && typeof inv === 'object' && !Array.isArray(inv) && !Object.keys(inv).some(key => ['fields', 'ops', 'operations'].includes(key))) {
      nextInternalState = applyAnalyzeFields(nextInternalState, {inv})
    } else {
      const before = nextInternalState.sections.inv
      nextInternalState = applyStateDelta(nextInternalState, {inv})
      const after = nextInternalState.sections.inv
      if (after && after !== before) validateInventorySection(after, false)
    }
  }
  return {state:nextInternalState,map:applyMapDelta(baseMap, parsed.mapPatch)}
}

async function finishCompactRebuild(raw: string, seed: Reconstruction,
  repair: (scope: string, reason: string) => Promise<string>, player?: string | null): Promise<Reconstruction & {chars: number}> {
  const proposal = extractUnifiedDelta(raw)
  let draft = seed
  let chars = raw.length
  const rejected: {part: 'statePatch'|'mapPatch'; key: string; reason: string}[] = []
  const patch = (part: 'statePatch'|'mapPatch', key: string, value: unknown) => ({
    statePatch: part === 'statePatch' ? {[key]:value} : {},
    mapPatch: part === 'mapPatch' ? {[key]:value} : {},
  })
  for (const part of ['statePatch','mapPatch'] as const) {
    // Apply the active map before validating inactive zones against its ID.
    const keys = part === 'statePatch' ? Object.keys(proposal[part]) : ['local','region','world','localZones'].filter(key => Object.hasOwn(proposal[part],key))
    for (const key of keys) {
      try { draft = applyRebuildProposal(draft, patch(part,key,proposal[part][key])) }
      catch (err) { rejected.push({part,key,reason:err instanceof Error ? err.message : String(err)}) }
    }
  }
  if (rejected.length) {
    const scope = rejected.map(({part,key}) => `${part}.${key}`).join(', ')
    const replacement = await repair(scope, rejected.map(x => `${x.part}.${x.key}: ${x.reason}`).join('; '))
    chars += replacement.length
    const corrected = extractUnifiedDelta(replacement)
    for (const {part,key} of rejected) {
      if (!Object.hasOwn(corrected[part],key)) throw new Error(`Rebuild repair omitted ${part}.${key}. Previous Atlas kept.`)
      const next = applyRebuildProposal(draft,patch(part,key,corrected[part][key]))
      const changed = part === 'statePatch'
        ? next.state.sections[key] !== draft.state.sections[key] && Boolean(next.state.sections[key] && !isEmptySection(next.state.sections[key],key))
        : JSON.stringify(next.map) !== JSON.stringify(draft.map)
      if (!changed) throw new Error(`Rebuild repair emptied ${part}.${key}. Previous Atlas kept.`)
      draft = next
    }
  }
  if (draft.map.chartedZones?.some(zone => zone.id === draft.map.maps.local.id)) throw new Error('Active map duplicates an inactive local plan. Previous Atlas kept.')
  validateOffscreenAgendas(draft.state, seed.state)
  return {...draft,state:onscreenThoughts(draft.state, player),chars}
}

function rebuildDraftPath(chatId: string, prefix: boolean): string {
  return `lumi-atlas-v2/rebuild-drafts/${prefix ? 'prefix/' : ''}${chatId}.json`
}

class IncompleteRebuildOutput extends Error {}

function rebuildOutputLimited(error: unknown): boolean {
  return error instanceof IncompleteRebuildOutput || (error instanceof Error && /context[_ -](?:length|window)|too many (?:input )?tokens|prompt (?:is )?too long|response did not contain valid JSON|stream ended before completion/i.test(error.message))
}

async function runAnalysis(
  rt: ChatRuntime,
  mode: 'update' | 'light' | 'rebuild',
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
  let light = mode === 'light'
  let lightCommitted = false
  let loadedDiskSnapshot: {v2: DiskChat | null; legacy: DiskChat | null} | null = null

  try {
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
    const loadedDiskRevision = rt.diskRevision
    loadedDiskSnapshot = mode === 'light' ? {v2:await readDiskChat(chatRecordPath(rt.chatId),rt.userId),
      legacy:await readDiskChat(`${STORAGE_ROOT}/chats/${rt.chatId}.json`,rt.userId)} : null
    if (loadedDiskSnapshot && (!loadedDiskRevision || diskHash(loadedDiskSnapshot.v2) !== loadedDiskRevision.v2 ||
        (loadedDiskRevision.legacy !== undefined && diskHash(loadedDiskSnapshot.legacy) !== loadedDiskRevision.legacy))) {
      loadedDiskSnapshot = null
      rt.record = undefined
      throw new Error('Saved Atlas changed after loading. Refresh before Light Rebuild.')
    }
    const effectiveConfig: EffectiveConfig = {
      ...record.config,
      ...userConfig,
      reasoningMode: userConfig.reasoningMode ?? 'inherit',
    }

    if (trigger === 'auto' && (!record.config.enabled || !record.config.autoUpdate)) return

    // Empty sections alone do not make a saved chat uninitialized.
    if (light && (!record.internalState || !record.state.analyzedMessageId)) {
      throw new Error('No saved Atlas to repair. Use Analyze for the first build.')
    }
    heavy = heavy || !record.internalState || !record.state.analyzedMessageId
    const chatMeta = await spindle.chats.get(rt.chatId, rt.userId)
    if (!chatMeta) throw new Error('Chat is unavailable for this user.')
    if ((!expected && rt.generation) || myEpoch !== rt.epoch) {
      if (trigger === 'manual') emitStatus(rt.userId, rt.chatId, 'idle', 'Wait for the current RP reply to finish before analyzing.', record.state, effectiveConfig, origin)
      return
    }
    if (record.state.stale && mode === 'update') {
      emitStatus(rt.userId, rt.chatId, 'stale', record.state.staleReason || 'Chat history diverged. Try Light Rebuild.', record.state, effectiveConfig, origin, record.archives, record.internalState)
      return
    }
    const editing = editInstruction !== undefined
    if (editing && heavy) throw new Error('Analyze or Rebuild this chat before requesting an Atlas edit.')
    // Only legacy checkpoints missing a counter need a full branch read for
    // their next Analyze. The model still receives just the new exchange.
    const repairCounter = !editing && !heavy && !light && recordedTurn(record.internalState) === undefined
    let fullRead = heavy || light || repairCounter
    let history = await readRecentMessages(rt.chatId, fullRead, expected?.messageId)
    if (!heavy && history.tailMayBePartial && turnStart(history.sources) === 0) {
      fullRead = true // e.g. many hidden messages or several consecutive user actions
      history = await readRecentMessages(rt.chatId, true, expected?.messageId)
    }
    let {latestSource, sources} = history
    if (light && latestSource?.role === 'user') {
      let end = sources.length
      while (end && sources[end - 1].role !== 'assistant') end--
      const tip = sources[end - 1]
      if (tip) {
        history = await readRecentMessages(rt.chatId, true, tip.id)
        latestSource = history.latestSource
        sources = history.sources
      } else latestSource = undefined
    }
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
    if (replacement && record.storyWindow && !light) {
      const verified = fullRead ? sources : (await readRecentMessages(rt.chatId,true,latestSource.id)).sources
      if (!matchesCommittedStory(record, verified, true)) {
        await markStale(rt,HISTORY_NOTICE,origin)
        return
      }
      sources = verified
      fullRead = true
    }
    if (!editing && !heavy && !light && record.lightReconciled && !replacement && record.sourceRevision?.id === latestSource.id &&
        !sameSourceRevision(record.sourceRevision, latestSource)) {
      light = true
      fullRead = true
      history = await readRecentMessages(rt.chatId, true, latestSource.id)
      if (!history.latestSource || !sameSourceRevision(latestSource, history.latestSource)) return
      sources = history.sources
    }
    let repair = light ? lightEvidence(record, sources) : undefined
    if (light && replacement && repair?.onlyTipChanged) {
      light = false
      repair = undefined
    }
    if (light) replacement = undefined
    if (repair?.before.length) fallbackState = {...record.state,stale:true,staleReason:HISTORY_NOTICE}
    const needsSwipeRecovery = Boolean(!editing && !heavy && !light && !record.previousTurn && record.sourceRevision &&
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
    if (!editing && !heavy && !light && record.sourceRevision && sameSourceRevision(record.sourceRevision, latestSource)) {
      let note = 'This reply has already been analyzed; no model call needed.'
      let internalState = record.internalState
      if (trigger === 'manual' && internalState) {
        // An older build may have missed an awakening before the recent tail.
        // Only this explicit repair reads back further; regular turns stay bounded.
        let ledgerSources = sources
        if (!fullRead && history.tailMayBePartial && branchLedger(sources) === undefined) {
          const entire = await readRecentMessages(rt.chatId,true)
          if (myEpoch !== rt.epoch || rt.generation || !entire.latestSource || !sameSourceRevision(latestSource,entire.latestSource)) return
          ledgerSources = entire.sources
          fullRead = true
        }
        const synced = updateLedgerFromReplies(internalState, ledgerSources)
        if (synced !== internalState) {
          const before = await readDiskChat(chatRecordPath(rt.chatId),rt.userId)
          const verify = async () => {
            const latest = await readRecentMessages(rt.chatId,fullRead)
            return myEpoch === rt.epoch && !rt.generation && sameStoryInput(ledgerSources,latest.sources)
          }
          if (!await commitReconstruction(rt,{...record,internalState:synced},before,verify)) {
            emitStatus(rt.userId, rt.chatId, 'idle', 'The chat changed during Ledger sync. No changes saved; Analyze the selected reply to retry.', fallbackState, effectiveConfig, origin)
            return
          }
          internalState = synced
          note = 'Ledger synced from this chat; no model call needed.'
        }
      }
      if (trigger === 'manual' || expected?.source) emitStatus(rt.userId, rt.chatId, 'ready', note, record.state, effectiveConfig, origin, record.archives, internalState)
      return
    }
    if (!spindle.permissions.has('generation')) {
      if (trigger === 'manual') emitStatus(rt.userId, rt.chatId, 'error', 'Grant the "generation" permission in Extensions to analyze maps.', fallbackState, undefined, origin)
      return
    }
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
    if ((!expected && rt.generation) || myEpoch !== rt.epoch) return
    const start = heavy || light ? 0 : turnStart(sources)
    if (!editing && !heavy && !light && !replacement && !needsSwipeRecovery) {
      const prior = sources[start - 1]
      if (!prior || prior.id !== record.state.analyzedMessageId || (record.sourceRevision && !sameSourceRevision(record.sourceRevision, prior))) {
        const tip = record.sourceRevision
        const anchored = tip && (sources.find(row => row.id === tip.id) ??
          (history.tailMayBePartial ? (await readRecentMessages(rt.chatId, true, tip.id)).latestSource : undefined))
        await markStale(rt, tip && anchored && sameSourceRevision(tip, anchored) ? CATCHUP_NOTICE : HISTORY_NOTICE, origin)
        return
      }
    }
    const messages = light ? [] : promptMessages((recoverySource ?? sources).slice(recoverySource ? turnStart(recoverySource) : start))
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
    const name = background?.personaName || latestPlayerName(sources) || playerPinName(baseMap)
    if (!light) seedState = onscreenThoughts(seedState, name)
    if (!editing && !heavy && !light && !recoverySource) {
      seedState = updateLedgerFromReplies(seedState, sources.slice(0,start))
      if (replacement && seedState.ledger !== replacement.internalState.ledger) replacement = {...replacement,internalState:seedState}
    }
    if (repairCounter && !recoverySource && recordedTurn(seedState) === undefined) {
      seedState = applyAnalyzeState(seedState,{world:{ct:branchTurn(sources.slice(0,start),record)}})
    }
    let update = repair ? prepareLightRebuild(baseMap, seedState, promptMessages(repair.before),
      promptMessages(repair.unchanged ? sources.slice(turnStart(sources)) : repair.current),
      repair.anchor && !repair.unchanged ? promptMessages([repair.anchor]) : [], repair.unchanged)
      : editing ? prepareAtlasEdit(editInstruction, baseMap, seedState) : heavy || recoverySource ? null : prepareAnalyze(messages, baseMap, seedState)
    let userPrompt = update?.prompt ?? ''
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
      editing ? `Applying your Atlas instruction with ${chosen.name}…` : light ? `Light Rebuild · comparing the saved Atlas and changed context with ${chosen.name}…` : heavy ? `Building the Atlas from ${messages.length} story messages${loreStatus} with ${chosen.name}…` : `Checking the newest turn with ${chosen.name}…`,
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

    let usedDraft: string | undefined
    const currentRebuildConnection = async (id: string): Promise<ConnectionOption> => {
      const profile = (await listConnections(rt.userId)).find(c => c.id === id)
      if (!profile) throw new Error('Selected Rebuild connection is unavailable. Previous Atlas kept.')
      return profile
    }
    const reconstruct = async (profile: ConnectionOption, input: PromptMessage[], seed: Reconstruction,
      source: readonly StoryRevision[], player: string | null | undefined, context: string,
      priorSize = 0, prefix = false): Promise<Reconstruction & {chars: number}> => {
      const check = () => {
        if (activeController.signal.aborted || myEpoch !== rt.epoch) throw new DOMException('Rebuild cancelled', 'AbortError')
      }
      const progress = (message: string) => emitStatus(rt.userId, rt.chatId, 'updating', message,
        fallbackState, effectiveConfig, origin, record.archives, record.internalState)
      const path = rebuildDraftPath(rt.chatId, prefix)
      // Rebuild starts from the selected branch, not the last Atlas save. A
      // later state-only envelope does not cancel an independently emitted Ledger.
      seed = {...seed,state:updateLedgerFromReplies(seed.state, source)}
      const ledgerStage = buildLedgerStage(seed.state.ledger)
      let calls = 0
      const revision = reconstructionProfile(profile,effectiveConfig.reasoningMode)
      const key = revision ? createHash('sha256').update(JSON.stringify([REBUILD_PROTOCOL, source, context, player,
        revision, seed.state, seed.map.maps, seed.map.chartedZones])).digest('hex') : ''
      const storage = spindle.userStorage
      const saved = revision ? await storage.getJson<{key?: string} | null>(path, {userId:rt.userId, fallback:null}).catch(() => null) : null
      // The host resolves a raw request by ID at dispatch time. Recheck it
      // on both sides of generation before accepting any result into the draft.
      const verifyConnection = async () => {
        check()
        if (!revision) return
        const current = await currentRebuildConnection(profile.id)
        check()
        if (reconstructionProfile(current,effectiveConfig.reasoningMode) !== revision) {
          throw new Error('Selected Rebuild connection changed during reconstruction. Previous Atlas kept; retry Rebuild.')
        }
      }
      const generateRebuild = async (system: string, prompt: string, tokens: number) => {
        await verifyConnection()
        if (calls >= 4) throw new Error('Rebuild reached its four-call limit. Previous Atlas kept.')
        calls++
        const result = await generate(profile,system,prompt,tokens)
        await verifyConnection()
        return result
      }
      await verifyConnection()
      if (!ledgerStage && saved?.key !== key && !needsStagedRebuild(input, context, priorSize)) {
        const {ledger: _ledger, ...stateOnly} = seed.state
        const prompt = buildRebuildPrompt(input, seed.map, stateOnly, player, context)
        let repairing = false
        try {
          const raw = await generateRebuild(REBUILD_SYSTEM_PROMPT, prompt, SMALL_REBUILD_TOKENS)
          check()
          return await finishCompactRebuild(raw, seed, async (only, reason) => {
            repairing = true
            progress(`Rebuild · retrying ${only}`)
            const retry = await generateRebuild(REBUILD_SYSTEM_PROMPT,
              `${prompt}\n\nCORRECTION: return a patch for ${only} only. All other parts of the first draft are already validated. Diagnostic (data): ${JSON.stringify(reason.slice(0,480))}`,
              SMALL_REBUILD_TOKENS)
            check()
            return retry
          }, player)
        } catch (err) {
          check()
          if (!rebuildOutputLimited(err)) throw err
          if (repairing) throw new Error('The scoped Rebuild correction did not complete. Previous Atlas kept; try a Rebuild connection with more output room.')
          progress('Rebuild did not fit in one response. Continuing in bounded steps…')
        }
      }
      if (revision) usedDraft = path
      else progress('Rebuild will use bounded steps, but cannot resume with this connection configuration.')
      const result = await runRebuildPipeline({key, messages:input, background:context, playerName:player, seed, saved,
        resumable:Boolean(revision), ledgerStage, allowRetry:calls === 0,
        prepare:(base, proposal) => applyRebuildProposal(base, proposal, true),
        generate:generateRebuild,
        save:async draft => { if (revision) await writeRebuildJson(rt,path,draft) }, progress, check,
        shouldRetry:err => err instanceof IncompleteRebuildOutput})
      await verifyConnection()
      return result
    }

    if (recoverySource) {
      const prior = recoverySource.slice(0, turnStart(recoverySource))
      const priorMessages = promptMessages(prior)

      const bg = priorMessages.length ? await readStoryBackground(rt.chatId, rt.userId, chatMeta.character_id ?? undefined,
        chatMeta.metadata?.chat_world_book_ids, () => activeController.signal.aborted || myEpoch !== rt.epoch, true) : null
      if (activeController.signal.aborted || myEpoch !== rt.epoch) return
      const profile = priorMessages.length ? await currentRebuildConnection(userConfig.rebuildConnectionId ?? chosen.id) : null
      const revision = profile ? reconstructionProfile(profile,effectiveConfig.reasoningMode) : 'no-generation'
      const prefixHash = revision ? createHash('sha256').update(JSON.stringify([
        REBUILD_PROTOCOL, recoverySource.slice(0,-1), revision, bg?.personaName, bg?.context,
      ])).digest('hex') : null
      const cached = rt.swipeRecovery
      if (prefixHash && cached?.targetId === latestSource.id && cached.prefixHash === prefixHash) {
        replacement = cached.base
      } else {
        let rebuilt = {state:blankInternalState(),map:emptyAtlasState(rt.chatId)}
        if (profile && bg) {
          emitStatus(rt.userId, rt.chatId, 'updating', 'Restoring the checkpoint before this reply (one time)…', fallbackState, effectiveConfig, origin)
          const result = await reconstruct(profile,priorMessages,rebuilt,prior,bg.personaName,bg.context,0,true)
          rebuilt = {state:result.state,map:result.map}
        }
        if (activeController.signal.aborted || myEpoch !== rt.epoch) return
        const savedCt = recordedTurn(record.internalState)
        const priorCt = savedCt && /^\d+$/.test(savedCt) && Number.isSafeInteger(Number(savedCt)) && Number(savedCt) > 0
          ? String(Number(savedCt) - 1) : branchTurn(prior,record)
        replacement = {targetId:latestSource.id,inputHash:turnInputHash(recoverySource),
          state:{...rebuilt.map, analyzedMessageId:prior.at(-1)?.id ?? null},
          archives:{local:[],region:[],world:[]},internalState:applyAnalyzeState(rebuilt.state,{world:{ct:priorCt}})}
      }
      const selected = await readRecentMessages(rt.chatId, true, latestSource.id)
      if (prefixHash && selected.latestSource?.id === latestSource.id && sameStoryInput(recoverySource.slice(0,-1), selected.sources.slice(0,-1))) {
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
    let nextInternalState: InternalState
    let patchedAtlas: AtlasState
    let outputChars: number
    let noStoryChanges = false
    if (update) {
      const content = await generate(chosen, light ? LIGHT_SYSTEM_PROMPT : editing ? EDIT_SYSTEM_PROMPT : ANALYZE_SYSTEM_PROMPT,
        userPrompt, light || editing ? 8192 : 16384)
      if (activeController.signal.aborted || myEpoch !== rt.epoch) return
      if (light) {
        const proposal = extractJsonObject(content)
        if (proposal.needsFullRebuild === true && Object.keys(proposal).length === 1) {
          throw new Error('The changed facts cannot be safely patched. Previous Atlas kept; use Full Rebuild if you want to reconstruct this branch.')
        }
      }
      const next = finishAnalyze(content, baseMap, seedState, update.nextCt, name, light)
      validateOffscreenAgendas(next.state, seedState, editing || light)
      if (repair) validateLightMaps(baseMap, next.map)
      // All endings of an already committed reply share its turn, including
      // legacy zero or annotated counters that have no numeric predecessor.
      const sameTurn = replacement && record.sourceRevision?.id === latestSource.id ? recordedTurn(record.internalState) : undefined
      nextInternalState = sameTurn !== undefined && recordedTurn(next.state) !== sameTurn
        ? applyAnalyzeState(next.state,{world:{ct:sameTurn}}) : next.state
      if (repair) {
        const oldCt = recordedTurn(record.internalState)
        const count = (rows: readonly StoryRevision[]) => rows.filter(row => row.role === 'assistant' && prepareMessageText(row.content)).length
        const delta = count(repair.current) - count(repair.before)
        if (delta || oldCt === undefined) {
          const ct = oldCt && /^\d+$/.test(oldCt) && Number.isSafeInteger(Number(oldCt) + delta) && Number(oldCt) + delta >= 0
            ? String(Number(oldCt) + delta) : branchTurn(sources)
          if (ct !== oldCt) nextInternalState = applyAnalyzeFields(nextInternalState,{world:{ct}})
        }
        nextInternalState = reconcileLightLedger(nextInternalState, repair, sources)
      } else if (!editing) {
        const completed = recoverySource ?? sources
        nextInternalState = updateLedgerFromReplies(nextInternalState, completed.slice(turnStart(completed)))
      }
      patchedAtlas = next.map
      noStoryChanges = repair
        ? JSON.stringify(nextInternalState) === JSON.stringify(seedState) && JSON.stringify(patchedAtlas) === JSON.stringify(baseMap)
        : next.noStoryChanges && nextInternalState.ledger === record.internalState?.ledger
      outputChars = content.length
    } else {
      const profile = await currentRebuildConnection(chosen.id)
      const next = await reconstruct(profile,messages,{state:seedState,map:baseMap},sources,name,background?.context ?? '',
        JSON.stringify([record.internalState?.sections,record.state.maps,record.state.chartedZones]).length)
      if (activeController.signal.aborted || myEpoch !== rt.epoch) return
      if (!hasAtlasContent(next.state,next.map) && hasAtlasContent(record.internalState,record.state)) {
        // A finished but unusable journal must not replay the same empty draft forever.
        if (usedDraft) await spindle.userStorage.delete(usedDraft,rt.userId)
        throw new Error('Rebuild returned an empty reconstruction. Previous Atlas kept.')
      }
      nextInternalState = applyAnalyzeState(next.state,{world:{ct:branchTurn(sources,record)}})
      patchedAtlas = next.map
      outputChars = next.chars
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
      storyWindow: editing ? record.storyWindow : repair
        ? rememberStory(sources.slice(repair.verifiedFrom), repair.verifiedFrom === 0 && record.storyWindow?.prefixDigest !== undefined)
        : rememberStory(recoverySource ?? sources, heavy && fullRead, record.storyWindow),
      lightBlocked: editing ? record.lightBlocked : undefined,
      lightReconciled: editing ? record.lightReconciled : light || undefined,
      previousTurn: editing || (repair?.unchanged && noStoryChanges && !record.state.stale) ? record.previousTurn : replacement ?? (!heavy && !light ? {
        targetId: latestSource.id, inputHash: turnInputHash(sources), state: record.state,
        archives: record.archives, internalState: seedState,
      } : undefined),
    }

    if (controller.signal.aborted || myEpoch !== rt.epoch) return
    let latest = await readRecentMessages(rt.chatId, fullRead, editing ? undefined : latestSource.id)
    if (!heavy && latest.tailMayBePartial && turnStart(latest.sources) === 0) latest = await readRecentMessages(rt.chatId, true, editing ? undefined : latestSource.id)
    const verifyStart = heavy || light ? 0 : Math.max(0, turnStart(latest.sources) - 1)
    if (recoverySource ? !sameStoryInput(recoverySource, latest.sources) :
        !sameStoryInput(sources.slice(Math.max(0, start - 1)), latest.sources.slice(verifyStart))) {
      if (editing || light) throw new Error(`The chat changed during the ${light ? 'Light Rebuild' : 'Atlas edit'}. No changes saved; try again.`)
      const reason = 'The transcript changed during simulation. Previous Atlas kept; try Light Rebuild to reconcile.'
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
    const current = await readDiskChat(chatRecordPath(rt.chatId),rt.userId)
    if (repair && (!loadedDiskSnapshot || diskHash(current) !== diskHash(loadedDiskSnapshot.v2) ||
        diskHash(await readDiskChat(`${STORAGE_ROOT}/chats/${rt.chatId}.json`,rt.userId)) !== diskHash(loadedDiskSnapshot.legacy))) {
      rt.record = undefined
      throw new Error('Saved Atlas changed during Light Rebuild. Refresh before retrying.')
    }
    if (recovery && JSON.stringify(current) !== JSON.stringify(recovery.current)) {
      throw new Error('Saved Atlas changed during recovery. Previous Atlas kept.')
    }
    if (recoverySource) {
      // Recovery reconstructs rather than copies the old ending's state. Keep
      // the original on disk in case it held Atlas-only corrections.
      encodeStoredState(nextInternalState)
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
    }
    if (controller.signal.aborted || myEpoch !== rt.epoch) return
    try {
      const matchSource = async () => {
        const checked = recoverySource ?? sources
        const through = editing ? undefined : latestSource.id
        let selection = await readRecentMessages(rt.chatId,fullRead,through)
        // A normal append can shift the host's tail without changing the
        // completed reply. Restore the sampled window with an anchored read.
        if (!editing && !fullRead && selection.sources.length < checked.length) selection = await readRecentMessages(rt.chatId,true,through)
        const selected = fullRead || editing ? selection.sources : selection.sources.slice(-checked.length)
        return !activeController.signal.aborted && myEpoch === rt.epoch && (!(editing || light) || !rt.generation) && sameStoryInput(checked,selected)
      }
      // Source freshness, not whether a field changed, governs publication.
      if (!await commitReconstruction(rt,nextRecord,current,matchSource,usedDraft)) {
        if (light) await persistLightFailure(rt,loadedDiskSnapshot,'Light Rebuild evidence changed during publication.')
        emitStatus(rt.userId, rt.chatId, 'idle', editing
          ? 'The chat changed during the Atlas edit. No edit was saved.'
          : `The selected reply changed while saving. Previous Atlas kept; use ${heavy ? 'Full Rebuild' : light ? 'Light Rebuild' : 'Analyze'} to retry.`, fallbackState, effectiveConfig, origin)
        return
      }
      lightCommitted = light
      rt.swipeRecovery = undefined
    } catch {
      rt.record = undefined
      throw new Error('Simulation save could not be confirmed. Refresh before retrying.')
    }
    if (controller.signal.aborted || myEpoch !== rt.epoch) {
      // The queued history event checks the just-written source. A replacement
      // generation can still reuse that source's pre-turn checkpoint.
      if (!nextRecord.previousTurn) await markStale(rt, HISTORY_NOTICE, origin)
      return
    }

    const counts = `${nextState.maps.local.tiles.length} local · ${nextState.maps.region.tiles.length} region · ${nextState.maps.world.tiles.length} world`
    emitStatus(
      rt.userId,
      rt.chatId,
      'ready',
      `${editing ? 'Atlas edit saved' : light ? noStoryChanges ? 'Light Rebuild complete — no story patch needed' : 'Light Rebuild saved targeted changes' : heavy ? `Atlas built from ${messages.length} story messages${loreStatus} (${counts})` : noStoryChanges ? 'Turn checked — no story changes' : 'Turn changes saved'} · ${((Date.now() - startedAt) / 1000).toFixed(1)}s · ${outputChars} JSON chars.`,
      nextState,
      effectiveConfig,
      origin,
      nextRecord.archives,
      nextRecord.internalState,
    )
  } catch (err) {
    if (light && !lightCommitted) await persistLightFailure(rt,loadedDiskSnapshot,err instanceof Error ? err.message : String(err)).catch(() => {})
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

async function markStale(rt: ChatRuntime, reason: string, origin?: Origin, blockLight = false): Promise<void> {
  const record = await loadChatRecord(rt)
  if (!record.state.analyzedMessageId) return
  if (record.state.stale && record.state.staleReason === reason && (!blockLight || record.lightBlocked)) return
  const next: ChatRecord = {
    ...record,
    lightBlocked: record.lightBlocked || blockLight || undefined,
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
        void enqueue(rt, () => markStale(rt, HISTORY_NOTICE, eventOrigin(payload)))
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
        const record = await loadChatRecord(rt)
        const mode = record.state.stale && record.storyWindow ? 'light' : 'update'
        await runAnalysis(rt, mode, 'auto', active.sessionId ? { sessionId: active.sessionId } : undefined,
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
        snapshot = onscreenThoughts(base.internalState, latestPlayerName(history.sources))
        atlas = base.state
      } else if (record.sourceRevision && spindle.permissions.has('chat_mutation')) {
        const active = await readRecentMessages(rt.chatId, false, record.sourceRevision.id)
        if (!active.latestSource || !sameSourceRevision(record.sourceRevision, active.latestSource)) return messages
        snapshot = onscreenThoughts(snapshot, latestPlayerName(active.sources))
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
  if (record.lightReconciled && record.storyWindow) {
    const through = await readRecentMessages(rt.chatId,true,analyzedId)
    if (matchesCommittedStory(record,through.sources)) return
  }

  if (eventName === 'MESSAGE_DELETED') {
    let analyzedIntact: boolean
    if (record.storyWindow) {
      const through = await readRecentMessages(rt.chatId, true, analyzedId)
      try {
        analyzedIntact = Boolean(record.storyWindow.prefixDigest || (msgId && through.sources.some(row => row.id === msgId))) &&
          lightEvidence(record, through.sources, false).unchanged
      } catch { analyzedIntact = false }
    } else {
      analyzedIntact = analyzedIdx >= 0 &&
        (!record.sourceRevision || sameSourceRevision(record.sourceRevision, sources[analyzedIdx])) &&
        totalRead >= record.state.analyzedMessageCount
    }
    if (analyzedIntact) return
    const outsideUnverified = Boolean(record.storyWindow && !record.storyWindow.prefixDigest &&
      (!msgId || !record.storyWindow.rows.some(row => row.id === msgId)))
    cancelRuntime(rt)
    await markStale(rt, HISTORY_NOTICE, eventOrigin(payload), outsideUnverified)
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
      await markStale(rt, HISTORY_NOTICE, eventOrigin(payload))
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
          eventIdx === sources.length - 1 && !rt.generation && record.config.enabled && record.config.autoUpdate && prepareMessageText(sources[eventIdx].content)) {
        await runAnalysis(rt, record.state.stale && record.storyWindow ? 'light' : 'update', 'auto', eventOrigin(payload),
          {messageId:sources[eventIdx].id, source:sources[eventIdx]})
      }
      return
    }
    // If a normal generation is actively running and payload omitted messageId, ignore until GENERATION_ENDED
    if (!msgId && rt.generation && (rt.generation.start.generationType === undefined || rt.generation.start.generationType === 'normal')) return
  } else if (msgId && sources.some((s) => s.id === msgId)) {
    // Analyzed message is older than the recent tail, while the edited message is in the recent tail (newer)
    return
  }

  // An event outside an unverified legacy prefix cannot be certified by an
  // unchanged tip. Keep that distinction when choosing a repair path.
  const outsideUnverified = Boolean(record.storyWindow && !record.storyWindow.prefixDigest &&
    (!msgId || !record.storyWindow.rows.some(row => row.id === msgId)))
  cancelRuntime(rt)
  await markStale(rt, HISTORY_NOTICE, eventOrigin(payload), outsideUnverified)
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
      let viewInternal = record.internalState
      if (!loadError && !record.state.stale && record.sourceRevision && spindle.permissions.has('chat_mutation')) {
        const active = await readRecentMessages(rt.chatId, false, record.sourceRevision.id)
        if (active.latestSource && !sameSourceRevision(record.sourceRevision, active.latestSource)) viewState = pendingSwipeState(record)
        if (viewInternal) viewInternal = onscreenThoughts(viewInternal, latestPlayerName(active.sources))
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
          internalState: viewInternal,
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
      const mode = msg.mode === 'rebuild' || msg.mode === 'light' ? msg.mode : 'update'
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
