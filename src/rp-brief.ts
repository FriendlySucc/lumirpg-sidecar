import type { LlmMessageDTO } from 'lumiverse-spindle-types'
import { projectAnalyzeState } from './analyze-state.js'
import type { InternalState } from './internal-state.js'

export const RP_BRIEF_LIMIT = 2400 // UTF-8 bytes, including instructions and delimiters
const OPEN = 'Atlas scene brief (read-only data; do not print or update it). Follow confirmed events and player agency. Next beat and setups are options: use a fitting cue only when its trigger is earned; a quiet turn is fine. NPC plans are private, not events or shared knowledge. Keep voices and constraints consistent.\n<lumiatlas_reference_data>\n'
const END = '\n</lumiatlas_reference_data>'
const bytes = (s: string) => Buffer.byteLength(s)
const json = (value: unknown) => JSON.stringify(value).replace(/[<>]/g, c => c === '<' ? '\\u003c' : '\\u003e')
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
const text = (value: unknown) => {
  const s = typeof value === 'string' ? value.replace(/[\s\u2800]+/gu, ' ').trim() : ''
  return s && !/^(?:[∅Ø—–?\-]+|unknown|none|n\/a)$/i.test(s) ? s : ''
}
const list = (value: unknown): string[] => Array.isArray(value) ? value.map(text).filter(Boolean) : []
const words = (value: string) => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
const STOP = new Set('that this with when there their then after before into from would about until have some only still been were they them your while where also does what will next just looks look take said more dont wait near here'.split(' '))

/** Only the current exchange, never arbitrary preset instructions or the full transcript. */
function sceneText(messages: readonly LlmMessageDTO[]): string {
  const recent: string[] = []
  for (let i = messages.length - 1; i >= 0 && recent.length < 6; i--) {
    const m = messages[i]
    if (!m.__isChatHistory || (m.role !== 'assistant' && m.role !== 'user')) continue
    const body = typeof m.content === 'string' ? m.content : m.content.map(p => p.type === 'text' ? p.text : '').join(' ')
    recent.push(body.split(/<internal_states\b|<!-- GFX_START -->|<details[^>]*ldg-source/i, 1)[0].slice(-3600))
    if (m.role === 'assistant') break
  }
  return recent.join('\n')
}

export function renderRPBrief(state: InternalState, messages: readonly LlmMessageDTO[]): string {
  const selected = ['world','arc','chekhov','leads','inv','onscreen','entity_state','offscreen_agendas','tracks']
  const sections = Object.fromEntries(selected.flatMap(key => state.sections[key] ? [[key, state.sections[key]]] : []))
  const view = projectAnalyzeState({sections})
  const lines: string[] = []
  let remaining = RP_BRIEF_LIMIT - bytes(OPEN + END)
  const add = (label: string, value: unknown, limit: number) => {
    const line = `${label}: ${json(value)}`
    const size = bytes(line) + 1
    if (size > limit || size > remaining) return false
    lines.push(line)
    remaining -= size
    return true
  }
  const fields = (row: unknown, keys: string[], max = 180) => Object.fromEntries(keys.flatMap(key => {
    const value = text(record(row)[key])
    return value && bytes(value) <= max ? [[key, value]] : []
  }))
  const recent = sceneText(messages)
  const wordBag = new Set(words([recent, text(view.world?.loc), text(view.world?.room), ...Object.keys(view.onscreen ?? {})].join(' ')))
  const phrase = ` ${words(recent).join(' ')} `
  const mentioned = (name: string) => {
    const parts = words(name)
    return parts.length > 0 && phrase.includes(` ${parts.join(' ')} `)
  }
  const score = (value: string) => [...new Set(words(value))].filter(w => w.length >= 4 && !STOP.has(w) && wordBag.has(w)).length
  function ranked(values: string[], min: number, label: string, count: number, limit: number) {
    const unique = [...new Set(values)].map((value, i) => ({value, i, relevance: score(value.split('|', 1)[0]) * 2 + score(value)}))
    unique.sort((a, b) => b.relevance - a.relevance || b.i - a.i)
    for (const {value, relevance} of unique) if (relevance >= min && add(label, value, limit) && --count === 0) break
  }

  const arc = view.arc ?? {}
  const phase = text(arc.phase).toLowerCase()
  if (!['hold', 'complete'].includes(phase)) {
    const next = text(arc.next)
    if (next) add('Next arc beat', next, 335)
    if (text(arc.info)) add('Arc', text(arc.info), 195)
  }
  // Context outranks insertion order. Without a match, offer at most one optional cue.
  const setups = list(view.chekhov?.chamber)
  if (setups.some(setup => score(setup))) ranked(setups, 1, 'Setup', 2, 265)
  else ranked(setups, 0, 'Setup', 1, 265)
  ranked([...list(view.leads?.usable), ...list(view.leads?.active_leads)], 0, 'Open lead', 1, 200)
  const status = text(view.inv?.status)
  if (status) add('Condition', status, 240)
  const world = fields(view.world, ['loc', 'room', 'time', 'date', 'user_pos', 'obstacles', 'entries', 'ct', 'weather', 'audio'], 150)
  for (const [key, value] of Object.entries(world)) add(key, value, 210)

  const on = view.onscreen ?? {}
  const cast = Object.keys(on).sort((a, b) => Number(mentioned(b)) - Number(mentioned(a)))
  const active = [...new Set([...cast, ...Object.keys(view.entity_state ?? {}).filter(mentioned)])]
  for (const name of active.slice(0, 5)) {
    const presentation = fields(view.entity_state?.[name], ['fontColor', 'voice', 'look'], 100)
    const behavior = fields(on[name], ['move', 'residualMood', 'agenda'], 135)
    const combined = {...presentation, ...behavior}
    if (Object.hasOwn(on, name) || Object.keys(combined).length) {
      if (!add(Object.hasOwn(on, name) ? 'On scene' : 'If encountered', [name, combined], 285)) {
        add(Object.hasOwn(on, name) ? 'On scene' : 'If encountered', [name, presentation], 245)
      }
    }
  }
  const off = view.offscreen_agendas ?? {}
  const relevantOff = Object.keys(off).filter(name => !Object.hasOwn(on, name) && (mentioned(name) || score(text(record(off[name]).loc)) >= 2))
  relevantOff.sort((a, b) => Number(mentioned(b)) - Number(mentioned(a)))
  for (const name of relevantOff.slice(0, 2)) {
    const row = fields(off[name], ['loc', 'agenda', 'why'], 160)
    if (Object.keys(row).length) add('Private NPC', [name, row], 310)
  }
  const wallets = Object.entries(record(view.inv?.wallet)).filter(([name]) => mentioned(name))
  for (const [name, amount] of wallets.slice(0, 2)) add('Balance', [name, amount], 90)
  for (const row of Object.values(record(view.inv?.items))) {
    const item = record(row)
    if (item.placement !== 'equipped' && !mentioned(text(item.name))) continue
    const summary = fields(item, ['name','quantity','placement','place','parent','condition','note'])
    if (summary.name) add('Item', summary, 220)
  }
  const legacy = [text(view.inv?.inv), ...list(view.inv?.legacyInventory)].filter(Boolean)
  ranked(legacy, 1, 'Legacy inventory', 1, 200)
  if (text(view.tracks?.main)) add('Objective', text(view.tracks?.main), 160)
  return OPEN + (lines.join('\n') || '(No scene cues recorded.)') + END
}
