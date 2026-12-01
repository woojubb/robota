import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { robotaEnvironment } from '../../products/robota.mjs';
import { isEntryPoint } from './entrypoint.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const endpoint = 'https://api.anthropic.com/v1/messages';
const model = 'claude-haiku-4-5-20251001';
const ceilingNanoUsd = 580_000_000;
const completion = 'CAPPED_SMOKE_OK';

function readResult(output) {
  const result = JSON.parse(output);
  if (
    result?.type !== 'result' ||
    result.subtype !== 'success' ||
    typeof result.result !== 'string'
  ) {
    throw new Error('CLI completion missing.');
  }
  return result.result;
}

function spendReport(audit, slash) {
  const usage = audit[1];
  const tokens = /Tokens:\s*([\d,]+) input\s*\/\s*([\d,]+) output/u.exec(slash);
  const cost = /Cost:\s*\$([\d.]+)/u.exec(slash);
  if (
    audit.length !== 2 ||
    usage?.status !== 'reported' ||
    usage.attempt !== 1 ||
    !Number.isSafeInteger(usage.reservedNanoUsd) ||
    usage.reservedNanoUsd <= 0 ||
    usage.reservedNanoUsd > ceilingNanoUsd ||
    !tokens ||
    !cost ||
    Number(tokens[1].replaceAll(',', '')) !== usage.promptTokens ||
    Number(tokens[2].replaceAll(',', '')) !== usage.outputTokens ||
    !Number.isFinite(Number(cost[1]))
  ) {
    throw new Error('CLI usage and bounded transport usage did not match.');
  }
  return {
    mode: 'capped-source-cli',
    attempts: 1,
    ceilingNanoUsd,
    reservedNanoUsd: usage.reservedNanoUsd,
    inputTokens: usage.promptTokens,
    outputTokens: usage.outputTokens,
    estimateSource: 'source CLI list-price estimate',
    displayedEstimateUsd: Number(cost[1]),
  };
}

function checkCredential(credential, captured, scratch) {
  if (captured.join('').includes(credential))
    throw new Error('Credential found in captured output.');
  for (const entry of readdirSync(scratch, { recursive: true, withFileTypes: true })) {
    if (
      entry.name.includes(credential) ||
      (entry.isFile() && readFileSync(join(entry.parentPath, entry.name)).includes(credential))
    ) {
      throw new Error('Credential found in disposable state.');
    }
  }
}

export async function runCappedCliSmoke({ contract, credential, tlsCaFile }) {
  const route = new URL(contract?.endpoint);
  if (tlsCaFile) {
    if (route.protocol !== 'https:' || route.hostname !== '127.0.0.1') {
      throw new Error('Test certificate requires a TLS loopback endpoint.');
    }
  } else if (
    contract.endpoint !== endpoint ||
    contract.model !== model ||
    contract.maxPromptTokens !== 200_000 ||
    !Number.isSafeInteger(contract.maxOutputTokens) ||
    contract.maxOutputTokens > 64_000 ||
    !Number.isSafeInteger(contract.maxPromptNanoUsdPerToken) ||
    contract.maxPromptNanoUsdPerToken < 1_250 ||
    !Number.isSafeInteger(contract.maxOutputNanoUsdPerToken) ||
    contract.maxOutputNanoUsdPerToken < 5_000
  ) {
    throw new Error('Explicit reviewed first-party Messages contract required.');
  }
  if (typeof credential !== 'string' || !credential || /[\r\n]/u.test(credential)) {
    throw new Error('Missing Messages credential.');
  }
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'capped-cli-smoke-')));
  const home = join(scratch, 'home');
  const state = join(scratch, 'state');
  const cwd = join(scratch, 'workspace');
  const contractPath = join(scratch, 'contract.json');
  const audit = [];
  const captured = [];
  let proxy;
  let stopped;
  try {
    for (const directory of [home, state, cwd]) mkdirSync(directory, { mode: 0o700 });
    writeFileSync(contractPath, JSON.stringify(contract), { mode: 0o600 });
    writeFileSync(join(state, 'onboarded'), '1\n');
    writeFileSync(
      join(state, 'settings.json'),
      JSON.stringify({
        currentProvider: 'capped',
        providers: {
          capped: {
            type: 'anthropic',
            model: contract.model,
            apiKey: '$ENV:ROBOTA_LIVE_MESSAGES_API_KEY',
            options: { nativeWebTools: { webSearch: false } },
          },
        },
        permissions: { deny: ['*'] },
      }),
      { mode: 0o600 },
    );

    proxy = spawn(
      process.execPath,
      [
        join(root, 'scripts/harness/cli-replay-live.mjs'),
        '--live',
        '--endpoint',
        contract.endpoint,
        '--model',
        contract.model,
        '--contract',
        contractPath,
        '--ceiling-nano-usd',
        String(ceilingNanoUsd),
      ],
      {
        cwd,
        env: { HOME: home, ...(tlsCaFile ? { NODE_EXTRA_CA_CERTS: tlsCaFile } : {}) },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    stopped = new Promise((resolve) => proxy.once('close', resolve));
    proxy.on('error', () => {});
    proxy.stderr.on('data', (chunk) => captured.push(chunk));
    const events = createInterface({ input: proxy.stdout });
    events.on('line', (line) => {
      captured.push(line);
      try {
        audit.push(JSON.parse(line));
      } catch {
        audit.push(null);
      }
    });
    await once(events, 'line', { signal: AbortSignal.timeout(5_000) });
    const address = audit[0]?.baseUrl;
    if (typeof address !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d*$/u.test(address)) {
      throw new Error('Bounded transport did not start.');
    }

    const env = {
      ...robotaEnvironment({}, home),
      PATH: process.env.PATH,
      HOME: home,
      PRODUCT_USER_STATE_DIR: state,
      PRODUCT_TELEMETRY_ENABLED: '0',
      ANTHROPIC_BASE_URL: address,
      ROBOTA_LIVE_MESSAGES_API_KEY: credential,
    };
    const launch = (args) =>
      new Promise((resolve, reject) => {
        execFile(
          join(root, 'scripts/dev/agent'),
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
      }).then(readResult);
    if (
      (await launch([
        '--name',
        'Capped verification',
        '-p',
        'Reply with exactly ' + completion + '. Do not use tools.',
      ])) !== completion
    ) {
      throw new Error('Source CLI smoke reply missing.');
    }
    const slash = await launch(['--continue', '-p', '/cost']);
    if (!audit[1]) {
      await once(events, 'line', { signal: AbortSignal.timeout(2_000) });
    }
    return spendReport(audit, slash);
  } finally {
    try {
      if (proxy && proxy.exitCode === null && proxy.signalCode === null) proxy.kill();
      await stopped;
      checkCredential(credential, captured, scratch);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}

if (isEntryPoint(import.meta)) {
  try {
    const contract = JSON.parse(process.env.ROBOTA_LIVE_MESSAGES_CONTRACT ?? 'null');
    if (process.argv.length !== 3 || process.argv[2] !== '--live') {
      throw new Error('Explicit live opt-in required.');
    }
    const report = await runCappedCliSmoke({
      contract,
      credential: process.env.ROBOTA_LIVE_MESSAGES_API_KEY,
    });
    process.stdout.write(JSON.stringify(report) + '\n');
  } catch {
    process.stderr.write(
      'Capped source CLI smoke failed. Request content and credentials were not logged.\n',
    );
    process.exitCode = 1;
  }
}
