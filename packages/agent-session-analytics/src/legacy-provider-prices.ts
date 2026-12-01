/** Historical USD rates per million tokens for stored calls that predate per-call pricing. */
const legacyPrices: Readonly<Record<string, readonly [input: number, output: number]>> = {
  'claude-opus-4-7': [15, 75],
  'claude-opus-4-5': [15, 75],
  'claude-sonnet-4-6': [3, 15],
  'claude-sonnet-4-5': [3, 15],
  'claude-haiku-4-5': [0.8, 4],
  'claude-3-5-sonnet-20241022': [3, 15],
  'claude-3-5-haiku-20241022': [0.8, 4],
  'claude-3-opus-20240229': [15, 75],
  'gpt-4o': [2.5, 10],
  'gpt-4o-mini': [0.15, 0.6],
  o1: [15, 60],
  'o1-mini': [3, 12],
  o3: [10, 40],
  'o3-mini': [1.1, 4.4],
  'deepseek-chat': [0.14, 0.28],
  'deepseek-reasoner': [0.55, 2.19],
  'gemini-2.0-flash': [0.1, 0.4],
  'gemini-2.0-flash-thinking': [0.35, 3.5],
  'gemini-1.5-pro': [1.25, 5],
  'gemini-1.5-flash': [0.075, 0.3],
};

export function estimateLegacyExactModelCost(
  modelId: string,
  inputTokens: number,
  outputTokens: number,
): number | undefined {
  const price = Object.hasOwn(legacyPrices, modelId) ? legacyPrices[modelId] : undefined;
  return price && (inputTokens * price[0] + outputTokens * price[1]) / 1_000_000;
}
