import type { ComponentType, JSX } from 'react';

export type Args = Record<string, unknown>;

export type Parameters = Record<string, unknown>;

type Globals = Record<string, unknown>;

type PropsOf<TComponent> = TComponent extends (props: infer TProps) => unknown ? TProps : never;

type Simplify<T> = { [K in keyof T]: T[K] };

type SetOptional<T, K extends keyof T> = Simplify<Omit<T, K> & Partial<Pick<T, K>>>;

export interface StoryContext<TArgs = Args> {
  id: string;
  name: string;
  title: string;
  args: TArgs;
  globals: Globals;
  parameters: Parameters;
  viewMode: 'story' | 'docs';
}

export type StoryComponent = ComponentType;

export type Decorator<TArgs = Args> = (Story: StoryComponent, context: StoryContext<TArgs>) => JSX.Element;

export type Render<TArgs = Args> = (args: TArgs, context: StoryContext<TArgs>) => JSX.Element;

export interface ArgType {
  name?: string;
  description?: string;
  control?: false | 'text' | 'boolean' | 'number' | 'select' | 'radio' | 'inline-radio' | 'object' | 'date';
  options?: readonly unknown[];
  table?: { disable?: boolean; category?: string };
}

type ArgTypes<TArgs> = { [K in keyof TArgs]?: ArgType };

interface BaseAnnotations<TArgs> {
  argTypes?: ArgTypes<TArgs>;
  parameters?: Parameters;
  decorators?: Decorator<TArgs>[];
  render?: Render<TArgs>;
  globals?: Globals;
  tags?: string[];
}

interface ComponentAnnotations<TArgs> extends BaseAnnotations<TArgs> {
  title: string;
  component?: ComponentType<TArgs>;
  subcomponents?: Record<string, ComponentType<never>>;
  args?: Partial<TArgs>;
}

export type Meta<TComponentOrArgs = Args> = [PropsOf<TComponentOrArgs>] extends [never]
  ? ComponentAnnotations<TComponentOrArgs>
  : ComponentAnnotations<PropsOf<TComponentOrArgs>>;

type MetaArgsOf<TMeta> = TMeta extends { component?: ComponentType<infer TArgs> } ? TArgs : Args;

type DefaultArgsOf<TMeta> = TMeta extends { args?: infer TDefaults } ? NonNullable<TDefaults> : object;

type StoryArgs<TArgs, TDefaults> = SetOptional<TArgs, keyof TArgs & keyof TDefaults>;

interface StoryBase<TArgs> extends BaseAnnotations<TArgs> {
  name?: string;
  play?: (context: StoryContext<TArgs> & { canvasElement: HTMLElement }) => Promise<void> | void;
}

export type StoryObj<TMeta> = StoryBase<MetaArgsOf<TMeta>> &
  (Partial<StoryArgs<MetaArgsOf<TMeta>, DefaultArgsOf<TMeta>>> extends StoryArgs<
    MetaArgsOf<TMeta>,
    DefaultArgsOf<TMeta>
  >
    ? { args?: Partial<MetaArgsOf<TMeta>> }
    : { args: StoryArgs<MetaArgsOf<TMeta>, DefaultArgsOf<TMeta>> });

export interface GlobalType {
  description?: string;
  toolbar: {
    title?: string;
    icon?: string;
    items: { value: string; title: string; icon?: string }[];
    dynamicTitle?: boolean;
  };
}

export interface Preview {
  parameters?: Parameters;
  decorators?: Decorator[];
  globalTypes?: Record<string, GlobalType>;
  initialGlobals?: Globals;
  tags?: string[];
}

export function logAction(name: string) {
  return (...args: unknown[]): void => {
    console.info(`[action] ${name}`, ...args);
  };
}
