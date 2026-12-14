import type { IProviderCallStatement } from '../interfaces/provider-settlement';

interface ISettlementCollector {
  observe(statement: IProviderCallStatement): void;
  statement(): IProviderCallStatement | undefined;
}

/**
 * Collect what the adapter states for one attempt. The request is answered once, so the statement
 * the attempt ends with is the one that describes the reply it returned.
 */
export function createSettlementCollector(): ISettlementCollector {
  let stated: IProviderCallStatement | undefined;
  return {
    observe(statement): void {
      stated = statement;
    },
    statement: () => stated,
  };
}
