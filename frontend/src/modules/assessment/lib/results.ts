import { areaLabel, computeSoftSummary, evaluatedEmployees, hasHardFinal, hasSoft, orgCriticalAreas, orgCriticalRoles, primaryScore, roleCoveragePct, roleLabel, tierFor, worstCompetenza } from '@/modules/assessment/lib/calculations'
import { getSoftSkills, round1, type AssessmentLang } from '@/modules/assessment/lib/legacy-utils'
import { areaValues, orgValue, personIndex, roleValues, skillValues } from '@/modules/assessment/lib/role-index'
import { TIER_ORDER, type TierKey } from '@/modules/assessment/lib/tier-display'
import type { AssessmentState, Employee } from '@/modules/assessment/lib/types'

// I numeri delle pagine dei risultati di Assessment (CLAUDE.md, Fase 6, "Le
// pagine dei risultati"): tutto si calcola qui dai dati, le pagine scrivono
// le frasi. Una classificazione sola, le cinque fasce di `tierFor` (le stesse
// della Panoramica): sotto la norma = Da potenziare + Critici, sopra la norma
// = Alto potenziale + Alto valore. Le quote sono "sulle persone valutate", come
// dice CLAUDE.md: si classificano solo le persone con almeno una valutazione
// (chi non ne ha avrebbe punteggio 0 e finirebbe fra i Critici).

/** Il valore atteso, su 10: lo stesso benchmark di homeStats e della Panoramica. */
export const ATTESO = 7.0

export type RankedPerson = { e: Employee; score: number; tier: TierKey; index: number | null }

/** Gli interventi del piano di sviluppo, per fascia: gli stessi della Panoramica e dell'esportazione del piano d'azione. */
export const INTERVENTI: { key: 'training' | 'coaching' | 'reorg' | 'talent'; tier: TierKey }[] = [
  { key: 'training', tier: 'sviluppo' },
  { key: 'coaching', tier: 'valorizzare' },
  { key: 'reorg', tier: 'critica' },
  { key: 'talent', tier: 'top' },
]

/**
 * Il valore atteso delle competenze professionali di un'area, dai VALORI ATTESI del piano 5P
 * (la colonna dell'area, altrimenti Base). `null`: il piano non lo dice, vale l'atteso 7,0.
 */
export type HardTargetOf = (area: string) => number | null

/**
 * L'atteso di una persona sulla scala 1–10, nella vista scelta e con la stessa regola del
 * punteggio (primaryScore): trasversali, l'atteso delle sue soft skill; professionali, quello
 * della sua area; Completo, la media dei due, o quello della sola parte che ha.
 */
export function personExpected(e: Employee, state: AssessmentState, lang: AssessmentLang, hardTarget?: HardTargetOf): number {
  const m = state.settings.modulo
  const soft = computeSoftSummary(e, lang).overallAtteso || ATTESO
  const hard = hardTarget?.(e.area) ?? ATTESO
  if (m === 'A') return soft
  if (m === 'B') return hard
  if (!hasHardFinal(e) && hasSoft(e)) return soft
  if (!hasSoft(e) && hasHardFinal(e)) return hard
  return (soft + hard) / 2
}

export function assessmentResults(state: AssessmentState, lang: AssessmentLang, hardTarget?: HardTargetOf) {
  const f = { A: state.settings.modulo === 'A' || state.settings.modulo === 'AB', B: state.settings.modulo === 'B' || state.settings.modulo === 'AB' }
  const evaluated = evaluatedEmployees(state)
  const ranked: RankedPerson[] = evaluated
    .map((e) => {
      const score = primaryScore(e, state, lang)
      return { e, score, tier: tierFor(score, lang).key as TierKey, index: personIndex(e, state, lang) }
    })
    .sort((a, b) => b.score - a.score)
  const total = ranked.length
  const byTier = Object.fromEntries(TIER_ORDER.map((k) => [k, ranked.filter((r) => r.tier === k)])) as Record<TierKey, RankedPerson[]>
  const above = byTier.top.length + byTier.valorizzare.length
  const below = byTier.sviluppo.length + byTier.critica.length
  const pct = (n: number) => (total ? Math.round((n / total) * 100) : null)

  // Interventi: ogni persona sta in una fascia sola, quindi ha un intervento
  // solo e conta una volta (CLAUDE.md: "una persona con più interventi conta
  // una volta"). "Nella norma" non ha un intervento.
  const interventi = INTERVENTI.map((i) => ({ ...i, count: byTier[i.tier].length }))
  const withIntervention = interventi.reduce((n, i) => n + i.count, 0)
  const mostFrequent = interventi.reduce((best, i) => (i.count > best.count ? i : best), interventi[0])

  // Competenza più forte: la competenza trasversale con la distanza positiva
  // più alta dall'atteso, sulla media delle persone valutate.
  let bestSoft: { name: string; gap: number; value: number; expected: number } | null = null
  if (f.A && total) {
    for (const s of getSoftSkills(lang)) {
      const vals = evaluated.map((e) => e.soft[s.id]).filter((v): v is { ottenuto: number; atteso: number } => !!v && v.ottenuto > 0)
      if (!vals.length) continue
      const gap = round1(vals.reduce((n, v) => n + (v.ottenuto - v.atteso), 0) / vals.length)
      if (gap > 0 && (!bestSoft || gap > bestSoft.gap))
        bestSoft = { name: s.name, gap, value: round1(vals.reduce((n, v) => n + v.ottenuto, 0) / vals.length), expected: round1(vals.reduce((n, v) => n + v.atteso, 0) / vals.length) }
    }
  }

  // Dove si perde: aree e mansioni sotto l'atteso, dalla più lontana (come
  // "Dove guardare" nella Panoramica), e la competenza più lontana.
  const gapRows = (list: { label: string; avg: number }[]) =>
    list
      .map((r) => ({ label: r.label, gap: round1(ATTESO - r.avg) }))
      .filter((r) => r.gap > 0.05)
      .sort((a, b) => b.gap - a.gap)
  const allAreas = total ? orgCriticalAreas(state, lang, 50) : []
  // L'atteso di ogni area (Decisioni di Roberto del 2026-12-01): non più 7,0 per tutte, ma i
  // VALORI ATTESI configurati, come media degli attesi delle persone valutate dell'area.
  const areaExpected = new Map(
    allAreas.map((a) => {
      const list = evaluated.filter((e) => e.area === a.area).map((e) => personExpected(e, state, lang, hardTarget))
      return [a.area, list.length ? round1(list.reduce((n, v) => n + v, 0) / list.length) : ATTESO] as const
    }),
  )
  const expOfArea = (area: string) => areaExpected.get(area) ?? ATTESO
  const areasBelow = allAreas
    .map((a) => ({ label: areaLabel(a.area, lang), gap: round1(expOfArea(a.area) - a.avg) }))
    .filter((r) => r.gap > 0.05)
    .sort((a, b) => b.gap - a.gap)
  const rolesBelow = total ? gapRows(orgCriticalRoles(state, lang, 50).map((r) => ({ label: roleLabel(r.ruolo, lang), avg: r.avg }))) : []
  const worstSkill = total ? worstCompetenza(state, lang, f) : null
  // La mansione più lontana dentro l'area più lontana: è da lì che si suggerisce di partire.
  const worstAreaName = areasBelow[0]?.label
  const inArea = new Map<string, number[]>()
  ranked.filter((r) => areaLabel(r.e.area, lang) === worstAreaName && r.e.ruolo).forEach((r) => inArea.set(r.e.ruolo, [...(inArea.get(r.e.ruolo) ?? []), r.score]))
  const mean = (l: number[]) => l.reduce((n, v) => n + v, 0) / l.length
  const worstRoleInArea = [...inArea.entries()].sort((a, b) => mean(a[1]) - mean(b[1]))[0]?.[0] ?? null

  // Il grafico a flussi: per ogni fascia, quante persone hanno il colloquio di
  // restituzione nel piano di sviluppo e quante nessun intervento. Il tipo di
  // intervento per persona non è un dato: per ora solo questi due esiti.
  const flows = TIER_ORDER.map((k) => ({ tier: k, withFeedback: byTier[k].filter((r) => r.e.feedbackNeeded).length, without: byTier[k].filter((r) => !r.e.feedbackNeeded).length }))

  // Il valore espresso: a schermo senza decimali, il gap è sempre il numero
  // mostrato meno 100. Sotto e oltre l'atteso si contano sul numero mostrato.
  const value = orgValue(state, lang)
  const index = value ? Math.round(value.valore) : null
  const shown = ranked.flatMap((r) => (r.index == null ? [] : [Math.round(r.index)]))
  const byRole = new Map<string, number[]>()
  ranked.forEach((r) => r.index != null && r.e.ruolo && byRole.set(r.e.ruolo, [...(byRole.get(r.e.ruolo) ?? []), r.index]))
  // Il valore espresso per area, nell'ordine delle aree delle Perdite invisibili (correzioni del 2026-11-09).
  const byAreaValue = total ? areaValues(state, lang) : new Map<string, number>()
  const withIndex = ranked.filter((r) => r.index != null)
  const roleGaps = [...byRole.entries()].map(([label, list]) => ({ label, gap: Math.round(mean(list)) - 100 })).sort((a, b) => a.gap - b.gap)

  // Le finestre di Le perdite invisibili (Decisioni di Roberto del 2026-11-26): per aree, mansioni,
  // persone e competenze il dato medio in alto e l'elenco dal peggiore al migliore. Tutto su 10,
  // la scala del grafico della sezione 1, con l'atteso 7,0.
  const meanOf = (l: number[]) => (l.length ? round1(l.reduce((n, v) => n + v, 0) / l.length) : null)
  const areaList = allAreas.map((a) => ({ label: areaLabel(a.area, lang), avg: a.avg, count: a.count }))
  const roleList = total ? orgCriticalRoles(state, lang, 500).map((r) => ({ label: roleLabel(r.ruolo, lang), avg: r.avg, count: r.count })) : []
  const belowList = [...byTier.sviluppo, ...byTier.critica].sort((a, b) => a.score - b.score)
  const skillList: { label: string; avg: number; expected: number }[] = []
  if (f.A && total) {
    for (const s of getSoftSkills(lang)) {
      const vals = evaluated.map((e) => e.soft[s.id]).filter((v): v is { ottenuto: number; atteso: number } => !!v && v.ottenuto > 0)
      if (vals.length) skillList.push({ label: s.name, avg: meanOf(vals.map((v) => v.ottenuto))!, expected: meanOf(vals.map((v) => v.atteso))! })
    }
    skillList.sort((a, b) => a.avg - a.expected - (b.avg - b.expected))
  }

  return {
    areaList,
    areaAvg: meanOf(areaList.map((a) => a.avg)),
    roleList,
    roleAvg: meanOf(roleList.map((r) => r.avg)),
    /** Le persone nelle fasce Da potenziare e Critici, dalla più bassa. */
    belowList,
    peopleAvg: meanOf(ranked.map((r) => r.score)),
    skillList,
    skillAvg: meanOf(skillList.map((s) => s.avg)),
    flows,
    feedbackEvaluated: flows.reduce((n, f) => n + f.withFeedback, 0),
    index,
    gap: index == null ? null : index - 100,
    gapMedio: value ? Math.round(value.gapMedio) : null,
    coverage: roleCoveragePct(state, lang),
    belowExpected: shown.filter((v) => v < 100).length,
    aboveExpected: shown.filter((v) => v > 100).length,
    areaValues: allAreas.flatMap((a) => (byAreaValue.has(a.area) ? [{ label: a.area, value: Math.round(byAreaValue.get(a.area)!) }] : [])),
    /** Il valore espresso per mansione, dalla più lontana dall'atteso («Vedi per mansione»). */
    roleValues: [...(total ? roleValues(state, lang) : new Map<string, number>()).entries()].map(([label, v]) => ({ label, value: Math.round(v) })).sort((a, b) => a.value - b.value),
    /** L'area con il valore espresso più basso, se è sotto l'atteso. */
    /** Il valore espresso per competenza, dalla più lontana dall'atteso («Vedi per competenze», 2026-11-16). */
    skillValues: (() => {
      const sv = total ? skillValues(state, lang) : { soft: new Map<string, number>(), hard: new Map<string, number>() }
      const rows = (m: Map<string, number>) => [...m.entries()].map(([label, v]) => ({ label, value: Math.round(v) }))
      // Le trasversali dalla più lontana dall'atteso; le 5P nell'ordine A…E.
      return { soft: rows(sv.soft).sort((a, b) => a.value - b.value), hard: rows(sv.hard).sort((a, b) => a.label.localeCompare(b.label)) }
    })(),
    worstAreaByValue: (() => {
      const w = [...byAreaValue.entries()].map(([label, v]) => ({ label, value: Math.round(v) })).sort((a, b) => a.value - b.value)[0]
      return w && w.value < 100 ? { label: w.label, gap: w.value - 100 } : null
    })(),
    /** Le tre persone più lontane sotto l'atteso e le tre più oltre, per le righe dei riquadri. */
    belowPeople: withIndex.filter((r) => Math.round(r.index!) < 100).sort((a, b) => a.index! - b.index!).slice(0, 3),
    abovePeople: withIndex.filter((r) => Math.round(r.index!) > 100).sort((a, b) => b.index! - a.index!).slice(0, 3),
    worstRoleByGap: roleGaps[0] && roleGaps[0].gap < 0 ? roleGaps[0] : null,
    total,
    employees: state.employees.length,
    ranked,
    byTier,
    above,
    below,
    abovePct: pct(above),
    belowPct: pct(below),
    interventi,
    withIntervention,
    withInterventionPct: pct(withIntervention),
    areas: allAreas.map((a) => ({ label: areaLabel(a.area, lang), avg: a.avg, expected: expOfArea(a.area), gap: round1(a.avg - expOfArea(a.area)) })),
    /** Quota del colloquio di restituzione sulle persone valutate: lo stesso numero della frase di Dove intervenire. */
    feedbackPct: pct(flows.reduce((n, f) => n + f.withFeedback, 0)),
    mostFrequent: mostFrequent && mostFrequent.count > 0 ? mostFrequent : null,
    feedbackDue: state.employees.filter((e) => e.feedbackNeeded).length,
    bestSoft,
    areasBelow,
    rolesBelow,
    worstArea: areasBelow[0] ?? null,
    worstRole: rolesBelow[0] ?? null,
    worstRoleInArea,
    worstSkill: worstSkill && worstSkill.gap < 0 ? worstSkill : null,
  }
}

export type AssessmentResults = ReturnType<typeof assessmentResults>
