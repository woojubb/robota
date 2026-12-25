import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { organizationCanonical, organizationSigningBytes } from '../index.ts';

let identity;
let key;
let now;
process.on('message', (message) => {
  if (message.kind === 'initialize') {
    identity = message.grant;
    key = createPrivateKey(message.workerKey);
    now = message.now;
    process.send({ kind: 'initialized' });
    return;
  }
  const claims = {
    version: 1,
    grantId: identity.id,
    tenant: identity.tenant,
    task: identity.task,
    actor: identity.actor,
    audience: identity.audience,
    epoch: identity.epoch,
    nonce: randomUUID(),
    notBefore: now - 100,
    expiresAt: now + 20_000,
    operation: {
      idempotencyKey: message.idempotencyKey,
      resource: identity.scopes[0].resource,
      operation: message.operation,
      environment: 'test',
      parameters: message.parameters,
    },
  };
  const call = {
    request: {
      claims,
      signature: sign(null, organizationSigningBytes('request', claims), key).toString('base64url'),
    },
    approval: message.approval,
  };
  const answer = (status, body) => process.send({ kind: 'result', status, body, request: claims });
  const lost = () => answer(503, { refused: 'transport-lost' });
  const request = httpRequest(
    message.endpoint + '/v1/apply',
    {
      // A connection of its own: a server closes an idle one after a while, perhaps under a request.
      agent: false,
      method: 'POST',
      headers: {
        host: new URL(identity.audience).host,
        'content-type': 'application/json',
      },
    },
    (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () =>
        answer(response.statusCode, JSON.parse(Buffer.concat(chunks).toString('utf8'))),
      );
      response.once('error', lost);
    },
  );
  request.once('error', lost);
  request.end(organizationCanonical(call));
});
process.send({ kind: 'ready' });
