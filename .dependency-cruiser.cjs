const SQL_AND_QUEUE_MODULES = 'node_modules/(pg|pg-boss|drizzle-orm|@types/pg)/';

const CORE_DOMAIN_DIRS = 'packages/core/src/(shared/domain|modules/[^/]+/domain)/';
const SHARED_QUEUE_PORT_FILES = '^packages/core/src/shared/persistence/(indexing-queue|core-deps)[.]ts$';
const CORE_API_CORE_FILE = 'packages/core/src/api-core[.]ts';
const CORE_PERSISTENCE_DIRS = 'packages/core/src/(persistence|shared/persistence|modules/[^/]+/persistence|queue|composition)/';
const CORE_CREATE_CORE_FILE = 'packages/core/src/create-core[.]ts';

const CORE_MODULE_LAYERS = [
  ['reminders', 'files', 'ai'],
  ['identity', 'hierarchy'],
  ['task-content', 'brain', 'github'],
  ['tasks', 'docs'],
  ['chat', 'backup'],
  ['agents'],
];

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'db-access-boundary',
      severity: 'error',
      from: { pathNot: '^packages/(core|db|testing)(/|$)' },
      to: { path: '^(packages/db|@physalis/db)(/|$)' },
    },
    {
      name: 'testing-only-in-tests',
      severity: 'error',
      from: { pathNot: '(\\.test\\.ts$|^vitest\\.config\\.ts$|^packages/testing/|^packages/evals/)' },
      to: { path: '^(packages/testing|@physalis/testing)(/|$)' },
    },
    {
      name: 'frontend-no-backend',
      severity: 'error',
      from: { path: '^(apps/web|packages/ui)(/|$)' },
      to: { path: '^(packages|@physalis)/(core|db|ai)(/|$)' },
    },
    {
      name: 'sql-and-queue-boundary',
      severity: 'error',
      from: { pathNot: `^(packages/(db|testing)/|${CORE_PERSISTENCE_DIRS}|${CORE_CREATE_CORE_FILE}$)|[.]int[.]test[.]ts$` },
      to: { path: SQL_AND_QUEUE_MODULES },
    },
    {
      name: 'core-domain-is-pure',
      severity: 'error',
      from: { path: `^(${CORE_DOMAIN_DIRS}|${CORE_API_CORE_FILE}$)` },
      to: {
        path: [
          `^${CORE_PERSISTENCE_DIRS}`,
          `^${CORE_CREATE_CORE_FILE}$`,
          '^(packages/(db|testing|telemetry)|@physalis/(db|testing|telemetry))(/|$)',
          SQL_AND_QUEUE_MODULES,
        ],
      },
    },
    {
      name: 'core-shared-is-base',
      severity: 'error',
      comment: 'core/src/shared is the base layer: it must not import modules/, queue/, composition/ or create-core.ts.',
      from: { path: '^packages/core/src/shared/', pathNot: ['[.]test[.]ts$', SHARED_QUEUE_PORT_FILES] },
      to: { path: `^packages/core/src/(modules/|queue/|composition/)|^${CORE_CREATE_CORE_FILE}$` },
    },
    {
      name: 'core-shared-is-base',
      severity: 'error',
      comment: 'shared/persistence/indexing-queue.ts and core-deps.ts may import only queue/job-queue.ts and queue/registry.ts besides shared.',
      from: { path: SHARED_QUEUE_PORT_FILES, pathNot: '[.]test[.]ts$' },
      to: {
        path: `^packages/core/src/(modules/|queue/|composition/)|^${CORE_CREATE_CORE_FILE}$`,
        pathNot: '^packages/core/src/queue/(job-queue|registry)[.]ts$',
      },
    },
    {
      name: 'core-queue-only-shared',
      severity: 'error',
      comment: 'core/src/queue may only import core/src/shared: it must not import modules/, composition/ or create-core.ts.',
      from: { path: '^packages/core/src/queue/', pathNot: '[.]test[.]ts$' },
      to: { path: `^packages/core/src/(modules/|composition/)|^${CORE_CREATE_CORE_FILE}$` },
    },
    {
      name: 'core-module-via-index',
      severity: 'error',
      comment: 'A file in modules/<a>/persistence may import another module <b> only through modules/<b>/index.ts.',
      from: { path: '^packages/core/src/modules/([^/]+)/persistence/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^packages/core/src/modules/',
        pathNot: ['^packages/core/src/modules/$1/', '^packages/core/src/modules/[^/]+/index[.]ts$'],
      },
    },
    {
      name: 'core-domain-no-module-index',
      severity: 'error',
      comment: 'Domain files (shared/domain, modules/*/domain) must not import a modules/<m>/index.ts: it re-exports persistence. Import the other module\'s domain file directly.',
      from: { path: `^${CORE_DOMAIN_DIRS}`, pathNot: '[.]test[.]ts$' },
      to: { path: '^packages/core/src/modules/[^/]+/index[.]ts$' },
    },
    ...CORE_MODULE_LAYERS.map((layer, index) => {
      const here = layer.join('|');
      const sameOrAbove = CORE_MODULE_LAYERS.slice(index).flat().join('|');
      return {
        name: 'core-module-layers',
        severity: 'error',
        comment: `Module layers (L${index + 1}: ${layer.join(', ')}): a module may import only modules of a lower layer.`,
        from: { path: `^packages/core/src/modules/(${here})/`, pathNot: '[.]test[.]ts$' },
        to: { path: `^packages/core/src/modules/(${sameOrAbove})/`, pathNot: '^packages/core/src/modules/$1/' },
      };
    }),
    {
      name: 'core-nothing-imports-composition',
      severity: 'error',
      comment: 'modules/, shared/ and queue/ must not import composition/, create-core.ts or src/index.ts.',
      from: { path: '^packages/core/src/(modules|shared|queue)/', pathNot: '[.]test[.]ts$' },
      to: { path: `^packages/core/src/composition/|^${CORE_CREATE_CORE_FILE}$|^packages/core/src/index[.]ts$` },
    },
    {
      name: 'backup-is-a-library',
      severity: 'error',
      from: { path: '^packages/backup/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(packages/(backup|contracts)|@physalis/contracts)(/|$)',
      },
    },
    {
      name: 'backup-tests-stay-out-of-the-app',
      severity: 'error',
      from: { path: '^packages/backup/.*[.]test[.]ts$' },
      to: { path: '^(apps|packages/(core|db|ai|telemetry|ui)|@physalis/(core|db|ai|telemetry|ui))(/|$)' },
    },
    {
      name: 'ops-only-through-the-core',
      severity: 'error',
      from: { path: '^apps/ops/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(apps/ops|packages/(core|backup|contracts|telemetry)|@physalis/(core|backup|contracts|telemetry))(/|$)',
      },
    },
    {
      name: 'worker-only-wires-the-core',
      severity: 'error',
      from: { path: '^apps/worker/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(apps/worker|packages/(core|contracts|telemetry|ai)|@physalis/(core|contracts|telemetry|ai))(/|$)',
      },
    },
    {
      name: 'evals-only-through-the-core',
      severity: 'error',
      from: { path: '^packages/evals/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(packages/(evals|core|contracts|testing|telemetry)|@physalis/(core|contracts|testing|telemetry))(/|$)',
      },
    },
    {
      name: 'nothing-imports-evals',
      severity: 'error',
      from: { pathNot: '^packages/evals/' },
      to: { path: '^(packages/evals|@physalis/evals)(/|$)' },
    },
    {
      name: 'dashboards-only-telemetry',
      severity: 'error',
      from: { path: '^packages/dashboards/' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(packages/(dashboards|telemetry)|@physalis/telemetry)(/|$)',
      },
    },
    {
      name: 'dashboards-only-grafana-sdk',
      severity: 'error',
      from: { path: '^packages/dashboards/', pathNot: '[.]test[.]ts$' },
      to: { path: 'node_modules/', pathNot: 'node_modules/@grafana/grafana-foundation-sdk/' },
    },
    {
      name: 'nothing-imports-dashboards',
      severity: 'error',
      from: { pathNot: '^packages/dashboards/' },
      to: { path: '^(packages/dashboards|@physalis/dashboards)(/|$)' },
    },
    {
      name: 'nothing-imports-worker',
      severity: 'error',
      from: { pathNot: '^apps/worker/' },
      to: { path: '^(apps/worker|@physalis/worker)(/|$)' },
    },
    {
      name: 'collab-only-wires-the-core',
      severity: 'error',
      from: { path: '^apps/collab/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(apps/collab|packages/(core|contracts|telemetry)|@physalis/(core|contracts|telemetry))(/|$)',
      },
    },
    {
      name: 'nothing-imports-collab',
      severity: 'error',
      from: { pathNot: '^apps/collab/' },
      to: { path: '^(apps/collab|@physalis/collab)(/|$)' },
    },
    {
      name: 'editor-libraries-only-in-collab',
      severity: 'error',
      from: { path: '^(packages/(core|contracts|db|telemetry|backup|testing)|apps/(api|mcp|worker|ops))/' },
      to: { path: 'node_modules/(yjs|y-protocols|@hocuspocus|platejs|@platejs|slate|@slate-yjs)/' },
    },
    {
      name: 'ops-restore-only-for-ops',
      severity: 'error',
      from: { path: '^apps/(api|mcp)/' },
      to: {
        path: '^(packages/core/src/persistence/ops-restore[.]ts|packages/core/src/modules/backup/persistence/ops-restore[.]ts|@physalis/core/ops-restore)$',
      },
    },
    {
      name: 'nothing-imports-ops',
      severity: 'error',
      from: { pathNot: '^apps/ops/' },
      to: { path: '^(apps/ops|@physalis/ops)(/|$)' },
    },
    {
      name: 'ai-is-a-library',
      severity: 'error',
      from: { path: '^packages/ai/', pathNot: '[.]test[.]ts$' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(packages/(ai|contracts|telemetry)|@physalis/(contracts|telemetry))(/|$)',
      },
    },
    {
      name: 'ai-only-for-the-api',
      severity: 'error',
      from: { pathNot: '^(apps/api|apps/worker|packages/ai)/' },
      to: { path: '^(packages/ai|@physalis/ai)(/|$)' },
    },
    {
      name: 'web-api-no-data',
      severity: 'error',
      comment: 'apps/web/src/api must not import apps/web/src/data: the data layer depends on the API layer, never the other way around.',
      from: { path: '^apps/web/src/api/', pathNot: '[.]test[.]ts$' },
      to: { path: '^apps/web/src/data/' },
    },
    {
      name: 'web-ui-no-data-areas',
      severity: 'error',
      comment: 'routes and containers reach the data only through data/hooks.ts and data/hook-types.ts: they must not import data/api-areas, data/mock-areas, data/api-hooks.ts or data/mock-hooks.ts.',
      from: { path: '^apps/web/src/(routes|containers)/', pathNot: '[.]test[.]tsx?$' },
      to: { path: '^apps/web/src/data/((api|mock)-areas/|(api|mock)-hooks[.]ts$)' },
    },
    {
      name: 'web-mock-areas-private',
      severity: 'error',
      comment: 'Only data/mock-areas and data/mock-hooks.ts import data/mock-areas: the simulated mode does not leak into hook-types.ts, api-areas or the routes.',
      from: { pathNot: '^apps/web/src/data/(mock-areas/|mock-hooks[.]ts$)|[.]test[.]tsx?$' },
      to: { path: '^apps/web/src/data/mock-areas/' },
    },
    {
      name: 'web-api-areas-private',
      severity: 'error',
      comment: 'Only data/api-areas, data/api-hooks.ts and data/session-reset.ts import data/api-areas: the API mode does not leak into mock-areas or the routes.',
      from: { pathNot: '^apps/web/src/data/(api-areas/|api-hooks[.]ts$|session-reset[.]ts$)|[.]test[.]tsx?$' },
      to: { path: '^apps/web/src/data/api-areas/' },
    },
    {
      name: 'web-modes-only-via-hooks',
      severity: 'error',
      comment: 'Only data/hooks.ts imports data/api-hooks.ts and data/mock-hooks.ts: everything else reads the hooks through hooks.ts.',
      from: { pathNot: '^apps/web/src/data/hooks[.]ts$|[.]test[.]tsx?$' },
      to: { path: '^apps/web/src/data/(api|mock)-hooks[.]ts$' },
    },
    {
      name: 'web-endpoints-are-pure',
      severity: 'error',
      comment: 'api/endpoints only call the ApiClient and return contract types: they must not import api/mappers, api/presenters or api/workflows.',
      from: { path: '^apps/web/src/api/endpoints/', pathNot: '[.]test[.]ts$' },
      to: { path: '^apps/web/src/api/(mappers|presenters|workflows)/' },
    },
    {
      name: 'web-mappers-no-http',
      severity: 'error',
      comment: 'api/mappers are pure functions: they must not import api/core/client.ts or api/endpoints (type-only imports of shared types are allowed).',
      from: { path: '^apps/web/src/api/mappers/', pathNot: '[.]test[.]ts$' },
      to: { path: '^apps/web/src/api/(core/client[.]ts|endpoints/)', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'api-module-no-cross-import',
      comment: 'An API module must not import another API module; what two modules share belongs in platform/.',
      severity: 'error',
      from: { path: '^apps/api/src/modules/([^/]+)/' },
      to: { path: '^apps/api/src/modules/', pathNot: '^apps/api/src/modules/$1/' },
    },
    {
      name: 'api-platform-no-module-import',
      comment: 'The API platform must not import a module; a module depends on the platform, never the other way around.',
      severity: 'error',
      from: { path: '^apps/api/src/platform/', pathNot: '[.]test[.]ts$' },
      to: { path: '^apps/api/src/modules/' },
    },
    {
      name: 'i18n-is-leaf',
      severity: 'error',
      comment: 'packages/i18n imports nothing from the workspace.',
      from: { path: '^packages/i18n(/|$)' },
      to: { path: '^(apps|packages|@physalis)/', pathNot: '^(packages/i18n|@physalis/i18n)(/|$)' },
    },
    {
      name: 'i18n-only-for-the-interface',
      severity: 'error',
      comment: 'Only packages/ui and apps/web import packages/i18n: the server speaks in codes and English.',
      from: { pathNot: '^(apps/web|packages/(ui|i18n))(/|$)' },
      to: { path: '^(packages/i18n|@physalis/i18n)(/|$)' },
    },
    {
      name: 'i18n-testing-only-in-tests',
      severity: 'error',
      comment: '@physalis/i18n/testing fixes the language: only tests may do it.',
      from: { pathNot: '[.]test[.]tsx?$|^packages/i18n/(src/testing|vitest[.]setup)' },
      to: { path: '^(packages/i18n/src/testing|@physalis/i18n/testing)' },
    },
    {
      name: 'contracts-is-leaf',
      severity: 'error',
      from: { path: '^packages/contracts(/|$)' },
      to: {
        path: '^(apps|packages|@physalis)/',
        pathNot: '^(packages/contracts|@physalis/contracts)(/|$)',
      },
    },
  ],
  options: {
    includeOnly: `^(apps|packages|@physalis)/|${SQL_AND_QUEUE_MODULES}`,
    doNotFollow: { path: '(^|/)node_modules/' },
    exclude: { path: '(^|/)(dist|coverage|\\.turbo)/' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
    },
  },
};
