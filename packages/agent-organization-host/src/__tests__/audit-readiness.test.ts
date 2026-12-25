import { expect, it } from 'vitest';
import { OrganizationAudit, organizationAuditEvent } from '../audit.js';
import { auditFixture } from './audit-fixtures.js';
import { fixture, reached } from './fixtures.js';

it('waits for a concurrent owner append to confirm its checkpoint without adopting an unconfirmed tail', async () => {
  const a = auditFixture();
  const f = fixture();
  const written = Promise.withResolvers<void>();
  const confirmation = Promise.withResolvers<void>();
  const audit = new OrganizationAudit({
    stream: a.stream,
    publicKey: a.signer.publicKey,
    scheduler: f.scheduler,
    sink: {
      read: a.sink.read,
      append: async (...args) => {
        const result = await a.sink.append(...args);
        written.resolve();
        return result;
      },
    },
    anchor: {
      load: a.anchor.load,
      compareAndSet: async (...args) => {
        await confirmation.promise;
        return a.anchor.compareAndSet(...args);
      },
    },
  });
  try {
    const recording = audit.record(organizationAuditEvent(f.request(), 'dispatch'));
    await reached(written.promise, recording);
    const readiness = audit.verify();
    // It has read the unconfirmed tail, and pauses before it looks again.
    await reached(f.scheduler.scheduled(5), readiness);
    expect(a.anchored.claims.sequence).toBe(0);
    confirmation.resolve();
    await recording;
    f.scheduler.advance(5);
    expect((await readiness).sequence).toBe(1);
  } finally {
    f.cleanup();
  }
});
