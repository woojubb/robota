/**
 * A write of this package's own product source to a terminal stream leaves through the two files of
 * `terminal-output/`, or on a stream one of them handed out.
 *
 * That one statement is what this scan holds. `for-person.ts` takes the control sequences out of what
 * it writes and `for-program.ts` writes it as it is, which is worth something only as long as no product
 * file goes around the two. The scan reads the product files under `src` and refuses one that takes
 * `process.stdout` or `process.stderr` for anything but its size, whether it is a terminal, how much of
 * it waits, or its events; that uses the console, emits a warning of the process, writes to descriptor
 * 1 or 2, or makes a stream on a terminal; or that takes `process` itself, or one of these from a module,
 * under a name the scan could not follow. A product file may not call something of its own `process`, so
 * that every `process` here is the one of Node.
 *
 * There is no list of files that may: a place that cannot do without a stream belongs in one of the two
 * files. It parses with TypeScript, so a comment, a message or a program written in a string for another
 * process never matches. It leaves out the tests and `testing/`, which holds the programs and drivers
 * that tests start.
 *
 * It catches a mistake, not someone set on getting past it: it goes by the names in the source. And it
 * says nothing about:
 *
 * - whether a write was given to the right file, or a kind chosen rightly: text for a person that is
 *   written as `json-result` passes;
 * - what is done with a stream that `for-program.ts` handed out;
 * - what another package in this process writes, the terminal interface and the libraries alike;
 * - what Node prints itself, such as the line it makes of a warning of the process, or a crash;
 * - `bin/agent.cjs` and the version check a build puts in front of the bundle, which run before this;
 * - the output of a child that was given the streams of this process;
 * - a descriptor of the terminal under a name or in an option, its path, or a write to `process.stdin`,
 *   which on a terminal leads there as well;
 * - a module loaded under a name that is made at run time.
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
const WATCHED: ReadonlySet<string> = new Set(['process', 'console', 'globalThis']);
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

/** Whether the identifier gives something that name, or names a member, rather than read it. */
function isNameOf(node: ts.Identifier): 'binding' | 'member' | undefined {
  const { parent } = node;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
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
  if (module === 'tty' && names.some((name) => name === 'WriteStream' || name === '*'))
    return 'takes what makes a stream on a terminal';
  return undefined;
}

/** Every way `source` goes around the two files, as `<file>:<line> <what it does>`. */
function waysAround(file: string, source: string): string[] {
  const root = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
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
    if (name === 'globalThis') {
      if (WATCHED.has(member)) report(parent, `takes ${member} from globalThis`);
      return;
    }
    if (PROCESS_PRINTS.has(member)) report(parent, `prints with process.${member}`);
    if ((member === 'stdout' || member === 'stderr') && !onlyFollows(parent))
      report(parent, `takes process.${member} for more than its state and its events`);
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const module = node.moduleSpecifier;
      if (module !== undefined && ts.isStringLiteral(module))
        report(node, refusedModule(module.text, takenFrom(node)));
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    )
      report(node, refusedModule(node.moduleReference.expression.text, ['*']));
    if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText(root);
      const loads =
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        name === 'require' ||
        name === 'getBuiltinModule';
      if (loads && first !== undefined && ts.isStringLiteralLike(first))
        report(node, refusedModule(first.text, ['*']));
      if (
        DESCRIPTOR_WRITES.has(name) &&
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
    // The older name of `globalThis`, which is an ordinary name too: only what is taken from it tells.
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'global' &&
      WATCHED.has(node.name.text)
    )
      report(node, `takes ${node.name.text} from global`);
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
    ['global.process.stdout.write(text);', 'takes process from global'],
    ['global.console.log(text);', 'takes console from global'],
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
    ["import { Console } from 'node:console';", 'takes console from a module'],
    ["import process from './process.js';", 'names something of its own process'],
    ['const { process } = adapters;', 'names something of its own process'],
    ['const run = (console: Console) => {};', 'names something of its own console'],
    ['console.error(text);', 'writes with the console'],
    ['const print = console.log;', 'writes with the console'],
    ['const { log } = console;', 'writes with the console'],
    ['process.emitWarning(text);', 'prints with process.emitWarning'],
    ['const warn = process.emitWarning;', 'prints with process.emitWarning'],
    ["import { writeSync } from 'node:fs';\nwriteSync(1, text);", 'writes to descriptor 1', 2],
    ["import * as fs from 'node:fs';\nfs.writeSync(2, text);", 'writes to descriptor 2', 2],
    ['fs.write(1, text, done);', 'writes to descriptor 1'],
    ['writeFileSync(2, text);', 'writes to descriptor 2'],
    ["import { WriteStream } from 'node:tty';\nnew WriteStream(fd);", 'takes what makes a stream'],
    ["import { ReadStream, WriteStream as Out } from 'tty';", 'takes what makes a stream'],
    ["import * as tty from 'node:tty';\nnew tty.WriteStream(fd);", 'takes what makes a stream'],
    ["import tty from 'node:tty';", 'takes what makes a stream'],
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
    'interface IHost {\n  readonly process: IProcess;\n  readonly console?: IConsole;\n}',
    'type TWrite = typeof process.stdout.write;\nlet self: typeof process;',
    "import type { WriteStream } from 'node:tty';\nimport { isatty, type WriteStream as Out } from 'node:tty';",
    "import type { Process } from 'node:process';",
    'const global = layers.global;\nprint(global.settings);',
    'globalThis.fetch(url);\nconst call: typeof globalThis.fetch = fetch;',
    "import { writeSync } from 'node:fs';\nwriteSync(fd, bytes, 1, 2);\nwriteFileSync('1', text);",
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
