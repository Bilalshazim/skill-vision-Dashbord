import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { assessmentApi } from '@/lib/api/assessment'
import { isDemoMode } from '@/lib/demo-mode'
import { CODES, type State5p, expOf, mean, normalizeState } from '@/modules/assessment/gestione5p/model'
import { useAssessment } from '@/modules/assessment/lib/AssessmentContext'
import { assessmentResults, type RankedPerson } from '@/modules/assessment/lib/results'
import { useRoi } from '@/modules/assessment/lib/use-roi'

export const ASSESSMENT_HOME = '/assessment/home'

// Quello che le quattro pagine dei risultati di Assessment hanno in comune:
// i testi (ui-text, `res`), i numeri (lib/results.ts), la finestra della
// pagina (numero, titolo, domanda), la riga del percorso che parte da "Home",
// e la nota dei dati dimostrativi con il nome della società.
export function useAssessmentResults(slug: string) {
  const { state, lang, ui, company } = useAssessment()
  const res = ui.res
  // I VALORI ATTESI del piano 5P (2026-12-01): l'atteso delle competenze professionali di ogni
  // area è la media delle 25 voci (colonna dell'area, altrimenti Base). Si legge soltanto: lo
  // stesso documento e la stessa chiave della pagina della Valutazione 5P.
  const companyId = company?.id ?? null
  const q5p = useQuery({ queryKey: ['assessment', '5p', companyId], enabled: !!companyId, queryFn: () => assessmentApi.get5p(companyId!), staleTime: 60_000 })
  const s5 = useMemo(() => (q5p.data?.state ? normalizeState(q5p.data.state as Partial<State5p>) : null), [q5p.data])
  const data = useMemo(() => {
    const hardTarget = s5 ? (area: string) => mean(CODES.map((c) => expOf(s5, area, c)?.value ?? null)) : undefined
    return assessmentResults(state, lang, hardTarget)
  }, [state, lang, s5])
  const win = res.windows.find((w: { slug: string }) => w.slug === slug)!
  const roi = useRoi()
  const f = { A: state.settings.modulo === 'A' || state.settings.modulo === 'AB', B: state.settings.modulo === 'B' || state.settings.modulo === 'AB' }
  return {
    res,
    data,
    win,
    /** L'etichetta della home sopra il titolo: «01 · Rendimento». */
    theme: win.theme as string,
    f,
    crumbs: [{ label: res.home, to: ASSESSMENT_HOME }],
    home: { label: res.backHome, to: ASSESSMENT_HOME },
    // Con il bilancio caricato gli euro ci sono: la nota dice solo che i dati sono dimostrativi.
    demoNote: isDemoMode() ? (roi.status === 'ready' ? (company?.name ?? '—') : `${company?.name ?? '—'} · ${res.roiDemoNote}`) : undefined,
    /** Le prime tre persone di una fascia, una riga ciascuna: nome, mansione, valore espresso. */
    topThree: (list: RankedPerson[]) =>
      list.slice(0, 3).map((r) => ({ id: r.e.id, text: `${r.e.nome} ${r.e.cognome} · ${r.e.ruolo || r.e.mansione} · ${res.indexPct(r.index)}` })),
  }
}
