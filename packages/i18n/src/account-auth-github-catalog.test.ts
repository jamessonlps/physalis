import { describe, expect, it } from 'vitest';

import enAccount from './en/account.ts';
import enAuth from './en/auth.ts';
import enGithub from './en/github.ts';
import ptAccount from './pt-BR/account.ts';
import ptAuth from './pt-BR/auth.ts';
import ptGithub from './pt-BR/github.ts';
import { createTools } from './tools.ts';

interface Sample {
  minutes: number;
  min: number;
  max: number;
  count: number;
  titles: string;
  login: string;
  label: string;
  date: string;
  time: string;
  host: string;
  name: string;
  workspace: string;
}

type Message = (sample: Sample) => unknown;

function isMessage(value: unknown): value is Message {
  return typeof value === 'function';
}

function sampleOf(n: number): Sample {
  return {
    minutes: n,
    min: n,
    max: 10,
    count: n,
    titles: 'Pull request one, pull request two',
    login: 'mona',
    label: 'octo/app#42',
    date: 'Dec 29, 2026',
    time: '5 min ago',
    host: 'panel.example.com',
    name: 'Claude Code',
    workspace: 'Physalis',
  };
}

const CATALOGS: [string, Record<string, unknown>][] = [
  ['en account', enAccount(createTools('en-US'))],
  ['pt-BR account', ptAccount(createTools('pt-BR'))],
  ['en auth', enAuth(createTools('en-US'))],
  ['pt-BR auth', ptAuth(createTools('pt-BR'))],
  ['en github', enGithub(createTools('en-US'))],
  ['pt-BR github', ptGithub(createTools('pt-BR'))],
];

describe('[i18n:account-en] the messages of the account, sign-in and GitHub areas', () => {
  it('[i18n:account-en] every message renders in both languages, for one and for two', () => {
    for (const [label, catalog] of CATALOGS) {
      for (const [key, value] of Object.entries(catalog)) {
        if (!isMessage(value)) {
          expect(typeof value, `${label}.${key}`).toBe('string');
          continue;
        }
        for (const n of [1, 2]) {
          const text = value(sampleOf(n));
          expect(typeof text, `${label}.${key} with ${String(n)}`).toBe('string');
          expect(String(text), `${label}.${key} with ${String(n)}`).not.toMatch(/undefined|NaN|\$\{/);
        }
      }
    }
  });

  it('[i18n:account-en] the plural forms follow the language: 1 and 2 minutes in English, 1 and 2 minutos in Portuguese', () => {
    const en = enAccount(createTools('en-US'));
    const pt = ptAccount(createTools('pt-BR'));
    expect([en.retryIn({ minutes: 1 }), en.retryIn({ minutes: 2 })]).toEqual([
      'Try again in 1 minute.',
      'Try again in 2 minutes.',
    ]);
    expect([pt.retryIn({ minutes: 1 }), pt.retryIn({ minutes: 2 })]).toEqual([
      'Tente de novo em 1 minuto.',
      'Tente de novo em 2 minutos.',
    ]);
  });
});
