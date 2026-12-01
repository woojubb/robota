const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isPositiveCount = (value) => isCount(value) && value > 0;

function readUsage(report, { maxPromptTokens, maxOutputTokens, reservedNanoUsd }) {
  if (typeof report !== 'object' || report === null) return undefined;
  const { promptTokens, outputTokens, cacheReadTokens, cacheWriteTokens, billedNanoUsd } = report;
  if (
    !isCount(promptTokens) ||
    promptTokens > maxPromptTokens ||
    !isCount(outputTokens) ||
    outputTokens > maxOutputTokens ||
    (cacheReadTokens !== undefined && !isCount(cacheReadTokens)) ||
    (cacheWriteTokens !== undefined && !isCount(cacheWriteTokens)) ||
    (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0) > promptTokens ||
    (billedNanoUsd !== undefined && (!isCount(billedNanoUsd) || billedNanoUsd > reservedNanoUsd))
  ) {
    return undefined;
  }
  return {
    promptTokens,
    outputTokens,
    ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
    ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
    ...(billedNanoUsd === undefined ? {} : { billedNanoUsd }),
  };
}

/**
 * The adapter supplies bounds verified for one pinned provider route and model. The prompt limit
 * includes all billable input (including provider-added tokens) and each rate is rounded up in
 * nano-USD per token across every enabled tier, cache operation and output type. Use only a route
 * whose charges are covered by those rates. The adapter must reject unbounded request features
 * and forward the admitted output limit on exactly one physical send, with no redirects or retries.
 * A transport retry goes through admission again. Every send consumes its full reservation even
 * when the reply is cheap, missing or ambiguous.
 */
export function createCliReplaySpendGuard({
  ceilingNanoUsd,
  model,
  maxPromptTokens,
  maxOutputTokens,
  maxPromptNanoUsdPerToken,
  maxOutputNanoUsdPerToken,
}) {
  if (
    typeof model !== 'string' ||
    model.length === 0 ||
    ![
      ceilingNanoUsd,
      maxPromptTokens,
      maxOutputTokens,
      maxPromptNanoUsdPerToken,
      maxOutputNanoUsdPerToken,
    ].every(isPositiveCount) ||
    !Number.isSafeInteger(
      maxPromptTokens * maxPromptNanoUsdPerToken + maxOutputTokens * maxOutputNanoUsdPerToken,
    )
  ) {
    throw new Error('Missing or invalid hard bounds for replay spending.');
  }
  const attempts = [];
  let reservedNanoUsd = 0;
  let violated = false;

  return {
    async attempt(request, send) {
      if (violated) return { status: 'refused', reason: 'bound-violated' };
      const limit = request?.maxOutputTokens;
      if (request?.model !== model || !isPositiveCount(limit) || limit > maxOutputTokens) {
        return { status: 'refused', reason: 'unbounded-request' };
      }
      const reservation =
        maxPromptTokens * maxPromptNanoUsdPerToken + limit * maxOutputNanoUsdPerToken;
      if (reservation > ceilingNanoUsd - reservedNanoUsd) {
        return { status: 'refused', reason: 'ceiling-reached' };
      }

      reservedNanoUsd += reservation;
      const record = {
        attempt: attempts.length + 1,
        status: 'pending',
        maxPromptTokens,
        maxOutputTokens: limit,
        reservedNanoUsd: reservation,
      };
      attempts.push(record);

      try {
        const report = await send(Object.freeze({ model, maxOutputTokens: limit }));
        if (report === undefined) {
          record.status = 'unknown';
        } else {
          const usage = readUsage(report, record);
          if (usage === undefined) {
            violated = true;
            record.status = 'bound-violated';
          } else {
            record.status = 'reported';
            Object.assign(record, usage);
          }
        }
      } catch {
        record.status = 'unknown';
      }
      return { ...record };
    },
    snapshot: () => ({
      ceilingNanoUsd,
      reservedNanoUsd,
      attempts: attempts.map((record) => ({ ...record })),
    }),
  };
}
