import type { ICapability } from '../../domain/capability.js';
import { DomainError } from '../../kernel/errors.js';

export class CapabilityRegistry {
  private readonly byId = new Map<string, ICapability>();

  constructor(capabilities: ICapability[]) {
    for (const capability of capabilities) this.byId.set(capability.id, capability);
  }

  require(id: string): ICapability {
    const capability = this.byId.get(id);
    if (!capability) throw new DomainError('not_found', 'Unknown capability');
    return capability;
  }

  list(): ICapability[] {
    return [...this.byId.values()];
  }
}
