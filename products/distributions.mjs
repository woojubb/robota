// Workspace paths survive generated product names and npm scopes. Only local clients ship a
// workspace renderer. The local browser is an optional part of the CLI's npm distribution.
export const localClients = {
  'packages/agent-cli': { entry: 'cli-browser', destination: 'web' },
  'apps/agent-app': { entry: 'desktop', destination: 'renderer' },
};

// These keys are the service identifiers understood by the deployment workflow.
export const hostedServices = {
  platform: 'apps/agent-server',
  desk: 'apps/agent-desk',
  assistant: 'apps/assistant',
};
