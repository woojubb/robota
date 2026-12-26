/** Compiled into an executable by the test: one Grep call in the directory it starts in, its answer on stdout. */
import { createGrepTool } from '../../builtins/grep-tool.js';
import { NO_DEADLINE } from '../grep-timers.js';

const grep = createGrepTool({ cwd: process.cwd(), timers: NO_DEADLINE });
const { data } = await grep.execute({ pattern: 'needle', path: 'document.txt' });
process.stdout.write(String(data));
