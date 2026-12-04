/** A single step remains an ordinary legacy scalar; multiple steps and their
 * reasons occupy corresponding lines. Never synthesize missing text. */
export const OFFSCREEN_FORMAT = `For each active offscreen_agendas row, loc is their concrete CURRENT place in this GM simulation. If they plausibly stayed at their usual or last observed place, write "Simulated: <place>", not "Last known" or "Unknown". agenda and why are plain strings with one action and its specific motive per corresponding line. Use multiple lines for multiple steps. goal/end do not replace why. Backfill missing fields; do not invent filler. Only for established inactive, dead or missing actors, end may instead read "Dead: <story evidence>", "Missing: <story evidence>" or "Inactive: <story evidence>". Mere absence is not evidence. Legacy off-screen notes are read-only reference, not roster rows. Never echo, replace or append prose outside named fields.`

const filler = /^(?:(?:location|whereabouts|activity|motive|reason|agenda)\s+(?:is\s+)?)?(?:unknown|unspecified|unavailable|unconfirmed|unclear|not (?:yet )?(?:known|established|specified|applicable|provided|recorded|available|sure|revealed)|no evidence|no information|unlocated|unresolved|standard routine|usual routine|somewhere else|in the background|n[/.]?a|none|nil|null|tbd|tba|to be determined|off[- ]?screen|elsewhere|somewhere|undisclosed|unchanged|no change|waiting|working|busy|idle|routine|daily routine|personal reasons?|pursuing (?:their |own )?goals?)$/i

function meaningful(raw: string): boolean {
  const prefix = /^(?:(?:now|next|then|step \d+|simulated|confirmed|last[ -]known|usual|location|whereabouts|activity|agenda|why|motive|reason)\s*:\s*|[-*•]\s+|\d+[.)]\s+)+/i
  const clean = (text: string) => text.trim().replace(prefix, '').replace(/[\s.!?]+$/, '')
  let text = clean(raw.replace(/\u2800/g, ' '))
  // Qualifiers do not make a placeholder specific. Check only the remaining
  // whole phrase, so e.g. "Working at the workshop (off-screen)" stays valid.
  for (;;) {
    const close = text.at(-1), open = close === ')' ? '(' : close === ']' ? '[' : undefined
    if (!open) break
    let depth = 1, start = text.length - 2
    for (; start >= 0; start--) {
      if (text[start] === close) depth++
      if (text[start] === open && --depth === 0) break
    }
    if (start < 0) break
    text = clean(start === 0 ? text.slice(1, -1) : text.slice(0, start))
  }
  return /[\p{L}\p{N}]/u.test(text) && !filler.test(text) && !/^[Øø]$|^(?:unknown|not known|not revealed) to (?:the )?(?:player|protagonist|viewpoint)(?:\b|$)/i.test(text)
}

const historicalOnly = /^(?:(?:last[\s_-]+(?:known|seen|confirmed)(?:\s+(?:location|whereabouts))?|usual(?:\s+(?:location|whereabouts))?)\s*(?:[:=–—(\[-]|$)|(?:last[\s_-]+(?:known|seen|confirmed)|usually)\s+(?:at|in|near)\b)/i

/** Keep authored line boundaries. Inline bullets are a legacy display format. */
export function agendaLines(value: unknown): string[] {
  return typeof value === 'string' && value.trim()
    ? value.trim().split(/\r\n?|\n|[ \t]+•[ \t]*/).map(line => line.trim().replace(/^(?:[-*]\s+|•\s*)/, ''))
    : []
}

export function missingAgendaFields(row: Record<string, unknown>): string[] {
  const exception = typeof row.end === 'string' && /^(?:inactive|dead|missing):\s*(.+)$/i.exec(row.end.trim())
  if (exception && meaningful(exception[1]) && /\S\s+\S/.test(exception[1])) return []
  const currentPlace = agendaLines(row.loc)[0]?.replace(/^(?:simulated|confirmed)\s*:\s*/i, '') ?? ''
  const missing: string[] = []
  const activities = agendaLines(row.agenda), motives = agendaLines(row.why)
  if (!meaningful(currentPlace) || historicalOnly.test(currentPlace)) missing.push('loc (concrete place now)')
  if (!activities.length || !activities.every(meaningful)) missing.push('agenda (current activities)')
  if (!motives.length || !motives.every(meaningful) || motives.length !== activities.length) missing.push('why (one motive per activity line)')
  return missing
}
