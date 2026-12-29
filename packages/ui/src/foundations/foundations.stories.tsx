import { cn } from 'cn';
import { useState, type ReactNode } from 'react';

import type { Meta, StoryObj } from '../storybook/csf';
import {
  CATEGORY_KEYS,
  TEXT_PAIRS,
  contrast,
  darkTokens,
  lightTokens,
  themeScale,
  valueIn,
} from './tokens';

function Page({ title, intro, children }: { title: string; intro: string; children: ReactNode }) {
  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-3xl font-bold tracking-tight">{title}</h1>
        <p className="max-w-2xl text-base text-muted-foreground">{intro}</p>
      </header>
      {children}
    </div>
  );
}

const COLOR_GROUPS: { title: string; names: string[] }[] = [
  {
    title: 'Surfaces and text',
    names: [
      'background',
      'foreground',
      'card',
      'card-foreground',
      'popover',
      'popover-foreground',
      'muted',
      'muted-foreground',
      'sidebar',
      'sidebar-foreground',
      'border',
      'input',
    ],
  },
  {
    title: 'Action and highlight',
    names: [
      'primary',
      'primary-foreground',
      'secondary',
      'secondary-foreground',
      'accent',
      'accent-foreground',
      'ring',
      'highlight',
    ],
  },
  { title: 'Feedback', names: ['success', 'warning', 'warning-foreground', 'destructive', 'destructive-foreground'] },
  { title: 'Status, in three groups', names: ['status-not-started', 'status-active', 'status-closed'] },
  { title: 'Priority', names: ['priority-urgent', 'priority-high', 'priority-normal', 'priority-none'] },
  { title: 'Actor', names: ['actor-human', 'actor-agent'] },
  { title: 'Selection and scrim', names: ['selection', 'overlay'] },
  {
    title: 'Difference (plans and undo)',
    names: [
      'diff-added',
      'diff-added-subtle',
      'diff-added-foreground',
      'diff-removed',
      'diff-removed-subtle',
      'diff-removed-foreground',
    ],
  },
  {
    title: 'Code',
    names: [
      'code-background',
      'code-foreground',
      'code-keyword',
      'code-string',
      'code-number',
      'code-comment',
      'code-function',
    ],
  },
];

function CategoryPalette() {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-bold">Categorical palette (tags and options)</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">
        The color of a tag or option is stored as a key (CATEGORY_COLORS), never as hex. Each key has the solid color,
        the background (subtle) and the text on that background (foreground).
      </p>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {CATEGORY_KEYS.map((key) => (
          <div key={key} className="flex items-center gap-3">
            <span className="size-3 shrink-0 rounded-full" style={{ background: `var(--category-${key})` }} />
            <span
              className="inline-flex h-6 w-28 items-center rounded-sm px-2 text-xs font-semibold"
              style={{ background: `var(--category-${key}-subtle)`, color: `var(--category-${key}-foreground)` }}
            >
              {key}
            </span>
            <span className="truncate font-mono text-2xs text-muted-foreground">--category-{key}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

function Swatch({ name }: { name: string }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className="size-10 shrink-0 rounded-md shadow-xs ring-1 ring-border ring-inset"
        style={{ background: `var(--${name})` }}
      />
      <div className="min-w-0 text-xs">
        <p className="truncate font-mono font-semibold text-foreground">--{name}</p>
        <p className="truncate font-mono text-muted-foreground" title={valueIn(lightTokens, name)}>
          light {valueIn(lightTokens, name)}
        </p>
        <p className="truncate font-mono text-muted-foreground" title={valueIn(darkTokens, name)}>
          dark {valueIn(darkTokens, name)}
        </p>
      </div>
    </div>
  );
}

function ContrastTable() {
  return (
    <table className="w-full max-w-4xl border-collapse text-sm">
      <thead>
        <tr className="border-b border-border text-left text-xs text-muted-foreground">
          <th className="py-1.5 pr-4 font-semibold">Text and background pair</th>
          <th className="py-1.5 pr-4 font-semibold">Sample</th>
          <th className="w-20 py-1.5 text-right font-semibold">Light</th>
          <th className="w-20 py-1.5 text-right font-semibold">Dark</th>
        </tr>
      </thead>
      <tbody>
        {TEXT_PAIRS.map(([text, surface]) => {
          const light = contrast(valueIn(lightTokens, text), valueIn(lightTokens, surface));
          const dark = contrast(valueIn(darkTokens, text), valueIn(darkTokens, surface));
          return (
            <tr key={text} className="border-b border-border">
              <td className="py-2 pr-4 font-mono text-xs">
                {text} / {surface}
              </td>
              <td className="py-2 pr-4">
                <span
                  className="rounded-sm px-2 py-1 text-sm font-semibold whitespace-nowrap"
                  style={{ background: `var(--${surface})`, color: `var(--${text})` }}
                >
                  TASK-118 Revision conflict
                </span>
              </td>
              {[light, dark].map((ratio, index) => (
                <td
                  key={index}
                  className={cn(
                    'py-2 text-right font-mono text-xs tabular-nums',
                    ratio !== null && ratio < 4.5 ? 'text-destructive' : 'text-foreground',
                  )}
                >
                  {ratio === null ? '–' : `${ratio.toFixed(2)}:1`}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function ColorsDemo() {
  return (
    <Page
      title="Colors"
      intro="Almost white paper, India ink for text and pen blue as the brand color. The other colors only appear when they carry meaning: status, priority, actor, warnings, tags, and differences. Use the toolbar to switch between light and dark. When to use each one: Tokens guide."
    >
      {COLOR_GROUPS.map((group) => (
        <section key={group.title} className="flex flex-col gap-3">
          <h2 className="text-lg font-bold">{group.title}</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {group.names.map((name) => (
              <Swatch key={name} name={name} />
            ))}
          </div>
        </section>
      ))}
      <CategoryPalette />
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-bold">WCAG contrast of the text pairs</h2>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Calculated from the oklch values of the two themes. The required minimum is 4.5:1.
        </p>
        <ContrastTable />
      </section>
    </Page>
  );
}

const SAMPLE = "The expected revision prevents overwriting an agent's write — TASK-118, 0O 1lI";

function TypographyDemo() {
  const sizes = themeScale('text-');
  return (
    <Page
      title="Typography"
      intro="Atkinson Hyperlegible Next for the interface and Atkinson Hyperlegible Mono for refs and shortcuts. It was designed to tell similar letters apart, which matters on a screen read for hours and in refs like TASK-101 and TASK-l01."
    >
      <section className="flex flex-col gap-4">
        <h2 className="text-lg font-bold">Families</h2>
        {themeScale('font-').map((token) => (
          <div key={token.name} className="flex flex-col gap-1 border-b border-border pb-4">
            <p className="font-mono text-xs text-muted-foreground">
              --{token.name}: {token.value}
            </p>
            <p className="text-2xl" style={{ fontFamily: `var(--${token.name})` }}>
              {SAMPLE}
            </p>
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-bold">Scale</h2>
        {sizes.map((token) => (
          <div key={token.name} className="flex items-baseline gap-6 border-b border-border py-2">
            <p className="w-40 shrink-0 font-mono text-xs text-muted-foreground">
              --{token.name}
              <br />
              {token.value}
            </p>
            <p
              className="truncate"
              style={{
                fontSize: `var(--${token.name})`,
                lineHeight: `var(--${token.name}--line-height)`,
              }}
            >
              My work: 3 overdue and 5 to do today
            </p>
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-bold">Weights</h2>
        <div className="flex flex-wrap gap-6 text-xl">
          <span className="font-normal">Regular 400</span>
          <span className="font-semibold">Semibold 600</span>
          <span className="font-bold">Bold 700</span>
          <span className="font-extrabold">Extrabold 800</span>
        </div>
      </section>
    </Page>
  );
}

function Spacing() {
  const base = themeScale('spacing');
  const steps = [1, 1.5, 2, 3, 4, 6, 8, 12, 16];
  return (
    <Page
      title="Spacing"
      intro="A 4 px unit multiplied by the utilities (p-2, gap-3...) and a few named sizes for the layout: list row, sidebar, task panel, and board column."
    >
      <section className="flex flex-col gap-2">
        {steps.map((step) => (
          <div key={step} className="flex items-center gap-4">
            <span className="w-24 shrink-0 font-mono text-xs text-muted-foreground">
              {step} = {step * 4}px
            </span>
            <span
              className="h-3 rounded-xs bg-primary"
              style={{ width: `calc(var(--spacing) * ${String(step)})` }}
            />
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-bold">Named sizes</h2>
        {base.map((token) => (
          <div key={token.name} className="flex items-center gap-4 border-b border-border py-2">
            <span className="w-48 shrink-0 font-mono text-xs">--{token.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{token.value}</span>
          </div>
        ))}
      </section>
    </Page>
  );
}

function RadiusDemo() {
  return (
    <Page
      title="Radius"
      intro="Small radii for dense elements, growing larger up to the biggest surfaces: chips and refs, fields and buttons, cards, dialogs."
    >
      <div className="flex flex-wrap gap-6">
        {themeScale('radius-').map((token) => (
          <div key={token.name} className="flex flex-col items-center gap-2">
            <span
              className="size-20 border-2 border-primary bg-primary/8"
              style={{ borderRadius: `var(--${token.name})` }}
            />
            <span className="font-mono text-xs">--{token.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{token.value}</span>
          </div>
        ))}
      </div>
    </Page>
  );
}

function Shadows() {
  return (
    <Page
      title="Shadow"
      intro="Shadows with the tint of the ink, weak in light and more dense in dark. They serve to separate layers: card, floating menu, panel, and dialog."
    >
      <div className="grid gap-8 rounded-xl bg-muted p-8 sm:grid-cols-2 lg:grid-cols-4">
        {themeScale('shadow-').map((token) => (
          <div key={token.name} className="flex flex-col gap-3">
            <span
              className="flex h-24 items-center justify-center rounded-lg bg-card text-sm font-semibold"
              style={{ boxShadow: `var(--${token.name})` }}
            >
              {token.name}
            </span>
            <span className="font-mono text-2xs text-muted-foreground">{token.value}</span>
          </div>
        ))}
      </div>
    </Page>
  );
}

function MotionDemo() {
  const [moved, setMoved] = useState(false);
  const durations = themeScale('duration-');
  const easings = themeScale('ease-');
  return (
    <Page
      title="Motion"
      intro="Motion only responds to an action: open, drop, confirm. Short durations and one default curve. With reduced motion turned on in the system, transitions are instant."
    >
      <button
        type="button"
        className="self-start rounded-md border border-input bg-card px-3 py-1.5 text-sm font-semibold hover:bg-accent"
        onClick={() => {
          setMoved((value) => !value);
        }}
      >
        Animate examples
      </button>
      <section className="flex flex-col gap-3">
        {durations.map((token) => (
          <div key={token.name} className="flex items-center gap-4">
            <span className="w-48 shrink-0 font-mono text-xs">
              --{token.name} <span className="text-muted-foreground">{token.value}</span>
            </span>
            <div className="relative h-6 flex-1 rounded-sm bg-muted">
              <span
                className={cn('absolute top-1 left-1 size-4 rounded-xs bg-primary transition-transform ease-standard', moved && 'translate-x-64')}
                style={{ transitionDuration: `var(--${token.name})` }}
              />
            </div>
          </div>
        ))}
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-lg font-bold">Curves</h2>
        {easings.map((token) => (
          <div key={token.name} className="flex items-center gap-4 border-b border-border py-2">
            <span className="w-48 shrink-0 font-mono text-xs">--{token.name}</span>
            <span className="font-mono text-xs text-muted-foreground">{token.value}</span>
          </div>
        ))}
      </section>
    </Page>
  );
}

function LayersDemo() {
  const layers = themeScale('z-');
  return (
    <Page
      title="Layers"
      intro="Every overlay uses the named scale (z-sticky, z-dropdown...), never a number. Menus sit above dialogs because they also open inside them."
    >
      <div className="flex flex-col">
        {layers.map((token, index) => (
          <div key={token.name} className="flex items-center gap-4 border-b border-border py-2">
            <span className="w-32 shrink-0 font-mono text-xs">{token.name}</span>
            <span className="w-8 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
              {token.value}
            </span>
            <span
              aria-hidden
              className="h-4 rounded-xs bg-primary/15 ring-1 ring-primary/30 ring-inset"
              style={{ width: `calc(var(--spacing) * ${String(6 + index * 6)})` }}
            />
          </div>
        ))}
      </div>
    </Page>
  );
}

const PROSE_SAMPLE = [
  'The session reads the vault and creates a task for each marked note. Links between notes become refs and the frontmatter becomes fields, always with the expected revision.',
  'When an agent and you edit the same task, nothing is overwritten silently: the screen shows the conflict and lets you choose.',
];

function Prose() {
  return (
    <Page
      title="Long text"
      intro="The prose class sets the rhythm of descriptions, docs, and chat answers: --leading-prose line height and blocks separated by half a line. Select a passage to see the selection color."
    >
      <div className="prose max-w-prose">
        <h2>Obsidian import</h2>
        {PROSE_SAMPLE.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        <ul>
          <li>The title comes from the file name.</li>
          <li>
            The first checklist becomes <code>subtasks</code>.
          </li>
        </ul>
        <pre>
          <code>{"await createTask({ listId: 'l-backend', title: 'Read the vault' });"}</code>
        </pre>
      </div>
    </Page>
  );
}

const meta = {
  title: 'Foundations/Tokens',
  parameters: { layout: 'padded' },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Colors: Story = { render: () => <ColorsDemo /> };
export const Typography: Story = { render: () => <TypographyDemo /> };
export const SpacingScale: Story = { name: 'Spacing', render: () => <Spacing /> };
export const Radius: Story = { render: () => <RadiusDemo /> };
export const Shadow: Story = { render: () => <Shadows /> };
export const Motion: Story = { render: () => <MotionDemo /> };
export const Layers: Story = { render: () => <LayersDemo /> };
export const LongText: Story = { name: 'Long text', render: () => <Prose /> };
