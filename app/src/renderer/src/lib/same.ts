/**
 * The old list when the new one holds the same things in the same order. What is made from it then
 * does not have to be made again.
 */
export function keepSame<T>(old: T[] | undefined, next: T[]): T[] {
  return old?.length === next.length && old.every((item, i) => item === next[i]) ? old : next
}
