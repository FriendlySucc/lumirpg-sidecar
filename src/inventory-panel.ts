import { ITEM_FIELDS, ITEM_PLACEMENTS } from './inventory-contract.js'

type Item = Record<typeof ITEM_FIELDS[number], string>
const GROUPS = [...ITEM_PLACEMENTS, 'unknown'] as const
const LABELS = { equipped: 'Equipped', carried: 'Carried', stashed: 'Stashed', unknown: 'Placement not recorded' }
type Group = keyof typeof LABELS

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function children(root: Element | undefined, tag: string): Element[] {
  return root ? Array.from(root.children).filter(node => node.tagName === tag) : []
}

function field(node: Element, tag: string): string {
  const matches = children(node, tag)
  return matches.length === 1 && !matches[0].children.length ? (matches[0].textContent ?? '').replaceAll('\u2800', ' ').trim() : ''
}

export function renderTrackedInventory(root: Element, mount: HTMLElement, selection: Set<string>): boolean {
  const legacy: string[] = []
  const select = (tag: string, rowTag: string, identity: string) => {
    let selected: Element | undefined
    for (const table of children(root, tag)) {
      const keys = new Set<string>()
      const hasProse = Array.from(table.childNodes).some(node => (node.nodeType === 3 || node.nodeType === 4) && node.textContent?.replaceAll('\u2800', ' ').trim())
      const canonical = !hasProse && Array.from(table.children).every(row => {
        const key = field(row, identity)
        if (row.tagName !== rowTag || !key || ['__proto__','constructor','prototype'].includes(key) || keys.has(key)) return false
        keys.add(key)
        return true
      })
      if (canonical && !selected) selected = table
      else {
        const text = table.textContent?.replaceAll('\u2800', ' ').trim()
        if (text) legacy.push(text)
      }
    }
    return selected
  }
  const items = select('items', 'item', 'id'), wallet = select('wallet', 'balance', 'currency')
  if (!items && !wallet && !legacy.length) return false
  const panel = el('section', 'la-pack')
  panel.setAttribute('aria-label', 'Tracked inventory')
  const records = new Map<string, Item>()
  for (const node of children(items, 'item')) {
    const id = field(node, 'id')
    const item = Object.fromEntries(ITEM_FIELDS.map(key => [key, field(node, key)])) as Item
    if (id && item.name) records.set(id, item)
  }
  const heading = el('div', 'la-pack-head')
  heading.append(el('strong', undefined, 'Inventory'), el('span', 'la-pack-muted', `${records.size} item ${records.size === 1 ? 'record' : 'records'}`))
  panel.append(heading)
  if (wallet) {
    const balances = el('div', 'la-inv-currency-row')
    balances.setAttribute('role', 'group')
    balances.setAttribute('aria-label', 'Wallet')
    balances.append(el('strong', 'la-inv-wallet-label', 'Wallet'))
    const chips = el('div', 'la-pack-balances')
    for (const node of children(wallet, 'balance')) {
      const currency = field(node, 'currency'), amount = field(node, 'amount')
      if (currency && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(amount)) chips.append(el('span', 'la-inv-currency', `${amount} ${currency}`))
    }
    if (!chips.childElementCount) chips.append(el('span', 'la-pack-muted', 'No balances recorded.'))
    balances.append(chips)
    panel.append(balances)
  }
  if (legacy.length) {
    const notes = el('section', 'la-pack-group')
    notes.setAttribute('aria-label', 'Legacy inventory notes')
    const list = el('ul', 'la-inv-sublist')
    for (const text of legacy) list.append(el('li', undefined, text))
    notes.append(el('h4', 'la-pack-label', 'Legacy inventory notes'), list)
    panel.append(notes)
  }
  if (!records.size) {
    panel.append(el('p', 'la-pack-muted', 'No individually tracked items.'))
    mount.append(panel)
    return true
  }

  const search = el('input', 'la-pack-search')
  search.type = 'search'
  search.placeholder = 'Find tracked items…'
  search.setAttribute('aria-label', 'Search inventory')
  const searchKey = 'inventory-query:'
  const oldSearch = [...selection].find(key => key.startsWith(searchKey))
  search.value = oldSearch?.slice(searchKey.length) ?? ''
  const result = el('p', 'la-pack-muted')
  result.setAttribute('role', 'status')
  panel.append(search, result)
  const groups = new Map<Group, { section: HTMLElement; list: HTMLElement }>()
  for (const key of GROUPS) {
    const section = el('section', 'la-pack-group')
    section.setAttribute('aria-label', LABELS[key])
    const list = el('div', 'la-pack-list')
    section.append(el('h4', 'la-pack-label', LABELS[key]), list)
    groups.set(key, {section, list})
    panel.append(section)
  }
  const packed = new Map<string, string[]>()
  for (const [id, item] of [...records].sort((a,b) => a[1].name.localeCompare(b[1].name))) {
    const parent = records.has(item.parent) ? item.parent : ''
    const siblings = packed.get(parent) ?? []
    siblings.push(id)
    packed.set(parent, siblings)
  }
  const cards = new Map<string, { detail: HTMLDetailsElement; text: string; group: Group; parent: string }>()
  const addCard = (id: string, group: Group, list: HTMLElement, parent: string, depth: number) => {
    if (cards.has(id)) return
    const item = records.get(id)!
    const contents = packed.get(id) ?? []
    const detail = el('details', 'la-pack-item')
    const summary = el('summary', 'la-pack-summary')
    const symbol = el('span', 'la-pack-symbol', item.category === 'container' ? '▣' : item.category === 'consumable' ? '✦' : item.category === 'document' ? '▤' : '◇')
    symbol.setAttribute('aria-hidden', 'true')
    const label = el('span', 'la-pack-identity')
    label.append(el('strong', undefined, item.name))
    const meta = [item.place, contents.length ? `${contents.length} ${contents.length === 1 ? 'item' : 'items'} inside` : item.category].filter(Boolean).join(' · ')
    if (meta) label.append(el('span', 'la-pack-muted', meta))
    summary.append(symbol, label)
    if (/^[1-9]\d*$/.test(item.quantity)) summary.append(el('span', 'la-inv-quantity', `×${item.quantity}`))
    const chevron = el('span', 'la-pack-chevron', '›')
    chevron.setAttribute('aria-hidden', 'true')
    summary.append(chevron)
    const body = el('div', 'la-pack-body')
    if (item.condition) body.append(el('p', undefined, `Condition: ${item.condition}`))
    if (item.note) body.append(el('p', undefined, item.note))
    cards.set(id, {detail, group, parent, text:[...Object.values(item), LABELS[group], records.get(parent)?.name].join(' ').toLowerCase()})
    if (contents.length && depth < 16) {
      const nested = el('div', 'la-pack-list la-pack-nested')
      for (const child of contents) addCard(child, group, nested, id, depth+1)
      if (nested.childElementCount) body.append(nested)
    }
    if (!body.childElementCount) body.append(el('p', 'la-pack-muted', 'No additional details recorded.'))
    const key = `inventory-record:${id}`
    summary.addEventListener('click', event => {
      event.preventDefault()
      detail.open = !detail.open
      if (!search.value.trim()) {
        if (detail.open) selection.add(key)
        else selection.delete(key)
      }
    })
    detail.append(summary, body)
    list.append(detail)
  }
  for (const id of packed.get('') ?? []) {
    const placement = records.get(id)!.placement
    const group = Object.hasOwn(LABELS, placement) ? placement as Group : 'unknown'
    addCard(id, group, groups.get(group)!.list, '', 0)
  }
  // Damaged and unusually deep saves can still show every record safely.
  for (const id of records.keys()) if (!cards.has(id)) addCard(id, 'unknown', groups.get('unknown')!.list, '', 0)
  const filter = () => {
    const query = search.value.trim().toLowerCase()
    const matches = new Set<string>(), ancestors = new Set<string>()
    if (query) for (const [id, card] of cards) {
      if (!card.text.includes(query)) continue
      matches.add(id)
      let parent = card.parent
      while (parent && !ancestors.has(parent)) {
        ancestors.add(parent)
        parent = cards.get(parent)?.parent ?? ''
      }
    }
    const shown = new Set<Group>()
    // Include a matching container's contents for context, without counting
    // those children as matches or opening every nested inspection card.
    const inMatchedContainer = new Set<string>()
    for (const [id, {detail, group, parent}] of cards) {
      if (query && parent && (matches.has(parent) || inMatchedContainer.has(parent))) inMatchedContainer.add(id)
      detail.hidden = Boolean(query && !(matches.has(id) || ancestors.has(id) || inMatchedContainer.has(id)))
      detail.open = query ? matches.has(id) || ancestors.has(id) : selection.has(`inventory-record:${id}`)
      if (!detail.hidden) shown.add(group)
    }
    for (const [key, {section}] of groups) section.hidden = !shown.has(key)
    result.hidden = !query
    result.textContent = matches.size ? `${matches.size} ${matches.size === 1 ? 'match' : 'matches'}` : 'No tracked items match.'
  }
  search.addEventListener('input', () => {
    for (const key of selection) if (key.startsWith(searchKey)) selection.delete(key)
    if (search.value) selection.add(searchKey + search.value)
    filter()
  })
  filter()
  mount.append(panel)
  return true
}
