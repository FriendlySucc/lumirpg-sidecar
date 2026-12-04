const empty = '∅'
let menuId = 0

function el<K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text?: string) {
  const result = document.createElement(tag)
  result.className = `la-gr-${style}`
  if (text !== undefined) result.textContent = text
  return result
}

function key(node: Element) { return node.localName.toLowerCase() }
function label(name: string) { return name.replace(/[_-]/g, ' ').replace(/^./, c => c.toUpperCase()) }
function text(node: Node) { return node.textContent?.trim() || empty }
function parts(node: Element) {
  return Array.from(node.childNodes).filter(n => n.nodeType === 1 || ((n.nodeType === 3 || n.nodeType === 4) && n.textContent?.trim()))
}

function pair(name: string, value: string | HTMLElement) {
  const row = el('div', 'pair')
  row.append(el('dt', 'key', name))
  const dd = el('dd', 'value')
  dd.append(value)
  row.append(dd)
  return row
}

// Rebuild source data as plain text and labelled values, including mixed XML content.
function content(node: Element): HTMLElement {
  if (!node.childElementCount && !node.attributes.length) return el('div', 'prose', text(node))
  const box = el('dl', 'record')
  for (const attr of Array.from(node.attributes)) box.append(pair(label(attr.name), attr.value || empty))
  for (const part of parts(node)) {
    if (part.nodeType === 1) {
      const child = part as Element
      box.append(pair(label(child.localName), content(child)))
    } else box.append(pair('Text', text(part)))
  }
  return box
}

interface Field { name: string; value: string | HTMLElement }
function fields(nodes: Element[], names: string[]) {
  const values = new Map<string, string | HTMLElement>()
  const extra: Field[] = []
  function add(name: string, value: Field['value']) {
    const known = names.find(n => n.toLowerCase() === name.toLowerCase())
    if (known && !values.has(known)) values.set(known, value)
    else extra.push({ name: known || label(name), value })
  }
  for (const node of nodes) {
    for (const attr of Array.from(node.attributes)) add(attr.name, attr.value || empty)
    for (const part of parts(node)) {
      if (part.nodeType === 1) {
        const child = part as Element
        add(child.localName, child.childElementCount || child.attributes.length ? content(child) : text(child))
        continue
      }
      // Only split before a field label, so pipes inside names or prose survive.
      for (const token of text(part).split(/\s*[|;\n]\s*(?=[\w -]+\s*[:=]|Level\s+\d)/i)) {
        const match = /^([\w -]+?)\s*[:=]\s*([\s\S]*)$/.exec(token) || /^(Level)\s+(\d[\s\S]*)$/i.exec(token)
        if (match) add(match[1].trim(), match[2].trim() || empty)
        else if (token.trim() && token.trim() !== empty) extra.push({ name: label(node.localName), value: token.trim() })
      }
    }
  }
  return { values, extra }
}

function metric(name: string, value: Field['value'], style = 'metric') {
  const item = el('div', style)
  item.append(el('span', 'key', name))
  const number = el('div', 'number')
  number.append(value)
  item.append(number)
  if (typeof value === 'string' && ['EXP', 'HP', 'MP', 'STM'].includes(name)) {
    const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(value)
    if (ratio && Number.isFinite(+ratio[2]) && +ratio[2] > 0 && +ratio[1] <= +ratio[2]) {
      const bar = el('progress', 'bar')
      bar.setAttribute('aria-label', name)
      bar.max = +ratio[2]
      bar.value = +ratio[1]
      item.append(bar)
    }
  }
  return item
}

export function renderLedgerMenu(root: Element): HTMLElement {
  const menu = el('section', 'menu')
  menu.setAttribute('aria-label', 'Ledger')
  const entries = Array.from(root.children).flatMap(node => key(node) === 'ledger_status' ? Array.from(node.children) : [node])
  const remaining = new Set(entries)
  function take(name: string) {
    const found = entries.filter(node => key(node) === name)
    found.forEach(node => remaining.delete(node))
    return found
  }
  function section(title: string, nodes: Element[], disclosure = false) {
    const box = disclosure ? el('details', 'disclosure') : el('section', 'section')
    box.append(disclosure ? el('summary', 'title', title) : el('h3', 'title', title))
    for (const node of nodes) box.append(content(node))
    if (!nodes.length) box.append(el('div', 'prose', empty))
    return box
  }
  function stats(title: string, name: string, labels: string[], style: string) {
    const box = el('section', 'section')
    box.append(el('h3', 'title', title))
    const grid = el('div', style)
    const { values, extra } = fields(take(name), labels)
    for (const k of labels) grid.append(metric(k, values.get(k) ?? empty))
    box.append(grid)
    if (extra.length) box.append(extraList(extra))
    return box
  }
  function extraList(items: Field[]) {
    const list = el('dl', 'record')
    for (const { name, value } of items) list.append(pair(name, value))
    return list
  }
  const identity = fields(take('identity'), ['Host', 'Race', 'Class'])
  const progression = fields(take('progression'), ['Level', 'EXP', 'SC'])
  const header = el('header', 'header')
  const profile = el('div', 'profile')
  const host = el('h2', 'host')
  host.append(identity.values.get('Host') ?? empty)
  profile.append(el('span', 'key', 'Host'), host, extraList(['Race', 'Class'].map(name => ({name, value: identity.values.get(name) ?? empty}))))
  header.append(metric('Level', progression.values.get('Level') ?? empty, 'medallion'), profile)
  const totals = el('div', 'totals')
  for (const k of ['EXP', 'SC']) totals.append(metric(k, progression.values.get(k) ?? empty))
  header.append(totals)
  menu.append(header)

  const nav = el('div', 'nav')
  nav.setAttribute('role', 'tablist')
  nav.setAttribute('aria-label', 'Ledger pages')
  menu.append(nav)
  const id = `la-gr-${++menuId}`
  const buttons: HTMLButtonElement[] = []
  const panels: HTMLElement[] = []
  function select(index: number) {
    buttons.forEach((button, i) => {
      button.setAttribute('aria-selected', String(index === i))
      button.tabIndex = i === index ? 0 : -1
      panels[i].hidden = i !== index
    })
  }
  for (const title of ['Overview', 'Abilities', 'Quests', 'This turn']) {
    const i = buttons.length
    const button = el('button', 'tab', title)
    button.type = 'button'
    button.setAttribute('role', 'tab')
    button.id = `${id}-tab-${i}`
    const panel = el('div', 'panel')
    panel.id = `${id}-panel-${i}`
    panel.tabIndex = 0
    panel.setAttribute('role', 'tabpanel')
    panel.setAttribute('aria-labelledby', button.id)
    button.setAttribute('aria-controls', panel.id)
    button.addEventListener('click', () => select(i))
    button.addEventListener('keydown', event => {
      const last = buttons.length - 1
      const target = { ArrowLeft: i === 0 ? last : i - 1, ArrowRight: i === last ? 0 : i + 1, Home: 0, End: last }[event.key]
      if (typeof target !== 'number') return
      event.preventDefault()
      select(target)
      buttons[target].focus()
    })
    buttons.push(button)
    panels.push(panel)
    nav.append(button)
    menu.append(panel)
  }
  const [overview, abilities, quests, turn] = panels
  overview.append(stats('Resources', 'pools', ['HP', 'MP', 'STM'], 'resources'), stats('Attributes', 'attributes', ['STR', 'DEX', 'INT', 'VIT', 'LCK', 'CHR'], 'attributes'))
  for (const [title, name] of [['Reputation', 'reputation'], ['Equipment effects', 'equipment_effects'], ['Class progress', 'class_evidence']]) overview.append(section(title, take(name)))
  const awakening = el('details', 'disclosure')
  awakening.append(el('summary', 'title', 'Awakening'))
  for (const name of ['activation', 'awakening_evidence', 'reveal_event']) awakening.append(section(label(name), take(name)))
  overview.append(awakening)
  abilities.append(section('Skills', take('skills')), section('Feats', take('feats')))
  quests.append(section('Quests', take('quests')))
  turn.append(section('Transactions', take('transactions')), section('Notifications', take('notifications')), section('Checks', take('checks'), true))
  const other = [...identity.extra, ...progression.extra]
  for (const part of parts(root)) if (part.nodeType !== 1) other.push({ name: 'Ledger', value: text(part) })
  for (const node of remaining) other.push({ name: label(node.localName), value: content(node) })
  for (const status of Array.from(root.children).filter(node => key(node) === 'ledger_status')) {
    for (const attr of Array.from(status.attributes)) other.push({ name: label(attr.name), value: attr.value || empty })
    for (const part of parts(status)) if (part.nodeType !== 1) other.push({ name: 'Ledger status', value: text(part) })
  }
  if (other.length) overview.append(extraList(other))
  select(0)
  return menu
}

export const ledgerMenuCss = `
.la-gr-menu {
  --la-gr-foil: #eed3a4; --la-gr-lilac: #efe3f5; --la-gr-muted: #c3aeca; --la-gr-line: #77596f;
  container: la-gr-ledger / inline-size; min-width: 0; max-width: 100%; isolation: isolate;
  font: calc(14px * var(--lumiverse-font-scale, 1))/1.48 var(--lumiverse-font-family, system-ui, sans-serif);
  color: var(--la-gr-lilac); background: linear-gradient(115deg,#302034,#201523 75%); border: 1px solid #826977;
  border-radius: .65em; box-shadow: inset 0 0 0 3px #241926, 0 .4em 1.3em #140c192e; overflow-wrap: anywhere;
}
.la-gr-menu *, .la-gr-menu *::before { box-sizing: border-box; min-width: 0; }
.la-gr-header { display: grid; grid-template-columns: minmax(4.4em,auto) minmax(0,1fr); align-items: center; gap: .8em 1.1em; padding: 1.1em; background: radial-gradient(ellipse at top left,#66445594,transparent 65%); border-bottom: 3px double #9a7e7c; }
.la-gr-medallion { align-self: start; max-width: 9em; border: 3px double #bfa483; border-radius: 45% 45% 48% 48%; text-align: center; padding: .65em .5em; color: var(--la-gr-foil); background: linear-gradient(145deg,#624c50,#332338 48%,#513e47); box-shadow: 0 0 0 2px #2b1e2f,0 0 0 3px #8b7173; }
.la-gr-medallion .la-gr-number { font: bold 1.6em/1.1 Georgia,serif; }
.la-gr-host { margin: 0; color: var(--la-gr-foil); font: 600 1.65em/1.18 Georgia,serif; }
.la-gr-key { color: var(--la-gr-muted); font-size: .84em; font-weight: 600; letter-spacing: .04em; }
.la-gr-totals { grid-column: 1/-1; display: grid; grid-template-columns: 2fr 1fr; border-top: 1px solid var(--la-gr-line); }
.la-gr-metric { padding: .55em .7em; }
.la-gr-number { font-weight: 650; font-variant-numeric: tabular-nums; white-space: pre-wrap; }
.la-gr-bar { display: block; width: 100%; height: .4em; margin-top: .45em; border: 0; border-radius: 1em; overflow: hidden; background: #1f1525; accent-color: var(--la-gr-ink,#dab58c); }
.la-gr-bar::-webkit-progress-bar { background: #1f1525; } .la-gr-bar::-webkit-progress-value { background: var(--la-gr-ink,#dab58c); }
.la-gr-nav { display: flex; flex-wrap: wrap; background: #251a2a; border-bottom: 1px solid var(--la-gr-line); }
.la-gr-tab { flex: 1 1 auto; min-height: 2.9em; padding: .45em .65em; cursor: pointer; color: var(--la-gr-muted); font: inherit; border: 0; border-bottom: 2px solid transparent; background: transparent; }
.la-gr-tab:hover { background: #473047; color: white; }
.la-gr-tab[aria-selected=true] { color: var(--la-gr-foil); background: linear-gradient(0deg,#4e3545,transparent); border-bottom-color: #e7bb86; }
.la-gr-menu :focus-visible { outline: 2px solid #f4d7aa; outline-offset: -2px; }
.la-gr-panel { padding: .9em 1.1em 1.15em; }
.la-gr-panel[hidden] { display: none; }
.la-gr-section + .la-gr-section, .la-gr-disclosure, .la-gr-panel > .la-gr-record { margin-top: 1em; }
.la-gr-title { margin: 0 0 .45em; color: var(--la-gr-foil); font: 600 1.12em/1.4 Georgia,serif; }
.la-gr-section > .la-gr-title { display: flex; align-items: center; gap: .6em; }
.la-gr-section > .la-gr-title::after { content: ''; height: 1px; flex: 1; background: linear-gradient(90deg,#866b73,transparent); }
.la-gr-resources, .la-gr-attributes { display: grid; grid-template-columns: repeat(3,minmax(0,1fr)); gap: .45em; }
.la-gr-resources .la-gr-metric { --la-gr-ink: #e4a6ae; border: 1px solid #876977; border-top: 2px solid var(--la-gr-ink); background: linear-gradient(135deg,#493141,#2e2135); box-shadow: inset 0 0 0 2px #322437; }
.la-gr-resources .la-gr-metric:nth-child(2) { --la-gr-ink: #bca6e1; } .la-gr-resources .la-gr-metric:nth-child(3) { --la-gr-ink: #c3cea2; }
.la-gr-attributes .la-gr-metric { border-inline-start: 2px solid #987787; background: #412c413d; }
.la-gr-prose,.la-gr-value { margin: 0; white-space: pre-wrap; }
.la-gr-record { margin: .3em 0; }
.la-gr-pair { display: grid; grid-template-columns: minmax(4em,25%) minmax(0,1fr); gap: .45em; padding-block: .13em; }
.la-gr-value > .la-gr-record { margin: 0; padding-inline-start: .55em; border-inline-start: 1px solid #76576c; }
.la-gr-disclosure { border-top: 1px dashed var(--la-gr-line); padding-top: .4em; }
.la-gr-disclosure > summary { cursor: pointer; padding: .4em 0; margin: 0; }
@container la-gr-ledger (min-width: 34em) {
  .la-gr-header { grid-template-columns: auto minmax(0,1.4fr) minmax(0,1fr); }
  .la-gr-totals { grid-column: auto; border: 0; border-inline-start: 1px solid var(--la-gr-line); }
  .la-gr-attributes { grid-template-columns: repeat(6,minmax(0,1fr)); }
}
@container la-gr-ledger (max-width: 23em) {
  .la-gr-header,.la-gr-panel { padding: .75em; } .la-gr-tab { flex-basis: 50%; }
  .la-gr-value .la-gr-pair { display: block; } .la-gr-resources { gap: .25em; } .la-gr-metric { padding: .4em; }
}
`
