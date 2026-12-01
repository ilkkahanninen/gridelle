/**
 * What a dropdown (`Select`, `Menu`) lists, and how one goes through it: a pure model, so
 * that stepping and moving with the keys can be tested without a page.
 */

/** Something to choose: `value` is what is chosen, `label` what the list shows. */
export interface MenuOption {
  value: string;
  label: string;
  /** Said after the label, dimmed: "empty". */
  note?: string;
  disabled?: boolean;
}

/** Options under a name of their own, which the list shows as a submenu. */
export interface MenuGroup {
  label: string;
  options: MenuOption[];
}

/** A line of the list that names what follows it and cannot be chosen. */
export interface MenuHeading {
  heading: string;
}

export type MenuItem = MenuOption | MenuGroup | MenuHeading;

export const isGroup = (item: MenuItem): item is MenuGroup => "options" in item;
export const isHeading = (item: MenuItem): item is MenuHeading => "heading" in item;
export const isOption = (item: MenuItem): item is MenuOption => "value" in item;

/** Every option, in the order the list shows them, a group's where the group is. */
export function flatOptions(items: readonly MenuItem[]): MenuOption[] {
  return items.flatMap((item) => (isGroup(item) ? item.options : isOption(item) ? [item] : []));
}

/** The values the arrows step through when nothing else is said: every option that can be chosen. */
export const choosable = (items: readonly MenuItem[]): string[] => flatOptions(items).flatMap((option) => (option.disabled ? [] : [option.value]));

/** What the list calls a value. */
export const labelOf = (items: readonly MenuItem[], value: string): string | undefined => flatOptions(items).find((o) => o.value === value)?.label;

/** The group a value is in, if it is in one: the list marks it. */
export function groupHolding(items: readonly MenuItem[], values: readonly string[]): MenuGroup | undefined {
  return items.find((item): item is MenuGroup => isGroup(item) && item.options.some((option) => values.includes(option.value)));
}

/**
 * The value one step from `value` in `order`, round from the end to the start and back. A
 * value that is not in the order steps to its first (forward) or its last (back).
 */
export function stepValue(order: readonly string[], value: string, by: 1 | -1): string | undefined {
  if (order.length === 0) return undefined;
  const at = order.indexOf(value);
  if (at < 0) return by > 0 ? order[0] : order[order.length - 1];
  return order[(at + by + order.length) % order.length];
}

/** Whether a row of a list can be moved to with the keys: an option that can be chosen, or a group. */
export const selectable = (item: MenuItem): boolean => isGroup(item) || (isOption(item) && !item.disabled);

/**
 * The row the keys move to from `index`, `by` one up or down, round the list, past what
 * cannot be chosen. `index` may be just outside the list (-1, the length) to start at an
 * end. Where nothing can be chosen, `index` itself.
 */
export function nextRow(rows: readonly MenuItem[], index: number, by: 1 | -1): number {
  const n = rows.length;
  for (let step = 1; step <= n; step++) {
    const at = (((index + by * step) % n) + n) % n;
    if (selectable(rows[at])) return at;
  }
  return index;
}

/** The row a list opens on: the one that is, or holds, one of `values`; or its first that can be chosen. */
export function startRow(rows: readonly MenuItem[], values: readonly string[]): number {
  const at = rows.findIndex((row) => (isOption(row) && values.includes(row.value)) || (isGroup(row) && row.options.some((o) => values.includes(o.value))));
  return at >= 0 ? at : nextRow(rows, -1, 1);
}
