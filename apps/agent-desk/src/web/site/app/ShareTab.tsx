import { useEffect, useState } from 'react';

import type { IAgentView } from '../../../shared/contract';
import { call } from '../../api';
import { QrCode, saveQrImage } from '../../qr/QrCode';
import { useWords } from '../../words';
import { Icon } from '../../ui/Icon';
import { Problem } from '../../ui/kit';
import { navigate } from '../router';
import type { ITabProps } from './AgentPage';
import { TypedConfirmation } from './TypedConfirmation';
import { useRequest } from './hooks';

export function ShareTab({ agent, onChange }: ITabProps) {
  const { t } = useWords();
  const path = `/agents/${encodeURIComponent(agent.id)}`;
  const publishing = useRequest();
  const erasing = useRequest();
  const url = `${location.origin}/a/${agent.slug}`;
  const snippet = `<script src="${location.origin}/embed.js" data-agent="${agent.slug}" defer></script>`;

  const publish = async (published: boolean) => {
    const view = await publishing.run(() =>
      call<IAgentView>('PUT', `${path}/published`, { body: { published } }),
    );
    if (view) onChange(view);
  };
  const erase = async () => {
    const done = await erasing.run(async () => {
      await call('DELETE', path);
      return true;
    });
    if (done) navigate('/app', { replace: true });
  };

  return (
    <section className="tab">
      <div className="tab-intro">
        <h2>{t('share.title')}</h2>
      </div>
      <label className="switch-row publish">
        <span>
          <span className="label">{t('share.publish')}</span>
          <span className="hint">
            {t(agent.published ? 'share.publishOn' : 'share.publishOff')}
          </span>
        </span>
        <span className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={agent.published}
            disabled={publishing.pending || agent.suspended}
            onChange={(event) => void publish(event.target.checked)}
          />
          <span />
        </span>
      </label>
      {publishing.failure && <Problem failure={publishing.failure} />}
      {agent.knowledge.length === 0 && <p className="notice">{t('share.noKnowledge')}</p>}
      {agent.published && !agent.suspended && (
        <>
          <section className="share-part">
            <h3>{t('share.link')}</h3>
            <Copyable value={url}>
              {'share' in navigator && (
                <button
                  type="button"
                  className="button quiet"
                  onClick={() => {
                    // Closing the share sheet rejects too, and there is nothing to say about it.
                    navigator.share({ title: agent.name, url }).catch(() => undefined);
                  }}
                >
                  <Icon name="share" />
                  {t('share.share')}
                </button>
              )}
            </Copyable>
          </section>
          <section className="share-part qr-part">
            <div>
              <h3>{t('share.qr')}</h3>
              <p>{t('share.qrText')}</p>
              <button
                type="button"
                className="text-button"
                onClick={() => saveQrImage(url, `${agent.slug}.png`)}
              >
                {t('share.qrSave')}
              </button>
            </div>
            <QrCode value={url} label={t('share.qrAlt', { url })} />
          </section>
          <section className="share-part">
            <h3>{t('share.embed')}</h3>
            <p>{t('share.embedText')}</p>
            <Copyable value={snippet} />
          </section>
        </>
      )}
      <TypedConfirmation
        title={t('share.deleteTitle')}
        text={t('share.deleteText')}
        prompt={t('share.deleteConfirm', { name: agent.name })}
        expected={agent.name}
        action={t('share.deleteButton')}
        pending={erasing.pending}
        failure={erasing.failure}
        onConfirm={() => void erase()}
      />
    </section>
  );
}

function Copyable({ value, children }: { value: string; children?: React.ReactNode }) {
  const { t } = useWords();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2_500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="copyable">
      <code>{value}</code>
      <div className="actions">
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            navigator.clipboard.writeText(value).then(
              () => setCopied(true),
              () => undefined,
            );
          }}
        >
          <Icon name={copied ? 'check' : 'copy'} />
          {t(copied ? 'share.copied' : 'share.copy')}
        </button>
        {children}
        <span className="hidden" role="status">
          {copied && t('share.copied')}
        </span>
      </div>
    </div>
  );
}
