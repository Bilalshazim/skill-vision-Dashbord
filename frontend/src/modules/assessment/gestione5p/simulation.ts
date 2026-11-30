import {
  CODES,
  type Eval5p,
  type Person,
  PS,
  type PlanLog,
  type SourceKey,
  type State5p,
  addEntry,
  blank,
  cap,
  cellStr,
  dn,
  finalMeans,
  mean,
  newPerson,
  norm,
  num,
  pMeans,
  splitFull,
  syncAuto,
  today,
  typeOf,
  uid,
} from '@/modules/assessment/gestione5p/model'
import { ensureRoleProfile } from '@/modules/assessment/lib/role-census'
import type { AssessmentState, Employee, HardHistoryEntry } from '@/modules/assessment/lib/types'

// Il file completo della simulazione APEX 5D di Roberto (2026-11-27, «IL PIU DETTAGLIATO
// COMPETENZE_PROFESSIONALI»): oltre ai fogli del questionario ha VALUTAZIONI (una riga per scheda
// compilata: tipo, valutato, valutatore, data, 25 voti, nota), RIEPILOGO PERSONE (area, ruolo,
// qualifica) e VALORI ATTESI (base e per area). Da un file così si ricavano insieme il piano (chi
// valuta chi), le schede raccolte, i valori attesi e i voti professionali di ogni persona.
// L'importatore del piano a quattro fogli (importPlan) resta per il modello vuoto.

type XlsxMod = typeof import('xlsx')
type WorkBook = import('xlsx').WorkBook
type Row = unknown[]

export type SimPerson = { key: string; cog: string; nom: string; area: string; ruolo: string; qualifica: string }
export type SimEval = { tipo: SourceKey; valutato: string; valutatore: string; ruolo: string; data: string; scores: Record<string, number>; nota: string }
export type SimArea = { area: string; people: number; media: number | null; auto: number | null; atteso: number | null }
export type SimReport = {
  file: string
  rows: number
  byType: Record<SourceKey, number>
  people: number
  evaluated: number
  onlySelf: string[]
  mediaFinale: number | null
  autoMedia: number | null
  atteso: number | null
  areas: SimArea[]
  withNotes: number
  problems: string[]
}
export type Simulation = { state: State5p; people: SimPerson[]; evals: SimEval[]; report: SimReport }

const findSheet = (wb: WorkBook, re: RegExp) => wb.SheetNames.find((n) => re.test(n.trim()))
const rowsOf = (X: XlsxMod, wb: WorkBook, name: string) => X.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true, blankrows: false }) as Row[]
const lower = (r: Row) => r.map((c) => cellStr(c).toLowerCase())

/** Il file ha il foglio VALUTAZIONI con valutato, valutatore, tipo e le 25 voci. */
export function isSimulationWorkbook(X: XlsxMod, wb: WorkBook): boolean {
  const sh = findSheet(wb, /^valutazioni$/i)
  if (!sh) return false
  const h = lower(rowsOf(X, wb, sh)[0] ?? [])
  return ['valutato', 'valutatore', 'tipo', 'a1', 'e5'].every((k) => h.includes(k))
}

// La data di Excel (numero di giorni dal 1900) o una data scritta.
function isoDate(v: unknown): string {
  if (typeof v === 'number' && v > 20000) return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10)
  const s = cellStr(v)
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/)
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : today()
}

const personKey = (raw: string) => {
  const [cog, nom] = splitFull(raw)
  return { cog, nom, key: norm(`${cog} ${nom}`) }
}

export function readSimulation(X: XlsxMod, wb: WorkBook, file: string, prev: State5p): Simulation | { error: string } {
  const problems: string[] = []
  const shV = findSheet(wb, /^valutazioni$/i)
  if (!shV) return { error: 'Il file non ha il foglio VALUTAZIONI.' }
  const rows = rowsOf(X, wb, shV)
  const hd = lower(rows[0] ?? [])
  const col = (k: string) => hd.indexOf(k)
  const cTipo = col('tipo')
  const cVal = col('valutato')
  const cArea = col('area')
  const cRuolo = col('ruolo valutato')
  const cEv = col('valutatore')
  const cRuoloEv = col('ruolo valutatore')
  const cData = col('data')
  const cNota = col('nota')
  const cCodes = CODES.map((c) => col(c.toLowerCase()))
  if (cTipo < 0 || cVal < 0 || cEv < 0 || cCodes.some((j) => j < 0)) return { error: 'Il foglio VALUTAZIONI non ha le colonne attese (Tipo, Valutato, Valutatore, A1…E5).' }

  // Le persone: RIEPILOGO PERSONE se c'è (area, ruolo, qualifica), poi chiunque compaia nelle schede.
  const people = new Map<string, SimPerson>()
  const shP = findSheet(wb, /riepilogo\s+persone/i)
  if (shP) {
    const pr = rowsOf(X, wb, shP)
    const ph = lower(pr[0] ?? [])
    const pc = (k: string) => ph.indexOf(k)
    const [iV, iA, iR, iQ] = [pc('valutato'), pc('area'), pc('ruolo'), pc('qualifica')]
    for (const r of pr.slice(1)) {
      const raw = cellStr(r[iV])
      if (!raw || !/\p{L}/u.test(raw)) continue
      const k = personKey(raw)
      if (!k.nom) continue
      if (!people.has(k.key)) people.set(k.key, { ...k, area: cellStr(r[iA]), ruolo: cellStr(r[iR]), qualifica: iQ >= 0 ? cellStr(r[iQ]) : '' })
    }
  }
  const ensure = (raw: string, area: string, ruolo: string) => {
    const k = personKey(raw)
    const p = people.get(k.key)
    if (p) {
      if (!p.area) p.area = area
      if (!p.ruolo) p.ruolo = ruolo
      return p
    }
    const n = { ...k, area, ruolo, qualifica: '' }
    people.set(k.key, n)
    return n
  }

  const evals: SimEval[] = []
  const byType: Record<SourceKey, number> = { DIR: 0, PEER: 0, AUTO: 0 }
  rows.slice(1).forEach((r, i) => {
    const line = i + 2
    const valutato = cellStr(r[cVal])
    if (!valutato) return
    const tipo = typeOf(r[cTipo])
    if (!tipo) {
      problems.push(`Riga ${line}: tipo «${cellStr(r[cTipo])}» non riconosciuto`)
      return
    }
    const valutatore = cellStr(r[cEv]) || (tipo === 'AUTO' ? valutato : '')
    if (!valutatore) {
      problems.push(`Riga ${line}: manca il valutatore`)
      return
    }
    const pv = ensure(valutato, cArea >= 0 ? cellStr(r[cArea]) : '', cRuolo >= 0 ? cellStr(r[cRuolo]) : '')
    const pe = tipo === 'AUTO' ? pv : ensure(valutatore, '', cRuoloEv >= 0 ? cellStr(r[cRuoloEv]) : '')
    const scores: Record<string, number> = {}
    CODES.forEach((c, j) => {
      const v = num(r[cCodes[j]])
      if (v != null && !Number.isNaN(v) && v >= 1 && v <= 10) scores[c] = v
    })
    const n = Object.keys(scores).length
    if (n < CODES.length) problems.push(`Riga ${line}: ${CODES.length - n} voti mancanti o fuori scala 1–10`)
    byType[tipo]++
    evals.push({ tipo, valutato: dn(pv), valutatore: dn(pe), ruolo: cRuoloEv >= 0 ? cellStr(r[cRuoloEv]) : '', data: isoDate(cData >= 0 ? r[cData] : ''), scores, nota: cNota >= 0 ? cellStr(r[cNota]) : '' })
  })
  if (!evals.length) return { error: 'Il foglio VALUTAZIONI non ha schede compilate.' }

  // Lo stato 5P: persone, piano dalle schede, schede raccolte, valori attesi.
  const S: State5p = { ...blank(), company: prev.company, mail: prev.mail, set: prev.set, pianoId: prev.demo ? blank().pianoId : prev.pianoId }
  const byKey = new Map<string, Person>()
  for (const p of people.values()) {
    const np = newPerson(p.cog, p.nom, { gruppo: p.area, mans: p.ruolo, auto: false })
    S.people.push(np)
    byKey.set(p.key, np)
  }
  const pOf = (name: string) => byKey.get(norm(name))
  for (const e of evals) {
    if (e.tipo === 'AUTO') {
      const p = pOf(e.valutato)
      if (p) p.auto = true
    } else addEntry(S, e.valutatore, e.tipo, e.valutato)
  }
  syncAuto(S)
  S.evals = evals.map(
    (e): Eval5p => ({ id: uid(), valutato: e.valutato, tipo: e.tipo, valutatore: e.valutatore, ruolo: e.ruolo, data: e.data, scores: e.scores, notes: e.nota ? { GEN: e.nota } : {}, source: file }),
  )
  // Le schede ci sono tutte: ogni valutatore risulta raggiunto alla data della sua ultima scheda.
  for (const e of evals) {
    const k = norm(e.valutatore)
    if (!S.sent[k] || S.sent[k] < e.data) S.sent[k] = e.data
  }
  const expected = readExpected(X, wb, S, [...people.values()].map((p) => p.area))
  S.log = { file, date: today(), auto: [], verify: [], unknown: [], ignored: [], fixed: [], merged: [], added: [], expected: expected || undefined } satisfies PlanLog

  return { state: S, people: [...people.values()], evals, report: reportOf(S, file, evals, byType, problems) }
}

// VALORI ATTESI: la colonna «Base (tutti)» e una colonna per area. Il foglio di Roberto ha due blocchi
// (i valori inseriti, con colonne vuote, e «Valore atteso effettivo per area», già completato con la
// base): per ogni area vale l'ultima colonna con il suo nome, cioè quella effettiva. Una cella vuota
// resta vuota e il calcolo usa la base (expOf).
function readExpected(X: XlsxMod, wb: WorkBook, S: State5p, areas: string[]): number {
  const sh = findSheet(wb, /attes/i)
  if (!sh) return 0
  const rows = rowsOf(X, wb, sh)
  const h = rows.findIndex((r) => (r || []).some((c) => /^(codice|cod\.?)$/i.test(cellStr(c))))
  if (h < 0) return 0
  const hd = rows[h].map(cellStr)
  const cCode = hd.findIndex((s) => /^(codice|cod\.?)$/i.test(s))
  const cBase = hd.findIndex((s) => /base|tutti/i.test(s))
  const wanted = [...new Set(areas.filter(Boolean))]
  const gcol = new Map<string, number>()
  hd.forEach((s, j) => {
    const a = wanted.find((x) => x.toLowerCase() === s.toLowerCase())
    if (a) gcol.set(a, j)
  })
  let n = 0
  for (const r of rows.slice(h + 1)) {
    const code = cellStr(r[cCode]).toUpperCase()
    if (!CODES.includes(code)) continue
    const put = (obj: Record<string, number>, j: number) => {
      const v = num(r[j])
      if (v == null || Number.isNaN(v) || cellStr(r[j]) === '') return
      obj[code] = v > 10 ? v / 10 : v
      n++
    }
    if (cBase >= 0) put(S.exp.base, cBase)
    for (const [a, j] of gcol) {
      S.exp.groups[a] = S.exp.groups[a] || {}
      put(S.exp.groups[a], j)
    }
  }
  return n
}

function reportOf(S: State5p, file: string, evals: SimEval[], byType: Record<SourceKey, number>, problems: string[]): SimReport {
  const per = S.people.map((p) => {
    const mine = S.evals.filter((e) => norm(e.valutato) === norm(dn(p)))
    const fin = finalMeans(mine.filter((e) => e.tipo !== 'AUTO'))
    const au = pMeans(mine.filter((e) => e.tipo === 'AUTO'))
    const x = PS.map((d) => mean(CODES.filter((c) => c[0] === d.k).map((c) => S.exp.groups[p.gruppo]?.[c] ?? S.exp.base[c] ?? null)))
    return { p, T: fin.T, A: au.T, X: x.every((v) => v != null) ? mean(x) : null }
  })
  const ev = per.filter((r) => r.T != null)
  const areaNames = [...new Set(S.people.map((p) => p.gruppo).filter(Boolean))]
  const areas = areaNames.map((area) => {
    const e = ev.filter((r) => r.p.gruppo === area)
    return { area, people: e.length, media: mean(e.map((r) => r.T)), auto: mean(e.map((r) => r.A)), atteso: per.find((r) => r.p.gruppo === area)?.X ?? null }
  })
  return {
    file,
    rows: evals.length,
    byType,
    people: S.people.length,
    evaluated: ev.length,
    onlySelf: per.filter((r) => r.T == null).map((r) => dn(r.p)),
    mediaFinale: mean(ev.map((r) => r.T)),
    autoMedia: mean(ev.map((r) => r.A)),
    // Come in RIEPILOGO AREE: la media dei valori attesi delle aree.
    atteso: mean(areas.map((a) => a.atteso)),
    areas,
    withNotes: evals.filter((e) => e.nota).length,
    problems,
  }
}

// ---------- i voti professionali di ogni persona (Anagrafica e pagine dei risultati) ----------

const r2 = (v: number) => Math.round(v * 100) / 100
const SRC_OF: Record<SourceKey, 'resp' | 'peer' | 'auto'> = { DIR: 'resp', PEER: 'peer', AUTO: 'auto' }

/**
 * I dipendenti da creare o aggiornare con i voti del file. Una persona già in anagrafica si
 * riconosce per cognome e nome (il file non ha email): tiene tutto il resto (soft skill, RAL,
 * storico) e prende area, mansione e i voti professionali del file. Chi non c'è si aggiunge.
 * `create`: addNewEmployee, passato da fuori come nell'importazione dell'anagrafica.
 */
export function simulationEmployees(
  state: AssessmentState,
  sim: Simulation,
  create: (draft: AssessmentState, fields: Partial<Employee> & Pick<Employee, 'nome' | 'cognome'>) => Employee,
): { creates: Employee[]; updates: Employee[]; roleProfiles: { roleName: string; profile: AssessmentState['roleProfiles'][string] }[]; links: Map<string, string> } {
  const draft = structuredClone(state)
  const pool = [...draft.employees.filter((e) => !e.archived), ...draft.employees.filter((e) => e.archived)]
  const creates: Employee[] = []
  const updates: Employee[] = []
  const newRoles = new Set<string>()
  const links = new Map<string, string>()
  const periodId = `5p_${sim.state.pianoId}`
  for (const sp of sim.people) {
    const mine = sim.evals.filter((e) => norm(e.valutato) === sp.key)
    let emp = pool.find((e) => norm(`${e.cognome} ${e.nome}`) === sp.key)
    const isNew = !emp
    if (!emp) {
      if (sp.ruolo && !draft.roleProfiles[sp.ruolo]) newRoles.add(sp.ruolo)
      emp = create(draft, { cognome: cap(sp.cog), nome: sp.nom, area: sp.area || 'Unassigned', ruolo: sp.ruolo, livelloCcnl: sp.qualifica })
    } else {
      emp = structuredClone(emp)
      if (sp.area) emp.area = sp.area
      if (sp.ruolo) {
        if (!draft.roleProfiles[sp.ruolo]) newRoles.add(sp.ruolo)
        ensureRoleProfile(draft, sp.ruolo)
        emp.ruolo = sp.ruolo
      }
      if (!emp.livelloCcnl && sp.qualifica) emp.livelloCcnl = sp.qualifica
    }
    const hard: Employee['hard'] = { resp: {}, peer: {}, auto: {} }
    const by: Employee['hardEvaluatedBy'] = { resp: '', peer: '', auto: '' }
    const history: HardHistoryEntry[] = (emp.hardHistory || []).filter((h) => h.periodId !== periodId)
    for (const tipo of ['DIR', 'PEER', 'AUTO'] as SourceKey[]) {
      const evs = mine.filter((e) => e.tipo === tipo)
      if (!evs.length) continue
      const k = SRC_OF[tipo]
      CODES.forEach((c) => {
        const m = mean(evs.map((e) => e.scores[c] ?? null))
        if (m != null) hard[k][c] = r2(m)
      })
      by[k] = tipo === 'PEER' ? `${evs.length} colleghi` : [...new Set(evs.map((e) => e.valutatore))].join(', ')
      const dims = PS.map((d) => ({ code: d.k, name: d.n, score: Math.round((mean(CODES.filter((c) => c[0] === d.k).map((c) => hard[k][c] ?? null)) ?? 0) * 10) / 10 }))
      const date = evs.map((e) => e.data).sort().at(-1) as string
      history.push({ module: 'professional', periodId, periodLabel: 'Valutazione 5P', date: `${date}T12:00:00.000Z`, source: k, apexScore: Math.round(mean(dims.map((d) => d.score))! * 10) / 10, dims })
    }
    emp.hard = hard
    emp.hardEvaluatedBy = by
    emp.hardHistory = history
    const p = sim.state.people.find((x) => norm(dn(x)) === sp.key)
    if (p) links.set(p.id, emp.id)
    ;(isNew ? creates : updates).push(emp)
  }
  return { creates, updates, roleProfiles: [...newRoles].map((roleName) => ({ roleName, profile: draft.roleProfiles[roleName] })).filter((r) => r.profile), links }
}
