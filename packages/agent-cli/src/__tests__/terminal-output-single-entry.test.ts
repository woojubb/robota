/**
 * The rule this scan helps to keep: a write of this package's own product source to a terminal stream
 * leaves through the two files of `terminal-output/`, or on a stream one of them handed out.
 *
 * `for-person.ts` takes the control sequences out of what it writes and `for-program.ts` writes it as it
 * is, which is worth something only as long as no product file goes around the two. This scan reads the
 * product files under `src` and refuses one that uses a spelling which its cases hold:
 *
 * - `process.stdout` or `process.stderr` for anything but its size, whether it is a terminal, how much
 *   of it waits, or its events;
 * - `process`, `globalThis` or `global` other than with a member behind a dot: in brackets, in a cast,
 *   destructured, passed on, exported, or under another name;
 * - `process`, `console`, `globalThis` or `global` as a member of `globalThis` or `global`;
 * - `console` for anything, `process.emitWarning` and `process._rawDebug`;
 * - an import, a variable, a parameter, a function, a class, an enum or a namespace of its own under the
 *   name `process`, `console`, `globalThis` or `global`, so that each of these above is the one of Node;
 * - the module `process` or `console`, and `WriteStream` or the whole of the module `tty`, named by a
 *   string in an import, an export, `import()`, `require` or `process.getBuiltinModule`, or given to a
 *   loader that the file made with `createRequire`, imported or destructured under another name too.
 *   With `node:` in front of the module, a call of any name;
 * - a call named `write`, `writeSync`, `writev`, `writevSync`, `writeFile`, `writeFileSync`, `appendFile`
 *   or `appendFileSync` with the number 1 or 2 first, whatever object it is on;
 * - one of these eight that is taken from `node:fs` under another name, in brackets with its name, or for
 *   something else than to call it there. The module is known by an import, `import()` or `require`, and
 *   by a further name that a variable, an assignment or a default gives it.
 *
 * All other ways of reaching a terminal stream pass it, since it goes by the names in the source: it
 * catches a mistake, not someone set on getting past it. Among them are
 *
 * - a descriptor under a name, in an option or in an expression such as `failed ? 2 : 1`, and the path of
 *   the terminal;
 * - a module whose name is made at run time, or, without `node:`, a loader that the file got elsewhere,
 *   gave a further name, or keeps in a private field, in one that an assignment fills or in an object;
 * - `node:fs` out of an object, a write of it by a name made at run time, and one that the file exports
 *   from the module under its own name or with the whole of it;
 * - a write to `process.stdin`, `process.binding`, `util.debuglog`, or a program in a string that this
 *   process evaluates.
 *
 * Nor can it judge everything that is written there, for example
 *
 * - whether a write was given to the right one of the two files, or under the right kind: text for a
 *   person that is written as `json-result` passes;
 * - what is done with a stream that `for-program.ts` handed out;
 * - what another package in this process writes, or a child that was given its streams;
 * - what Node prints itself, such as a crash or the line it makes of a warning of the process;
 * - what `bin/agent.cjs` and the version check in front of the bundle write, which run before this.
 *
 * No file is excused by name: a place that cannot do without a stream belongs in one of the two files.
 * The scan parses with TypeScript, so a type, a comment, a message or a program written in a string for
 * another process is no use of these names. It leaves out the tests and `testing/`, which holds the
 * programs and drivers that tests start.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import { describe, expect, it, onTestFinished } from 'vitest';

const SRC_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ENTRIES = ['terminal-output/for-person.ts', 'terminal-output/for-program.ts'];
const MODULE_FILE = /\.[cm]?[jt]sx?$/u;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;

/** What a file may read of a stream without writing to it. */
const STREAM_STATE: ReadonlySet<string> = new Set(['isTTY', 'columns', 'rows', 'writableLength']);
/** The calls that follow its events; they answer with the stream, so nothing may take the answer. */
const STREAM_EVENTS: ReadonlySet<string> = new Set(['on', 'once', 'off', 'removeListener']);
/** What of `process` prints on stderr besides the stream. */
const PROCESS_PRINTS: ReadonlySet<string> = new Set(['emitWarning', '_rawDebug']);
/** The names that lead to a terminal stream wherever they stand. */
const WATCHED: ReadonlySet<string> = new Set(['process', 'console', 'globalThis', 'global']);
/** The modules that hand out a terminal stream, or what makes one. */
const WATCHED_MODULE = /^(?:node:)?(?:process|console|tty)$/u;
const FS_MODULE = /^(?:node:)?fs$/u;
/** The calls of `node:fs` that take a descriptor first. */
const DESCRIPTOR_WRITES: ReadonlySet<string> = new Set([
  'write',
  'writeSync',
  'writev',
  'writevSync',
  'writeFile',
  'writeFileSync',
  'appendFile',
  'appendFileSync',
]);

const RULE =
  'write what a person reads with terminal-output/for-person.ts, and what a program reads, or a ' +
  'stream itself, under a named kind of terminal-output/for-program.ts';

/** The product files under `directory`, in every extension of TypeScript and JavaScript. */
function productFiles(directory: string, root = directory): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory())
      return entry.name === '__tests__' || relative(root, path) === 'testing'
        ? []
        : productFiles(path, root);
    return MODULE_FILE.test(entry.name) && !TEST_FILE.test(entry.name) ? [path] : [];
  });
}

/** `node` without the parentheses, the casts and the `await` around it. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isAwaitExpression(node)
    ? bare(node.expression)
    : node;
}

/** The last name of what a call calls: `write` of `write(…)` and of `fs.write(…)`. */
function calledName({ expression }: ts.CallExpression): string | undefined {
  const callee = bare(expression);
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isIdentifier(callee) ? callee.text : undefined;
}

/** The module a call names in its first argument, where that is a string in the source. */
function firstText({ arguments: [first] }: ts.CallExpression): string | undefined {
  return first !== undefined && ts.isStringLiteralLike(first) ? first.text : undefined;
}

/**
 * The names in one file that stand for `node:fs`, for a write of it, for `createRequire`, or for what
 * that one made here.
 */
interface ILocalNames {
  readonly fs: Set<string>;
  readonly writes: Set<string>;
  readonly makers: Set<string>;
  readonly loaders: Set<string>;
}

/** Whether a call gives the module it names: an import, `require`, or what `createRequire` made. */
function loadsModule(call: ts.CallExpression, names: ILocalNames): boolean {
  const callee = bare(call.expression);
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return true;
  if (ts.isCallExpression(callee)) return names.makers.has(calledName(callee) ?? '');
  const name = calledName(call);
  return name === 'require' || name === 'getBuiltinModule' || names.loaders.has(name ?? '');
}

function isFsModule(node: ts.Expression, names: ILocalNames): boolean {
  const value = bare(node);
  if (ts.isIdentifier(value)) return names.fs.has(value.text);
  if (!ts.isCallExpression(value)) return false;
  const module = firstText(value) ?? '';
  return module === 'node:fs' || (FS_MODULE.test(module) && loadsModule(value, names));
}

/** The names of `root`, in the order of the source, so a name made from another one is known too. */
function localNames(root: ts.SourceFile): ILocalNames {
  const names: ILocalNames = {
    fs: new Set(),
    writes: new Set(),
    makers: new Set(['createRequire']),
    loaders: new Set(),
  };
  const bind = (name: ts.Node, value: ts.Expression | undefined): void => {
    if (value === undefined) return;
    if (ts.isObjectBindingPattern(name)) {
      if (!isFsModule(value, names)) return;
      for (const { name: local } of name.elements)
        if (ts.isIdentifier(local) && DESCRIPTOR_WRITES.has(local.text))
          names.writes.add(local.text);
    }
    if (!ts.isIdentifier(name)) return;
    const made = bare(value);
    if (ts.isCallExpression(made) && names.makers.has(calledName(made) ?? ''))
      names.loaders.add(name.text);
    else if (isFsModule(made, names)) names.fs.add(name.text);
  };
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportSpecifier(node) || ts.isBindingElement(node)) &&
      node.propertyName?.getText(root) === 'createRequire'
    )
      names.makers.add(node.name.getText(root));
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const { importClause: clause } = node;
      if (FS_MODULE.test(node.moduleSpecifier.text) && clause !== undefined) {
        if (clause.name !== undefined) names.fs.add(clause.name.text);
        if (clause.namedBindings !== undefined && ts.isNamespaceImport(clause.namedBindings))
          names.fs.add(clause.namedBindings.name.text);
        else
          for (const { name, propertyName } of clause.namedBindings?.elements ?? [])
            if (propertyName?.text === 'default') names.fs.add(name.text);
            else if (DESCRIPTOR_WRITES.has(name.text)) names.writes.add(name.text);
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression) &&
      FS_MODULE.test(node.moduleReference.expression.text)
    )
      names.fs.add(node.name.text);
    else if (
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isBindingElement(node) ||
      ts.isPropertyDeclaration(node)
    )
      bind(node.name, node.initializer);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      bind(node.left, node.right);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return names;
}

/** Whether the identifier gives something that name, or names a member, rather than read it. */
function isNameOf(node: ts.Identifier): 'binding' | 'member' | undefined {
  const { parent } = node;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassLike(parent) ||
      ts.isEnumDeclaration(parent) ||
      (ts.isModuleDeclaration(parent) && (parent.flags & ts.NodeFlags.GlobalAugmentation) === 0) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportEqualsDeclaration(parent)) &&
    parent.name === node
  )
    return 'binding';
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent))
    return parent.propertyName === node ? 'member' : undefined;
  if (ts.isShorthandPropertyAssignment(parent) || ts.isExportSpecifier(parent)) return undefined;
  if (ts.isQualifiedName(parent) || ts.isTypeQueryNode(parent)) return 'member';
  return 'name' in parent && parent.name === node ? 'member' : undefined;
}

/** Whether this use of a stream reads its state or follows its events, and hands nothing on. */
function onlyFollows(stream: ts.PropertyAccessExpression): boolean {
  const { parent } = stream;
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== stream) return false;
  if (STREAM_STATE.has(parent.name.text)) return true;
  const call = parent.parent;
  return (
    STREAM_EVENTS.has(parent.name.text) &&
    ts.isCallExpression(call) &&
    call.expression === parent &&
    ts.isExpressionStatement(call.parent)
  );
}

/** The names a statement takes from its module at run time; `*` stands for the whole module. */
function takenFrom(statement: ts.ImportDeclaration | ts.ExportDeclaration): string[] {
  const clause = ts.isImportDeclaration(statement) ? statement.importClause : statement;
  if (clause === undefined) return [];
  if (
    ts.isImportClause(clause)
      ? clause.phaseModifier === ts.SyntaxKind.TypeKeyword
      : clause.isTypeOnly
  )
    return [];
  const bindings = ts.isImportClause(clause) ? clause.namedBindings : clause.exportClause;
  const taken = ts.isImportClause(clause) && clause.name !== undefined ? ['*'] : [];
  if (bindings !== undefined && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)))
    return [
      ...taken,
      ...[...bindings.elements]
        .filter((element) => !element.isTypeOnly)
        .map((element) => (element.propertyName ?? element.name).text),
    ];
  return bindings !== undefined || ts.isExportDeclaration(statement) ? [...taken, '*'] : taken;
}

/** What `names` of the module `specifier` may not be taken, or undefined when all of them may. */
function refusedModule(specifier: string, names: readonly string[]): string | undefined {
  const module = specifier.replace(/^node:/u, '');
  if (names.length === 0) return undefined;
  if (module === 'process' || module === 'console') return `takes ${module} from a module`;
  // The `default` of a built-in module is the whole of it.
  if (module === 'tty' && names.some((name) => ['WriteStream', '*', 'default'].includes(name)))
    return 'takes what makes a stream on a terminal';
  return undefined;
}

/** Every way `source` goes around the two files, as `<file>:<line> <what it does>`. */
function waysAround(file: string, source: string): string[] {
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const names = localNames(root);
  const found: string[] = [];
  const report = (node: ts.Node, what: string | undefined): void => {
    if (what === undefined) return;
    const { line } = root.getLineAndCharacterOfPosition(node.getStart(root));
    found.push(`${file}:${line + 1} ${what}: ${RULE}`);
  };

  const readName = (node: ts.Identifier): void => {
    const name = node.text;
    const { parent } = node;
    if (name === 'console') return report(node, 'writes with the console');
    if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node)
      return report(node, `takes ${name} other than as ${name}.<member>`);
    const member = parent.name.text;
    if (name === 'globalThis' || name === 'global') {
      if (WATCHED.has(member)) report(parent, `takes ${member} from ${name}`);
      return;
    }
    if (PROCESS_PRINTS.has(member)) report(parent, `prints with process.${member}`);
    if ((member === 'stdout' || member === 'stderr') && !onlyFollows(parent))
      report(parent, `takes process.${member} for more than its state and its events`);
  };

  /** A write of `node:fs` given another name, by an import, an export or a destructuring. */
  const renamedWrite = (
    node: ts.ImportSpecifier | ts.ExportSpecifier | ts.BindingElement,
  ): void => {
    const taken = node.propertyName;
    if (taken === undefined) return;
    if (ts.isComputedPropertyName(taken)) {
      const name = taken.expression;
      if (ts.isStringLiteralLike(name) && DESCRIPTOR_WRITES.has(name.text))
        report(node, `takes ${name.text} of node:fs by a computed name`);
      return;
    }
    if (!(ts.isIdentifier(taken) || ts.isStringLiteralLike(taken))) return;
    if (DESCRIPTOR_WRITES.has(taken.text) && node.name.getText(root) !== taken.text)
      report(node, `takes ${taken.text} of node:fs under another name`);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const module = node.moduleSpecifier;
      if (module !== undefined && ts.isStringLiteral(module)) {
        report(node, refusedModule(module.text, takenFrom(node)));
        const bindings = ts.isImportDeclaration(node)
          ? node.importClause?.namedBindings
          : node.exportClause;
        if (
          FS_MODULE.test(module.text) &&
          bindings !== undefined &&
          (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))
        )
          for (const element of bindings.elements) renamedWrite(element);
      }
    }
    if (
      ts.isObjectBindingPattern(node) &&
      'initializer' in node.parent &&
      node.parent.initializer !== undefined &&
      isFsModule(node.parent.initializer as ts.Expression, names)
    )
      for (const element of node.elements) renamedWrite(element);
    // A write that is not called where it is named could be called with any descriptor after that.
    const write =
      ts.isPropertyAccessExpression(node) && isFsModule(node.expression, names)
        ? node.name.text
        : ts.isIdentifier(node) && names.writes.has(node.text) && isNameOf(node) === undefined
          ? node.text
          : undefined;
    if (
      write !== undefined &&
      DESCRIPTOR_WRITES.has(write) &&
      !(ts.isCallExpression(node.parent) && node.parent.expression === node)
    )
      report(node, `takes ${write} of node:fs other than to call it`);
    if (
      ts.isElementAccessExpression(node) &&
      isFsModule(node.expression, names) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      DESCRIPTOR_WRITES.has(node.argumentExpression.text)
    )
      report(node, `takes ${node.argumentExpression.text} of node:fs by a computed name`);
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    )
      report(node, refusedModule(node.moduleReference.expression.text, ['*']));
    if (ts.isCallExpression(node)) {
      const module = firstText(node) ?? '';
      // With `node:` in front it is a module, whatever the call that takes it is named.
      if (WATCHED_MODULE.test(module) && (module.startsWith('node:') || loadsModule(node, names)))
        report(node, refusedModule(module, ['*']));
      const first = node.arguments[0] && bare(node.arguments[0]);
      if (
        DESCRIPTOR_WRITES.has(calledName(node) ?? '') &&
        first !== undefined &&
        ts.isNumericLiteral(first) &&
        (first.text === '1' || first.text === '2')
      )
        report(node, `writes to descriptor ${first.text}`);
    }
    if (ts.isIdentifier(node) && WATCHED.has(node.text)) {
      const role = isNameOf(node);
      if (role === 'binding') report(node, `names something of its own ${node.text}`);
      if (role === undefined) readName(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return found;
}

describe('the product source of this package writes to a terminal stream through terminal-output/', () => {
  it('and none goes around it', () => {
    const files = productFiles(SRC_ROOT).map((path) => ({
      file: relative(SRC_ROOT, path).split(sep).join('/'),
      source: readFileSync(path, 'utf8'),
    }));
    // The two themselves take the streams: a scan that finds nothing there reads nothing.
    for (const entry of ENTRIES)
      expect(waysAround(entry, files.find(({ file }) => file === entry)?.source ?? '')).not.toEqual(
        [],
      );

    const around = files
      .filter(({ file }) => !ENTRIES.includes(file))
      .flatMap(({ file, source }) => waysAround(file, source));
    expect(around).toEqual([]);
  });

  it.each<[source: string, what: string, line?: number]>([
    ['process.stdout.write(text);', 'takes process.stdout for more'],
    ['if (failed)\n  process.stderr.write(`${reason}\\n`);', 'takes process.stderr for more', 2],
    ['process.stdout?.write(text);', 'takes process.stdout for more'],
    ["process.stdout['write'](text);", 'takes process.stdout for more'],
    ['process.stdout.end(text);', 'takes process.stdout for more'],
    ['process.stderr._handle.setBlocking(true);', 'takes process.stderr for more'],
    ['const write = process.stdout.write;', 'takes process.stdout for more'],
    ['const { stdout = process.stdout } = options;', 'takes process.stdout for more'],
    ['const run = (out = process.stdout) => out.write(text);', 'takes process.stdout for more'],
    ['createInterface({ input, output: process.stderr });', 'takes process.stderr for more'],
    ['child.stdout.pipe(process.stdout);', 'takes process.stdout for more'],
    ['const { write } = process.stdout;', 'takes process.stdout for more'],
    ['(process.stdout as Writable).write(text);', 'takes process.stdout for more'],
    ["process.stdout.on('error', stop).write(text);", 'takes process.stdout for more'],
    ["print(process.stdout.once('drain', next));", 'takes process.stdout for more'],
    ['const { stdout } = process;', 'takes process other than as process.<member>'],
    ["process['stdout'].write(text);", 'takes process other than'],
    ['const self = process;\nself.stdout.write(text);', 'takes process other than'],
    ['const run = ({ target = process }) => target.stdout.write(text);', 'takes process other'],
    ['print(process);', 'takes process other than'],
    ['print({ process });', 'takes process other than'],
    ['print({ ...process });', 'takes process other than'],
    ['export { process };', 'takes process other than'],
    ['(process as NodeJS.Process).stdout.write(text);', 'takes process other than'],
    ['globalThis.process.stdout.write(text);', 'takes process from globalThis'],
    ['globalThis.console.log(text);', 'takes console from globalThis'],
    ['globalThis.global.process.stdout.write(text);', 'takes global from globalThis'],
    ['global.process.stdout.write(text);', 'takes process from global'],
    ['global.console.log(text);', 'takes console from global'],
    ["global['process'].stdout.write(text);", 'takes global other than'],
    ['(global as Host).process.stdout.write(text);', 'takes global other than'],
    ['global.globalThis.process.stdout.write(text);', 'takes globalThis from global'],
    ['const { process: self } = global;', 'takes global other than'],
    ['const root = global;\nroot.process.stdout.write(text);', 'takes global other than'],
    ["globalThis['process'].stdout.write(text);", 'takes globalThis other than'],
    ['const { process: self } = globalThis;', 'takes globalThis other than'],
    ["import { stdout } from 'node:process';", 'takes process from a module'],
    ["import self from 'process';", 'takes process from a module'],
    ["import * as self from 'node:process';", 'takes process from a module'],
    ["export { stdout } from 'node:process';", 'takes process from a module'],
    ["const { stdout } = await import('node:process');", 'takes process from a module'],
    ["const { stdout } = require('node:process');", 'takes process from a module'],
    ["import self = require('node:process');", 'takes process from a module'],
    ["process.getBuiltinModule('process').stdout.write(text);", 'takes process from a module'],
    ["requireFrom('node:process').stdout.write(text);", 'takes process from a module'],
    [
      "const requireFrom = createRequire(url);\nrequireFrom('process').stdout.write(text);",
      'takes process from a module',
      2,
    ],
    ["createRequire(url)('console').log(text);", 'takes console from a module'],
    [
      "import { createRequire as make } from 'node:module';\nconst load = make(url);\nload('process').stdout.write(text);",
      'takes process from a module',
      3,
    ],
    [
      "import { createRequire as make } from 'node:module';\nmake(url)('process').stdout.write(text);",
      'takes process from a module',
      2,
    ],
    [
      "const { createRequire: make } = await import('node:module');\nmake(url)('console').log(text);",
      'takes console from a module',
      2,
    ],
    [
      "class Host {\n  load = createRequire(url);\n  out = this.load('process').stdout;\n}",
      'takes process from a module',
      3,
    ],
    ["load('node:tty');", 'takes what makes a stream'],
    ["import { Console } from 'node:console';", 'takes console from a module'],
    ["import process from './process.js';", 'names something of its own process'],
    ["import * as console from './console.js';", 'names something of its own console'],
    ['import process = host.process;', 'names something of its own process'],
    ['const process = host;', 'names something of its own process'],
    ['const { process } = adapters;', 'names something of its own process'],
    ['const run = (console: Console) => {};', 'names something of its own console'],
    ['function console() {}', 'names something of its own console'],
    ['run(function process() {});', 'names something of its own process'],
    ['enum process {\n  stdout,\n}', 'names something of its own process'],
    ['namespace console {}', 'names something of its own console'],
    ['run(class process {});', 'names something of its own process'],
    ['const run = (global: Settings) => {};', 'names something of its own global'],
    ['console.error(text);', 'writes with the console'],
    ['const print = console.log;', 'writes with the console'],
    ['const { log } = console;', 'writes with the console'],
    ['process.emitWarning(text);', 'prints with process.emitWarning'],
    ['const warn = process.emitWarning;', 'prints with process.emitWarning'],
    ['process._rawDebug(text);', 'prints with process._rawDebug'],
    ["import { writeSync } from 'node:fs';\nwriteSync(1, text);", 'writes to descriptor 1', 2],
    ["import * as fs from 'node:fs';\nfs.writeSync(2, text);", 'writes to descriptor 2', 2],
    ['fs.write(1, text, done);', 'writes to descriptor 1'],
    ['writeFileSync(2, text);', 'writes to descriptor 2'],
    ['writeSync((1), text);', 'writes to descriptor 1'],
    ['fs.writeSync(2 as number, text);', 'writes to descriptor 2'],
    ['output.write(2, text);', 'writes to descriptor 2'],
    ['fs.writev(1, texts, done);', 'writes to descriptor 1'],
    ['fs.writevSync(1, texts);', 'writes to descriptor 1'],
    ['await writeFile(1, text);', 'writes to descriptor 1'],
    ['fs.appendFile(2, text, done);', 'writes to descriptor 2'],
    ['fs.appendFileSync(2, text);', 'writes to descriptor 2'],
    [
      "import { writeSync as put } from 'node:fs';",
      'takes writeSync of node:fs under another name',
    ],
    ["export { writeSync as put } from 'fs';", 'takes writeSync of node:fs under another name'],
    [
      "import * as fs from 'node:fs';\nconst { ['writeSync']: put } = fs;",
      'takes writeSync of node:fs by a computed name',
      2,
    ],
    [
      "import * as fs from 'node:fs';\nconst { writeSync: put } = fs;",
      'takes writeSync of node:fs under another name',
      2,
    ],
    [
      "const { appendFileSync: put } = require('fs');",
      'takes appendFileSync of node:fs under another name',
    ],
    ["import { writeSync } from 'node:fs';\nconst put = writeSync;", 'other than to call it', 2],
    ["import { writeSync } from 'node:fs';\nrun({ writeSync });", 'other than to call it', 2],
    ["const { writeSync } = require('fs');\nconst put = writeSync;", 'other than to call it', 2],
    ["let files;\nfiles = require('fs');\nrun(files.writeSync);", 'other than to call it', 3],
    [
      "import fs from 'node:fs';\nconst start = (files = fs) => run(files.writeSync);",
      'other than to call it',
      2,
    ],
    [
      "import fs from 'node:fs';\nconst { files = fs } = options;\nrun(files.writeSync);",
      'other than to call it',
      3,
    ],
    ["import fs from 'node:fs';\nconst put = fs.writeSync;", 'other than to call it', 2],
    ["import fs from 'node:fs';\nfs.writeSync.call(fs, 1, text);", 'other than to call it', 2],
    ["import fs = require('node:fs');\nrun(fs.writeSync);", 'other than to call it', 2],
    [
      "const fs = await import('node:fs');\nconst files = fs;\nrun(files.write);",
      'takes write of node:fs other than to call it',
      3,
    ],
    [
      "import { default as fs } from 'node:fs';\nfs['writeSync'](1, text);",
      'takes writeSync of node:fs by a computed name',
      2,
    ],
    ["import { WriteStream } from 'node:tty';\nnew WriteStream(fd);", 'takes what makes a stream'],
    ["import { ReadStream, WriteStream as Out } from 'tty';", 'takes what makes a stream'],
    ["import * as tty from 'node:tty';\nnew tty.WriteStream(fd);", 'takes what makes a stream'],
    ["import tty from 'node:tty';", 'takes what makes a stream'],
    ["import { default as tty } from 'node:tty';", 'takes what makes a stream'],
    ["export { default } from 'node:tty';", 'takes what makes a stream'],
    ["const { WriteStream } = await import('node:tty');", 'takes what makes a stream'],
  ])(
    'a file that does is named with its line and what to do instead: %s',
    (source, what, line = 1) => {
      const [first] = waysAround('command.ts', source);
      expect(first).toMatch(new RegExp(`^command\\.ts:${line} `, 'u'));
      expect(first).toContain(what);
      expect(first).toContain(RULE);
    },
  );

  it.each([
    "import { writeText } from './terminal-output/for-person.js';\nwriteText(`${text}\\n`);",
    "import { streamsFor } from './terminal-output/for-program.js';\nconst { stdout } = streamsFor('flush');\nstdout.write('');",
    'const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;',
    'const width = process.stdout.columns ?? 80;',
    'if (process.stderr.writableLength === 0) finish();',
    "process.stderr.on('error', ignore);\nprocess.stderr.off('error', ignore);",
    "process.stdout.once('resize', draw);",
    'const { stdout } = child;\nstdout.write(text);',
    'options.stdout(text);\noptions.process.requestExit();\noptions.console.output.write(text);',
    'adapters.process = { requestExit };\nconst held = { process: adapters.process };',
    'const { process: held } = adapters;',
    "import { process as held } from './adapters.js';",
    'interface IHost {\n  readonly process: IProcess;\n  readonly console?: IConsole;\n}',
    'type TWrite = typeof process.stdout.write;\nlet self: typeof process;',
    "import type { WriteStream } from 'node:tty';\nimport { isatty, type WriteStream as Out } from 'node:tty';",
    "import type { Process } from 'node:process';",
    'print(layers.global.settings);\ndeclare global {\n  interface Window {}\n}',
    'globalThis.fetch(url);\nconst call: typeof globalThis.fetch = fetch;',
    'global.fetch(url);\nconst call: typeof global.fetch = fetch;',
    "import { writeSync } from 'node:fs';\nwriteSync(fd, bytes, 1, 2);\nwriteFileSync('1', text);",
    "import { readFileSync as read, writeSync } from 'node:fs';\nlet put: typeof writeSync;",
    "import * as fs from 'node:fs';\nfs.writeSync(fd, text);\nconst read = fs.readSync;",
    'const { write: put } = child.stdin;\nconst print = child.stdin.write;\noptions.write(text);',
    "import { writeSync as put } from './descriptor.js';",
    "const requireFrom = createRequire(url);\nrequireFrom('koffi');\nrun('process');",
    '// process.stdout.write(text)\nconst script = "process.stdout.write(\'ready\')";',
    "process.on('SIGINT', stop);\nprocess.exit(1);",
  ])('a file that does not is left alone: %s', (source) => {
    expect(waysAround('command.ts', source)).toEqual([]);
  });

  it('every product file is read, and no test, nor what tests start', () => {
    const root = mkdtempSync(join(tmpdir(), 'terminal-output-files-'));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    const read = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].map((end) => `run.${end}`);
    read.push('startup/run.ts', 'startup/testing/run.ts');
    const left = ['run.test.ts', 'startup/__tests__/run.ts', 'testing/run.ts', 'run.md'];
    for (const name of [...read, ...left]) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), '');
    }
    const names = productFiles(root).map((path) => relative(root, path).split(sep).join('/'));
    expect(names.sort()).toEqual([...read].sort());
  });
});
