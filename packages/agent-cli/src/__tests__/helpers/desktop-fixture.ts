import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function installDesktopFixture(install: string): string {
  const file = join(install, process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop');
  // Node runs the file named by the fixed "mcp" argument. No access to a real desktop.
  copyFileSync(process.execPath, file);
  writeFileSync(
    join(install, 'mcp'),
    `
    const readline = require('node:readline');
    const names = ['desktop_snapshot'];
    if (!process.argv.includes('--read-only')) names.push('desktop_click');
    readline.createInterface({input:process.stdin}).on('line', line => {
      const {id,method,params} = JSON.parse(line);
      if (id === undefined) return;
      const result = method === 'initialize'
        ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fake',version:'1'}}
        : method === 'tools/list'
        ? {tools:names.map(name => ({name,inputSchema:{type:'object',properties:{}}}))}
        : {content:[{type:'text',text:JSON.stringify({
          args: process.argv.slice(2), display: process.env.DISPLAY, leaked: process.env.UNSELECTED,
        })}]};
      console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    });
  `,
  );
  return file;
}
