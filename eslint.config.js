import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

import noLooseText from './packages/i18n/lint/no-loose-text.js';

const CLASS_FUNCTIONS = new Set(['cn', 'cva', 'clsx', 'cx', 'twMerge', 'twJoin']);

const PALETTE_HUES =
  'red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|taupe|mauve|olive|mist';
const COLOR_UTILITIES =
  'bg|text|border(?:-[xytrblse])?|outline|ring|ring-offset|divide|decoration|accent|caret|fill|stroke|placeholder|shadow|inset-shadow|inset-ring|drop-shadow|text-shadow|from|via|to';
const PALETTE_COLOR = new RegExp(
  `^(?:${COLOR_UTILITIES})-(?:(?:${PALETTE_HUES})-\\d{2,3}|white|black)(?:/\\S+)?$`,
);
const CSS_VARIABLE_VALUE = /^[a-z][\w-]*-\(--[\w-]+\)(?:\/\S+)?$/;

function utilityOf(token) {
  let depth = 0;
  let start = 0;
  for (let index = 0; index < token.length; index += 1) {
    const char = token[index];
    if (char === '[' || char === '(') depth += 1;
    else if (char === ']' || char === ')') depth -= 1;
    else if (char === ':' && depth === 0) start = index + 1;
  }
  return token
    .slice(start)
    .replace(/^!|!$/g, '')
    .replace(/^-/, '');
}

const NUMERIC_Z_INDEX = /^z-\d+$/;

function problemFor(token, allowCssVariables) {
  const utility = utilityOf(token);
  if (utility === '') return undefined;
  if (utility.includes('[')) return 'arbitrary';
  if (NUMERIC_Z_INDEX.test(utility)) return 'zIndex';
  if (utility.includes('(')) {
    return allowCssVariables && CSS_VARIABLE_VALUE.test(utility) ? undefined : 'arbitrary';
  }
  if (PALETTE_COLOR.test(utility)) return 'palette';
  return undefined;
}

const tokensOnly = {
  meta: {
    type: 'problem',
    docs: { description: 'Tailwind classes only with Physalis tokens.' },
    schema: [
      {
        type: 'object',
        properties: { allowCssVariables: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
    messages: {
      arbitrary:
        'Arbitrary value "{{token}}": use a theme token (packages/ui/src/styles/tokens.css).',
      palette: 'Default palette color "{{token}}": use a Physalis color token.',
      zIndex:
        'Numeric layer "{{token}}": use the named scale (z-sticky, z-panel, z-dropdown, z-modal...) from tokens.css.',
    },
  },
  create(context) {
    const allowCssVariables = context.options[0]?.allowCssVariables === true;

    function checkText(node, text) {
      for (const token of text.split(/\s+/)) {
        if (token === '') continue;
        const messageId = problemFor(token, allowCssVariables);
        if (messageId) context.report({ node, messageId, data: { token } });
      }
    }

    function isClassCall(node) {
      return (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        CLASS_FUNCTIONS.has(node.callee.name)
      );
    }

    function walk(node) {
      if (!node || typeof node.type !== 'string') return;
      switch (node.type) {
        case 'Literal':
          if (typeof node.value === 'string') checkText(node, node.value);
          return;
        case 'TemplateLiteral':
          for (const quasi of node.quasis) checkText(quasi, quasi.value.cooked ?? '');
          for (const expression of node.expressions) walk(expression);
          return;
        case 'Property':
          walk(node.value);
          return;
        case 'BinaryExpression':
        case 'ArrowFunctionExpression':
        case 'FunctionExpression':
        case 'MemberExpression':
          return;
        default:
          if (isClassCall(node)) return;
          for (const key of Object.keys(node)) {
            if (key === 'parent' || key === 'loc' || key === 'range') continue;
            const value = node[key];
            if (Array.isArray(value)) value.forEach(walk);
            else if (value && typeof value === 'object') walk(value);
          }
      }
    }

    return {
      JSXAttribute(node) {
        const name = node.name.type === 'JSXIdentifier' ? node.name.name : '';
        if (name === 'className' || name === 'class') walk(node.value);
      },
      CallExpression(node) {
        if (isClassCall(node)) node.arguments.forEach(walk);
      },
    };
  },
};

const HOW_TO_BUILD_A_SCREEN = 'packages/ui/src/docs/building-a-screen.mdx';

const VISUAL_ATTRIBUTES = new Set(['className', 'class', 'style']);

const noVisualInApp = {
  meta: {
    type: 'problem',
    docs: { description: 'apps/web does not decide visuals: no className, class or style.' },
    schema: [],
    messages: {
      attribute: `{{name}} in apps/web: the visuals live in packages/ui. Pass data and callbacks to a screen, pattern or component of @physalis/ui; if one is missing, report MISSING_COMPONENT (${HOW_TO_BUILD_A_SCREEN}).`,
    },
  },
  create(context) {
    function report(node, name) {
      if (VISUAL_ATTRIBUTES.has(name)) context.report({ node, messageId: 'attribute', data: { name } });
    }
    return {
      JSXAttribute(node) {
        if (node.name.type === 'JSXIdentifier') report(node, node.name.name);
      },
      Property(node) {
        if (node.key.type === 'Identifier' && !node.computed) report(node, node.key.name);
        if (node.key.type === 'Literal' && typeof node.key.value === 'string') report(node, node.key.value);
      },
    };
  },
};

const physalis = { rules: { 'tokens-only': tokensOnly, 'no-visual-in-app': noVisualInApp, 'no-loose-text': noLooseText } };

const VISUAL_LIBRARY_MESSAGE = `The visuals live in packages/ui: screens, patterns, icons and toasts come from @physalis/ui (${HOW_TO_BUILD_A_SCREEN}).`;

const VISUAL_LIBRARIES = [
  'radix-ui',
  'class-variance-authority',
  'cn',
  'clsx',
  'tailwind-merge',
  'lucide-react',
  'sonner',
  'tw-animate-css',
];

const appRestrictedImports = {
  paths: VISUAL_LIBRARIES.map((name) => ({ name, message: VISUAL_LIBRARY_MESSAGE })),
  patterns: [
    {
      group: ['@radix-ui/*', '@fontsource/*', '@fontsource-variable/*', '@dnd-kit/*'],
      message: VISUAL_LIBRARY_MESSAGE,
    },
    {
      group: ['@physalis/ui/*'],
      message: 'Import only from the public entry @physalis/ui; the CSS comes in through src/styles.css.',
    },
    {
      group: ['*.css', '!./styles.css'],
      message: `apps/web has no CSS of its own besides src/styles.css (${HOW_TO_BUILD_A_SCREEN}).`,
    },
  ],
};

const UI_LAYERS = ['lib', 'components', 'domain', 'patterns', 'screens'];

function layerImport(name) {
  return {
    regex: `^(#${name}/|(\\.{1,2}/)+(${name}/|${name}$))`,
    message: `Layer ${name} sits above this one: in packages/ui each layer only imports the previous ones (lib, components, domain, patterns, screens). See packages/ui/src/docs/layers-and-boundaries.mdx.`,
  };
}

const UI_BASE_PATHS = [
  {
    name: '@tanstack/react-router',
    message: 'packages/ui does not know the router: use AppLink, and apps/web injects the Link through the LinkProvider.',
  },
  { name: '@physalis/web', message: 'packages/ui does not depend on apps/web.' },
];

const UI_BASE_PATTERNS = [{ regex: '(^|/)apps/', message: 'packages/ui imports nothing from apps/web.' }];

const FIXTURES_IMPORT = {
  regex: '^(#fixtures/|(\\.{1,2}/)+fixtures/)',
  message: 'src/fixtures holds the sample data of the stories: components receive data through props.',
};

function uiRestrictedImports(forbiddenLayers, allowFixtures) {
  return [
    'error',
    {
      paths: UI_BASE_PATHS,
      patterns: [
        ...UI_BASE_PATTERNS,
        ...forbiddenLayers.map(layerImport),
        ...(allowFixtures ? [] : [FIXTURES_IMPORT]),
      ],
    },
  ];
}

const uiLayerConfigs = UI_LAYERS.flatMap((layer, index) => {
  const forbidden = UI_LAYERS.slice(index + 1);
  return [
    {
      files: [`packages/ui/src/${layer}/**/*.{ts,tsx}`],
      rules: { 'no-restricted-imports': uiRestrictedImports(forbidden, false) },
    },
    {
      files: [`packages/ui/src/${layer}/**/*.stories.tsx`],
      rules: { 'no-restricted-imports': uiRestrictedImports(forbidden, true) },
    },
  ];
});

export default defineConfig(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/storybook-static/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/.output/**',
      'apps/web/src/routeTree.gen.ts',
    ],
  },
  {
    files: ['**/*.{js,cjs}'],
    extends: [js.configs.recommended],
  },
  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'readonly', require: 'readonly' },
    },
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['vitest.config.ts'],
          defaultProject: 'tsconfig.base.json',
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-assertions': [
        'error',
        { assertionStyle: 'never' },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    files: ['**/*.tsx'],
    extends: [reactHooks.configs.flat.recommended],
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { physalis },
    rules: {
      'physalis/no-visual-in-app': 'error',
      'no-restricted-imports': ['error', appRestrictedImports],
    },
  },
  {
    files: ['packages/ui/src/**/*.{ts,tsx}'],
    plugins: { physalis },
    rules: {
      'physalis/tokens-only': ['error', { allowCssVariables: true }],
      'no-restricted-imports': uiRestrictedImports([], false),
    },
  },
  {
    files: ['packages/ui/src/{storybook,foundations}/**/*.{ts,tsx}', 'packages/ui/src/**/*.stories.tsx'],
    rules: { 'no-restricted-imports': uiRestrictedImports([], true) },
  },
  ...uiLayerConfigs,
  {
    files: ['packages/ui/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.stories.tsx', 'packages/ui/src/fixtures/**', 'apps/web/src/data/mock-areas/seed/**'],
    plugins: { physalis },
    rules: { 'physalis/no-loose-text': 'error' },
  },
);
