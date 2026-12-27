import { resolveDesktopHost, type IDesktopBridge } from './gui-host.js';
import { buildIdentity, mountWorkspace } from './main.js';

import type { IDesktopSessionBridge } from '@robota-sdk/agent-ui-web/client';

declare global {
  interface Window {
    readonly agentGui?: IDesktopBridge;
    readonly desktopSession?: IDesktopSessionBridge;
  }
}

const host = resolveDesktopHost({
  bridge: window.agentGui,
  desktopSession: window.desktopSession,
  document,
  location,
});
mountWorkspace(host, buildIdentity);
