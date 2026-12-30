import {
  ProtobufLogsSerializer,
  ProtobufMetricsSerializer,
  ProtobufTraceSerializer,
} from '@opentelemetry/otlp-transformer';

import { otlpProtobufRequestHeaders } from './live-otlp-headers.js';

export type TOtlpSignal = 'traces' | 'metrics' | 'logs';

function rejected(signal: TOtlpSignal, bytes: Uint8Array): boolean {
  switch (signal) {
    case 'logs':
      return (
        (ProtobufLogsSerializer.deserializeResponse(bytes).partialSuccess?.rejectedLogRecords ??
          0) > 0
      );
    case 'metrics':
      return (
        (ProtobufMetricsSerializer.deserializeResponse(bytes).partialSuccess?.rejectedDataPoints ??
          0) > 0
      );
    case 'traces':
      return (
        (ProtobufTraceSerializer.deserializeResponse(bytes).partialSuccess?.rejectedSpans ?? 0) > 0
      );
  }
}

/** The span processor controls trace batch size. Log and metric requests have a separate byte cap. */
export async function postOtlp(
  signal: TOtlpSignal,
  endpoint: string,
  headers: Headers | undefined,
  body: Uint8Array | undefined,
): Promise<void> {
  if (!body || (signal !== 'traces' && body.byteLength > 1_048_576)) {
    throw new Error(`Invalid OTLP ${signal} payload.`);
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: otlpProtobufRequestHeaders(headers),
    body: Buffer.from(body),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (
    response.status !== 200 ||
    !response.headers.get('content-type')?.startsWith('application/x-protobuf')
  ) {
    await response.body?.cancel();
    throw new Error(`OTLP collector rejected ${signal}.`);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  if (response.body) {
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > 65_536) throw new Error('OTLP response exceeded the size limit.');
      chunks.push(chunk);
    }
  }
  if (length > 0 && rejected(signal, Buffer.concat(chunks))) {
    throw new Error(`OTLP collector partially rejected ${signal}.`);
  }
}
