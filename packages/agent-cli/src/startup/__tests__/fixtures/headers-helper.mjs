// A header helper for tests. The first argument picks the behaviour.
import { spawn } from 'node:child_process';
import { openSync, readFileSync, writeFileSync, writeSync } from 'node:fs';

const mode = process.argv[2] ?? 'ok';

if (mode === 'ok') {
  // Counts its runs in its cwd, so a test can tell a cached header from a fresh one.
  let count = 1;
  try {
    count = Number(readFileSync('runs', 'utf8')) + 1;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  writeFileSync('runs', String(count));
  process.stderr.write('stderr-secret-text\n');
  process.stdout.write(
    JSON.stringify({
      Authorization: `Bearer helper-run-${count}`,
      'X-Server': process.env.PRODUCT_MCP_SERVER_NAME ?? '',
    }) + '\n',
  );
} else if (mode === 'env') {
  process.stdout.write(
    JSON.stringify({
      'X-Env': Object.keys(process.env).sort().join(','),
      'X-Cwd': process.cwd(),
      'X-Url': process.env.PRODUCT_MCP_SERVER_URL ?? '',
    }),
  );
} else if (mode === 'fail') {
  process.stderr.write('stderr-secret-text\n');
  process.stdout.write('stdout-secret-text');
  process.exit(3);
} else if (mode === 'large') {
  process.stdout.write('x'.repeat(70 * 1024));
} else if (mode === 'hang') {
  // Leaves a grandchild behind, to prove the whole tree is killed. Both processes hold the test's
  // pipe open, so the pipe ends only once both are gone. The line in it says the tree is up and
  // names the group it runs in.
  const report = openSync(process.argv[3], 'w');
  spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: ['ignore', 'ignore', 'ignore', report],
  });
  writeSync(report, `${process.pid}\n`);
  setInterval(() => {}, 1000);
}
