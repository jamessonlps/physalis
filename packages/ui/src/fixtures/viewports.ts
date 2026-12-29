export const WIDE_STORY: { parameters: Record<string, unknown>; globals: Record<string, unknown> } = {
  parameters: {
    layout: 'fullscreen',
    viewport: { options: { wide: { name: 'Wide screen (1600 px)', styles: { width: '1600px', height: '900px' }, type: 'desktop' } } },
  },
  globals: { viewport: { value: 'wide', isRotated: false } },
};
