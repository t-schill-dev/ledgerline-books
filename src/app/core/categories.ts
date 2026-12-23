import { APP_CONFIG } from './app-config';
import { Category, CategoryKind, CategoryPreference } from './models';

/** Where a category came from, as the category manager shows it. */
export type CategorySource = 'recommended' | 'catalogue' | 'custom';

export function categorySource(c: Category): CategorySource {
  if (!c.is_system) return 'custom';
  return c.is_default ? 'recommended' : 'catalogue';
}

/** The app files into these itself, so they stay on. */
export function isRequiredCategory(c: Category): boolean {
  return !!c.code && (APP_CONFIG.requiredCategoryCodes as readonly string[]).includes(c.code);
}

/**
 * Applies a business's choices to the shared category rows. System categories are
 * on when the business turned them on, or by default when they're in the
 * recommended set. Custom categories use their own is_active. The deductible share
 * and tax lines always stay as the row has them.
 */
export function effectiveCategories(rows: Category[], prefs: CategoryPreference[]): Category[] {
  const byCategory = new Map(prefs.map((p) => [p.category_id, p]));
  return rows
    .filter((c) => !(c.is_system && byCategory.get(c.id)?.removed))
    .map((c) => {
      if (!c.is_system) return c;
      const p = byCategory.get(c.id);
      const on = isRequiredCategory(c) || (p ? p.enabled : c.is_default);
      return {
        ...c,
        is_active: c.is_active && on,
        name: p?.name?.trim() || c.name,
        default_business_use_pct: p?.default_business_use_pct ?? c.default_business_use_pct,
      };
    });
}

/**
 * Sorts by the recommended order, with subcategories right after their parent
 * (alphabetical among themselves).
 */
export function sortCategories(list: Category[]): Category[] {
  const byId = new Map(list.map((c) => [c.id, c]));
  const top = (c: Category) => (c.parent_id && byId.get(c.parent_id)) || c;
  return [...list].sort((a, b) => {
    const ta = top(a);
    const tb = top(b);
    if (ta !== tb)
      return (ta.sort_order ?? 999) - (tb.sort_order ?? 999) || ta.name.localeCompare(tb.name);
    if (ta === a) return -1;
    if (tb === b) return 1;
    return a.name.localeCompare(b.name);
  });
}

/** Problem with a category name, or null when it can be used. */
export function categoryNameProblem(
  name: string,
  all: Category[],
  exceptId: string | null,
): string | null {
  const n = name.trim();
  if (!n) return 'Enter a name';
  if (n.length > APP_CONFIG.maxCategoryNameLength)
    return `Keep the name under ${APP_CONFIG.maxCategoryNameLength} characters`;
  if (n.includes('/')) return 'A name can’t contain "/"';
  const clash = all.find((c) => c.id !== exceptId && c.name.toLowerCase() === n.toLowerCase());
  return clash ? `"${clash.name}" already exists` : null;
}

/** Top-level system categories a custom category can report under. */
export function parentChoices(all: Category[]): Category[] {
  return sortCategories(
    all.filter((c) => c.is_system && !c.parent_id && c.code !== 'uncategorized'),
  );
}

/** Parent groups the app shows. Transfer is carved out of "Not part of profit". */
export type CategoryGroup = CategoryKind | 'transfer';

/** Categories that only move money around: between accounts, to or from the owner, or loans. */
export const TRANSFER_CODES: readonly string[] = [
  'transfer',
  'owner_contribution',
  'owner_draw',
  'loan',
  'owner_retirement',
];

export function categoryGroup(c: Pick<Category, 'kind' | 'code'>): CategoryGroup {
  return c.kind === 'non_pl' && !!c.code && TRANSFER_CODES.includes(c.code) ? 'transfer' : c.kind;
}

/** Subgroups of the expense list in the category pickers, most used first, Taxes and Other last. */
export const EXPENSE_SUBGROUPS = [
  { id: 'office', label: 'Office, supplies and software' },
  { id: 'travel', label: 'Travel, auto and meals' },
  { id: 'professional', label: 'Professional services' },
  { id: 'taxes', label: 'Taxes' },
  { id: 'other', label: 'Other' },
] as const;
export type ExpenseSubgroup = (typeof EXPENSE_SUBGROUPS)[number]['id'];

const SUBGROUP_BY_CODE: Record<string, ExpenseSubgroup> = {
  office: 'office',
  supplies: 'office',
  software: 'office',
  website_hosting: 'office',
  phone_internet: 'office',
  cell_phone: 'office',
  utilities: 'office',
  coworking: 'office',
  postage: 'office',
  printing: 'office',
  small_tools: 'office',
  uniforms: 'office',
  books_publications: 'office',
  travel: 'travel',
  airfare: 'travel',
  lodging: 'travel',
  travel_meals: 'travel',
  meals: 'travel',
  client_meals: 'travel',
  entertainment: 'travel',
  car: 'travel',
  fuel: 'travel',
  parking_tolls: 'travel',
  vehicle_insurance: 'travel',
  legal: 'professional',
  attorney: 'professional',
  bookkeeping: 'professional',
  contract_labor: 'professional',
  commissions: 'professional',
  taxes_licenses: 'taxes',
  licenses_permits: 'taxes',
};

/**
 * Which expense subgroup a category is listed under. A category you added yourself follows the
 * category it reports under; anything not placed goes to Other.
 */
export function expenseSubgroup(
  c: Pick<Category, 'code' | 'parent_id'> & { subgroup?: ExpenseSubgroup | null },
  all: Category[],
): ExpenseSubgroup {
  if (c.subgroup) return c.subgroup;
  const byId = new Map(all.map((x) => [x.id, x]));
  let cur: Pick<Category, 'code' | 'parent_id'> | undefined = c;
  for (let i = 0; cur && i < 5; i++) {
    const hit = cur.code ? SUBGROUP_BY_CODE[cur.code] : undefined;
    if (hit) return hit;
    cur = cur.parent_id ? byId.get(cur.parent_id) : undefined;
  }
  return 'other';
}
