/** A local MCP manifest belongs to the paired computer; Desk grants its read tools by name. */
import { useEffect, useState } from 'react';

import type { ICompanionServiceView } from '../../shared/contract';
import { Problem, useAttempt, useProblemWords } from '../actions/attempt';
import { failureOf, type TFailure } from '../app/client';
import { useDesk } from '../app/desk';
import { clock, dateOf } from '../app/times';
import { fill, useWords } from '../app/words';
import { words } from '../messages/companion-services';
import { Button } from '../ui';

import './connections.css';
import './companion-services.css';

export function CompanionServicesSetting() {
  const t = useWords(words);
  const [open, setOpen] = useState(false);
  return open ? (
    <CompanionServices />
  ) : (
    <section className="connections companion-services">
      <h2>{t.title}</h2>
      <p className="connections-intro">{t.intro}</p>
      <Button onClick={() => setOpen(true)}>{t.manage}</Button>
    </section>
  );
}

export function CompanionServices() {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const [services, setServices] = useState<ICompanionServiceView[]>();
  const [loadError, setLoadError] = useState<TFailure>();
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setServices(undefined);
    setLoadError(undefined);
    void desk.call('GET /companion-services', { signal: controller.signal }).then(
      ({ services: found }) => { if (active) setServices(found); },
      (error: unknown) => {
        if (!active) return;
        const reason = failureOf(error);
        setLoadError(reason);
        if (reason === 'signed_out') desk.signedOut();
      },
    );
    return () => { active = false; controller.abort(); };
  }, [desk.call, desk.person, desk.signedOut, revision]);

  function updated(service: ICompanionServiceView): void {
    setServices((old) => old?.map((item) => (item.id === service.id ? service : item)));
  }

  function removed(id: string): void {
    setServices((old) => old?.filter((item) => item.id !== id));
    setNotice(t.removed);
  }

  return (
    <section className="connections companion-services" aria-label={t.title}>
      <h2>{t.title}</h2>
      <p className="connections-intro">{t.intro}</p>
      <Button onClick={() => setRevision((old) => old + 1)}>{t.refresh}</Button>
      <Problem text={loadError ? `${t.loadFailed} ${explain(loadError)}` : undefined} />
      {notice ? <p className="connections-notice" role="status">{notice}</p> : null}
      {services === undefined && !loadError ? <p role="status">{t.loading}</p> : null}
      {services?.length === 0 ? <p className="connections-empty">{t.empty}</p> : null}
      {services && services.length > 0 ? (
        <div className="connections-list">
          {services.map((service) => (
            <CompanionService
              key={service.id}
              service={service}
              onUpdated={updated}
              onRemoved={removed}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function CompanionService({
  service,
  onUpdated,
  onRemoved,
}: {
  service: ICompanionServiceView;
  onUpdated: (service: ICompanionServiceView) => void;
  onRemoved: (id: string) => void;
}) {
  const desk = useDesk();
  const t = useWords(words);
  const explain = useProblemWords();
  const { busy, problem, attempt, forget } = useAttempt();
  const [enabled, setEnabled] = useState<string[]>(service.enabledTools);
  const [saved, setSaved] = useState(false);
  useEffect(() => setEnabled(service.enabledTools), [service.enabledTools]);

  const granted = new Set(service.enabledTools);
  const selected = new Set(enabled);
  const changed = granted.size !== selected.size || [...granted].some((name) => !selected.has(name));

  function toggle(name: string): void {
    setEnabled((old) => old.includes(name) ? old.filter((item) => item !== name) : [...old, name]);
    setSaved(false);
    forget();
  }

  async function save(): Promise<void> {
    const allowed = service.tools.map(({ name }) => name).filter((name) => selected.has(name));
    const answer = await attempt(() => desk.call('PATCH /companion-services/:id', {
      params: [service.id], body: { enabledTools: allowed },
    }));
    if (!answer) return;
    onUpdated(answer.service);
    setSaved(true);
  }

  async function remove(): Promise<void> {
    const answer = await attempt(() => desk.call('DELETE /companion-services/:id', {
      params: [service.id],
    }));
    if (answer) onRemoved(service.id);
  }

  return (
    <article className="connection-card card" aria-label={service.alias}>
      <div className="connection-heading">
        <div>
          <h3>{service.displayName}</h3>
          <p className="connection-method">{t.method}</p>
        </div>
        <span className="connection-state">
          {service.state === 'responded' ? t.responded : t.discovered}
        </span>
      </div>
      <p className="connection-destination">{fill(t.device, { name: service.companionName })}</p>
      {service.companionLastSeenAt ? (
        <p className="connection-note">
          {fill(t.lastContact, {
            date: `${dateOf(service.companionLastSeenAt, desk.profile.zone)} ${clock(service.companionLastSeenAt, desk.profile.zone)}`,
          })}
        </p>
      ) : null}
      <p className="connection-destination companion-digest">
        {fill(t.digest, { digest: service.manifestDigest })}
      </p>
      <fieldset className="connection-tools">
        <legend>{t.tools}</legend>
        <p className="connection-note">{t.toolFromComputer}</p>
        {service.tools.length === 0 ? <p>{t.noTools}</p> : null}
        {service.tools.map((tool) => (
          <label className="connection-tool" key={tool.name}>
            <input
              type="checkbox"
              checked={selected.has(tool.name)}
              disabled={busy}
              onChange={() => toggle(tool.name)}
            />
            <span>
              <strong>{tool.name}</strong>
              {tool.description ? <small>{tool.description}</small> : null}
            </span>
          </label>
        ))}
      </fieldset>
      {enabled.length === 0 && service.tools.length > 0 ? (
        <p className="connection-note">{t.noneEnabled}</p>
      ) : null}
      <p className="connection-note">{t.approval}</p>
      <p className="connection-note">{fill(t.run, { name: service.companionName })}</p>
      {service.enabledTools.length > 0 ? (
        <div className="connection-use">
          <p>{t.use}</p>
          <code>{`@${service.alias} ${t.example}`}</code>
          <p>{t.localSeparate}</p>
        </div>
      ) : null}
      <div className="actions">
        <Button kind="main" disabled={!changed || busy} onClick={() => void save()}>{t.save}</Button>
        <Button kind="danger" disabled={busy} onClick={() => void remove()}>{t.remove}</Button>
      </div>
      {saved ? <p className="connections-notice" role="status">{t.saved}</p> : null}
      <Problem text={problem ? fill(t.failure, { why: explain(problem) }) : undefined} />
    </article>
  );
}
