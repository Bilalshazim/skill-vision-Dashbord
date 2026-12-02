import type { Prisma } from '@prisma/client'

// Pulizia dell'anagrafica contro il file di riferimento (Decisioni di Roberto del 2026-12-01):
// in produzione Acme aveva 261 nominativi per 122 dipendenti, fra doppioni e residui di
// caricamenti sbagliati (il file completo letto come piano: il nome dell'area finiva nel nome,
// «Assistenza Clienti COSTA Elisa»). Ogni persona del file si riconosce per società + nominativo
// normalizzato: maiuscole, accenti e ordine di cognome e nome non contano, e si accetta un nome
// sporcato da parole dell'area, della mansione o della qualifica. Per ogni persona resta un solo
// dipendente: i suoi doppioni gli passano i dati e si cancellano; se un dato non si può passare
// senza perderlo (due schede della stessa voce), il doppione si archivia invece di cancellarsi.
// Chi non è nel file si archivia, non si cancella: si ritrova con «Mostra archiviati».

/** Le parole di un nome: minuscole, senza accenti, solo lettere. */
export function nameTokens(s: string | null | undefined): string[] {
  return (s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
}

/** La chiave di una persona: le parole del nome in ordine alfabetico («COSTA Elisa» = «Elisa Costa»). */
export const personKey = (cognome: string, nome: string) => nameTokens(`${cognome} ${nome}`).sort().join(' ')

/** Parole d'intestazione che un caricamento sbagliato ha scritto al posto dei nomi. */
const HEADER_WORDS = ['ruolo', 'area', 'qualifica', 'dirigente', 'impiegato', 'impiegata', 'quadro', 'operaio', 'operaia', 'valutato', 'dipendente', 'data', 'sig', 'nome', 'cognome']

export type RecEmployee = {
  id: string
  clientId: string
  nome: string
  cognome: string
  area: string
  ruolo: string
  mansione: string
  livelloCcnl: string
  archivedAt: Date | null
  createdAt: Date
  externalId: string | null
  /** Quante righe di dati porta: punteggi, schede, storico, assenze, assegnazioni, inviti. */
  data: number
}
export type RecPerson = { cognome: string; nome: string }
export type RecGroup = { person: RecPerson; keeper: RecEmployee; dups: RecEmployee[]; rename: boolean }
export type RecPlan = { groups: RecGroup[]; outsiders: RecEmployee[]; unmatched: RecPerson[] }

/** `small` è contenuto in `big` contando le ripetizioni; restituisce le parole in più, o null. */
function extraTokens(small: string[], big: string[]): string[] | null {
  const left = [...big]
  for (const t of small) {
    const i = left.indexOf(t)
    if (i < 0) return null
    left.splice(i, 1)
  }
  return left
}

/**
 * Chi resta e chi è un doppione, senza toccare il database. Prima i nomi identici (a meno di
 * maiuscole, accenti e ordine), poi i nomi sporcati: un dipendente con parole in più, tutte
 * parole di area, mansione, qualifica o intestazione, va alla persona solo se ce n'è una sola
 * che gli corrisponde.
 */
export function planReconcile(emps: RecEmployee[], people: RecPerson[], context: string[] = []): RecPlan {
  const persons = new Map<string, RecPerson>()
  for (const p of people) {
    const k = personKey(p.cognome, p.nome)
    if (k && !persons.has(k)) persons.set(k, p)
  }
  const vocabBase = new Set([...HEADER_WORDS, ...context.flatMap(nameTokens)])
  const taken = new Map<string, { key: string; exact: boolean }>()
  const empTok = new Map(emps.map((e) => [e.id, nameTokens(`${e.cognome} ${e.nome}`)]))

  for (const e of emps) {
    const k = [...empTok.get(e.id)!].sort().join(' ')
    if (persons.has(k)) taken.set(e.id, { key: k, exact: true })
  }
  for (const e of emps) {
    if (taken.has(e.id)) continue
    const tok = empTok.get(e.id)!
    const vocab = new Set([...vocabBase, ...nameTokens(`${e.area} ${e.ruolo} ${e.mansione} ${e.livelloCcnl}`)])
    const hits = [...persons.keys()].filter((k) => {
      const extra = extraTokens(k.split(' '), tok)
      return extra != null && extra.length > 0 && extra.every((t) => vocab.has(t))
    })
    if (hits.length === 1) taken.set(e.id, { key: hits[0], exact: false })
  }

  const rank = (e: RecEmployee) => [taken.get(e.id)!.exact ? 1 : 0, e.archivedAt ? 0 : 1, e.data, e.externalId ? 1 : 0, -e.createdAt.getTime()]
  const better = (a: RecEmployee, b: RecEmployee) => {
    const ra = rank(a)
    const rb = rank(b)
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i] ? a : b
    return a
  }
  const groups: RecGroup[] = []
  const unmatched: RecPerson[] = []
  for (const [k, person] of persons) {
    const mine = emps.filter((e) => taken.get(e.id)?.key === k)
    if (!mine.length) {
      unmatched.push(person)
      continue
    }
    const keeper = mine.reduce(better)
    // Il nome si corregge se era sporcato o con cognome e nome invertiti.
    const swapped = nameTokens(keeper.cognome).join(' ') !== nameTokens(person.cognome).join(' ')
    groups.push({ person, keeper, dups: mine.filter((e) => e !== keeper), rename: !taken.get(keeper.id)!.exact || swapped })
  }
  return { groups, outsiders: emps.filter((e) => !taken.has(e.id)), unmatched }
}

export type RecReport = {
  people: number
  matched: number
  unmatched: number
  /** Doppioni uniti al dipendente che resta e cancellati. */
  merged: number
  /** Doppioni con dati che non si potevano passare: archiviati. */
  archivedDups: number
  /** Nomi corretti (sporcati da area o mansione). */
  renamed: number
  /** Dipendenti del file che erano archiviati e tornano in organico. */
  restored: number
  /** Persone fuori dal file archiviate. */
  archivedOthers: number
  /** clientId dei doppioni → clientId del dipendente che resta. */
  mapping: { from: string; to: string }[]
}

const ARCHIVE_NOTE_DUP = (name: string) => `Doppione di ${name}: pulizia dell'anagrafica del 2026-12-01`
const ARCHIVE_NOTE_OUT = 'Non presente nel file di riferimento: pulizia dell’anagrafica del 2026-12-01'

const cap = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase().replace(/(^|[\s'’-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase())

/** Legge i dipendenti della società con quanti dati porta ognuno. */
export async function loadRecEmployees(tx: Prisma.TransactionClient, companyId: string): Promise<RecEmployee[]> {
  const rows = await tx.employee.findMany({
    where: { companyId },
    select: {
      id: true,
      clientId: true,
      nome: true,
      cognome: true,
      area: true,
      ruolo: true,
      mansione: true,
      livelloCcnl: true,
      archivedAt: true,
      createdAt: true,
      externalId: true,
      _count: { select: { softScores: true, hardSources: true, softSnapshots: true, hardSnapshots: true, evaluationsOf: true, testInvitations: true, absences: true } },
    },
  })
  return rows.map(({ _count, ...e }) => ({ ...e, data: Object.values(_count).reduce((n, v) => n + v, 0) }))
}

/** Esegue il piano (in una transazione aperta da chi chiama). Con `dryRun` conta e basta. */
export async function applyReconcile(tx: Prisma.TransactionClient, companyId: string, plan: RecPlan, opts: { archiveOthers: boolean; dryRun: boolean }): Promise<RecReport> {
  const report: RecReport = {
    people: plan.groups.length + plan.unmatched.length,
    matched: plan.groups.length,
    unmatched: plan.unmatched.length,
    merged: 0,
    archivedDups: 0,
    renamed: 0,
    restored: 0,
    archivedOthers: 0,
    mapping: [],
  }
  const now = new Date()
  for (const g of plan.groups) {
    const k = g.keeper
    const fullName = `${cap(g.person.nome)} ${cap(g.person.cognome)}`
    for (const d of g.dups) {
      report.mapping.push({ from: d.clientId, to: k.clientId })
      if (opts.dryRun) {
        report.merged++
        continue
      }
      // Punteggi e schede, voce per voce. Una riga vuota del doppione si toglie; una riga piena
      // passa al dipendente che resta se lui non ce l'ha o ce l'ha vuota. Due righe piene della
      // stessa voce restano tutte e due: il doppione si archivia, non si cancella.
      const keepSoft = new Map((await tx.employeeSoftScore.findMany({ where: { employeeId: k.id }, select: { id: true, skillId: true, ottenuto: true } })).map((r) => [r.skillId, r]))
      for (const r of await tx.employeeSoftScore.findMany({ where: { employeeId: d.id }, select: { id: true, skillId: true, ottenuto: true } })) {
        const mine = keepSoft.get(r.skillId)
        if (!(r.ottenuto > 0)) await tx.employeeSoftScore.delete({ where: { id: r.id } })
        else if (!mine || !(mine.ottenuto > 0)) {
          if (mine) await tx.employeeSoftScore.delete({ where: { id: mine.id } })
          await tx.employeeSoftScore.update({ where: { id: r.id }, data: { employeeId: k.id } })
        }
      }
      const filled = (scores: Prisma.JsonValue) => !!scores && typeof scores === 'object' && Object.values(scores).some((v) => typeof v === 'number' && v > 0)
      const keepHard = new Map((await tx.employeeHardSource.findMany({ where: { employeeId: k.id }, select: { id: true, source: true, scores: true } })).map((r) => [r.source, r]))
      for (const r of await tx.employeeHardSource.findMany({ where: { employeeId: d.id }, select: { id: true, source: true, scores: true } })) {
        const mine = keepHard.get(r.source)
        if (!filled(r.scores)) await tx.employeeHardSource.delete({ where: { id: r.id } })
        else if (!mine || !filled(mine.scores)) {
          if (mine) await tx.employeeHardSource.delete({ where: { id: mine.id } })
          await tx.employeeHardSource.update({ where: { id: r.id }, data: { employeeId: k.id } })
        }
      }
      // Storico, assenze, assegnazioni e inviti non hanno vincoli: passano tutti.
      await tx.softAssessmentSnapshot.updateMany({ where: { employeeId: d.id }, data: { employeeId: k.id } })
      await tx.hardAssessmentSnapshot.updateMany({ where: { employeeId: d.id }, data: { employeeId: k.id } })
      await tx.employeeAbsence.updateMany({ where: { employeeId: d.id }, data: { employeeId: k.id } })
      await tx.employeeEvaluationAssignment.updateMany({ where: { targetEmployeeId: d.id }, data: { targetEmployeeId: k.id } })
      await tx.testInvitation.updateMany({ where: { employeeId: d.id }, data: { employeeId: k.id } })
      await tx.employee.updateMany({ where: { companyId, responsabileClientId: d.clientId }, data: { responsabileClientId: k.clientId } })
      const full = await tx.employee.findUniqueOrThrow({ where: { id: d.id }, select: { externalSource: true, externalId: true, externalUpdatedAt: true, birthYear: true, externalProfile: true } })
      const keeperExt = await tx.employee.findUniqueOrThrow({ where: { id: k.id }, select: { externalId: true } })
      if (full.externalId && !keeperExt.externalId) {
        await tx.employee.update({ where: { id: d.id }, data: { externalSource: null, externalId: null } })
        await tx.employee.update({
          where: { id: k.id },
          data: { externalSource: full.externalSource, externalId: full.externalId, externalUpdatedAt: full.externalUpdatedAt, birthYear: full.birthYear, externalProfile: full.externalProfile ?? undefined },
        })
      }
      // I campi vuoti del dipendente che resta prendono quelli del doppione.
      const fill: Prisma.EmployeeUpdateInput = {}
      if (!k.area && d.area) fill.area = d.area
      if (!k.ruolo && d.ruolo) fill.ruolo = d.ruolo
      if (!k.livelloCcnl && d.livelloCcnl) fill.livelloCcnl = d.livelloCcnl
      if (Object.keys(fill).length) await tx.employee.update({ where: { id: k.id }, data: fill })
      const left = (await tx.employeeSoftScore.count({ where: { employeeId: d.id } })) + (await tx.employeeHardSource.count({ where: { employeeId: d.id } }))
      if (left) {
        await tx.employee.update({ where: { id: d.id }, data: { archivedAt: d.archivedAt ?? now, archiveReason: 'ALTRO', archiveNote: ARCHIVE_NOTE_DUP(fullName) } })
        report.archivedDups++
      } else {
        await tx.employee.delete({ where: { id: d.id } })
        report.merged++
      }
    }
    const data: Prisma.EmployeeUpdateInput = {}
    if (g.rename) {
      data.cognome = cap(g.person.cognome)
      data.nome = cap(g.person.nome)
      report.renamed++
    }
    if (k.archivedAt) {
      data.archivedAt = null
      data.archiveReason = null
      data.archiveNote = null
      report.restored++
    }
    if (!opts.dryRun && Object.keys(data).length) await tx.employee.update({ where: { id: k.id }, data })
  }
  if (opts.archiveOthers) {
    const ids = plan.outsiders.filter((e) => !e.archivedAt).map((e) => e.id)
    report.archivedOthers = ids.length
    if (!opts.dryRun && ids.length) await tx.employee.updateMany({ where: { id: { in: ids } }, data: { archivedAt: now, archiveReason: 'ALTRO', archiveNote: ARCHIVE_NOTE_OUT } })
  }
  return report
}
