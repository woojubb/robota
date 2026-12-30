/** Programs the API guide shows for parts of the contract that belong to no capability. */
import { MEMBER_LIMITS } from '@robota-sdk/agent-platform/client';

/** Checks a delivery as the platform signs it; a test holds both to the kit's own verifier. */
export const WEBHOOK_CHECK_JAVASCRIPT = `// header: the robota-signature header. body: the text received, before any parsing.
export async function isFromPlatform(secret, header, body) {
  const [, time, signature] = /^t=(\\d+),v1=([\\w-]+)$/.exec(header ?? '') ?? [];
  if (!time || Math.abs(Date.now() / 1000 - Number(time)) > 300) return false;
  const bytes = (text) => new TextEncoder().encode(text);
  const hmac = { name: 'HMAC', hash: 'SHA-256' };
  const { subtle } = crypto;
  const key = await subtle.importKey('raw', bytes(secret), hmac, false, ['verify']);
  const given = Buffer.from(signature, 'base64url');
  return subtle.verify('HMAC', key, given, bytes(\`\${time}.\${body}\`));
}`;

export const WEBHOOK_CHECK_PYTHON = `import base64, hashlib, hmac, re, time

# header: the robota-signature header. body: the bytes received, before any parsing.
def is_from_platform(secret, header, body):
    match = re.fullmatch(r"t=(\\d+),v1=([\\w-]+)", header or "")
    if not match or abs(time.time() - int(match[1])) > 300:
        return False
    signed = match[1].encode() + b"." + body
    digest = hmac.new(secret.encode(), signed, hashlib.sha256).digest()
    expected = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
    return hmac.compare_digest(match[2], expected)`;

export const webhookBody = (capability: string): string => `{
  "projectId": "p_4f1c",
  "events": [
    {
      "seq": 1042,
      "at": "2026-12-19T09:30:12.000Z",
      "type": "run.finished",
      "projectId": "p_4f1c",
      "runId": "run-0001",
      "capability": "${capability}",
      "status": "succeeded",
      "usage": {
        "units": 46,
        "detail": {},
        "status": "reported"
      }
    }
  ]
}`;

export const usageBody = (capability: string): string => `{
  "projectId": "p_4f1c",
  "day": "2026-12-19",
  "dailyUnitLimit": ${MEMBER_LIMITS.dailyUnitLimit},
  "capabilities": {
    "${capability}": { "units": 1204, "runs": 3 }
  },
  "account": {
    "dailyUnitLimit": ${MEMBER_LIMITS.dailyUnitLimit},
    "dailyRunLimit": 100,
    "capabilities": {
      "${capability}": { "units": 5310, "runs": 9 }
    }
  },
  "sharedUsedUp": []
}`;
