// La traduzione del browser (Google Traduttore, Traduci di Chrome/Edge) sostituisce i nodi
// di testo con elementi <font> che React non conosce. Al cambio di pagina React prova a
// togliere o a inserire accanto a nodi che non sono più dove li aveva lasciati, e il DOM
// lancia `NotFoundError` su removeChild / insertBefore: la pagina cade sull'ErrorBoundary
// («Questa pagina non si è aperta»). È il rimedio indicato dal gruppo di React
// (facebook/react#11538): se il nodo non è più figlio di questo genitore, l'operazione
// si salta invece di rompere tutto. Il comportamento senza traduzione non cambia.
export function installTranslationGuard() {
  if (typeof Node !== 'function' || !Node.prototype) return
  const proto = Node.prototype as Node & { __svTranslationGuard?: boolean }
  if (proto.__svTranslationGuard) return
  proto.__svTranslationGuard = true

  const originalRemoveChild = proto.removeChild
  proto.removeChild = function <T extends Node>(this: Node, child: T): T {
    if (child.parentNode !== this) {
      // Il nodo è già stato spostato o tolto dalla traduzione: niente da togliere.
      return child
    }
    return originalRemoveChild.call(this, child) as T
  }

  const originalInsertBefore = proto.insertBefore
  proto.insertBefore = function <T extends Node>(this: Node, newNode: T, referenceNode: Node | null): T {
    if (referenceNode && referenceNode.parentNode !== this) {
      // Il riferimento non è più qui: si aggiunge in fondo invece di lanciare l'errore.
      return originalInsertBefore.call(this, newNode, null) as T
    }
    return originalInsertBefore.call(this, newNode, referenceNode) as T
  }
}
