/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // ==========================================================
    // General monorepo rules
    // ==========================================================
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Circular dependencies detected. Cross-package cycles are critical; ' +
        'intra-package cycles should be refactored over time.',
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: 'no-packages-to-apps',
      severity: 'error',
      comment: 'Packages must not import from apps',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },

    // ==========================================================
    // agent-provider: importing one vendor subpath never loads another vendor
    // ==========================================================
    {
      name: 'provider-vendors-are-isolated',
      severity: 'error',
      comment:
        'A vendor subpath of agent-provider imports only itself and the OpenAI-compatible base, so a ' +
        'consumer that imports one vendor never bundles another. builtin composes the others.',
      from: {
        path: '^packages/agent-provider/src/([^/]+)/',
        pathNot: '^packages/agent-provider/src/(builtin|google)/',
      },
      to: {
        path: '^packages/agent-provider/src/[^/]+/',
        pathNot: '^packages/agent-provider/src/($1|openai-compatible)/',
      },
    },
    {
      name: 'provider-own-sdk-vendors-take-no-base',
      severity: 'error',
      comment:
        'A vendor on its own SDK never loads the OpenAI-compatible base or the SDK behind it; ' +
        'google is the alias of gemini.',
      from: { path: '^packages/agent-provider/src/(anthropic|bytedance|gemini|google)/' },
      to: {
        path: '^packages/agent-provider/src/[^/]+/',
        pathNot: '^packages/agent-provider/src/($1|gemini)/',
      },
    },

    // ==========================================================
    // Secure conversations
    // ==========================================================
    {
      name: 'user-read-request-mint',
      severity: 'error',
      comment:
        'Only a read the person started may ask for the passphrase, and only the terminal UI action ' +
        'modules listed here may say so: nothing else imports the mint, so no command or tool the ' +
        'model can run can open the prompt. A new importer is a reviewed edit of this list.',
      from: {
        pathNot: '^packages/agent-ui-terminal/src/hooks/(useForkAttach|useFollowHistory)\\.ts$',
      },
      to: { path: '^packages/agent-ui-terminal/src/key-custody/user-read-request-mint\\.ts$' },
    },
    {
      name: 'user-read-request-record',
      severity: 'error',
      comment:
        'The record of minted requests is the runtime check behind the mint rule: only the mint adds ' +
        'to it and only the port guard reads it, so nothing else can make a request the holder accepts.',
      from: {
        pathNot:
          '^packages/agent-ui-terminal/src/key-custody/(user-read-request-mint|key-custody-port)\\.ts$',
      },
      to: { path: '^packages/agent-ui-terminal/src/key-custody/minted-read-requests\\.ts$' },
    },
  ],
  options: {
    doNotFollow: {
      path: 'node_modules',
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: 'tsconfig.json',
    },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['source', 'import', 'require', 'node', 'default'],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
    exclude: {
      path: ['node_modules', '\\.test\\.', '\\.spec\\.', '__tests__', '__mocks__', 'dist/'],
    },
  },
};
