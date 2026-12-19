/**
 * The library of this agent: the shared wiki, kept to this agent's check and refusing in this agent's
 * errors, and the one way in for facts that connectors read.
 */
import { containsSensitiveMemoryContent } from '@robota-sdk/agent-framework';
import { KnowledgeWiki as Wiki, carriesSecretValue } from '@robota-sdk/knowledge-wiki';

import { RefusedError } from '../base/kernel/refused.js';

import type {
  IKnowledgeWikiOptions,
  IRememberInput,
  IRememberResult,
  TClaimOrigin,
} from '@robota-sdk/knowledge-wiki';

export class SensitiveContentRefusedError extends RefusedError {
  constructor(reason: string) {
    super(reason, 422);
    this.name = 'SensitiveContentRefusedError';
  }
}

const CONNECTOR_ORIGINS: ReadonlySet<TClaimOrigin> = new Set(['mail', 'peer', 'tool']);

export class KnowledgeWiki extends Wiki {
  constructor(options: Omit<IKnowledgeWikiOptions, 'refuses' | 'refusal'>) {
    super({
      ...options,
      refuses: (text) => containsSensitiveMemoryContent(text) || carriesSecretValue(text),
      refusal: (kind, reason) =>
        kind === 'secret' ? new SensitiveContentRefusedError(reason) : new RefusedError(reason),
    });
  }

  /**
   * File a fact through the validated connector adapter. This path only accepts connector provenance
   * and checks for secret values, so security vocabulary in an external fact is not refused. It is
   * deliberately not exposed through the model-facing wiki tool; that path remains strict.
   */
  async rememberConnectorFact(raw: IRememberInput): Promise<IRememberResult> {
    const reference = raw.source.reference?.trim();
    if (
      !CONNECTOR_ORIGINS.has(raw.source.origin) ||
      reference === undefined ||
      !reference.startsWith('connector:') ||
      reference.length <= 'connector:'.length
    ) {
      throw new Error('A connector fact needs a connector origin and reference');
    }
    return this.file(raw, carriesSecretValue);
  }
}
