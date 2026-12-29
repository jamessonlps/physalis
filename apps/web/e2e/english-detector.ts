import type { Page, Response } from '@playwright/test';

const DATA_KEYS = new Set(['name', 'title', 'displayName', 'email', 'path', 'descriptionMd', 'contentMd', 'bodyMd', 'markdown', 'excerpt', 'snippet', 'note']);

const PROPER_NAMES = [
  'Brasília (São Paulo, Rio, Belo Horizonte)',
  'Amazonas (Manaus)',
  'Mato Grosso (Cuiabá)',
  'Acre (Rio Branco)',
  'Fernando de Noronha',
  'Português (Brasil)',
];

const ACCENT = /[áàâãéêíóôõúç]/i;

const WORDS = [
  'de', 'da', 'das', 'para', 'com', 'não', 'nenhum', 'nenhuma', 'novo', 'nova', 'tarefa', 'tarefas', 'lista', 'listas', 'pasta', 'salvar',
  'cancelar', 'excluir', 'editar', 'buscar', 'busca', 'abrir', 'fechar', 'criar', 'adicionar', 'entrar', 'sair', 'senha', 'semana', 'hoje',
  'ontem', 'atrasadas', 'arquivadas', 'lixeira', 'etiquetas', 'campos', 'conta', 'meu', 'trabalho', 'mais', 'sem', 'uma', 'em', 'ou', 'que',
  'por', 'seu', 'sua', 'importar', 'favoritos', 'tema', 'claro', 'escuro', 'sistema', 'anexos', 'quadro', 'filtro', 'ordenar', 'agrupar',
  'prioridade', 'vencimento', 'ajuda', 'voltar', 'copiar', 'desfazer', 'enviar', 'arquivar', 'restaurar', 'mover', 'renomear', 'pessoa',
  'quando', 'depois', 'ainda', 'aqui', 'todas', 'todos',
];
const WORD = new RegExp(`(?<![\\p{L}\\p{N}])(${WORDS.join('|')})(?![\\p{L}\\p{N}])`, 'iu');

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function harvest(value: unknown, key: string, into: Set<string>): void {
  if (typeof value === 'string') {
    if (DATA_KEYS.has(key)) for (const line of value.split('\n')) into.add(line.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) harvest(item, key, into);
    return;
  }
  if (typeof value === 'object' && value !== null) for (const [child, item] of Object.entries(value)) harvest(item, child, into);
}

export interface Finding {
  readonly screen: string;
  readonly text: string;
}

export interface Detector {
  readonly settled: () => number;
  readonly scan: (screen: string) => Promise<Finding[]>;
}

export function watchForPortuguese(page: Page): Detector {
  const data = new Set<string>();
  const reading: Promise<void>[] = [];
  const pending = new Set<unknown>();
  const isApi = (url: string): boolean => {
    const path = new URL(url).pathname;
    return path.startsWith('/api/') && path !== '/api/events';
  };
  page.on('request', (sent) => {
    if (isApi(sent.url())) pending.add(sent);
  });
  page.on('requestfinished', (sent) => {
    pending.delete(sent);
  });
  page.on('requestfailed', (sent) => {
    pending.delete(sent);
  });
  page.on('response', (response: Response) => {
    if (!isApi(response.url()) || !(response.headers()['content-type'] ?? '').includes('application/json')) return;
    reading.push(
      response.json().then(
        (body: unknown) => {
          harvest(body, '', data);
        },
        () => undefined,
      ),
    );
  });

  function withoutData(text: string): string {
    const bare = text.replace(/^…|…$/g, '').trim();
    if (bare.length >= 15 && [...data].some((each) => each.includes(bare))) return '';
    let rest = text.replace(/[^\s@]+@[^\s@]+/g, ' ');
    for (const each of [...data, ...PROPER_NAMES].filter((item) => item.length >= 2).sort((a, b) => b.length - a.length)) {
      if (rest.includes(each)) rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(each)}(?![\\p{L}\\p{N}])`, 'gu'), ' ');
    }
    return rest;
  }

  return {
    settled: () => pending.size,
    scan: async (screen) => {
      await Promise.all(reading);
      const texts = await page.evaluate(() => {
        const found = document.body.innerText.split('\n');
        found.push(document.title);
        for (const element of document.body.querySelectorAll('[aria-label], [placeholder], [title], [alt], [aria-roledescription], [aria-valuetext]')) {
          for (const name of ['aria-label', 'placeholder', 'title', 'alt', 'aria-roledescription', 'aria-valuetext']) {
            const value = element.getAttribute(name);
            if (value !== null) found.push(value);
          }
        }
        return found.map((text) => text.trim()).filter((text) => text !== '');
      });
      return [...new Set(texts)]
        .filter((text) => {
          const rest = withoutData(text);
          return ACCENT.test(rest) || WORD.test(rest);
        })
        .map((text) => ({ screen, text }));
    },
  };
}
