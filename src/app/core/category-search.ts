/** One row in the category search list. */
export interface SearchableCategory {
  id: string;
  name: string;
  /** The group it sits in, such as "Expenses: Office". */
  group: string;
  /** Schedule C line, when it has one. */
  line?: string | null;
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Finds categories for what the owner typed. Every word has to appear in the name, the
 * group or the Schedule C line. Names that start with the text come first, then names that
 * contain it, then matches found only in the group. With no text, everything is returned
 * in its original order.
 */
export function searchCategories<T extends SearchableCategory>(
  items: readonly T[],
  query: string,
): T[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...items];
  const scored: { item: T; score: number; i: number }[] = [];
  items.forEach((item, i) => {
    const name = norm(item.name);
    const rest = `${norm(item.group)} ${item.line ? 'line ' + norm(item.line) : ''}`;
    if (!words.every((w) => name.includes(w) || rest.includes(w))) return;
    const full = words.join(' ');
    const score = name.startsWith(full)
      ? 0
      : name.split(/[\s&/,-]+/).some((p) => p.startsWith(words[0]))
        ? 1
        : words.every((w) => name.includes(w))
          ? 2
          : 3;
    scored.push({ item, score, i });
  });
  return scored.sort((a, b) => a.score - b.score || a.i - b.i).map((s) => s.item);
}
