import { FilterBar } from '@/components/patterns/FilterBar'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { ListReading } from '@/lib/read-list'

// La scelta della lettura sopra un elenco di persone (Decisioni di Roberto del 2026-12-01):
// «Ordine alfabetico» o «Per ranking» (dal punteggio più alto, l'ordine di partenza) e, dove
// serve, la ricerca «Per nominativo». Il pattern non ordina niente: riceve la scelta e la
// restituisce, l'ordine lo fa `readList` su righe che chi lo usa gli passa.
export function ListReadingControls({
  value,
  onChange,
  search,
  className,
}: {
  value: ListReading
  onChange: (value: ListReading) => void
  /** La ricerca per nominativo: assente, il campo non c'è. */
  search?: { value: string; onChange: (value: string) => void }
  className?: string
}) {
  return (
    <FilterBar className={className} search={search ? { ...search, placeholder: 'Cerca un nominativo', label: 'Per nominativo' } : undefined}>
      <ToggleGroup type="single" aria-label="Ordine dell'elenco" value={value} onValueChange={(v) => v && onChange(v as ListReading)}>
        <ToggleGroupItem value="alpha">Ordine alfabetico</ToggleGroupItem>
        <ToggleGroupItem value="rank">Per ranking</ToggleGroupItem>
      </ToggleGroup>
    </FilterBar>
  )
}
