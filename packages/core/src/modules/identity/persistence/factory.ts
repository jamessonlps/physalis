import { createAccount } from './create-account.ts';
import { authenticate, listWorkspaces, login, logout, resolveActor, setPassword } from './auth.ts';
import { createAuthThrottle } from './auth-throttle.ts';
import { changePassword } from './change-password.ts';
import { updateProfile } from './profile.ts';
import { firstAccess, firstAccessOpen } from './first-access.ts';
import { loginWithIdentity } from './identity-login.ts';
import { listActors } from './list-actors.ts';
import { listMcpActors } from './list-mcp-actors.ts';
import type { IdentityCore } from '../domain/port.ts';
import type { CoreDeps } from '../../../shared/persistence/index.ts';

export function createIdentityCore({ db }: Pick<CoreDeps, 'db'>): IdentityCore {
  return {
    createAccount: (input) => createAccount(db, input),
    login: (input, now) => login(db, input, now),
    authenticate: (token, now) => authenticate(db, token, now),
    logout: (token, now) => logout(db, token, now),
    setPassword: (email, password, now, options) => setPassword(db, email, password, now, options),
    throttle: createAuthThrottle(db),
    changePassword: (userId, sessionToken, input, now) => changePassword(db, userId, sessionToken, input, now),
    updateProfile: (userId, input) => updateProfile(db, userId, input),
    firstAccessOpen: () => firstAccessOpen(db),
    firstAccess: (input, now) => firstAccess(db, input, now),
    loginWithIdentity: (input, now) => loginWithIdentity(db, input, now),
    listWorkspaces: (userId) => listWorkspaces(db, userId),
    resolveActor: (userId, workspaceId) => resolveActor(db, userId, workspaceId),
    listActors: (context) => listActors(db, context),
    listMcpActors: (context) => listMcpActors(db, context),
  };
}
