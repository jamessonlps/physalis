import { m } from '@physalis/i18n';
import { CopyIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { DialogFooter } from '#components/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/tabs';
import { CONNECTION_CLIENTS, connectionClientSnippets, type ClientSnippet, type ConnectionClient } from '#lib/connection-client-snippets';
import { createdConnectionNote } from '#lib/connection-summary';
import type { CopyKind, CreatedConnection } from '#lib/domain';
import { Callout } from '#patterns/callout';

export function guessClient(agentName: string): ConnectionClient {
  const name = agentName.toLowerCase();
  if (name.includes('openbot')) return 'openbot';
  if (name.includes('gemini')) return 'gemini-cli';
  if (name.includes('codex')) return 'codex';
  return 'claude-code';
}

function copyKindOf(snippet: ClientSnippet): CopyKind {
  return snippet.kind === 'command' ? 'command' : 'config';
}

function CopyValue({ value, label, onCopy }: { value: string; label: string; onCopy: () => void }) {
  return (
    <div className="mt-1 flex items-center gap-2 rounded-md bg-code-background p-1 pl-2">
      <code className="min-w-0 flex-1 font-mono text-xs wrap-anywhere text-code-foreground">{value}</code>
      <Button variant="ghost" size="xs" className="shrink-0" aria-label={label} onClick={onCopy}>
        <CopyIcon />
        {m.common.copy}
      </Button>
    </div>
  );
}

function SnippetPanel({ snippet, onCopy }: { snippet: ClientSnippet; onCopy: (text: string, what: CopyKind) => void }) {
  if (snippet.kind === 'steps') {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-xs text-muted-foreground">{snippet.where}</p>
        <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm marker:font-bold marker:text-muted-foreground">
          {snippet.steps.map((step) => (
            <li key={step.text} className="pl-1 text-pretty text-foreground">
              {step.text}
              {step.value === undefined ? null : (
                <CopyValue
                  value={step.value}
                  label={m.connections.copyStep({ step: step.text })}
                  onCopy={() => {
                    onCopy(step.value ?? '', 'config');
                  }}
                />
              )}
            </li>
          ))}
        </ol>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-pretty text-muted-foreground">{snippet.where}</p>
        <Button
          variant="ghost"
          size="xs"
          className="shrink-0"
          onClick={() => {
            onCopy(snippet.text, copyKindOf(snippet));
          }}
        >
          <CopyIcon />
          {snippet.kind === 'command' ? m.connections.copyCommand : m.connections.copyConfig}
        </Button>
      </div>
      <pre className="rounded-md bg-code-background px-3 py-2 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-code-foreground">
        {snippet.text}
      </pre>
    </div>
  );
}

export function ConnectionCreated({
  created,
  serverUrl,
  onCopy,
  onDone,
}: {
  created: CreatedConnection;
  serverUrl: string;
  onCopy: (text: string, what: CopyKind) => void;
  onDone: () => void;
}) {
  const [client, setClient] = useState<ConnectionClient>(() => guessClient(created.connection.agent.name));
  const snippets = connectionClientSnippets(serverUrl, created.secret);
  return (
    <div className="flex flex-col gap-4">
      <Callout tone="warning" title={m.connections.copyTokenNow}>
        {m.connections.tokenShownOnce}
      </Callout>
      <div className="flex flex-col gap-1">
        <p className="text-xs font-semibold text-muted-foreground">{m.connections.tokenOf({ name: created.connection.name })}</p>
        <div className="flex items-center gap-2 rounded-md border border-input bg-code-background p-1 pl-3">
          <code className="min-w-0 flex-1 truncate font-mono text-sm text-code-foreground" aria-label={m.connections.tokenLabel}>
            {created.secret}
          </code>
          <Button
            size="sm"
            onClick={() => {
              onCopy(created.secret, 'token');
            }}
          >
            <CopyIcon />
            {m.common.copy}
          </Button>
        </div>
      </div>
      <Tabs
        value={client}
        onValueChange={(value) => {
          const next = CONNECTION_CLIENTS.find((item) => item === value);
          if (next) setClient(next);
        }}
        className="gap-2"
      >
        <TabsList aria-label={m.connections.connectTo} className="max-w-full justify-start overflow-x-auto">
          {CONNECTION_CLIENTS.map((item) => (
            <TabsTrigger key={item} value={item}>
              {snippets[item].label}
            </TabsTrigger>
          ))}
        </TabsList>
        {CONNECTION_CLIENTS.map((item) => (
          <TabsContent key={item} value={item}>
            <SnippetPanel snippet={snippets[item]} onCopy={onCopy} />
          </TabsContent>
        ))}
      </Tabs>
      <p className="text-xs text-muted-foreground">{createdConnectionNote(created.connection.scopes)}</p>
      <DialogFooter>
        <Button onClick={onDone}>{m.connections.copiedDone}</Button>
      </DialogFooter>
    </div>
  );
}
