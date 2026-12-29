import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import * as barrel from './index.ts';

const MARK = '[contracts:subpath-jitless]';
const SRC = import.meta.dirname;
const PACKAGE_JSON = join(SRC, '..', 'package.json');

function productionModules(): string[] {
  return readdirSync(SRC)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .sort();
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, readFileSync(join(SRC, file), 'utf8'), ts.ScriptTarget.Latest, true);
}

function buildsSchemaAtTop(source: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isFunctionLike(node) ||
      ts.isClassLike(node) ||
      ts.isTypeNode(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node)
    ) {
      return;
    }
    if (ts.isIdentifier(node) && node.text === 'z' && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  source.statements.forEach(visit);
  return found;
}

function firstImportSpecifier(source: ts.SourceFile): { specifier: string; sideEffectOnly: boolean } | null {
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      return { specifier: statement.moduleSpecifier.text, sideEffectOnly: statement.importClause === undefined };
    }
  }
  return null;
}

type ExportsMap = Record<string, string | null>;

function readExports(): ExportsMap {
  const parsed: unknown = JSON.parse(readFileSync(PACKAGE_JSON, 'utf8'));
  const map = z.object({ exports: z.record(z.string(), z.string().nullable()) }).parse(parsed);
  return map.exports;
}

describe(`${MARK} import by subject keeps zod without JIT in the browser`, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    z.config({ jitless: false });
  });

  it(`${MARK} every module that builds a schema at load time imports ./zod-runtime.ts first`, () => {
    const modules = productionModules().filter((file) => file !== 'zod-runtime.ts');
    const schemaModules = modules.filter((file) => buildsSchemaAtTop(parse(file)));

    expect(schemaModules).toEqual(expect.arrayContaining(['tasks.ts', 'ids.ts', 'chat.ts']));

    const offenders = schemaModules.filter((file) => {
      const first = firstImportSpecifier(parse(file));
      return first === null || first.specifier !== './zod-runtime.ts' || !first.sideEffectOnly;
    });
    expect(offenders).toEqual([]);
  });

  it(`${MARK} modules without a schema at load time are left alone`, () => {
    const plain = productionModules().filter((file) => file !== 'zod-runtime.ts' && !buildsSchemaAtTop(parse(file)));

    expect(plain).toEqual(['index.ts', 'version.ts']);
  });

  it(`${MARK} the exports map resolves a subject subpath to the module the barrel re-exports`, async () => {
    const exportsMap = readExports();

    expect(exportsMap['.']).toBe('./src/index.ts');
    expect(exportsMap['./*']).toBe('./src/*.ts');
    expect(productionModules()).toContain('tasks.ts');
    expect(readFileSync(join(SRC, 'index.ts'), 'utf8')).toContain("from './tasks.ts'");

    const subpath = await import('@physalis/contracts/tasks');
    expect(subpath.CreateTaskInput).toBeDefined();
    expect(subpath.CreateTaskInput).toBe(barrel.CreateTaskInput);
  });

  it(`${MARK} test files do not become public subpaths`, () => {
    const exportsMap = readExports();

    expect(exportsMap['./*.test']).toBeNull();
    expect(Object.keys(exportsMap).sort()).toEqual(['.', './*', './*.test']);
  });

  it(`${MARK} importing a subpath directly in a browser-like realm turns the zod JIT off`, async () => {
    vi.resetModules();
    z.config({ jitless: false });
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', {});

    await import('@physalis/contracts/tasks');

    expect(z.config().jitless).toBe(true);
  });
});
