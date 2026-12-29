export interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export interface MessageTools {
  plural: (count: number, forms: PluralForms) => string;
  number: (value: number, options?: Intl.NumberFormatOptions) => string;
  date: (value: Date | number, options?: Intl.DateTimeFormatOptions) => string;
  list: (items: readonly string[], options?: Intl.ListFormatOptions) => string;
  compare: (a: string, b: string) => number;
}

export function createTools(intl: string): MessageTools {
  const rules = new Intl.PluralRules(intl);
  const numbers = new Intl.NumberFormat(intl);
  const collator = new Intl.Collator(intl);
  return {
    plural(count, forms) {
      if (count === 0 && forms.zero !== undefined) return forms.zero;
      return forms[rules.select(count)] ?? forms.other;
    },
    number: (value, options) => (options ? new Intl.NumberFormat(intl, options) : numbers).format(value),
    date: (value, options) => new Intl.DateTimeFormat(intl, options).format(value),
    list: (items, options) => new Intl.ListFormat(intl, options).format(items),
    compare: (a, b) => collator.compare(a, b),
  };
}
