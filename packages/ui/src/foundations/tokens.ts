import tokensCss from '../styles/tokens.css?raw';

export interface Declaration {
  name: string;
  value: string;
}

function blockBody(source: string, selector: RegExp): string {
  const match = selector.exec(source);
  if (!match) return '';
  const start = match.index + match[0].length;
  const end = source.indexOf('}', start);
  return source.slice(start, end);
}

function declarationsOf(body: string): Declaration[] {
  const result: Declaration[] = [];
  for (const match of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1];
    const value = match[2];
    if (name !== undefined && value !== undefined) result.push({ name, value: value.trim() });
  }
  return result;
}

const withoutComments = tokensCss.replace(/\/\*[\s\S]*?\*\//g, '');

export const lightTokens = declarationsOf(blockBody(withoutComments, /:root\s*\{/));
export const darkTokens = declarationsOf(blockBody(withoutComments, /\.dark\s*\{/));

export const themeTokens: Declaration[] = [...withoutComments.matchAll(/@theme[^{]*\{([^}]*)\}/g)].flatMap((match) =>
  declarationsOf(match[1] ?? ''),
);

export function themeScale(prefix: string): Declaration[] {
  return themeTokens.filter(
    (token) => token.name.startsWith(prefix) && !token.name.includes('--') && !token.value.includes('initial'),
  );
}

export function valueIn(tokens: Declaration[], name: string): string {
  return tokens.find((token) => token.name === name)?.value ?? '';
}

function luminance(oklch: string): number | null {
  const match = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)/.exec(oklch);
  if (!match) return null;
  const lightness = Number(match[1]) / (match[2] === '%' ? 100 : 1);
  const chroma = Number(match[3]);
  const hue = (Number(match[4]) * Math.PI) / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return (
    0.2126 * clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
    0.7152 * clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
    0.0722 * clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}

export function contrast(foreground: string, background: string): number | null {
  const first = luminance(foreground);
  const second = luminance(background);
  if (first === null || second === null) return null;
  const [high, low] = first > second ? [first, second] : [second, first];
  return (high + 0.05) / (low + 0.05);
}

export const CATEGORY_KEYS = ['gray', 'brown', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'red'];

export const TEXT_PAIRS: [string, string][] = [
  ['foreground', 'background'],
  ['muted-foreground', 'background'],
  ['card-foreground', 'card'],
  ['primary-foreground', 'primary'],
  ['secondary-foreground', 'secondary'],
  ['accent-foreground', 'accent'],
  ...CATEGORY_KEYS.map((key): [string, string] => [`category-${key}-foreground`, `category-${key}-subtle`]),
  ['diff-added-foreground', 'diff-added-subtle'],
  ['diff-removed-foreground', 'diff-removed-subtle'],
  ['code-foreground', 'code-background'],
  ['code-keyword', 'code-background'],
  ['code-string', 'code-background'],
  ['code-number', 'code-background'],
  ['code-comment', 'code-background'],
  ['code-function', 'code-background'],
];
