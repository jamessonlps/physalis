import { Linter } from 'eslint';
import { describe, expect, test } from 'vitest';

import noLooseText from '../lint/no-loose-text.js';

const IMPORT = "import { m } from '@physalis/i18n';\n";

function reported(code: string): number {
  const messages = new Linter().verify(code, {
    files: ['**/*.jsx'],
    plugins: { physalis: { rules: { 'no-loose-text': noLooseText } } },
    rules: { 'physalis/no-loose-text': 'error' },
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  }, 'screen.jsx');
  const broken = messages.find((message) => message.ruleId !== 'physalis/no-loose-text');
  if (broken) throw new Error(broken.message);
  return messages.length;
}

describe('[i18n:no-loose-text]', () => {
  test.each([
    ['JSX text', '<p>Never used</p>'],
    ['a literal in an expression', "<p>{'Save'}</p>"],
    ['a template', '<p>{`Search ${ref}`}</p>'],
    ['the branches of a condition', "<p>{open ? 'Open one' : m.common.closed}</p>"],
    ['the fallback', "<p>{name ?? 'No name'}</p>"],
    ['after &&', "<p>{open && 'Open one'}</p>"],
    ['a concatenation', "<p>{'Total: ' + total}</p>"],
    ['a text attribute', '<input aria-label="Search tasks" />'],
    ['a text attribute with an expression', "<input placeholder={busy ? 'Wait' : undefined} />"],
    ['a text property', "const options = [{ value: 'all', label: 'All' }];"],
    ['a toast', "toast('Saved');"],
    ['a toast method', "toast.error('Not saved');"],
  ])('[i18n:no-loose-text] reports %s', (_name, code) => {
    expect(reported(IMPORT + code)).toBe(1);
  });

  test.each([
    ['messages', '<p title={m.shell.pageNotFoundTitle}>{m.common.goToMyWork}</p>'],
    ['punctuation and single letters', '<p>· {count} › x</p>'],
    ['brands', '<p title="GitHub">Claude Code</p>'],
    ['values that are not text', '<Button variant="outline" data-slot="sidebar" type="submit" />'],
    ['comparisons', "<p>{kind === 'agent' ? m.common.agent : null}</p>"],
    ['the condition of &&', "<p>{'agent' && m.common.agent}</p>"],
    ['other properties and calls', "const route = { kind: 'my-work', ['label']: x }; go('search');"],
    ['patterns', "const { title: heading = 'x' } = props;"],
  ])('[i18n:no-loose-text] accepts %s', (_name, code) => {
    expect(reported(IMPORT + code)).toBe(0);
  });

  test('[i18n:no-loose-text] a file that does not use the package yet is not checked', () => {
    expect(reported("import { x } from './x';\n<p title='Open one'>Never used</p>")).toBe(0);
  });
});
