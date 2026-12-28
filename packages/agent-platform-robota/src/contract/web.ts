import { READ_PAGE, WEB_SEARCH, type IAgentTool } from './agent-run.js';

export const MAX_QUERY_CHARS = 256;

const searchTool = (most: number): IAgentTool => ({
  name: WEB_SEARCH,
  description: `Find sources and excerpts for current public facts or information you need to verify. Send only the public topic to the outside search service, never personal names, contact details or other private context. At most ${most} in this run.`,
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: `What to look for, one line of at most ${MAX_QUERY_CHARS} characters`,
      },
    },
    required: ['query'],
  },
});

const pageTool = (most: number): IAgentTool => ({
  name: READ_PAGE,
  description: `Read the text of a web page. It opens only an address that ${WEB_SEARCH} returned in this run or that the person wrote, exactly as it stands there. At most ${most} in this run.`,
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: 'The address of the page' } },
    required: ['url'],
  },
});

/** The same tool descriptions and limits for the executor and callers playing a lookup locally. */
export function webLookupTools(bounds: { searches: number; pages: number }): IAgentTool[] {
  return [
    ...(bounds.searches > 0 ? [searchTool(bounds.searches)] : []),
    ...(bounds.pages > 0 ? [pageTool(bounds.pages)] : []),
  ];
}
