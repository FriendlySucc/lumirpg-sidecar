const SVG = 'http://www.w3.org/2000/svg'

const resources = [
  ['HP', 'Health'], ['MP', 'Mana'], ['Stamina', 'Stamina'],
  ['Pain', 'Pain'], ['Blood Loss', 'Blood loss'],
] as const

type Reading = { label: string; value: number; max: number; display: string }

const regions = [
  ['head', 'Head', 'M43 11 Q60 0 77 11 L79 29 Q75 44 60 47 Q45 44 41 29Z', 'head|scalp|face|jaw'],
  ['chest', 'Chest', 'M42 52 L78 52 L84 71 L75 98 L45 98 L36 71Z', 'chest|ribs?|ribcage|sternum'],
  ['abdomen', 'Abdomen', 'M45 103 L75 103 L78 125 L72 138 L48 138 L42 125Z', 'abdomen|belly'],
  ['right-arm', 'Right arm', 'M33 56 L24 60 L17 84 L13 111 L23 115 L33 91 L39 72Z', 'right (?:upper arm|forearm|arm|elbow|shoulder)'],
  ['left-arm', 'Left arm', 'M87 56 L96 60 L103 84 L107 111 L97 115 L87 91 L81 72Z', 'left (?:upper arm|forearm|arm|elbow|shoulder)'],
  ['right-hand', 'Right hand', 'M12 116 L22 120 L21 132 L16 140 L9 137 L7 130Z', 'right (?:hand|wrist|palm)'],
  ['left-hand', 'Left hand', 'M108 116 L98 120 L99 132 L104 140 L111 137 L113 130Z', 'left (?:hand|wrist|palm)'],
  ['right-leg', 'Right leg', 'M43 138 L57 143 L54 176 L50 202 L35 202 L35 190 L38 154Z', 'right (?:leg|thigh|knee|shin|calf)'],
  ['left-leg', 'Left leg', 'M77 138 L63 143 L66 176 L70 202 L85 202 L85 190 L82 154Z', 'left (?:leg|thigh|knee|shin|calf)'],
  ['right-foot', 'Right foot', 'M35 207 L50 207 L49 221 L31 221 L29 217Z', 'right (?:foot|ankle|heel)'],
  ['left-foot', 'Left foot', 'M85 207 L70 207 L71 221 L89 221 L91 217Z', 'left (?:foot|ankle|heel)'],
] as const

// Semicolons delimit authored entries; commas and semicolons inside notes do not.
function splitStatus(status: string): string[] {
  const result: string[] = []
  let depth = 0, start = 0
  for (let i = 0; i < status.length; i++) {
    const char = status[i]
    if (char === '(' || char === '[') depth++
    else if (char === ')' || char === ']') depth = Math.max(depth - 1, 0)
    else if (!depth && (char === ';' || char === '\n' || (char === ',' && /^\s*(?:HP|MP|Stamina|Pain|Blood Loss)\s*:/i.test(status.slice(i + 1))))) {
      result.push(status.slice(start, i).trim()); start = i + 1
    }
  }
  result.push(status.slice(start).trim())
  return result.filter(Boolean)
}

export function readHealth(status: string) {
  const parts = splitStatus(status)
  const vitals: Reading[] = []
  const consumed = new Set<string>()
  for (const [key, label] of resources) {
    const candidates = parts.filter(part => new RegExp(`^${key}\\s*:`, 'i').test(part))
    if (candidates.length !== 1) continue
    const match = candidates[0].match(new RegExp(`^${key}\\s*:\\s*(\\d+)\\s*(?:/\\s*(\\d+)|(%))$`, 'i'))
    if (!match) continue
    const value = Number(match[1]), max = match[3] ? 100 : Number(match[2])
    if (!Number.isSafeInteger(max) || max <= 0 || value > max) continue
    vitals.push({label, value, max, display: match[3] ? `${value}%` : `${value} / ${max}`})
    consumed.add(candidates[0])
  }
  const conditions = parts.filter(part => !consumed.has(part)).map(text => {
    // Map explicit anatomical labels or simple injury phrases, not incidental prose mentions.
    const injury = '(?:bruise[ds]?|cut|gash|burn(?:ed)?|wound(?:ed)?|fracture[ds]?|sprain(?:ed)?|slash|blisters?|bleeding|swollen|broken)'
    const region = regions.find(([, , , location]) => new RegExp(`^(?:(?:${location})\\s*[:—–-]\\s*${injury}\\b|${injury}\\s+(?:(?:to|on|of|at)\\s+(?:the\\s+)?)?(?:${location})\\b)`, 'i').test(text))
    return { text, region: region?.[0], location: region?.[1] }
  })
  return { vitals, conditions }
}

export function healthMeter(doc: Document, reading: Reading): HTMLMeterElement {
  const meter = doc.createElement('meter')
  meter.setAttribute('min', '0')
  meter.setAttribute('max', String(reading.max))
  meter.setAttribute('value', String(reading.value))
  meter.setAttribute('aria-label', reading.label)
  return meter
}

export function renderHealth(root: HTMLElement, health: ReturnType<typeof readHealth>): void {
  const doc = root.ownerDocument
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string) => {
    const node = doc.createElement(tag)
    node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }
  const {vitals, conditions} = health
  const affected = new Set(conditions.map(condition => condition.region).filter(Boolean))
  const map = el('figure', 'la-med-map')
  const svg = doc.createElementNS(SVG, 'svg')
  svg.setAttribute('viewBox', '0 0 120 230')
  svg.setAttribute('role', 'img')
  const labels = regions.filter(([id]) => affected.has(id)).map(([, label]) => label)
  svg.setAttribute('aria-label', labels.length ? `Affected areas: ${labels.join(', ')}` : 'Body map: no localized conditions recorded')
  for (const [id, , path] of regions) {
    const shape = doc.createElementNS(SVG, 'path')
    shape.setAttribute('d', path)
    shape.setAttribute('data-region', id)
    shape.setAttribute('data-affected', String(affected.has(id)))
    svg.append(shape)
  }
  map.append(svg, el('figcaption','la-med-caption', labels.length ? `Affected: ${labels.join(', ')}` : 'No affected area recorded'))
  const readout = el('div', 'la-med-readout')
  if (vitals.length) {
    const cards = el('div', 'la-med-vitals')
    for (const reading of vitals) {
      const card = el('div', 'la-med-vital')
      card.dataset.vital = reading.label
      card.append(el('span', 'la-med-label', reading.label), el('strong', 'la-med-value', reading.display), healthMeter(doc, reading))
      cards.append(card)
    }
    readout.append(cards)
  } else readout.append(el('div', 'la-med-empty', 'No numeric vitals recorded.'))
  readout.append(el('strong','la-med-label','Recorded conditions'))
  if (conditions.length) {
    const list = el('ul', 'la-med-list')
    for (const condition of conditions) {
      const card = el('li', 'la-med-condition')
      if (condition.location) card.append(el('span','la-med-tag', condition.location))
      card.append(el('span','la-med-text', condition.text))
      list.append(card)
    }
    readout.append(list)
  } else readout.append(el('div', 'la-med-empty', 'No conditions recorded.'))
  root.replaceChildren(map, readout)
}

export const HEALTH_STYLES = `
.la-health-body { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13em), 1fr)); align-items: start; gap: .65em; padding: .65em; overflow-wrap: anywhere; }
.la-med-map { margin: 0; min-width: 0; padding: .55em; text-align: center; border: 1px solid #45434a; border-radius: 9px; background-color: #191b21; background-image: linear-gradient(#b8a7a215 1px,transparent 1px),linear-gradient(90deg,#b8a7a215 1px,transparent 1px); background-size: 1.1em 1.1em; }
.la-med-map svg { display: block; margin: auto; height: 12em; width: min(100%, 8em); }
.la-med-map path { fill: #343b49; stroke: #8b909d; stroke-width: 1.3; }
.la-med-map path[data-affected="true"] { fill: #aa513b; stroke: #ffcb92; stroke-width: 2.4; }
.la-med-caption { color: #e6c39d; margin-top: .25em; }
.la-med-readout { display: grid; min-width: 0; gap: .5em; }
.la-med-vitals { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,6.3em),1fr)); gap: .35em; }
.la-med-vital, .la-med-condition { min-width: 0; display: grid; gap: .15em; border: 1px solid #50443e; border-radius: 7px; background: #24201f; padding: .4em .55em; }
.la-med-label { color: #e2c29f; }
.la-med-value { color: #fff0dc; }
.la-med-vital meter { width: 100%; min-width: 0; accent-color: #80b98a; }
.la-med-vital[data-vital="Pain"] meter, .la-med-vital[data-vital="Blood loss"] meter { accent-color: #e89765; }
.la-med-list { list-style: none; margin: 0; padding: 0; display: grid; gap: .35em; }
.la-med-tag { justify-self: start; padding: .05em .42em; border-radius: .3em; background: #513429; color: #ffdbb9; }
.la-med-empty { color: #c9b7ab; }
`
