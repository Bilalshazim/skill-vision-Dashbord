export type ListReading = 'rank' | 'alpha'

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()

/**
 * Un elenco di persone nella lettura scelta (Decisioni di Roberto del 2026-12-01). `rows` arrivano
 * nell'ordine del ranking; in ordine alfabetico si ordinano per `sortName` (cognome e nome). La
 * ricerca tiene le righe il cui nome contiene il testo, senza badare a maiuscole e accenti.
 */
export function readList<T>(rows: T[], reading: ListReading, opts: { sortName: (row: T) => string; searchName?: (row: T) => string; query?: string }): T[] {
  const q = fold(opts.query?.trim() ?? '')
  const found = q ? rows.filter((r) => fold((opts.searchName ?? opts.sortName)(r)).includes(q)) : rows
  return reading === 'alpha' ? [...found].sort((a, b) => opts.sortName(a).localeCompare(opts.sortName(b), 'it', { sensitivity: 'base' })) : found
}
