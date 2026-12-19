import type { ICapability } from '../../domain/capability.js';
import { DomainError } from '../../kernel/errors.js';
import type { ICapabilityOffer } from '../ports.js';

/** The capabilities a gateway offers, each with whether it can run now. */
export class CapabilityRegistry {
  private readonly byId = new Map<string, ICapabilityOffer>();

  constructor(offers: ICapabilityOffer[]) {
    for (const offer of offers) {
      if (this.byId.has(offer.capability.id))
        throw new Error(`Capability ${offer.capability.id} is offered twice`);
      this.byId.set(offer.capability.id, offer);
    }
  }

  /** The capability behind an id if it can run now; an unknown id and an unavailable one are distinct refusals. */
  requireAvailable(id: string): ICapability {
    const capability = this.requireKnown(id);
    const offer = this.byId.get(id);
    if (!offer?.isAvailable()) {
      throw new DomainError(
        'capability_unavailable',
        `Capability ${id} cannot run on this server now`,
      );
    }
    return capability;
  }

  /** Its normalizer remains usable for ownership proof while execution is unavailable. */
  requireKnown(id: string): ICapability {
    const offer = this.byId.get(id);
    if (!offer) throw new DomainError('invalid_request', `Unknown capability ${id}`);
    return offer.capability;
  }

  list(): ICapabilityOffer[] {
    return [...this.byId.values()];
  }
}
