import { useEffect, useState } from 'react';

import { BrowserNotifications } from '../delivery/BrowserNotifications.js';
import { NotificationAddress } from '../delivery/NotificationAddress.js';
import { NotificationsSection } from '../delivery/Notifications.js';
import { PushNotifications } from '../delivery/PushNotifications.js';
import { SuggestionsSection } from '../tasks/Suggestions.js';
import { Button, Notice, ViewFrame, errorText, inputClass } from '../shell/ui.js';

import type { IPersonalApi } from '../shell/client.js';
import type { IProviderSettings, ISettings } from '../../src/settings/contract.js';

/**
 * Settings the person changes from the page. The provider's key never passes through here: the page
 * names the environment variable that holds it, and the agent reads it from its own environment.
 */
export function SettingsView({ api }: { readonly api: IPersonalApi }): React.ReactElement {
  const [settings, setSettings] = useState<ISettings | undefined>(undefined);
  const [provider, setProvider] = useState<IProviderSettings>({ type: '', model: '' });
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  useEffect(() => {
    api.settings().then(
      (loaded) => {
        setSettings(loaded);
        setProvider(loaded.provider ?? { type: loaded.providerTypes[0] ?? '', model: '' });
        setRestartRequired(loaded.providerRestartRequired === true);
      },
      (caught: unknown) => setError(errorText(caught)),
    );
  }, [api]);
  if (settings === undefined)
    return (
      <ViewFrame title="Settings">
        {error === undefined ? <Notice>Loading…</Notice> : <Notice tone="error">{error}</Notice>}
      </ViewFrame>
    );
  const field = (key: Exclude<keyof IProviderSettings, 'type'>, value: string): void => {
    setSaved(false);
    setProvider((current) => {
      const next = { ...current };
      if (key !== 'model' && value === '') delete next[key];
      else next[key] = value;
      return next;
    });
  };
  const providerTypes =
    provider.type !== '' && !settings.providerTypes.includes(provider.type)
      ? [provider.type, ...settings.providerTypes]
      : settings.providerTypes;
  return (
    <ViewFrame title="Settings">
      <div className="flex max-w-xl flex-col gap-6 p-4">
        <section className="flex flex-col gap-3" aria-labelledby="model-settings-heading">
          <h2 id="model-settings-heading" className="text-[15px] font-semibold">
            Model
          </h2>
          {settings.activeProvider !== undefined && (
            <p className="break-words text-[13px]">
              In use: {settings.activeProvider.type} / {settings.activeProvider.model}
            </p>
          )}
          {settings.contextWindowNote !== undefined && (
            <p className="break-words text-[13px] text-muted-foreground">
              {settings.contextWindowNote}
            </p>
          )}
          {settings.providerManaged === true ? (
            <p className="text-[13px] text-muted-foreground">
              Your host manages the provider and model.
            </p>
          ) : (
            <form
              aria-labelledby="model-settings-heading"
              onSubmit={async (event) => {
                event.preventDefault();
                if (saving) return;
                setSaving(true);
                try {
                  const answer = await api.saveProvider(provider);
                  setError(undefined);
                  setRestartRequired(answer.restartRequired);
                  setSaved(true);
                } catch (caught) {
                  setError(errorText(caught));
                } finally {
                  setSaving(false);
                }
              }}
            >
              <fieldset className="flex min-w-0 flex-col gap-3" disabled={saving}>
                <label className="flex flex-col gap-1 text-[13px]">
                  Provider
                  <select
                    className={inputClass}
                    value={provider.type}
                    onChange={(event) => {
                      setSaved(false);
                      setProvider({ type: event.target.value, model: '' });
                    }}
                  >
                    {providerTypes.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-[13px]">
                  Model
                  <input
                    className={inputClass}
                    value={provider.model}
                    onChange={(event) => field('model', event.target.value)}
                    required
                  />
                </label>
                <label className="flex flex-col gap-1 text-[13px]">
                  Base URL (optional)
                  <input
                    className={inputClass}
                    value={provider.baseURL ?? ''}
                    onChange={(event) => field('baseURL', event.target.value)}
                  />
                </label>
                <label className="flex flex-col gap-1 text-[13px]">
                  Environment variable holding the key (optional)
                  <input
                    className={inputClass}
                    value={provider.apiKeyEnv ?? ''}
                    onChange={(event) => field('apiKeyEnv', event.target.value)}
                  />
                </label>
                {error !== undefined && <p className="text-[13px] text-destructive">{error}</p>}
                {(restartRequired || saved) && (
                  <p className="text-[13px] text-muted-foreground" role="status">
                    {restartRequired
                      ? 'Changes saved. Restart the personal agent to apply them.'
                      : 'Saved.'}
                  </p>
                )}
                <div>
                  <Button type="submit" tone="primary">
                    Save model
                  </Button>
                </div>
              </fieldset>
            </form>
          )}
        </section>
        <NotificationsSection api={api} />
        <SuggestionsSection api={api} />
        <NotificationAddress api={api} />
        <BrowserNotifications />
        <PushNotifications api={api} />
        <section className="flex flex-col gap-1 text-[13px]">
          <h2 className="text-[15px] font-semibold">Browser</h2>
          <p className="text-muted-foreground">
            {settings.browser.available
              ? 'Your agent has its own browser. Anything it would submit to a site waits for your approval.'
              : 'No browser is installed on this machine, so your agent cannot open web pages.'}
          </p>
        </section>
        <section className="flex flex-col gap-1 text-[13px]">
          <h2 className="text-[15px] font-semibold">Where your data lives</h2>
          <p className="break-all text-muted-foreground">{settings.stateDir}</p>
          <p className="text-muted-foreground">
            Your library is plain Markdown in the wiki folder there; you can read or copy it without
            Robota.
          </p>
        </section>
      </div>
    </ViewFrame>
  );
}
