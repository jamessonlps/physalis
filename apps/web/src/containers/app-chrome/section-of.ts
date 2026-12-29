import type { AppSection } from '@physalis/ui';

export function sectionOf(pathname: string): AppSection | null {
  if (pathname === '/') return 'my-work';
  if (pathname.startsWith('/search')) return 'search';
  if (pathname.startsWith('/archived')) return 'archived';
  if (pathname.startsWith('/trash')) return 'trash';
  if (pathname === '/docs' || pathname === '/docs/') return 'docs';
  if (pathname.startsWith('/docs/')) return 'doc';
  if (pathname.startsWith('/imports')) return 'imports';
  if (pathname.startsWith('/approvals')) return 'approvals';
  if (pathname.startsWith('/lists/')) return 'list';
  if (pathname.startsWith('/settings')) return 'settings';
  return null;
}
