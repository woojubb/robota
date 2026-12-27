#!/usr/bin/env node
/** Called in the consuming package. A client can replace only its own renderer. */
import { cpSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { localClients } from '../../../products/distributions.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const owner = relative(root, process.cwd()).split(sep).join('/');
if (!Object.hasOwn(localClients, owner)) throw new Error('Only a local client can package a workspace renderer.');
const { entry, destination } = localClients[owner];
const source = fileURLToPath(new URL(`../dist/${entry}/`, import.meta.url));
const target = join(process.cwd(), 'dist', destination);
const html = readFileSync(join(source, 'index.html'), 'utf8');
if (!html.includes(`data-agent-host="${entry}"`) ||
    !statSync(join(source, 'app-sandbox.html')).isFile() || !statSync(join(source, 'assets')).isDirectory())
  throw new Error(`Expected the complete ${entry} renderer. Build the GUI package first.`);

rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
