/**
 * What a started agent prints, and the moment it says that it serves. A test follows that line instead
 * of looking for it again and again, and a start that ends before it is reported with what was printed.
 */
const SERVING = /^HTTP API at (\S+) \(bearer printed once\): (\S+)\n/mu;

export interface IServingAgent {
  readonly url: string;
  readonly bearer: string;
}

export interface IAgentOutput {
  /** Takes the next piece the agent printed. */
  write(chunk: string): void;
  /** Everything printed so far. */
  text(): string;
  /** Resolves once the agent serves; rejects when `ended`, the end of the same agent, comes first. */
  serving(ended: Promise<number | null>): Promise<IServingAgent>;
}

export function followAgentOutput(): IAgentOutput {
  let printed = '';
  const { promise, resolve } = Promise.withResolvers<IServingAgent>();
  return {
    write(chunk) {
      printed += chunk;
      const line = SERVING.exec(printed);
      if (line !== null) resolve({ url: line[1]!, bearer: line[2]! });
    },
    text: () => printed,
    serving: (ended) =>
      Promise.race([
        promise,
        ended.then((code): never => {
          throw new Error(`The agent ended with ${code} before it served:\n${printed}`);
        }),
      ]),
  };
}
