const AI_IMPORT = /^import .* from '@physalis\/ai';$/;
const APP_IMPORT = /^import .* from '\.\/app\.ts';$/;

export function variantOfMain(source: string, srcDir: string): string {
  const lines = source.split('\n');
  const ai = lines.findIndex((line) => AI_IMPORT.test(line));
  const app = lines.findIndex((line) => APP_IMPORT.test(line));
  if (ai === -1) throw new Error("main.ts has no import line for '@physalis/ai'");
  if (app === -1) throw new Error("main.ts has no import line for './app.ts'");
  if (ai > app) throw new Error('main.ts already imports @physalis/ai after ./app.ts');
  const aiLine = lines[ai] ?? '';
  const withoutAi = lines.filter((_line, index) => index !== ai);
  const appIndex = withoutAi.findIndex((line) => APP_IMPORT.test(line));
  const reordered = [...withoutAi.slice(0, appIndex + 1), aiLine, ...withoutAi.slice(appIndex + 1)];
  const base = srcDir.replace(/\/+$/, '');
  return reordered.map((line) => line.replace(/ from '\.\/([^']+)';$/, ` from '${base}/$1';`)).join('\n');
}
