import { describe, expect, it } from 'vitest';
import { FIXED_ENDING_WORDS, MAX_QUERY_VARIANTS, queryVariants } from './search-flexions.ts';

describe('[core:query-inflections] query inflection variants', () => {
  it('[core:query-inflections] "ão" becomes "ões", "ães" and "ãos", in this fixed order, one variant per kind of swap', () => {
    expect(queryVariants('ação')).toEqual(['ações', 'açães', 'açãos']);
    expect(queryVariants('organização')).toEqual(['organizações', 'organizaçães', 'organizaçãos']);
  });

  it('[core:query-inflections] "ões", "ães" and "ãos" become "ão": a single variant, the same for the three plurals', () => {
    expect(queryVariants('ações')).toEqual(['ação']);
    expect(queryVariants('pães')).toEqual(['pão']);
    expect(queryVariants('cidadãos')).toEqual(['cidadão']);
    expect(queryVariants('organizações')).toEqual(['organização']);
  });

  it('[core:query-inflections] the accent (NFC) and the uppercase of the ending stay: "AÇÃO" becomes "AÇÕES", "Ação" becomes "Ações"', () => {
    expect(queryVariants('AÇÃO')).toEqual(['AÇÕES', 'AÇÃES', 'AÇÃOS']);
    expect(queryVariants('Ação')).toEqual(['Ações', 'Açães', 'Açãos']);
    expect(queryVariants('AÇÕES')).toEqual(['AÇÃO']);
    expect(queryVariants('ação')).toEqual(['ações', 'açães', 'açãos']);
  });

  it('[core:query-inflections] the swap applies only to the ending of a word, never in the middle of it', () => {
    expect(queryVariants('ãobom')).toEqual([]);
    expect(queryVariants('relatório')).toEqual([]);
    expect(queryVariants('ão')).toEqual([]);
    expect(queryVariants('ação2')).toEqual([]);
    expect(queryVariants('TASK-42')).toEqual([]);
  });

  it('[core:query-inflections] the swap is applied to all eligible words at the same time, and the rest of the query stays as it is', () => {
    expect(queryVariants('organização da informação')).toEqual(['organizações da informações', 'organizaçães da informaçães', 'organizaçãos da informaçãos']);
    expect(queryVariants('"ação" OR relação')).toEqual(['"ações" OR relações', '"açães" OR relaçães', '"açãos" OR relaçãos']);
    expect(queryVariants('pão-de-ló')).toEqual(['pões-de-ló', 'pães-de-ló', 'pãos-de-ló']);
  });

  it('[core:query-inflections] "não, então, são, vão e estão" do not vary, but they do not block the variant of the other words', () => {
    expect(FIXED_ENDING_WORDS).toEqual(['não', 'então', 'são', 'vão', 'estão']);
    for (const word of FIXED_ENDING_WORDS) expect(queryVariants(word)).toEqual([]);
    expect(queryVariants('NÃO e Então')).toEqual([]);
    expect(queryVariants('não ação')).toEqual(['não ações', 'não açães', 'não açãos']);
  });

  it('[core:query-inflections] the internal hyphen (guarda-chuva) stays, with the variant of the other words', () => {
    expect(queryVariants('guarda-chuva')).toEqual([]);
    expect(queryVariants('guarda-chuva ação')).toEqual(['guarda-chuva ações', 'guarda-chuva açães', 'guarda-chuva açãos']);
  });

  it('[core:query-inflections] a query without accent (acao, acoes) makes no variant', () => {
    expect(queryVariants('acao')).toEqual([]);
    expect(queryVariants('acoes')).toEqual([]);
    expect(queryVariants('organizacao informacoes')).toEqual([]);
  });

  it('[core:query-inflections] at most 3 variants: with singular and plural together, the last swap (plural to "ão") is left out', () => {
    expect(MAX_QUERY_VARIANTS).toBe(3);
    const variants = queryVariants('ação ações');
    expect(variants).toEqual(['ações ações', 'açães ações', 'açãos ações']);
    expect(variants).toHaveLength(MAX_QUERY_VARIANTS);
  });
});
