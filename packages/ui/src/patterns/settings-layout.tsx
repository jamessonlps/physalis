import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { DatabaseBackupIcon, GitPullRequestIcon, SparklesIcon, ListChecksIcon, PaletteIcon, PlugIcon, SlidersHorizontalIcon, TagIcon, UserRoundIcon, type LucideIcon } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

import { AppLink } from '#components/link';
import { SETTINGS_SECTION_LABEL, SETTINGS_SECTIONS, type SettingsSection } from '#lib/domain';
import { focusRing } from '#lib/styles';

import type { BreadcrumbItem } from './breadcrumb';
import { Page } from './page';
import { PageHeader } from './page-header';

const SECTION_ICON: Record<SettingsSection, LucideIcon> = {
  appearance: PaletteIcon,
  account: UserRoundIcon,
  tags: TagIcon,
  fields: SlidersHorizontalIcon,
  ai: SparklesIcon,
  golden: ListChecksIcon,
  connections: PlugIcon,
  github: GitPullRequestIcon,
  backup: DatabaseBackupIcon,
};

interface SettingsLayoutProps {
  /** Section marked in the navigation. */
  section: SettingsSection;
  /** Page title; without it, the section name. */
  title?: ReactNode;
  description?: ReactNode;
  /** Next to the title, such as the state of a connection. */
  meta?: ReactNode;
  /** Buttons on the right of the title. */
  actions?: ReactNode;
  /** Breadcrumb above the title, for pages inside a section (such as a connection). */
  breadcrumb?: BreadcrumbItem[];
  busy?: boolean;
  children: ReactNode;
}

const SettingsSectionsContext = createContext<readonly SettingsSection[]>(SETTINGS_SECTIONS);

function SettingsSectionsProvider({ sections, children }: { sections: readonly SettingsSection[]; children: ReactNode }) {
  return <SettingsSectionsContext value={sections}>{children}</SettingsSectionsContext>;
}

const navLink = cn(
  'flex h-8 shrink-0 items-center gap-2 rounded-md px-2 text-sm font-semibold whitespace-nowrap text-muted-foreground',
  'transition-colors duration-fast hover:bg-accent hover:text-accent-foreground',
  'aria-[current=page]:bg-card aria-[current=page]:text-foreground aria-[current=page]:shadow-xs aria-[current=page]:ring-1 aria-[current=page]:ring-border',
  focusRing,
);

function SettingsLayout({
  section,
  title,
  description,
  meta,
  actions,
  breadcrumb = [],
  busy = false,
  children,
}: SettingsLayoutProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const visible = useContext(SettingsSectionsContext);

  useEffect(() => {
    const list = listRef.current;
    const current = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !current) return;
    const center = () => {
      list.scrollLeft = current.offsetLeft - list.clientWidth / 2 + current.clientWidth / 2;
    };
    center();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(center);
    observer.observe(list);
    observer.observe(current);
    return () => {
      observer.disconnect();
    };
  }, [section]);

  return (
    <div data-slot="settings-layout" className="flex min-h-full flex-1 flex-col lg:flex-row">
      <nav
        aria-label={m.shell.settingsSections}
        className="shrink-0 border-b border-border px-3 py-2 lg:w-56 lg:border-r lg:border-b-0 lg:px-3 lg:pt-5"
      >
        <p className="hidden px-2 pb-2 text-xs font-semibold text-muted-foreground lg:block">{m.common.settings}</p>
        <ul ref={listRef} className="relative -mx-1 flex gap-1 overflow-x-auto px-1 py-0.5 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:p-0">
          {SETTINGS_SECTIONS.filter((item) => visible.includes(item)).map((item) => {
            const Icon = SECTION_ICON[item];
            return (
              <li key={item}>
                <AppLink
                  to={{ kind: 'settings', section: item }}
                  aria-current={item === section ? 'page' : undefined}
                  className={navLink}
                >
                  <Icon aria-hidden className="size-4 text-muted-foreground" />
                  {SETTINGS_SECTION_LABEL[item]}
                </AppLink>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <Page
          width="content"
          busy={busy}
          header={
            <PageHeader
              breadcrumb={breadcrumb.length > 0 ? [{ label: m.common.settings }, ...breadcrumb] : []}
              title={title ?? SETTINGS_SECTION_LABEL[section]}
              meta={meta}
              description={description}
              actions={actions}
            />
          }
        >
          <div className="flex w-full flex-col gap-8">{children}</div>
        </Page>
      </div>
    </div>
  );
}

export { SettingsLayout, SettingsSectionsProvider, type SettingsLayoutProps };
