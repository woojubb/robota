import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { robotaEnvironment } from '../../products/robota.mjs';
import { createCappedChatRelay, model } from './cli-replay-live.mjs';
import { isEntryPoint } from './entrypoint.mjs';

const launcher = fileURLToPath(new URL('../dev/agent', import.meta.url));
const completion = 'CAPPED_SMOKE_OK';

function spendReport({ attempts, ceilingNanoUsd }, slash) {
  const [usage] = attempts;
  const tokens = /Tokens:\s*([\d,]+) input\s*\/\s*([\d,]+) output/u.exec(slash);
  const estimate = /Cost:\s*\$(\d+(?:\.\d+)?)/u.exec(slash);
  if (
    attempts.length !== 1 ||
    usage?.status !== 'reported' ||
    !tokens ||
    Number(tokens[1].replaceAll(',', '')) !== usage.promptTokens ||
    Number(tokens[2].replaceAll(',', '')) !== usage.outputTokens
  )
    throw new Error('CLI usage and reconciled usage did not match.');
  return {
    mode: 'capped-source-cli',
    attempts: attempts.length,
    ceilingNanoUsd,
    reservedNanoUsd: usage.reservedNanoUsd,
    inputTokens: usage.promptTokens,
    outputTokens: usage.outputTokens,
    billedNanoUsd: usage.billedNanoUsd,
    ...(estimate && { displayedEstimateUsd: Number(estimate[1]) }),
  };
}

function checkCredentials(keys, captured, scratch) {
  const output = captured.join('');
  if (keys.some((key) => output.includes(key)))
    throw new Error('Credential found in captured output.');
  for (const entry of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
    const contents = entry.isFile() ? readFileSync(join(entry.parentPath, entry.name)) : undefined;
    if (keys.some((key) => entry.name.includes(key) || contents?.includes(key)))
      throw new Error('Credential found in disposable state.');
  }
}

export async function runCappedCliSmoke({ contract, credential, fixture }) {
  const relayCredential = randomUUID();
  const { server, snapshot } = createCappedChatRelay({
    contract,
    credential,
    relayCredential,
    fixture,
  });
  const scratch = mkdtempSync(join(tmpdir(), 'capped-cli-smoke-'));
  const home = join(scratch, 'home');
  const state = join(scratch, 'state');
  const cwd = join(scratch, 'workspace');
  const captured = [];
  try {
    const listening = once(server, 'listening', { signal: AbortSignal.timeout(5_000) });
    server.listen(0, '127.0.0.1');
    await listening;
    const baseURL = 'http://127.0.0.1:' + server.address().port + '/v1';
    for (const directory of [home, state, cwd]) mkdirSync(directory, { mode: 0o700 });
    writeFileSync(join(state, 'onboarded'), '1\n');
    writeFileSync(
      join(state, 'settings.json'),
      JSON.stringify({
        currentProvider: 'capped',
        providers: {
          capped: {
            type: 'openai',
            model,
            baseURL,
            apiKey: '$ENV:ROBOTA_CAPPED_RELAY_KEY',
            options: { apiSurface: 'chat-completions' },
          },
        },
        permissions: { deny: ['*'] },
      }),
      { mode: 0o600 },
    );
    const env = {
      ...robotaEnvironment({}, home),
      PATH: process.env.PATH,
      HOME: home,
      TMPDIR: scratch,
      PRODUCT_USER_STATE_DIR: state,
      PRODUCT_TELEMETRY_ENABLED: '0',
      ROBOTA_CAPPED_RELAY_KEY: relayCredential,
    };
    const launch = (args) =>
      new Promise((resolve, reject) => {
        execFile(
          launcher,
          [
            '--workspace-sdk',
            '--restricted-workspace',
            '--disable-update-check',
            ...args,
            '--output-format',
            'json',
          ],
          { cwd, env, timeout: 100_000, maxBuffer: 2 * 1024 * 1024 },
          (error, stdout, stderr) => {
            captured.push(stdout, stderr);
            if (error) reject(new Error('Source CLI invocation failed.'));
            else resolve(stdout);
          },
        );
      }).then((output) => {
        try {
          const result = JSON.parse(output);
          if (
            result?.type === 'result' &&
            result.subtype === 'success' &&
            typeof result.result === 'string'
          )
            return result.result;
        } catch {
          /* Output is checked for credentials during disposal. */
        }
        throw new Error('CLI completion missing.');
      });
    if (
      (await launch([
        '--name',
        'Capped verification',
        '-p',
        'Reply with exactly ' + completion + '. Do not use tools.',
      ])) !== completion
    )
      throw new Error('Source CLI smoke reply missing.');
    const slash = await launch(['--continue', '-p', '/cost']);
    return spendReport(snapshot(), slash);
  } finally {
    try {
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      checkCredentials([credential, relayCredential], captured, scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

if (isEntryPoint(import.meta)) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--live')
      throw new Error('Explicit live opt-in required.');
    const report = await runCappedCliSmoke({
      contract: JSON.parse(process.env.ROBOTA_LIVE_CHAT_CONTRACT ?? 'null'),
      credential: process.env.ROBOTA_LIVE_CHAT_API_KEY,
    });
    process.stdout.write(JSON.stringify(report) + '\n');
  } catch {
    process.stderr.write(
      'Capped source CLI smoke failed. Request content and credentials were not logged.\n',
    );
    process.exitCode = 1;
  }
}
