export function countsMatch(expected: Readonly<Record<string, number>>, actual: Readonly<Record<string, number>>): boolean {
  const expectedTables = Object.keys(expected);
  if (expectedTables.length !== Object.keys(actual).length) return false;
  return expectedTables.every((table) => Object.hasOwn(actual, table) && actual[table] === expected[table]);
}

export function totalRows(counts: Readonly<Record<string, number>>): number {
  let total = 0;
  for (const value of Object.values(counts)) total += value;
  return total;
}
