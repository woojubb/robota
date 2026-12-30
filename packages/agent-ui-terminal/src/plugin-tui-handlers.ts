/**
 * Screen-specific selection handlers for PluginTUI.
 */

import type { IMenuSelectItem } from './MenuSelect.js';
import type { ICommandPluginAdapter } from '@robota-sdk/agent-interface/command';

type TScreenId =
  | 'main'
  | 'marketplace-list'
  | 'marketplace-action'
  | 'marketplace-browse'
  | 'marketplace-install-scope'
  | 'marketplace-add'
  | 'installed-list'
  | 'installed-action';

interface IMenuContext {
  marketplace?: string;
  pluginId?: string;
}

export interface IMenuState {
  screen: TScreenId;
  context?: IMenuContext;
}

export interface IConfirmState {
  message: string;
  onConfirm: () => void;
  onCancel: () => void;
}

interface INavActions {
  push: (state: IMenuState) => void;
  pop: () => void;
  popN: (n: number) => void;
  notify: (content: string) => void;
  setConfirm: (state: IConfirmState | undefined) => void;
}

function confirmRemoval(
  nav: Pick<INavActions, 'setConfirm' | 'notify'>,
  message: string,
  remove: () => Promise<void>,
  success: string,
  afterRemoval: () => void,
): void {
  const dismiss = (): void => nav.setConfirm(undefined);
  nav.setConfirm({
    message,
    onCancel: dismiss,
    onConfirm: () => {
      dismiss();
      remove()
        .then(() => {
          nav.notify(success);
          afterRemoval();
        })
        .catch((err: unknown) => {
          nav.notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
        });
    },
  });
}

export function handleMainSelect(value: string, nav: Pick<INavActions, 'push'>): void {
  if (value === 'marketplace') {
    nav.push({ screen: 'marketplace-list' });
  } else if (value === 'installed') {
    nav.push({ screen: 'installed-list' });
  }
}

export function handleMarketplaceListSelect(value: string, nav: Pick<INavActions, 'push'>): void {
  if (value === '__add__') {
    nav.push({ screen: 'marketplace-add' });
  } else {
    nav.push({ screen: 'marketplace-action', context: { marketplace: value } });
  }
}

export function handleMarketplaceActionSelect(
  value: string,
  marketplace: string,
  callbacks: ICommandPluginAdapter,
  nav: Pick<INavActions, 'push' | 'pop' | 'popN' | 'notify' | 'setConfirm'>,
): void {
  if (value === 'browse') {
    nav.push({ screen: 'marketplace-browse', context: { marketplace } });
  } else if (value === 'update') {
    callbacks
      .marketplaceUpdate(marketplace)
      .then(() => {
        nav.notify(`Updated marketplace "${marketplace}".`);
        nav.pop();
      })
      .catch((err) => {
        nav.notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
      });
  } else if (value === 'remove') {
    confirmRemoval(
      nav,
      `Remove marketplace "${marketplace}" and all its plugins?`,
      () => callbacks.marketplaceRemove(marketplace),
      `Removed marketplace "${marketplace}".`,
      () => nav.popN(2),
    );
  }
}

export function handleMarketplaceBrowseSelect(
  value: string,
  marketplace: string,
  items: IMenuSelectItem[],
  nav: Pick<INavActions, 'push'>,
): void {
  const fullId = `${value}@${marketplace}`;
  const item = items.find((i) => i.value === value);
  if (item?.hint === 'installed') {
    nav.push({ screen: 'installed-action', context: { pluginId: fullId } });
  } else {
    nav.push({ screen: 'marketplace-install-scope', context: { marketplace, pluginId: fullId } });
  }
}

export function handleInstallScopeSelect(
  value: string,
  pluginId: string,
  callbacks: ICommandPluginAdapter,
  nav: Pick<INavActions, 'popN' | 'notify'>,
): void {
  const scope = value as 'user' | 'project';
  callbacks
    .install(pluginId, scope)
    .then(() => {
      nav.notify(`Installed plugin "${pluginId}" (${scope} scope).`);
      nav.popN(2);
    })
    .catch((err) => {
      nav.notify(`Error: ${err instanceof Error ? err.message : String(err)}`);
    });
}

export function confirmPluginUninstall(
  pluginId: string,
  callbacks: ICommandPluginAdapter,
  nav: Pick<INavActions, 'notify' | 'setConfirm'>,
  afterRemoval: () => void,
): void {
  confirmRemoval(
    nav,
    `Uninstall plugin "${pluginId}"?`,
    () => callbacks.uninstall(pluginId),
    `Uninstalled plugin "${pluginId}".`,
    afterRemoval,
  );
}
