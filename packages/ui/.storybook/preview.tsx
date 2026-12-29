import { isLocale, locale, LOCALE_IDS, LOCALES } from '@physalis/i18n';
import { useEffect, useLayoutEffect, type ComponentProps } from 'react';
import { create } from 'storybook/theming';

import { TooltipProvider } from '../src/components/tooltip';
import type { Decorator, Preview } from '../src/storybook/csf';
import '../src/styles/globals.css';

function ThemeClass({ theme }: { theme: unknown }) {
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);
  return null;
}

function LocaleSwitch({ selected }: { selected: unknown }) {
  useEffect(() => {
    if (!isLocale(selected) || selected === locale) return;
    const key = 'physalis:storybook-locale';
    window.sessionStorage.setItem(key, selected);
    if (window.sessionStorage.getItem(key) === selected) window.location.reload();
  }, [selected]);
  return null;
}

const withTheme: Decorator = (Story, context) => (
  <TooltipProvider>
    <ThemeClass theme={context.globals['theme']} />
    <LocaleSwitch selected={context.globals['locale']} />
    <Story />
  </TooltipProvider>
);

function DocsOrderedList(props: ComponentProps<'ol'>) {
  return <ol {...props} className="list-decimal" />;
}

const preview: Preview = {
  parameters: {
    layout: 'padded',
    controls: { expanded: true },
    options: {
      storySort: {
        order: [
          'Guide',
          [
            'Getting started',
            'Principles',
            'Layers and boundaries',
            'Building a screen',
            'Interaction patterns',
            'Interface writing',
            'Tokens',
          ],
          'Foundations',
          'Primitives',
          'Domain',
          'Patterns',
          'Screens',
        ],
      },
    },
    viewport: {
      options: {
        mobile: { name: 'Phone (390 px)', styles: { width: '390px', height: '844px' }, type: 'mobile' },
        tablet: { name: 'Tablet (820 px)', styles: { width: '820px', height: '1180px' }, type: 'tablet' },
        notebook: { name: 'Notebook (1280 px)', styles: { width: '1280px', height: '800px' }, type: 'desktop' },
      },
    },
    docs: {
      theme: create({ base: 'light', fontBase: 'var(--font-sans)', fontCode: 'var(--font-mono)' }),
      components: { ol: DocsOrderedList },
    },
  },
  globalTypes: {
    theme: {
      description: 'Light or dark theme',
      toolbar: {
        title: 'Theme',
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Light', icon: 'sun' },
          { value: 'dark', title: 'Dark', icon: 'moon' },
        ],
        dynamicTitle: true,
      },
    },
    locale: {
      description: 'Interface language',
      toolbar: {
        title: 'Language',
        icon: 'globe',
        items: LOCALE_IDS.map((value) => ({ value, title: LOCALES[value].name })),
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light', locale: 'en' },
  decorators: [withTheme],
};

export default preview;
