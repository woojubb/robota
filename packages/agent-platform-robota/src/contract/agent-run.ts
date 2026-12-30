/** What `agent.run@1` takes and gives: shared by the capability, its executors and its callers. */

/**
 * An agent run: the model reasons, calls tools, reads their results and goes on until it answers. Two
 * kinds of tools: the caller's own functions, which the run waits (`requires_action`) for the caller's
 * server to run and answer, and the tools of remote MCP servers the caller names, which the executor
 * calls itself (or, for a tool that needs approval, after the caller approves each call). An MCP
 * server is either one of the project's `mcp` connections, named in `connections`, or given inline.
 * With `web` the executor also lets the agent search the web and read pages.
 * A unit is one token, summed over every model call of the run.
 */
export const AGENT_RUN = 'agent.run@1';
export const MAX_RUN_INPUT_CHARS = 32_768;
export const MAX_RUN_INSTRUCTIONS_CHARS = 16_384;
export const MAX_HISTORY_MESSAGES = 100;
/** Of all its messages together. */
export const MAX_HISTORY_CHARS = 32_768;
export const MAX_TOOLS = 32;
export const MAX_TOOL_SCHEMA_CHARS = 16_384;
export const MAX_TOOL_OUTPUT_CHARS = 32_768;
export const MAX_MODEL_CALLS = 24;
export const DEFAULT_MODEL_CALLS = 12;
export const MAX_RUN_OUTPUT_TOKENS = 4_096;
export const MAX_MCP_SERVERS = 5;
export const DEFAULT_WEB_SEARCHES = 3;
export const MAX_WEB_SEARCHES = 8;
export const DEFAULT_WEB_PAGES = 2;
export const MAX_WEB_PAGES = 5;
export const MAX_WITHHELD_WORDS = 600;
export const MAX_WITHHELD_WORD_CHARS = 64;
export const MAX_DECLINE_REASON_CHARS = 500;

/** The web tools' names, as the agent calls them and the steps show them. */
export const WEB_SEARCH = 'web_search';
export const READ_PAGE = 'read_page';
export const BROWSER_OPEN = 'browser_open';
export const BROWSER_FOLLOW = 'browser_follow';
export const BROWSER_SCROLL = 'browser_scroll';
export const BROWSER_SEARCH = 'browser_search';
export const BROWSER_CLICK = 'browser_click';
export const BROWSER_TOOL_NAMES: readonly string[] = [
  BROWSER_OPEN,
  BROWSER_FOLLOW,
  BROWSER_SCROLL,
  BROWSER_SEARCH,
  BROWSER_CLICK,
];
export const MAX_BROWSER_JPEG_CHARS = 16_384;
export const WEATHER_OBSERVATION = 'weather_observation';
export const WEATHER_FORECAST = 'weather_forecast';
export const DAILY_FORTUNE = 'daily_fortune';
export const AGENT_PROFILE_KIND = 'agent-profile';

/** Fixed public areas. No address, precise position or free text reaches a weather service. */
export const FORECAST_CITIES = [
  'seoul',
  'busan',
  'incheon',
  'daegu',
  'daejeon',
  'gwangju',
  'ulsan',
  'sejong',
  'suwon',
  'jeju',
  'gangneung',
  'chuncheon',
  'cheongju',
  'jeonju',
  'pohang',
  'changwon',
  'goyang',
  'seongnam',
  'yongin',
  'cheonan',
  'yeosu',
  'mokpo',
  'gyeongju',
  'sokcho',
] as const;

export interface IAgentBuiltins {
  /** City observations and forecasts available on this host. Shares an operator search budget. Member grants keep a separate weather allowance. */
  weather?: boolean;
  /** A local reading for entertainment. No personal details or network access. */
  dailyFortune?: boolean;
  /** IANA time zone for today's reading. Defaults to Asia/Seoul. */
  timeZone?: string;
}

export interface IAgentTool {
  name: string;
  description: string;
  /**
   * A JSON Schema object describing the tool's arguments. One with a part that no model could be told of
   * is refused, so a tool that was taken is always offered.
   */
  parameters: Record<string, unknown>;
}

/** Something a person or the agent said before this run, as the caller keeps it. */
export interface IAgentRunMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * Which calls on an MCP server wait for the caller's approval, judged from what the server declares about
 * each tool: `destructive` (the default) asks for tools that may destroy or overwrite, `changes` for every
 * tool not declared read-only, `always` for every call and `never` for none. A tool that declares nothing
 * counts as one that changes and may destroy, as MCP defines it.
 */
export const APPROVAL_MODES = ['destructive', 'changes', 'always', 'never'] as const;
export type TApprovalMode = (typeof APPROVAL_MODES)[number];

/**
 * A remote MCP server (Streamable HTTP) whose tools the agent may use. `headers` carry its credential;
 * they are stored with the run and never shown. The agent sees each tool as `<name>__<tool>`.
 */
export interface IAgentMcpServer {
  name: string;
  url: string;
  headers?: Record<string, string>;
  /** Only these of the server's tools; all of them when absent. */
  allowedTools?: string[];
  requireApproval?: TApprovalMode;
  /** Tools that always wait for approval, whatever the mode and the server's declarations. */
  requireApprovalFor?: string[];
  /** Tools that never wait for approval, whatever the mode and the server's declarations. */
  skipApprovalFor?: string[];
}

/** What the agent may look up. Both numbers hold for the whole run, waits included; 0 leaves one out. */
export interface IAgentRunWeb {
  searches?: number;
  pages?: number;
  /** Explicitly permit read-only browser views, sharing the page limit. Off by default. */
  browser?: boolean;
  /** Pin public page rendering to an explicitly enabled test host for this run. */
  browserHost?: 'test';
  /** Let the model inspect public screenshots and select visible controls in this run only. */
  browserVision?: boolean;
  /** Compare the public source and result once immediately after a successful visual click. */
  compareClick?: boolean;
  /**
   * Words that must not leave with a search, such as the person's name and address. A search that holds
   * one, an email address or a phone number is not sent, and the agent is told so. "Kim" is not in
   * "kimchi": only a script that does not show where a name ends, such as Korean, is searched inside
   * longer words.
   */
  withhold?: string[];
}

export interface IAgentRunRequest {
  input: string;
  /** One approved screenshot for a fresh operator run with maxModelCalls: 1, no tools or history. */
  visualInput?: IBrowserCapture;
  instructions?: string;
  /**
   * What was said before `input`, in order, whoever began. With `previousRunId` it is what was said
   * since that run.
   */
  history?: IAgentRunMessage[];
  tools?: IAgentTool[];
  mcpServers?: IAgentMcpServer[];
  /** The project's `mcp` connections this run may use, by name; their credentials stay in the project. */
  connections?: string[];
  web?: IAgentRunWeb;
  /** Inline tool selection or the name of a saved project profile, never both. */
  builtins?: IAgentBuiltins;
  agentProfile?: string;
  model?: string;
  /** The most model calls this run may make; each answer to a tool call costs one more. */
  maxModelCalls?: number;
  /** The most tokens one model call may write. */
  maxOutputTokens?: number;
}

/**
 * A call the run asks its caller about: run a function tool and answer with its output, or, for an MCP
 * tool on a server that requires approval (`server` is set), answer whether to make the call.
 */
export interface IAgentToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  server?: string;
}

/** What a waiting agent run asks: run these tools and answer with their results. */
export interface IAgentRunAction {
  toolCalls: IAgentToolCall[];
}

/** What a function tool gave. */
export interface IAgentToolOutput<TOutput = unknown> {
  toolCallId: string;
  /** Text, or any JSON value, which the agent reads as JSON. */
  output: TOutput;
  /** The tool failed; the output says why, and the agent may try another way. */
  isError?: boolean;
}

/** The decision on an MCP call that waits for approval. */
export interface IAgentToolDecision {
  toolCallId: string;
  approve: boolean;
  /** Why a call was declined, which the agent reads; only with `approve: false`. */
  reason?: string;
}

/** The answer to one asked call. */
export type IAgentToolResult = IAgentToolOutput | IAgentToolDecision;

/** The caller's answer: one result for every tool call the run asked, by id. */
export interface IAgentRunAnswer {
  toolResults: IAgentToolResult[];
}

/** A page a step's result came from, for the caller to show. */
export interface IWebSource {
  title: string;
  url: string;
}

/** A bounded viewport. Raw base64 JPEG, never a data URL. */
export interface IBrowserCapture {
  jpeg: string;
  width: number;
  height: number;
}

/** The public record of a run, appended while it works. */
export type TAgentStep =
  | { type: 'message'; text: string }
  | {
      type: 'tool_call';
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      /** The MCP server whose tool it is; absent for the caller's function tools. */
      server?: string;
    }
  | {
      type: 'tool_result';
      id: string;
      name: string;
      output: string;
      isError?: boolean;
      server?: string;
      /** Attribution for web lookups and city weather reports. */
      sources?: IWebSource[];
      /** Present only on successful views returned by the host's browser. */
      capture?: IBrowserCapture;
    };

export interface IAgentRunResult {
  /**
   * Everything the agent said in this run, in order, a blank line between texts: also what it wrote
   * beside its tool calls. Each text alone is a `message` step.
   */
  output: string;
  /** Model calls this run made. */
  modelCalls: number;
  /** True when the last text reached `maxOutputTokens` and stops there; absent when it is whole. */
  cut?: boolean;
}

/** A tool output as the agent reads it: text as is, anything else as JSON. */
export function outputText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}
