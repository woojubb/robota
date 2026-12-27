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

interface ILocalWorkspace {
  /** Only the native workspace owner can replace the local endpoint and its pinned policy. */
  recoverRuntime?(): Promise<'retry' | 'reloading' | 'unavailable'>;
  invalidateSelection?(): void;
}

export type IDesktopBridge = (IClientRuntimeBridge & ILocalWorkspace) | ISecureBridge;

export interface IGuiHost extends IClientRuntimeHost, ILocalWorkspace {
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
    if (bridge.runtimeMode !== 'local') return host;
    return {
      ...host,
      ...(bridge.invalidateSelection && { invalidateSelection: () => bridge.invalidateSelection?.() }),
      ...(bridge.recoverRuntime && { recoverRuntime: () => bridge.recoverRuntime!() }),
    };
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
