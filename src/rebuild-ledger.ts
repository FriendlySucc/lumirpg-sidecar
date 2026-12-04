import { decodeText, parseXml } from './internal-state.js'
import type { InternalState } from './internal-state.js'
import type { AtlasState } from './types.js'

type Draft = { state: InternalState; map: AtlasState }

const receipt = '{"ledger":"unchanged"}'
const prompt = `Audit the existing Ledger as read-only RP canon. Persistent status already includes the current turn's entries. Do not replay transactions, infer missing entries, activate the Ledger or grant anything. Return only ${receipt}.`

/** Only pass the current branch's InternalState.ledger, never a message or preset. */
export function buildLedgerStage(rawLedger: string | undefined) {
  if (!rawLedger || !isRevealed(rawLedger)) return undefined
  return {
    source: rawLedger,
    prompt,
    apply(draft: Draft, raw: string): Draft {
      if (draft.state.ledger !== rawLedger) throw new Error('Ledger source changed; cannot apply this audit')
      // Permit an exact echo as a no-op, never as replacement XML. Match one
      // JSON member before decoding: JSON.parse alone collapses duplicate keys.
      const match = /^[\t\n\r ]*\{[\t\n\r ]*"ledger"[\t\n\r ]*:[\t\n\r ]*("(?:[^"\\]|\\.)*")[\t\n\r ]*\}[\t\n\r ]*$/.exec(raw)
      if (!match) throw new Error(`Expected Ledger audit receipt ${receipt}`)
      const value: string = JSON.parse(match[1])
      if (value !== 'unchanged' && value !== rawLedger) throw new Error('Rebuild cannot change RP-owned Ledger entries or activation')
      return draft
    },
  }
}

// parseXml checks structure, entities and character validity. Its legacy state
// grammar also accepts qualified names and JS whitespace. The supported RP
// Ledger uses unqualified XML and ordinary XML whitespace in its markup.
function ledgerAttributes(xml: string, node: ReturnType<typeof parseXml>) {
  if (node.name.includes(':') || node.name === 'parsererror') throw new Error('Unsupported Ledger element')
  const end = node.openEnd - (node.selfClosing ? 2 : 1)
  const attrs = xml.slice(node.start + 1 + node.name.length, end)
  const attribute = /[ \t\r\n]+([A-Za-z_][\w.-]*)[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)')/y
  let at = 0
  let classes = ''
  while (at < attrs.length) {
    attribute.lastIndex = at
    const match = attribute.exec(attrs)
    if (!match) {
      if (!/^[ \t\r\n]*$/.test(attrs.slice(at))) throw new Error('Unsupported Ledger attribute')
      break
    }
    if (match[1] === 'xmlns') throw new Error('Unsupported Ledger namespace')
    if (match[1] === 'class') classes = decodeText(match[2] ?? match[3])
    at = attribute.lastIndex
  }
  if (!node.selfClosing && !/^<\/[\w.-]+[ \t\r\n]*>$/.test(xml.slice(node.closeStart, node.end))) throw new Error('Unsupported Ledger closing tag')
  return classes
}

function isRevealed(xml: string): boolean {
  if (/<!\s*(?:DOCTYPE|ENTITY)|--->|\{\{/i.test(xml)) return false
  try {
    const root = parseXml(xml)
    if (root.name !== 'details' || root.start !== 0 || root.end !== xml.length) return false
    if (!ledgerAttributes(xml, root).split(/[\t\r\n ]+/).includes('ldg-source')) return false
    const activations = root.children.filter(node => node.name === 'activation')
    if (activations.length !== 1 || activations[0].children.length) return false
    const activation = activations[0]
    const nodes = [...root.children]
    while (nodes.length) {
      const node = nodes.pop()!
      ledgerAttributes(xml, node)
      if (node.name === 'details' || (node.name === 'activation' && node !== activation)) return false
      for (const child of node.children) nodes.push(child)
    }
    const body = xml.slice(activation.openEnd, activation.closeStart)
    // XML textContent: omit comments, keep CDATA literal, decode only text.
    const value = body.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|[^<]+/g,
      (part, cdata: string | undefined) => cdata ?? (part.startsWith('<!--') ? '' : decodeText(part)))
    return value.trim() === 'REVEALED'
  } catch { return false } // Malformed or unsupported legacy is left untouched.
}
