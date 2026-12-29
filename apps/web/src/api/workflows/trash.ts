export function trashIsStale(result: { reason: string }): boolean {
  return result.reason === 'not-found' || result.reason === 'not-in-trash';
}
