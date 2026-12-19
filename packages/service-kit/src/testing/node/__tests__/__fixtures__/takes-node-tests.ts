import { nodeSql } from '@robota-sdk/service-kit/testing/node';

export default { fetch: () => new Response(String(nodeSql())) };
