import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';

export interface FakePullRequest {
  readonly owner: string;
  readonly repo: string;
  readonly number: number;
  readonly title: string;
  readonly state: 'open' | 'closed';
  readonly draft?: boolean;
  readonly mergedAt?: string | null;
  readonly updatedAt?: string;
  readonly author?: string | null;
  readonly visibleTo?: readonly string[];
}

export type FakeGithubDefect = 'down' | 'rate_limited' | 'secondary_rate_limited' | 'malformed';

export interface FakeGithubRequest {
  readonly path: string;
  readonly status: number;
  readonly conditional: boolean;
}

export interface FakeGithubOptions {
  readonly tokens?: Readonly<Record<string, string>>;
  readonly port?: number;
}

export interface FakeGithub {
  readonly url: string;
  setPullRequest(pullRequest: FakePullRequest): void;
  removePullRequest(owner: string, repo: string, number: number): void;
  setToken(token: string, login: string | null): void;
  setDefect(defect: FakeGithubDefect | null): void;
  requests(): readonly FakeGithubRequest[];
  resetRequests(): void;
  close(): Promise<void>;
}

const PULL = /^\/repos\/([^/]+)\/([^/]+)\/pulls\/([0-9]+)$/;

function keyOf(owner: string, repo: string, number: number): string {
  return `${owner.toLowerCase()}/${repo.toLowerCase()}#${String(number)}`;
}

interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers?: Readonly<Record<string, string>>;
}

function send(response: ServerResponse, reply: Reply): void {
  const headers = reply.headers ?? {};
  if (reply.status === 204 || reply.status === 304) {
    response.writeHead(reply.status, headers);
    response.end();
    return;
  }
  response.writeHead(reply.status, { 'content-type': 'application/json; charset=utf-8', ...headers });
  response.end(JSON.stringify(reply.body));
}

function bodyOf(pullRequest: FakePullRequest): unknown {
  return {
    url: `https://api.github.com/repos/${pullRequest.owner}/${pullRequest.repo}/pulls/${String(pullRequest.number)}`,
    html_url: `https://github.com/${pullRequest.owner}/${pullRequest.repo}/pull/${String(pullRequest.number)}`,
    number: pullRequest.number,
    title: pullRequest.title,
    state: pullRequest.state,
    draft: pullRequest.draft ?? false,
    merged: (pullRequest.mergedAt ?? null) !== null,
    merged_at: pullRequest.mergedAt ?? null,
    updated_at: pullRequest.updatedAt ?? '2026-12-17T12:00:00Z',
    user: pullRequest.author === null ? null : { login: pullRequest.author ?? 'octocat', id: 1 },
  };
}

function readBody(request: IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        resolve(null);
      }
    });
  });
}

function parsePullRequest(value: unknown): FakePullRequest | null {
  if (typeof value !== 'object' || value === null) return null;
  const owner: unknown = Reflect.get(value, 'owner');
  const repo: unknown = Reflect.get(value, 'repo');
  const number: unknown = Reflect.get(value, 'number');
  const title: unknown = Reflect.get(value, 'title');
  const state: unknown = Reflect.get(value, 'state');
  const draft: unknown = Reflect.get(value, 'draft');
  const mergedAt: unknown = Reflect.get(value, 'mergedAt');
  if (typeof owner !== 'string' || typeof repo !== 'string' || typeof number !== 'number' || typeof title !== 'string') return null;
  if (state !== 'open' && state !== 'closed') return null;
  return {
    owner,
    repo,
    number,
    title,
    state,
    draft: draft === true,
    mergedAt: typeof mergedAt === 'string' ? mergedAt : null,
  };
}

export async function startFakeGithub(options: FakeGithubOptions = {}): Promise<FakeGithub> {
  const tokens = new Map<string, string>(Object.entries(options.tokens ?? {}));
  const pullRequests = new Map<string, FakePullRequest>();
  const log: FakeGithubRequest[] = [];
  let defect: FakeGithubDefect | null = null;

  function control(path: string, body: unknown): Reply {
    if (path === '/__test/pull-request') {
      const pullRequest = parsePullRequest(body);
      if (pullRequest === null) return { status: 400, body: { message: 'invalid pull request' } };
      pullRequests.set(keyOf(pullRequest.owner, pullRequest.repo, pullRequest.number), pullRequest);
      return { status: 204, body: null };
    }
    if (path === '/__test/token' && typeof body === 'object' && body !== null) {
      const token: unknown = Reflect.get(body, 'token');
      const login: unknown = Reflect.get(body, 'login');
      if (typeof token === 'string' && typeof login === 'string') {
        tokens.set(token, login);
        return { status: 204, body: null };
      }
    }
    return { status: 400, body: { message: 'invalid request' } };
  }

  function answer(path: string, request: IncomingMessage): Reply {
    if (defect === 'down') return { status: 500, body: { message: 'Server Error' } };
    if (defect === 'malformed') return { status: 200, body: { message: 'not what GitHub answers' } };
    const authorization = request.headers.authorization ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : '';
    const login = tokens.get(token);
    if (path === '/user') return login === undefined ? { status: 401, body: { message: 'Bad credentials' } } : { status: 200, body: { login, id: 1, type: 'User' } };
    const match = PULL.exec(path);
    if (match === null) return { status: 404, body: { message: 'Not Found' } };
    if (login === undefined) return { status: 401, body: { message: 'Bad credentials' } };
    if (defect === 'rate_limited') return { status: 403, body: { message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0' } };
    if (defect === 'secondary_rate_limited') {
      const message = 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.';
      return { status: 403, body: { message }, headers: { 'retry-after': '60', 'x-ratelimit-remaining': '4990' } };
    }
    const [, owner = '', repo = '', digits = '0'] = match;
    const pullRequest = pullRequests.get(keyOf(decodeURIComponent(owner), decodeURIComponent(repo), Number(digits)));
    if (pullRequest === undefined || (pullRequest.visibleTo !== undefined && !pullRequest.visibleTo.includes(token))) {
      return { status: 404, body: { message: 'Not Found' } };
    }
    const body = bodyOf(pullRequest);
    const etag = `W/"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 32)}"`;
    if (request.headers['if-none-match'] === etag) return { status: 304, body: null, headers: { etag } };
    return { status: 200, body, headers: { etag, 'x-ratelimit-remaining': '4999' } };
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = (request.url ?? '/').split('?')[0] ?? '/';
    if (request.method === 'GET' && path === '/__test/health') {
      send(response, { status: 200, body: { ok: true } });
      return;
    }
    if (request.method === 'POST' && path.startsWith('/__test/')) {
      send(response, control(path, await readBody(request)));
      return;
    }
    if (request.method !== 'GET') {
      send(response, { status: 405, body: { message: 'Method Not Allowed' } });
      return;
    }
    const reply = answer(path, request);
    log.push({ path, status: reply.status, conditional: typeof request.headers['if-none-match'] === 'string' });
    send(response, reply);
  }

  const sockets = new Set<Socket>();
  const server = createServer((request, response) => {
    void handle(request, response);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  return {
    url: `http://127.0.0.1:${String(port)}`,
    setPullRequest: (pullRequest) => {
      pullRequests.set(keyOf(pullRequest.owner, pullRequest.repo, pullRequest.number), pullRequest);
    },
    removePullRequest: (owner, repo, number) => {
      pullRequests.delete(keyOf(owner, repo, number));
    },
    setToken: (token, login) => {
      if (login === null) tokens.delete(token);
      else tokens.set(token, login);
    },
    setDefect: (next) => {
      defect = next;
    },
    requests: () => [...log],
    resetRequests: () => {
      log.length = 0;
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          resolve();
        });
      }),
  };
}
