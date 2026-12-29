import { selectAll, selectOne } from 'css-select'
import type { AnyNode, Element } from 'domhandler'
import { DomUtils } from 'htmlparser2'

export function all(root: AnyNode, selector: string): Element[] {
  return selectAll<AnyNode, Element>(selector, root)
}

export function first(root: AnyNode, selector: string): Element | null {
  return selectOne<AnyNode, Element>(selector, root)
}

export function textOf(element: Element | null | undefined): string {
  return element ? DomUtils.textContent(element).replace(/\s+/g, ' ').trim() : ''
}
