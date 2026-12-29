import remarkGfm from 'remark-gfm';

const PREVIEW_LOCALE = `<script>
  try { window.PHYSALIS_LOCALE = sessionStorage.getItem('physalis:storybook-locale') || 'en'; }
  catch { window.PHYSALIS_LOCALE = 'en'; }
</script>`;

const config = {
  framework: '@storybook/react-vite',
  stories: ['../src/docs/*.mdx', '../src/**/*.stories.tsx'],
  addons: [
    {
      name: '@storybook/addon-docs',
      options: { mdxPluginOptions: { mdxCompileOptions: { remarkPlugins: [remarkGfm] } } },
    },
  ],
  previewHead: (head: string) => `${head}${PREVIEW_LOCALE}`,
  core: { disableTelemetry: true, disableWhatsNewNotifications: true },
  features: { sidebarOnboardingChecklist: false, menuOnboardingChecklist: false },
};

export default config;
