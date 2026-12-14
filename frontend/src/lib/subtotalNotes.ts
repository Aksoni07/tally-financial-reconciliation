// Labels known to be subtotals that Tally's XML export sends but that don't appear as their own row on the
// on-screen P&L (they roll into other figures instead). Kept as an explicit list rather than a structural
// heuristic, since most group totals do appear on screen.
const KNOWN_XML_ONLY_SUBTOTALS = new Set(['cost of sales'])

function normalizeLabel(label: string): string {
  return label.trim().replace(/:\s*$/, '').trim().toLowerCase()
}

/** Returns an explanatory note for a known XML-only subtotal label, or null otherwise. */
export function xmlOnlySubtotalNote(lineLabel: string): string | null {
  if (!KNOWN_XML_ONLY_SUBTOTALS.has(normalizeLabel(lineLabel))) return null
  return "Tally's XML response includes this computed subtotal, but TallyPrime's on-screen report does not print it as its own row — it rolls into other figures (e.g. Gross Profit/Loss) instead."
}
