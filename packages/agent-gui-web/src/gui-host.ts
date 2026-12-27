import {
  createDesktopSessionClient,
  resolveClientRuntimeHost,
  type IClientRuntimeBridge,
  type IClientRuntimeEnvironment,
  type IClientRuntimeHost,
  type IDesktopSessionBridge,
  type TMakeSessionClient,
} from '@robota-sdk/agent-ui-web/client';

/** Secure windows use native trust and expose only lifecycle, settings and user-picked files here. */
interface ISecureBridge extends Pick<Required<IClientRuntimeBridge>,
  'signalReady' | 'onState' | 'onOpenSettings' | 'pickFiles' | 'getPathForFile'
> {
  readonly runtimeMode: 'secure';
}

interface ISelectionLifecycle {
  invalidateSelection?(): void;
}

export type IDesktopBridge = (IClientRuntimeBridge & ISelectionLifecycle) | ISecureBridge;

export interface IGuiHost extends IClientRuntimeHost, ISelectionLifecycle {
  readonly secureMode?: boolean;
  /** Each invocation acquires a fresh admitted channel. */
  readonly makeSessionClient?: TMakeSessionClient;
}

interface IGuiHostEnvironment extends Omit<IClientRuntimeEnvironment, 'bridge'> {
  readonly bridge?: IDesktopBridge;
  readonly desktopSession?: IDesktopSessionBridge;
}

export function resolveBrowserHost({ document, location }: Pick<IClientRuntimeEnvironment, 'document' | 'location'>): IGuiHost {
  return resolveClientRuntimeHost({ document, location });
}

export function resolveDesktopHost(environment: IGuiHostEnvironment): IGuiHost {
  const { bridge, desktopSession, document, location } = environment;
  if (!bridge) throw new Error('Desktop bridge is missing.');
  if (bridge.runtimeMode !== 'secure') {
    const host = resolveClientRuntimeHost({ bridge, document, location });
    return bridge.runtimeMode === 'local' && bridge.invalidateSelection
      ? { ...host, invalidateSelection: () => bridge.invalidateSelection?.() }
      : host;
  }
  if (!desktopSession) throw new Error('Secure desktop session bridge is missing.');
  return {
    kind: 'desktop',
    secureMode: true,
    makeSessionClient: (callbacks) => createDesktopSessionClient(desktopSession, callbacks),
    getEndpoint: async () => null,
    signalReady: () => bridge.signalReady(),
    onState: (listener) => bridge.onState(listener),
    onOpenSettings: (listener) => bridge.onOpenSettings(listener),
    pickFiles: () => bridge.pickFiles(),
    getPathForFile: (file) => bridge.getPathForFile(file),
  };
}
