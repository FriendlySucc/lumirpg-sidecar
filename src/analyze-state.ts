import {
  applyStateDelta, decodeText, escapeText, isEmptySection, onlyKeys, plainObject, RECORDS, SCALAR_FIELDS, sectionRoot,
  SECTION_CONTAINERS, SECTION_SCALAR_CHILDREN, STATE_SECTIONS, type InternalState, type XmlNode,
} from './internal-state.js'
import { INVENTORY_FORMAT, ITEM_FIELDS, ITEM_CATEGORIES, ITEM_PLACEMENTS } from './inventory-contract.js'

import { OFFSCREEN_FORMAT, missingAgendaFields } from './offscreen-agenda.js'
import { CHEKHOV_MOVE_FORMAT } from './story-simulation.js'

type Json = string | null | Json[] | View
interface View { [key: string]: Json }

function direct(parent: XmlNode | undefined, tag: string): XmlNode[] {
  return parent?.children.filter(child => child.name === tag) ?? []
}

function single(parent: XmlNode | undefined, tag: string): XmlNode | undefined {
  const matches = direct(parent, tag)
  if (matches.length > 1) throw new Error(`Ambiguous ${parent!.name}.${tag}`)
  return matches[0]
}

const MARKUP = /<(?:[A-Za-z_:][\w.:\-]*(?=[\s/>]|$)|[!/?])/
const INVALID_XML_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u

function plainText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.replace(/\u2800/g, ' ').trim() || MARKUP.test(value) || INVALID_XML_CHAR.test(value)) {
    throw new Error(`Expected nonblank plain text in ${label}`)
  }
  return value
}

// Like plainObject, insist on JSON data properties before accessing any item.
function jsonArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1) throw new Error(`Invalid ${label} array`)
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, i)
    if (!d?.enumerable || !('value' in d)) throw new Error(`Invalid ${label} item`)
  }
  return value
}

interface TextRun { start: number; end: number; value: string; cdata: boolean }

// Input is already parsed/validated. Work only inside a childless element. Never
// flatten descendant text, or decode entities inside comments/CDATA as markup.
function textRuns(xml: string, node: XmlNode): TextRun[] {
  const runs: TextRun[] = []
  const inner = xml.slice(node.openEnd, node.closeStart)
  for (const match of inner.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|[^<]+/g)) {
    if (match[0].startsWith('<!--')) continue
    const cdata = match[1] !== undefined
    const start = node.openEnd + match.index! + (cdata ? 9 : 0)
    const raw = cdata ? match[1] : match[0]
    runs.push({ start, end: start + raw.length, value: cdata ? raw : decodeText(raw), cdata })
  }
  return runs
}

function scalar(xml: string, node: XmlNode): string | undefined {
  if (node.children.length) return undefined
  const value = textRuns(xml, node).map(run => run.value).join('')
  return MARKUP.test(value) ? undefined : value
}

// Keep original entity spellings in unchanged ends of the affected text run.
// Compare characters, not UTF-16 offsets: one numeric reference can be astral.
function replaceText(raw: string, value: string): string {
  if (!/[&>]/.test(raw)) return escapeText(value)
  const old = raw.match(/&[^;]+;|./gsu) ?? []
  const next = [...value]
  const equal = (a: string, b: string) => (a[0] === '&' ? decodeText(a) : a) === b
  let begin = 0, end = old.length, nextEnd = next.length
  while (begin < end && begin < nextEnd && equal(old[begin], next[begin])) begin++
  while (end > begin && nextEnd > begin && equal(old[end - 1], next[nextEnd - 1])) { end--; nextEnd-- }
  return (old.slice(0, begin).join('') + escapeText(next.slice(begin, nextEnd).join('')) + old.slice(end).join('')).replaceAll(']]>', ']]&gt;')
}

function readFields(xml: string, parent: XmlNode, fields: readonly string[]): View {
  const out: View = {}
  for (const key of fields) {
    const node = single(parent, key)
    const value = node && scalar(xml, node)
    if (value !== undefined) out[key] = value
  }
  return out
}

function element(tag: string, body: string): string {
  return `<${tag}>${body}</${tag}>`
}

function expand(xml: string, node: XmlNode, body: string): string {
  return xml.slice(node.start, node.openEnd - 2) + '>' + body + `</${node.name}>`
}

/** Compose direct-child splices against original offsets, never serialized XML. */
class Children {
  readonly replacements = new Map<XmlNode, string>()
  added = ''

  constructor(readonly xml: string, readonly tag: string, readonly node?: XmlNode) {}

  render(): string {
    const { xml, node, added } = this
    if (!node) return added ? element(this.tag, added) : ''
    if (!added && !this.replacements.size) return xml.slice(node.start, node.end)
    if (node.selfClosing) return expand(xml, node, added)
    // The off-screen root has a separate read-only projection of its prose.
    if (added && !node.children.length && node.name !== 'state:offscreen_agendas') {
      const text = scalar(xml, node)?.replace(/\u2800/g, ' ').trim()
      if (text === undefined || !['', '∅', 'Ø', '—', '-'].includes(text)) throw new Error(`Cannot hide legacy text in ${node.name}`)
    }
    let pos = node.start
    let result = ''
    for (const child of node.children) {
      const value = this.replacements.get(child)
      if (value === undefined) continue
      result += xml.slice(pos, child.start) + value
      pos = child.end
    }
    return result + xml.slice(pos, node.closeStart) + added + xml.slice(node.closeStart, node.end)
  }
}

function writeFields(parent: Children, patch: unknown, allowed: readonly string[]): void {
  const fields = plainObject(patch, parent.tag)
  onlyKeys(fields, allowed, parent.tag)
  for (const [key, value] of Object.entries(fields)) {
    setLeaf(parent, single(parent.node, key), key, value)
  }
}

function setLeaf(parent: Children, node: XmlNode | undefined, key: string, raw: unknown): void {
  const label = `${parent.tag}.${key}`
  const value = plainText(raw, label)
  if (!node) { parent.added += element(key, escapeText(value)); return }
  if (node.children.length) throw new Error(`Non-scalar ${label}`)
  const xml = parent.xml
  const runs = textRuns(xml, node)
  const old = runs.map(r => r.value).join('')
  if (MARKUP.test(old)) throw new Error(`Opaque text in ${label}`)
  if (old === value) return
  if (node.selfClosing) { parent.replacements.set(node, expand(xml, node, escapeText(value))); return }

  // A comment/CDATA boundary belongs to the source. Only change a single run
  // if all other runs can remain exactly where they are, without guessing.
  let change: { start: number; end: number; body: string } | undefined
  let offset = 0
  for (const run of runs) {
    const before = old.slice(0, offset)
    offset += run.value.length
    const after = old.slice(offset)
    if (before.length + after.length > value.length || !value.startsWith(before) || !value.endsWith(after)) continue
    if (change) throw new Error(`Ambiguous annotated text in ${label}`)
    const part = value.slice(before.length, value.length - after.length)
    const body = run.cdata ? part.replace(/\]\]>/g, ']]]]><![CDATA[>') : replaceText(xml.slice(run.start, run.end), part)
    change = { start: run.start, end: run.end, body }
  }
  if (!runs.length) change = { start: node.closeStart, end: node.closeStart, body: escapeText(value) }
  if (!change) throw new Error(`Edit crosses an annotation in ${label}`)
  parent.replacements.set(node, xml.slice(node.start, change.start) + change.body + xml.slice(change.end, node.end))
}

type Named = (typeof RECORDS)[string]

const NAMED: Record<string, Named> = { ...RECORDS,
  reputation: { tag: 'ent_rep', identity: 'name', fields: ['score', 'standing', 'note', 'buff'] },
}
const LOCATION_TAGS = ['loc_rend', 'loc_load']
const LOCATION_FIELDS = ['name', 'map_id', 'dim', 'bbox', 'anchor', 'features', 'adj', 'grid', 'occupants', 'exits', 'updated']
const LOCATION_LIST_FIELDS = new Set(['features', 'adj', 'occupants', 'exits'])
export const LOCATION_PATCH_FORMAT = `locations: use {"loc_rend":{"exact id":{"name":"North dock","features":["Ramp","Crane"]}}}; loc_load uses the same keyed format. loc_rend = rendered location; loc_load = loaded location. Use only these two keys for location type. Fields: ${LOCATION_FIELDS.join(' ')}. Use plain text; features, adj, occupants and exits also accept arrays of plain strings. Omit unknown fields and empty lists. Preserve exact IDs; no XML or ops needed for new location updates.`

function normalizeLocations(patch: unknown): Record<string, unknown> {
  const out: Record<string, Record<string, unknown>> = Object.create(null)
  const write = (value: unknown, path: string, group?: string, keyedId?: string) => {
    const row = plainObject(value, path)
    const {id, type, fields, ...flat} = row
    const key = identity(keyedId ?? (typeof id === 'string' ? id : undefined), path)
    if (id !== undefined && id !== key) throw new Error(`Conflicting ${path}.id`)
    let tag = group ?? 'loc_rend'
    if (type !== undefined) {
      const token = typeof type === 'string' ? type.trim().toLowerCase() : ''
      const proposed = token === 'rendered' || token === 'loc_rend' ? 'loc_rend'
        : token === 'loaded' || token === 'loc_load' ? 'loc_load' : null
      if (!proposed || (group && proposed !== group)) throw new Error(`Invalid ${path}.type; expected ${group ?? 'rendered or loaded'}`)
      tag = proposed
    }
    if (fields !== undefined && Object.keys(flat).length) throw new Error(`Use either ${path}.fields or flat fields, not both`)
    const data = fields === undefined ? flat : plainObject(fields, `${path}.fields`)
    onlyKeys(data, LOCATION_FIELDS, path)
    const normalized: Record<string, unknown> = Object.create(null)
    for (const [field, raw] of Object.entries(data)) {
      if (LOCATION_LIST_FIELDS.has(field) && Array.isArray(raw)) {
        const parts = jsonArray(raw, `${path}.${field}`).map((part, i) => plainText(part, `${path}.${field}[${i}]`))
        if (parts.length) normalized[field] = parts.join('; ')
      } else normalized[field] = raw
    }
    const groupRows = out[tag] ??= Object.create(null)
    if (Object.hasOwn(groupRows, key)) throw new Error(`Duplicate identity in locations.${tag}`)
    groupRows[key] = normalized
  }
  if (Array.isArray(patch)) {
    jsonArray(patch, 'locations').forEach((row, i) => write(row, `locations[${i}]`))
  } else {
    const groups = plainObject(patch, 'locations')
    onlyKeys(groups, LOCATION_TAGS, 'locations')
    for (const [tag, entries] of Object.entries(groups)) {
      const path = `locations.${tag}`
      if (Array.isArray(entries)) jsonArray(entries, path).forEach((row, i) => write(row, `${path}[${i}]`, tag))
      else for (const [id, row] of Object.entries(plainObject(entries, path))) write(row, path, tag, id)
    }
  }
  return out
}
const FIELDS = { ...SCALAR_FIELDS, ...SECTION_SCALAR_CHILDREN }

interface List { tag: string; group?: string }
function groups(names: readonly string[], tag: string): Record<string, List> {
  return Object.fromEntries(names.map(group => [group, { group, tag }]))
}
const LISTS: Record<string, Record<string, List>> = {
  tracks: { track: { tag: 'track' }, history: { tag: 'history' } },
  notebook: { ent: { tag: 'ent' }, note: { tag: 'note' } },
  leads: groups(SECTION_CONTAINERS.leads, 'lead'),
  chekhov: groups(SECTION_CONTAINERS.chekhov, 'bullet'),
}

export const ANALYZE_STATE_FORMAT = `statePatch: sparse JSON; omit unchanged keys ({} = no edit). Write nonblank strings, no markup, selectors, container replacements or deletions except as specified for inventory. Omit world.ct (turn counter).
Direct fields (read/write), e.g. {"world":{"user_pos":"By the bench"}}:
${Object.entries(FIELDS).map(([name, fields]) => `${name}: ${fields.join(' ')}`).join('\n')}
${INVENTORY_FORMAT}
Named tables (read/write): exact identity key → changed fields, e.g. {"onscreen":{"Kris Lyons":{"residualMood":"shaken"}}}. New keys with fields add rows. Never trim/rename identities. dam keys A→B; pair keys A↔B.
${Object.entries(NAMED).filter(([name]) => name !== 'entityMem').map(([name, spec]) => `${name}: ${spec.fields.join(' ')}`).join('\n')}
${LOCATION_PATCH_FORMAT}
${OFFSCREEN_FORMAT}
Roster move: destination only, e.g. {"offscreen_agendas":{"Kris Lyons":{"$from":"onscreen","loc":"Inn"}}}; reverse with "$from":"offscreen_agendas". Source must exist, destination absent; moves carry the row.
entityMem: witness → string array; read all visible facts, write only new ones: {"entityMem":{"Ada":["Saw the ferry | T:dawn | V:sight | C:sure"]}}.
The indexed lists below read as arrays. Write an object per indexed list: current 0-based index string → updated item, optional "append" → new items. Never send the array itself. Example: {"leads":{"active_leads":{"1":"Found Ada","append":["Check log"]}},"tracks":{"track":{"append":["Ferry | open"]}}}.
${Object.entries(LISTS).map(([name, lists]) => `${name} lists: ${Object.keys(lists).join(' ')}`).join('\n')}
${CHEKHOV_MOVE_FORMAT}
Only present sections/fields are shown. Opaque legacy list slots are null (do not edit); other unmodeled content is retained privately.`

function identity(value: string | undefined, tag: string): string {
  const key = plainText(value, `${tag} identity`)
  if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error(`Invalid identity in ${tag}`)
  return key
}

function indexRows(xml: string, parent: XmlNode | undefined, spec: Named): Map<string, XmlNode> {
  const rows = new Map<string, XmlNode>()
  for (const row of direct(parent, spec.tag)) {
    const id = single(row, spec.identity)
    const key = identity(id && scalar(xml, id), spec.tag)
    if (rows.has(key)) throw new Error(`Duplicate identity in ${spec.tag}`)
    rows.set(key, row)
  }
  return rows
}

function readNamed(xml: string, parent: XmlNode, spec: Named): View {
  const out: View = Object.create(null)
  for (const [key, row] of indexRows(xml, parent, spec)) {
    out[key] = spec === RECORDS.entityMem
      ? direct(row, 'mem').flatMap(node => scalar(xml, node) ?? [])
      : readFields(xml, row, spec.fields)
  }
  return out
}

function writeNamed(parent: Children, patch: unknown, spec: Named): void {
  const changes = plainObject(patch, parent.tag)
  const rows = indexRows(parent.xml, parent.node, spec)
  for (const [key, change] of Object.entries(changes)) {
    identity(key, spec.tag)
    const node = rows.get(key)
    const row = new Children(parent.xml, spec.tag, node)
    if (spec === RECORDS.entityMem) {
      const seen = new Set(direct(node, 'mem').map(n => scalar(parent.xml, n)))
      for (const item of jsonArray(change, 'entityMem')) {
        const fact = plainText(item, 'entityMem')
        if (seen.has(fact)) continue
        row.added += element('mem', escapeText(fact))
        seen.add(fact)
      }
    } else writeFields(row, change, spec.fields)
    finishRow(parent, row, spec, key)
  }
}

function finishRow(parent: Children, row: Children, spec: Named, key: string): void {
  if (row.node) parent.replacements.set(row.node, row.render())
  else if (row.added) {
    row.added = element(spec.identity, escapeText(key)) + row.added
    parent.added += row.render()
  }
}

const ROSTERS = ['onscreen', 'offscreen_agendas'] as const
type Roster = typeof ROSTERS[number]

/** Both rosters are resolved against the same original snapshot, even in a swap. */
function writeRosters(section: (name: string) => Children, changes: Record<string, unknown>): void {
  const table = (name: Roster) => {
    const root = section(name)
    return { root, spec: NAMED[name], rows: indexRows(root.xml, root.node, NAMED[name]),
      patch: Object.hasOwn(changes, name) ? plainObject(changes[name], name) : {} }
  }
  const tables = { onscreen: table('onscreen'), offscreen_agendas: table('offscreen_agendas') }
  for (const name of ROSTERS) {
    const other = name === 'onscreen' ? 'offscreen_agendas' : 'onscreen'
    const dest = tables[name], source = tables[other]
    for (const [key, raw] of Object.entries(dest.patch)) {
      identity(key, name)
      if (Object.hasOwn(source.patch, key)) throw new Error(`Conflicting roster edits for ${key}`)
      const patch = plainObject(raw, name)
      const from = source.rows.get(key), to = dest.rows.get(key)
      if (!Object.hasOwn(patch, '$from')) {
        if (from) throw new Error(`${key} already belongs to ${other}; use an explicit roster move`)
        const row = new Children(dest.root.xml, dest.spec.tag, to)
        writeFields(row, patch, dest.spec.fields)
        finishRow(dest.root, row, dest.spec, key)
        continue
      }
      const { $from, ...fields } = patch
      if ($from !== other || !from || to) throw new Error(`Invalid roster move to ${name} for ${key}`)
      const row = new Children(source.root.xml, dest.spec.tag, from)
      writeFields(row, fields, dest.spec.fields)
      // Retag only the opening/closing names; the row always contains an identity.
      const xml = row.render(), close = xml.lastIndexOf('</'), tag = dest.spec.tag
      dest.root.added += `<${tag}${xml.slice(from.name.length + 1, close)}</${tag}${xml.slice(close + 2 + from.name.length)}`
      source.root.replacements.set(from, '')
    }
  }
}

const ITEM_SPEC = { tag: 'item', identity: 'id', fields: ITEM_FIELDS }
const BALANCE_SPEC = { tag: 'balance', identity: 'currency', fields: ['amount'] }

/** Text runs between immediate children, never the text of their descendants. */
function directTextRuns(xml: string, node: XmlNode): string[] {
  let start = node.openEnd
  return [...node.children, {start:node.closeStart, end:node.closeStart}].map(child => {
    const text = textRuns(xml, {...node, openEnd:start, closeStart:child.start}).map(run => run.value).join('')
    start = child.end
    return text
  })
}

function offscreenProse(text: string): string {
  return /^\s*[∅Ø—-]?\s*$/u.test(text.replace(/\u2800/g, ' ')) ? '' : text.trim()
}

/** Read-only projection. Neither structured writes nor the prompt's XML copy own these notes. */
export function projectOffscreenNotes(xml?: string): { notes: string[]; rowsXml?: string } {
  if (!xml) return { notes: [] }
  const root = sectionRoot(xml, 'offscreen_agendas')
  const notes = directTextRuns(xml, root).map(offscreenProse).filter(Boolean)
  const rowsXml = notes.length
    ? xml.slice(0, root.openEnd) + root.children.map(row => xml.slice(row.start, row.end)).join('') + xml.slice(root.closeStart)
    : xml
  return { notes, rowsXml }
}

export function offscreenNotesReference(notes: string[]): string {
  return notes.length ? `\nRead-only legacy off-screen notes (do not echo): ${JSON.stringify(notes)}` : ''
}

function inventoryRows(xml: string, root?: XmlNode) {
  const legacy: XmlNode[] = []
  const select = (tag: string, spec: Named) => {
    let selected: XmlNode | undefined
    for (const node of direct(root, tag)) {
      const keys = new Set<string>()
      const table = !directTextRuns(xml, node).some(text => text.replace(/\u2800/g, ' ').trim()) && node.children.every(row => {
        const ids = direct(row, spec.identity)
        const key = ids.length === 1 ? scalar(xml, ids[0]) : undefined
        if (row.name !== spec.tag || !key?.trim() || ['__proto__','constructor','prototype'].includes(key) || keys.has(key)) return false
        keys.add(key)
        return true
      })
      if (table && !selected) selected = node
      else legacy.push(node)
    }
    return selected
  }
  const items = select('items', ITEM_SPEC), wallet = select('wallet', BALANCE_SPEC)
  const rows = indexRows(xml, items, ITEM_SPEC)
  const balances = indexRows(xml, wallet, BALANCE_SPEC)
  return { items, wallet, rows, balances, legacy:legacy.sort((a,b) => a.start - b.start) }
}

function legacyInventoryText(xml: string, node: XmlNode): string[] {
  if (/(?:^|:)(?:ledger|activation|details)$|^ledger:/i.test(node.name)) return []
  if (!node.children.length) {
    const text = scalar(xml, node)?.replace(/\u2800/g, ' ').trim()
    return text ? [text] : []
  }
  // Only read direct text spans, then descend into the already parsed children.
  const content: string[] = []
  for (const [index, segment] of directTextRuns(xml, node).entries()) {
    const text = segment.replace(/\u2800/g, ' ').trim()
    if (text && !MARKUP.test(text)) content.push(text)
    const child = node.children[index]
    if (child) content.push(...legacyInventoryText(xml, child))
  }
  return content
}

function writeInventory(root: Children, raw: unknown): void {
  const patch = plainObject(raw, 'inventory patch')
  const { items, wallet, ...fields } = patch
  writeFields(root, fields, SCALAR_FIELDS.inv)
  if (!Object.hasOwn(patch, 'items') && !Object.hasOwn(patch, 'wallet')) return
  const original = inventoryRows(root.xml, root.node)
  const updateTable = (tag: 'items' | 'wallet', patch: unknown, spec: Named, nodes: Map<string, XmlNode>) => {
    const parent = new Children(root.xml, tag, original[tag])
    for (const [key, raw] of Object.entries(plainObject(patch, `inv.${tag}`))) {
      identity(key, tag)
      if (tag === 'items' && !/^[a-z][a-z0-9-]{0,63}$/.test(key)) throw new Error(`Invalid inventory item ID: ${key}`)
      const node = nodes.get(key)
      if (raw === null) {
        if (!node) throw new Error(`Unknown ${tag} entry: ${key}`)
        parent.replacements.set(node, '')
        continue
      }
      const row = new Children(root.xml, spec.tag, node)
      const change = plainObject(tag === 'wallet' ? {amount: raw} : raw, `inventory entry ${key}`)
      onlyKeys(change, spec.fields, `inventory entry ${key}`)
      if (tag === 'items' && !node) plainText(change.name, `item ${key} name`)
      for (const [field, value] of Object.entries(change)) {
        const old = single(node, field)
        if (tag === 'items' && field !== 'name' && value === '') {
          if (old) {
            if (old.children.length) throw new Error(`Non-scalar item ${key}.${field}`)
            row.replacements.set(old, '')
          }
        } else setLeaf(row, old, field, value)
      }
      finishRow(parent, row, spec, key)
    }
    if (parent.node) root.replacements.set(parent.node, parent.render())
    else root.added += parent.render()
  }
  if (Object.hasOwn(patch, 'items')) updateTable('items', items, ITEM_SPEC, original.rows)
  if (Object.hasOwn(patch, 'wallet')) updateTable('wallet', wallet, BALANCE_SPEC, original.balances)
  const xml = root.render()
  if (!xml) return
  validateInventorySection(xml)
}

export function validateInventorySection(xml: string, allowLegacyTables = true): void {
  const next = inventoryRows(xml, sectionRoot(xml, 'inv'))
  if (!allowLegacyTables && next.legacy.length) throw new Error('Use structured inventory items and balances, not prose tables')
  if (!next.items && !next.wallet) return
  if ((next.items && next.items.children.length !== next.rows.size) ||
      (next.wallet && next.wallet.children.length !== next.balances.size)) throw new Error('Invalid inventory table contents')
  const rows = new Map([...next.rows].map(([id,row]) => [id, readFields(xml, row, ITEM_FIELDS)]))
  for (const [id, row] of rows) {
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error(`Invalid inventory item ID: ${id}`)
    if (next.rows.get(id)!.children.length !== 1 + Object.keys(row).length) throw new Error(`Invalid fields for inventory item ${id}`)
    plainText(row.name, `item ${id} name`)
    if (row.category !== undefined && !ITEM_CATEGORIES.some(c => c === row.category)) throw new Error(`Invalid category for ${id}`)
    if (row.placement !== undefined && !ITEM_PLACEMENTS.some(p => p === row.placement)) throw new Error(`Invalid placement for ${id}`)
    if (row.quantity !== undefined && (typeof row.quantity !== 'string' || !/^[1-9][0-9]*$/.test(row.quantity) || !Number.isSafeInteger(Number(row.quantity)))) throw new Error(`Invalid quantity for ${id}`)
    if (row.parent !== undefined) {
      if (typeof row.parent !== 'string' || rows.get(row.parent)?.category !== 'container' || row.placement !== undefined || row.place !== undefined) throw new Error(`Invalid container for ${id}`)
      const chain = new Set([id])
      let at: Json | undefined = row.parent
      while (typeof at === 'string') {
        if (chain.has(at)) throw new Error(`Inventory container cycle for ${id}`)
        chain.add(at)
        at = rows.get(at)?.parent
      }
    }
  }
  for (const [key, node] of next.balances) {
    const amount = readFields(xml, node, BALANCE_SPEC.fields).amount
    if (node.children.length !== 2 || typeof amount !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amount)) throw new Error(`Invalid wallet amount for ${key}`)
  }
}

function readSection(xml: string, root: XmlNode, name: string): View {
  if (Object.hasOwn(NAMED, name)) return readNamed(xml, root, NAMED[name])
  if (name === 'locations') {
    const out: View = {}
    for (const tag of LOCATION_TAGS) {
      if (direct(root, tag).length) out[tag] = readNamed(xml, root, { tag, identity: 'id', fields: LOCATION_FIELDS })
    }
    return out
  }
  const out = readFields(xml, root, FIELDS[name] ?? [])
  if (name === 'inv') {
    const {items, wallet, legacy} = inventoryRows(xml, root)
    if (items) out.items = readNamed(xml, items, ITEM_SPEC)
    if (wallet) out.wallet = Object.fromEntries(Object.entries(readNamed(xml, wallet, BALANCE_SPEC)).flatMap(([key, row]) =>
      row && typeof row === 'object' && !Array.isArray(row) && typeof row.amount === 'string' ? [[key, row.amount]] : []))
    const notes = legacy.flatMap(node => legacyInventoryText(xml, node))
    if (notes.length) out.legacyInventory = notes
  }
  for (const [key, { tag, group }] of Object.entries(LISTS[name] ?? {})) {
    const container = group ? single(root, group) : root
    const items = direct(container, tag)
    // Null, not filter(): opaque legacy items must not shift the model's indices.
    if (items.length || (group && container)) out[key] = items.map(item => scalar(xml, item) ?? null)
  }
  return out
}

function writeList(root: Children, spec: List, patch: unknown): void {
  const { group, tag } = spec
  const parent = group ? new Children(root.xml, group, single(root.node, group)) : root
  const changes = plainObject(patch, `${parent.tag}.${tag}`)
  const items = direct(parent.node, tag)
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'append') {
      for (const item of jsonArray(value, `${tag} append`)) setLeaf(parent, undefined, tag, item)
    } else {
      if (!/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= items.length) throw new Error(`Invalid index ${key} in ${parent.tag}.${tag}`)
      setLeaf(parent, items[Number(key)], tag, value)
    }
  }
  if (group) {
    if (parent.node) root.replacements.set(parent.node, parent.render())
    else root.added += parent.render()
  }
}

function writeChekhov(root: Children, raw: unknown): void {
  const {move, ...patch} = plainObject(raw, 'chekhov')
  const groups = SECTION_CONTAINERS.chekhov
  onlyKeys(patch, groups, 'chekhov')
  if (move === undefined) {
    for (const [key, value] of Object.entries(patch)) writeList(root, LISTS.chekhov[key], value)
    return
  }
  // All indices address original rows, even when several move at once.
  const editors = Object.fromEntries(groups.map(group => [group, new Children(root.xml, group, single(root.node, group))]))
  for (const [group, rawChanges] of Object.entries(patch)) writeList(editors[group], {tag:'bullet'}, rawChanges)
  for (const value of jsonArray(move, 'chekhov.move')) {
    const entry = plainObject(value, 'chekhov.move entry')
    onlyKeys(entry, ['from','to','index','text'], 'chekhov.move')
    const {from, to, index} = entry
    if (!((from === 'locked' && to === 'chamber') || (from === 'chamber' && to === 'fired'))) throw new Error('Invalid Chekhov transition')
    const src = editors[from], dest = editors[to]
    const row = typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? direct(src.node, 'bullet')[index] : undefined
    if (!row) throw new Error(`Invalid chekhov.${from} index ${String(index)}`)
    if (src.replacements.has(row) || Object.hasOwn(recordListPatch(patch[from]), String(index))) throw new Error(`Conflicting edit to chekhov.${from}[${index}]`)
    const original = scalar(root.xml, row)
    if (original === undefined || !original.trim()) throw new Error(`Opaque Chekhov bullet in ${from}[${index}]`)
    if (Object.hasOwn(entry, 'text')) setLeaf(dest, undefined, 'bullet', entry.text)
    else dest.added += root.xml.slice(row.start, row.end)
    src.replacements.set(row, '')
  }
  for (const editor of Object.values(editors)) {
    if (editor.node) root.replacements.set(editor.node, editor.render())
    else root.added += editor.render()
  }
}

function recordListPatch(value: unknown): Record<string, unknown> {
  return value === undefined ? {} : plainObject(value, 'chekhov list')
}

function writeSection(root: Children, name: string, patch: unknown): void {
  if (name === 'chekhov') return writeChekhov(root, patch)
  if (name === 'inv') return writeInventory(root, patch)
  if (Object.hasOwn(NAMED, name)) return writeNamed(root, patch, NAMED[name])
  if (name === 'locations') {
    for (const [tag, value] of Object.entries(normalizeLocations(patch))) writeNamed(root, value, { tag, identity: 'id', fields: LOCATION_FIELDS })
    return
  }
  const changes = plainObject(patch, name)
  const lists = LISTS[name] ?? {}
  const fields = FIELDS[name] ?? []
  onlyKeys(changes, [...fields, ...Object.keys(lists)], name)
  for (const [key, value] of Object.entries(changes)) {
    if (Object.hasOwn(lists, key)) writeList(root, lists[key], value)
    else setLeaf(root, single(root.node, key), key, value)
  }
}

/** Keep interviews belonging to the final scene roster, preserving each retained XML row. */
export function onscreenThoughts(state: InternalState, player?: string | null): InternalState {
  const xml = state.sections.thoughts
  if (!xml || isEmptySection(xml, 'thoughts')) return state
  function nameOf(source: string, row: XmlNode) {
    const names = direct(row, 'name')
    return names.length === 1 ? scalar(source, names[0]) : undefined
  }
  const roster = state.sections.onscreen
  const present = new Set(roster ? direct(sectionRoot(roster, 'onscreen'), 'ent_on').map(row => nameOf(roster, row)) : [])
  const root = sectionRoot(xml, 'thoughts')
  const rows = direct(root, 'ent_think').filter(row => {
    const name = nameOf(xml, row)
    return name && name !== player && present.has(name)
  })
  const thoughts = xml.slice(0, root.openEnd) + rows.map(row => xml.slice(row.start, row.end)).join('') + xml.slice(root.closeStart)
  return thoughts === xml ? state : {...state, sections:{...state.sections, thoughts}}
}

/** Inspect the merged simulation state, never the sparse proposal alone. */
export function agendaBackfill(state: InternalState, unchangedFrom?: InternalState): string[] {
  const xml = state.sections.offscreen_agendas
  if (!xml) return []
  const root = sectionRoot(xml, 'offscreen_agendas'), spec = RECORDS.offscreen_agendas
  if (root.children.some(node => node.name !== spec.tag)) {
    return ['offscreen_agendas: expected named ent_off rows']
  }
  const before = unchangedFrom?.sections.offscreen_agendas
  const oldRows = before && indexRows(before,sectionRoot(before,'offscreen_agendas'),spec)
  return [...indexRows(xml,root,spec)].flatMap(([name,row]) => {
    const old = oldRows && oldRows.get(name)
    if (before && old && before.slice(old.start,old.end) === xml.slice(row.start,row.end)) return []
    if (directTextRuns(xml, row).some(text => text.replace(/\u2800/g, ' ').trim())) {
      return [`${name}: unexpected prose outside the named fields`]
    }
    const fields = missingAgendaFields(readFields(xml,row,spec.fields))
    return fields.length ? [`${name}: ${fields.join(', ')}`] : []
  })
}

export function validateOffscreenAgendas(state: InternalState, seed?: InternalState, allowUnchangedRows = false): void {
  const current = state.sections.offscreen_agendas, prior = seed?.sections.offscreen_agendas
  if (allowUnchangedRows && current === prior) return
  if (current !== prior) {
    // Moving a named row can merge neighboring spans without changing any prose.
    const prose = (xml?: string) => xml ? offscreenProse(directTextRuns(xml, sectionRoot(xml, 'offscreen_agendas')).join('')) : ''
    if (prose(current) !== prose(prior)) throw new Error('offscreen_agendas: legacy off-screen prose is read-only. Previous Atlas kept.')
  }
  const holes = agendaBackfill(state, allowUnchangedRows ? seed : undefined)
  if (holes.length) throw new Error(`Backfill offscreen_agendas — ${holes.join('; ')}. Previous Atlas kept.`)
}

/** Sparse JSON view, not a serialization format for InternalState. */
export function projectAnalyzeState(current: InternalState): Record<string, View> {
  const { sections } = onscreenThoughts(applyStateDelta(current, {}))
  const out: Record<string, View> = {}
  for (const [name, xml] of Object.entries(sections)) {
    const node = sectionRoot(xml, name)
    out[name] = readSection(xml, node, name)
  }
  return out
}

/** Return the UI/RP state; a rejected patch never modifies the caller's copy. */
export function applyAnalyzeState(current: InternalState, patch: unknown, player?: string | null): InternalState {
  return onscreenThoughts(applyAnalyzeFields(onscreenThoughts(current, player), patch), player)
}

/** Compact Rebuild assembles independent sections before validating their shared roster. */
export function applyAnalyzeFields(current: InternalState, patch: unknown): InternalState {
  const next = applyStateDelta(current, {})
  const changes = plainObject(patch, 'state patch')
  onlyKeys(changes, STATE_SECTIONS, 'state patch')
  const editors = new Map<string, Children>()
  const section = (name: string) => {
    const cached = editors.get(name)
    if (cached) return cached
    const xml = next.sections[name]
    const parent = new Children(xml ?? '', `state:${name}`, xml ? sectionRoot(xml, name) : undefined)
    editors.set(name, parent)
    return parent
  }
  if (ROSTERS.some(name => Object.hasOwn(changes, name))) writeRosters(section, changes)
  for (const [name, change] of Object.entries(changes)) {
    if (name !== 'onscreen' && name !== 'offscreen_agendas') writeSection(section(name), name, change)
  }
  for (const [name, parent] of editors) {
    const edited = parent.render()
    if (edited && edited !== parent.xml) {
      sectionRoot(edited, name)
      next.sections[name] = edited
    }
  }
  return next
}
