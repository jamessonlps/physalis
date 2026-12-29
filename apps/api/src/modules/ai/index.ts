import type { AppDeps } from '../../platform/deps.ts';
import { sessionMiddleware, type AppOpenApi } from '../../platform/http/module-kit.ts';
import { registerAiBudgetLimit } from './metrics.ts';
import { listAiProvidersRoute, listAiProvidersHandler, listAiPoliciesRoute, listAiPoliciesHandler, setSpaceAiPolicyRoute, setSpaceAiPolicyHandler, setAiCredentialRoute, setAiCredentialHandler, removeAiCredentialRoute, removeAiCredentialHandler, setAiAppModelsRoute, setAiAppModelsHandler, setBrainAbilityRoute, setBrainAbilityHandler } from './settings.ts';
import { aiDescriptionRoute, aiDescriptionHandler, aiSubtasksRoute, aiSubtasksHandler, aiFilterRoute, aiFilterHandler } from './actions.ts';

export function registerAiModule(app: AppOpenApi, deps: AppDeps): void {
  registerAiBudgetLimit(deps.ai.base);
  const session = sessionMiddleware(deps);
  app.openapi({ ...listAiProvidersRoute, middleware: session }, listAiProvidersHandler(deps));
  app.openapi({ ...listAiPoliciesRoute, middleware: session }, listAiPoliciesHandler(deps));
  app.openapi({ ...setSpaceAiPolicyRoute, middleware: session }, setSpaceAiPolicyHandler(deps));
  app.openapi({ ...setAiCredentialRoute, middleware: session }, setAiCredentialHandler(deps));
  app.openapi({ ...removeAiCredentialRoute, middleware: session }, removeAiCredentialHandler(deps));
  app.openapi({ ...setAiAppModelsRoute, middleware: session }, setAiAppModelsHandler(deps));
  app.openapi({ ...setBrainAbilityRoute, middleware: session }, setBrainAbilityHandler(deps));
  app.openapi({ ...aiDescriptionRoute, middleware: session }, aiDescriptionHandler(deps));
  app.openapi({ ...aiSubtasksRoute, middleware: session }, aiSubtasksHandler(deps));
  app.openapi({ ...aiFilterRoute, middleware: session }, aiFilterHandler(deps));
}
