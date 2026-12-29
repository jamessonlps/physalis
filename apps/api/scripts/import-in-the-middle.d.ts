declare module 'import-in-the-middle/register-hooks.mjs' {
  export function register(options?: {
    include?: (string | RegExp)[];
    exclude?: (string | RegExp)[];
    disableCjsSourceStripping?: boolean;
  }): void;
}
