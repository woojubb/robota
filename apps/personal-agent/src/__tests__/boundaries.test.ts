/**
 * The folder rules of the personal agent, kept by reading its sources.
 *
 * Every folder under `src` is a layer. A file may import from its own layer and from the layers its
 * layer builds on (the table below), and only some places may use Node: a built-in module, a
 * Node-only package or an SDK entry point that declares no browser build. A rule that today's code
 * still breaks is listed once, as the edge or file and what removes it; a listed rule that nothing
 * breaks any more fails the test, so the lists only shrink.
 */
import { builtinModules } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const PACKAGES = fileURLToPath(new URL('../../../../packages/', import.meta.url));

/** Each layer and the layers it builds on, besides itself. */
const BASE = ['base/kernel', 'base/host', 'base/unit', 'base/sessions', 'base/server'];
const ALLOWED: Readonly<Record<string, readonly string[]>> = {
  'base/kernel': [],
  'base/host': ['base/kernel'],
  'base/unit': ['base/kernel', 'base/host'],
  'base/sessions': ['base/kernel', 'base/host', 'base/unit'],
  'base/server': ['base/kernel', 'base/host', 'base/unit', 'base/sessions'],
  settings: BASE,
  goals: BASE,
  knowledge: BASE,
  browser: BASE,
  connectors: BASE,
  menu: BASE,
  channels: [...BASE, 'goals'],
  delivery: [...BASE, 'goals'],
  ideas: [...BASE, 'goals'],
  conversations: [...BASE, 'knowledge'],
  spaces: [...BASE, 'knowledge', 'menu'],
  tasks: [...BASE, 'goals', 'browser', 'connectors', 'delivery'],
  cases: [...BASE, 'goals', 'knowledge', 'connectors', 'delivery', 'tasks'],
  sync: [...BASE, 'goals', 'knowledge', 'connectors', 'tasks', 'cases'],
  root: [
    ...BASE,
    'settings',
    'goals',
    'knowledge',
    'browser',
    'connectors',
    'channels',
    'delivery',
    'ideas',
    'conversations',
    'spaces',
    'menu',
    'tasks',
    'cases',
    'sync',
  ],
};

/** Layers that may use Node anywhere; every other layer may only inside a `node/` folder. */
const NODE_LAYERS = new Set(['root', 'settings', 'base/unit', 'base/sessions', 'base/server']);
const NODE_PACKAGES = ['playwright', 'web-push', '@hono/node-server'];

interface IEdgeException {
  /** Relative to `src`. */
  readonly from: string;
  readonly to: string;
  readonly removedBy: string;
}
interface IFileException {
  readonly file: string;
  readonly removedBy: string;
}

const edges = (from: string, to: readonly string[], removedBy: string): IEdgeException[] =>
  to.map((target) => ({ from, to: target, removedBy }));
const files = (list: readonly string[], removedBy: string): IFileException[] =>
  list.map((file) => ({ file, removedBy }));

/** Imports that point against the table. */
const WRONG_WAY: readonly IEdgeException[] = [
  ...edges(
    'base/host/node/directory-lock.ts',
    ['connectors/book.ts'],
    'the kernel declares the refusal, so the lock stops importing the book',
  ),
  ...edges(
    'base/host/node/shared-lock.ts',
    ['goals/book.ts'],
    'the kernel declares the refusal, so the lock stops importing the book',
  ),
  ...edges(
    'base/host/node/egress.ts',
    ['delivery/notification-address.ts'],
    'the host declares the egress port instead of importing the address record',
  ),
  ...edges(
    'base/sessions/agent.ts',
    ['cases/tools.ts', 'connectors/tools.ts', 'tasks/offers/tools.ts'],
    'each feature hands in the names of its run-only tools as data',
  ),
  ...edges(
    'base/sessions/pool.ts',
    ['base/server/gui-port.ts', 'base/server/page.ts'],
    'the session pool and the listeners are separate files',
  ),
  ...edges(
    'base/sessions/pool.ts',
    ['conversations/forgetting.ts'],
    'the live session list belongs to the sessions layer',
  ),
  ...edges(
    'connectors/connection.ts',
    ['knowledge/wiki.ts', 'sync/keep.ts', 'sync/sync.ts'],
    'connectors declare the content they hand over instead of importing who files it',
  ),
  ...edges('delivery/policy.ts', ['cases/types.ts'], 'delivery declares the urgency it is given'),
  ...edges(
    'delivery/question-delivery.ts',
    ['cases/book.ts'],
    'delivery declares the input it takes',
  ),
  ...edges(
    'goals/runner.ts',
    ['connectors/tools.ts'],
    'connectors hand in how a call is described',
  ),
  // The router still holds every feature's routes; each feature takes its own.
  ...edges(
    'base/server/router.ts',
    [
      'browser/watched.ts',
      'cases/action.ts',
      'cases/authority.ts',
      'cases/book.ts',
      'cases/reactions.ts',
      'cases/types.ts',
      'connectors/book.ts',
      'connectors/connection.ts',
      'conversations/forgetting.ts',
      'conversations/side-chats.ts',
      'delivery/notification-address.ts',
      'delivery/page-outbox.ts',
      'delivery/policy.ts',
      'delivery/push-api.ts',
      'delivery/question-delivery.ts',
      'goals/book.ts',
      'goals/runner.ts',
      'ideas/ideas.ts',
      'knowledge/types.ts',
      'knowledge/wiki.ts',
      'menu/layout.ts',
      'settings/config.ts',
      'settings/provider.ts',
      'spaces/spaces.ts',
      'tasks/routes.ts',
    ],
    'each feature declares its own routes and the router only dispatches',
  ),
];

const HOST_STORAGE = 'it reads and writes through the host port, with ids from the global crypto';
const HOST_DIGEST = 'it takes the digest from the host port';

/** Files outside the places that may use Node that import a built-in module. */
const NODE_USERS: readonly IFileException[] = [
  ...files(
    [
      'cases/answering.ts',
      'cases/approval-record.ts',
      'cases/authority.ts',
      'cases/reactions.ts',
      'cases/store.ts',
      'connectors/book.ts',
      'connectors/catalog-source.ts',
      'connectors/provisioned-store.ts',
      'connectors/tool-scope.ts',
      'conversations/forgetting.ts',
      'conversations/side-chats.ts',
      'delivery/notification-address.ts',
      'delivery/stores.ts',
      'goals/cancellations.ts',
      'goals/feed-store.ts',
      'goals/file-store.ts',
      'ideas/ideas.ts',
      'knowledge/file-store.ts',
      'menu/layout.ts',
      'spaces/spaces.ts',
      'sync/progress.ts',
      'tasks/catalog/file-store.ts',
      'tasks/launch/file-store.ts',
      'tasks/offers/delivery-log.ts',
      'tasks/offers/preferences.ts',
    ],
    HOST_STORAGE,
  ),
  ...files(
    [
      'connectors/provisioning.ts',
      'tasks/launch/digest.ts',
      'tasks/launch/receipts.ts',
      'tasks/offers/gate.ts',
    ],
    HOST_DIGEST,
  ),
  ...files(
    ['tasks/launch/coordinator.ts', 'tasks/shelf.ts'],
    'it takes ids from the global crypto',
  ),
];

/** Files outside those places that import only types from an SDK entry point that declares no browser build. */
const NODE_TYPES: readonly IFileException[] = files(
  [
    'connectors/connection.ts',
    'connectors/provisioning.ts',
    'delivery/push-api.ts',
    'tasks/routes.ts',
  ],
  'the route table and the router replace its request and response types',
);

interface IImport {
  readonly specifier: string;
  readonly typeOnly: boolean;
}

function sources(directory = ''): string[] {
  return readdirSync(join(SRC, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = posix.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'golden' ? [] : sources(path);
    return /\.ts$/u.test(entry.name) && !/\.d\.ts$/u.test(entry.name) ? [path] : [];
  });
}

const isTest = (file: string): boolean => /(^|\/)(__tests__|testing)\//u.test(file);

function layerOf(file: string): string {
  if (isTest(file)) return 'tests';
  if (file === 'main.ts' || file === 'compose.ts') return 'root';
  const [top, second] = file.split('/');
  return top === 'base' ? `base/${second}` : (top ?? '');
}

function importsOf(file: string): IImport[] {
  const text = readFileSync(join(SRC, file), 'utf8');
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const found: IImport[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            named !== undefined &&
            ts.isNamedImports(named) &&
            named.elements.length > 0 &&
            named.elements.every((element) => element.isTypeOnly)));
      found.push({ specifier: node.moduleSpecifier.text, typeOnly });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      found.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      found.push({ specifier: node.arguments[0].text, typeOnly: false });
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      found.push({ specifier: node.argument.literal.text, typeOnly: true });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The file a relative import names, relative to `src`, or undefined outside `src`. */
function resolveRelative(file: string, specifier: string): string | undefined {
  const base = posix.normalize(posix.join(dirname(file), specifier)).replace(/\.js$/u, '');
  if (base.startsWith('..')) return undefined;
  return [`${base}.ts`, `${base}/index.ts`].find((candidate) => existsSync(join(SRC, candidate)));
}

/** An SDK entry point that declares no browser build is Node-only; so is a built-in module. */
function isNodeOnly(specifier: string): boolean {
  if (specifier.startsWith('node:') || builtinModules.includes(specifier)) return true;
  if (NODE_PACKAGES.includes(specifier)) return true;
  const match = /^@robota-sdk\/([^/]+)(\/.+)?$/u.exec(specifier);
  if (match === null) return false;
  const manifest = join(PACKAGES, match[1] ?? '', 'package.json');
  if (!existsSync(manifest)) return false;
  const exported = (
    JSON.parse(readFileSync(manifest, 'utf8')) as {
      exports?: Record<string, { browser?: unknown } | undefined>;
    }
  ).exports?.[`.${match[2] ?? ''}`];
  return exported !== undefined && exported.browser === null;
}

const mayUseNode = (file: string): boolean =>
  NODE_LAYERS.has(layerOf(file)) || /(^|\/)node\//u.test(file);

const FILES = sources();
const PRODUCT = FILES.filter((file) => layerOf(file) !== 'tests');
const imports = new Map(PRODUCT.map((file) => [file, importsOf(file)]));

describe('the personal agent’s folder rules', () => {
  it('puts every source file in a layer the table knows', () => {
    const unknown = FILES.filter(
      (file) => layerOf(file) !== 'tests' && ALLOWED[layerOf(file)] === undefined,
    );
    expect(unknown).toEqual([]);
  });

  it('has a layer table without a cycle', () => {
    const state = new Map<string, 'open' | 'done'>();
    const cycle: string[] = [];
    const visit = (layer: string, path: readonly string[]): void => {
      if (cycle.length > 0 || state.get(layer) === 'done') return;
      if (state.get(layer) === 'open') {
        cycle.push(...path, layer);
        return;
      }
      state.set(layer, 'open');
      for (const next of ALLOWED[layer] ?? []) visit(next, [...path, layer]);
      state.set(layer, 'done');
    };
    for (const layer of Object.keys(ALLOWED)) visit(layer, []);
    expect(cycle).toEqual([]);
  });

  it('imports only from the layers a layer builds on, apart from the listed exceptions', () => {
    const found = new Set<string>();
    for (const file of PRODUCT) {
      const from = layerOf(file);
      for (const { specifier } of imports.get(file) ?? []) {
        if (!specifier.startsWith('.')) continue;
        const target = resolveRelative(file, specifier);
        if (target === undefined) continue;
        const to = layerOf(target);
        if (to === from || ALLOWED[from]?.includes(to) === true) continue;
        found.add(`${file} -> ${target}`);
      }
    }
    const listed = new Set(WRONG_WAY.map((entry) => `${entry.from} -> ${entry.to}`));
    expect({
      unlisted: [...found].filter((edge) => !listed.has(edge)).sort(),
      listedButNotBroken: [...listed].filter((edge) => !found.has(edge)).sort(),
    }).toEqual({ unlisted: [], listedButNotBroken: [] });
  });

  it('uses Node only where Node is allowed, apart from the listed exceptions', () => {
    const users = new Set<string>();
    const types = new Set<string>();
    for (const file of PRODUCT) {
      if (mayUseNode(file)) continue;
      const nodeImports = (imports.get(file) ?? []).filter(({ specifier }) =>
        isNodeOnly(specifier),
      );
      if (nodeImports.some(({ typeOnly }) => !typeOnly)) users.add(file);
      if (nodeImports.some(({ typeOnly }) => typeOnly)) types.add(file);
    }
    const listed = (entries: readonly IFileException[]): Set<string> =>
      new Set(entries.map((entry) => entry.file));
    expect({
      unlisted: [...users].filter((file) => !listed(NODE_USERS).has(file)).sort(),
      listedButNotBroken: [...listed(NODE_USERS)].filter((file) => !users.has(file)).sort(),
    }).toEqual({ unlisted: [], listedButNotBroken: [] });
    expect({
      unlisted: [...types].filter((file) => !listed(NODE_TYPES).has(file)).sort(),
      listedButNotBroken: [...listed(NODE_TYPES)].filter((file) => !types.has(file)).sort(),
    }).toEqual({ unlisted: [], listedButNotBroken: [] });
  });
});
