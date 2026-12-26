/**
 * The conversation store constructors the framework exports. They are named once because the
 * framework serves them from its Node entry; a name restricted on one entry alone would let the
 * other carry it past the rule.
 */
const FRAMEWORK_STORE_CONSTRUCTORS = [
  'createUserSessionStore',
  'createProjectSessionStore',
  'createNodeHostSessionStore',
  'WorkspaceProjectSessionStore',
  'createUserPromptHistoryFile',
  'WorkspaceSessionLogSink',
  'WorkspaceSessionLogSource',
  'createSubagentLogger',
  'createNodeToolResultSpillStore',
  'EditCheckpointStore',
  'createDirectoryEditCheckpointState',
];

const COMMON_SYNTAX = [
  {
    selector: "AwaitExpression[argument.type='ImportExpression']",
    message:
      "❌ PROHIBITED: Dynamic imports with 'await import()' are forbidden. Use standard top-level imports at the beginning of the file instead.",
  },
  {
    selector: 'ImportExpression',
    message:
      "❌ PROHIBITED: Dynamic imports with 'import()' are forbidden except for truly conditional optional modules. Use standard top-level imports at the beginning of the file instead.",
  },
  {
    selector:
      "CallExpression[callee.property.name='emit'][callee.object.name='eventService'][arguments.0.type='Literal']",
    message:
      '❌ PROHIBITED: Hardcoded event name in eventService.emit(). Import event constants from the owning module.',
  },
  {
    selector:
      "CallExpression[callee.property.name='emit'][callee.object.property.name='eventService'][arguments.0.type='Literal']",
    message:
      '❌ PROHIBITED: Hardcoded event name in this.eventService.emit(). Import event constants from the owning module.',
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(on|once|off)$/][callee.object.name='eventService'][arguments.0.type='Literal']",
    message:
      '❌ PROHIBITED: Hardcoded event name in eventService subscription. Import event constants from the owning module.',
  },
  {
    selector:
      "CallExpression[callee.property.name=/^(on|once|off)$/][callee.object.property.name='eventService'][arguments.0.type='Literal']",
    message:
      '❌ PROHIBITED: Hardcoded event name in this.eventService subscription. Import event constants from the owning module.',
  },
];
const LEGACY_EFFECT_SYNTAX = [
  { selector: "Identifier[name='TCommandEffect']", message: 'The legacy command effect type is gone.' },
  { selector: 'Literal[value=/tui-requested/]', message: 'The legacy TUI request event is gone.' },
  { selector: 'TemplateElement[value.raw=/tui-requested/]', message: 'The legacy TUI request event is gone.' },
  {
    selector: ":matches(Property, TSPropertySignature, PropertyDefinition[typeAnnotation])[key.name='effects']",
    message: 'The legacy command effects property is gone.',
  },
  {
    selector: ":matches(Property, TSPropertySignature, PropertyDefinition[typeAnnotation])[key.value='effects']",
    message: 'The legacy command effects property is gone.',
  },
];
const BARE_BUNDLE_SYNTAX = {
  selector: "NewExpression[callee.name='BundlePluginLoader']",
  message: 'Construct the bundle plugin loader through the host composition root.',
};

const CLOCK_READING =
  "CallExpression:matches([callee.object.name=/^(Date|performance)$/][callee.property.name='now'], [callee.object.name='process'][callee.property.name='hrtime'], [callee.object.property.name='hrtime'])";
const REAL_TIME_MESSAGE =
  'A test must not assert on real time: it then depends on the speed of the machine. Follow an event, or a clock the test controls.';
/**
 * For the test files the override below names. Refuses `expect(...)` with a reading of
 * `Date.now()`, `performance.now()` or `process.hrtime` in its argument, and a "less than" or
 * "greater than" assertion on a variable with one of the names below that the same block, or one
 * around it, declares as a difference with such a reading in it; other spellings pass. A selector
 * cannot compare two names, so each name gets its own.
 */
const REAL_TIME_ASSERTION_SYNTAX = [
  `CallExpression[callee.name='expect'] ${CLOCK_READING}`,
  ...['elapsed', 'elapsedMs', 'duration', 'durationMs', 'took'].map(
    (name) =>
      `BlockStatement:has(> VariableDeclaration:has(> VariableDeclarator[id.name='${name}'][init.operator='-']:has(${CLOCK_READING}))) CallExpression[callee.property.name=/^toBe(Less|Greater)Than(OrEqual)?$/] CallExpression[callee.name='expect'] > Identifier[name='${name}']`,
  ),
].map((selector) => ({ selector, message: REAL_TIME_MESSAGE }));

/** Single ESLint config for the monorepo. Packages inherit it; only apps with a different product type override it. */
module.exports = {
  root: true,
  env: {
    browser: true,
    es2021: true,
    node: true,
  },
  extends: ['eslint:recommended'],
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint', 'eslint-comments', 'jsx-a11y'],
  globals: {
    NodeJS: 'readonly',
  },
  rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/no-wrapper-object-types': 'warn',
    '@typescript-eslint/no-unsafe-function-type': 'warn',
    '@typescript-eslint/no-unused-vars': [
      'error',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        ignoreRestSiblings: true,
        destructuredArrayIgnorePattern: '^_',
      },
    ],
    'no-unused-vars': 'off',
    'no-dupe-class-members': 'off',
    '@typescript-eslint/no-dupe-class-members': 'error',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
    '@typescript-eslint/ban-ts-comment': 'error',
    'no-useless-catch': 'warn',
    'no-console': 'error',
    'no-redeclare': 'error',
    'no-case-declarations': 'off',
    'no-restricted-syntax': ['error', ...COMMON_SYNTAX],
    '@typescript-eslint/no-require-imports': 'error',
    'no-param-reassign': [
      'error',
      {
        props: false,
      },
    ],
    '@typescript-eslint/consistent-type-imports': [
      'error',
      {
        prefer: 'type-imports',
        fixStyle: 'separate-type-imports',
        disallowTypeAnnotations: false,
      },
    ],
  },
  overrides: [
    {
      files: ['**/*.ts', '**/*.tsx'],
      rules: {
        'no-undef': 'off',
      },
    },
    {
      files: ['packages/*/src/**/*', 'apps/*/src/**/*'],
      rules: {
        'eslint-comments/no-restricted-disable': [
          'error',
          '@typescript-eslint/no-explicit-any',
          '@typescript-eslint/no-wrapper-object-types',
          '@typescript-eslint/no-unsafe-function-type',
        ],
      },
    },
    {
      files: ['apps/**/*'],
      rules: {
        'no-console': 'off',
        'no-restricted-syntax': 'off',
        '@typescript-eslint/no-unused-vars': [
          'warn',
          {
            argsIgnorePattern: '^_',
            varsIgnorePattern: '^_',
            ignoreRestSiblings: true,
            destructuredArrayIgnorePattern: '^_',
          },
        ],
        'no-unused-vars': 'off',
      },
    },
    {
      files: ['apps/examples/**/*', 'examples/**/*'],
      rules: {
        'no-console': 'off',
        '@typescript-eslint/no-unused-vars': [
          'warn',
          {
            argsIgnorePattern: '^_',
            varsIgnorePattern: '^_',
            ignoreRestSiblings: true,
            destructuredArrayIgnorePattern: '^_',
          },
        ],
        'no-unused-vars': 'off',
      },
    },
    {
      files: [
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/*.spec.ts',
        '**/*.ptytest.ts',
        '**/*.bintest.ts',
        '**/*.disttest.ts',
        '**/__tests__/fixtures/**/*.{js,mjs,cjs}',
      ],
      env: {
        jest: true,
      },
      globals: {
        describe: 'readonly',
        it: 'readonly',
        expect: 'readonly',
        beforeEach: 'readonly',
        afterEach: 'readonly',
        beforeAll: 'readonly',
        afterAll: 'readonly',
        vi: 'readonly',
      },
      rules: {
        'eslint-comments/no-restricted-disable': 'off',
        '@typescript-eslint/no-unused-vars': 'off',
        'no-unused-vars': 'off',
        '@typescript-eslint/no-explicit-any': 'off',
        '@typescript-eslint/no-wrapper-object-types': 'off',
        '@typescript-eslint/no-unsafe-function-type': 'off',
        'no-console': 'warn',
        complexity: 'off',
        'max-lines': 'off',
        'max-lines-per-function': 'off',
        'no-magic-numbers': 'off',
        'no-restricted-syntax': ['error', ...REAL_TIME_ASSERTION_SYNTAX],
        '@typescript-eslint/no-require-imports': 'off',
      },
    },
    {
      files: ['apps/agent-web/**/*.{ts,tsx,js,jsx}'],
      extends: ['plugin:jsx-a11y/recommended'],
      rules: {
        'jsx-a11y/alt-text': 'warn',
        'jsx-a11y/anchor-has-content': 'warn',
        'jsx-a11y/anchor-is-valid': 'warn',
        'jsx-a11y/aria-activedescendant-has-tabindex': 'warn',
        'jsx-a11y/aria-props': 'warn',
        'jsx-a11y/aria-proptypes': 'warn',
        'jsx-a11y/aria-role': 'warn',
        'jsx-a11y/aria-unsupported-elements': 'warn',
        'jsx-a11y/autocomplete-valid': 'warn',
        'jsx-a11y/click-events-have-key-events': 'warn',
        'jsx-a11y/heading-has-content': 'warn',
        'jsx-a11y/html-has-lang': 'warn',
        'jsx-a11y/iframe-has-title': 'warn',
        'jsx-a11y/img-redundant-alt': 'warn',
        'jsx-a11y/interactive-supports-focus': 'warn',
        'jsx-a11y/label-has-associated-control': 'warn',
        'jsx-a11y/media-has-caption': 'warn',
        'jsx-a11y/mouse-events-have-key-events': 'warn',
        'jsx-a11y/no-access-key': 'warn',
        'jsx-a11y/no-autofocus': 'warn',
        'jsx-a11y/no-distracting-elements': 'warn',
        'jsx-a11y/no-interactive-element-to-noninteractive-role': 'warn',
        'jsx-a11y/no-noninteractive-element-interactions': 'warn',
        'jsx-a11y/no-noninteractive-element-to-interactive-role': 'warn',
        'jsx-a11y/no-noninteractive-tabindex': 'warn',
        'jsx-a11y/no-redundant-roles': 'warn',
        'jsx-a11y/no-static-element-interactions': 'warn',
        'jsx-a11y/role-has-required-aria-props': 'warn',
        'jsx-a11y/role-supports-aria-props': 'warn',
        'jsx-a11y/scope': 'warn',
        'jsx-a11y/tabindex-no-positive': 'warn',
      },
    },
    {
      files: ['packages/*/src/**/*.ts', 'packages/*/src/**/*.tsx'],
      excludedFiles: ['**/*.test.ts', '**/*.test.tsx', '**/__tests__/**'],
      rules: {},
    },
    {
      files: ['**/*.test.ts', '**/*.test.tsx'],
      rules: {
        '@typescript-eslint/consistent-type-imports': 'off',
      },
    },
    {
      // Only the product factory knows the process's sealing decision. A conversation store
      // (session records, session logs, the prompt history, the tool-result spill, edit checkpoints)
      // built anywhere else in a product package could write plaintext beside sealed files, so every
      // one comes from that one factory; scripts/__tests__/session-store-construction.test.mjs.
      files: [
        'packages/agent-cli/src/**/*.{ts,tsx}',
        'packages/agent-ui-terminal/src/**/*.{ts,tsx}',
        'packages/agent-product/src/**/*.{ts,tsx}',
        'apps/*/src/**/*.{ts,tsx}',
      ],
      excludedFiles: [
        'packages/agent-cli/src/product/session-stores.ts',
        'apps/personal-agent/src/base/sessions/session-stores.ts',
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/__tests__/**',
      ],
      rules: {
        '@typescript-eslint/no-restricted-imports': [
          'error',
          {
            paths: [
              {
                name: '@robota-sdk/agent-framework',
                importNames: FRAMEWORK_STORE_CONSTRUCTORS,
                allowTypeImports: true,
                message:
                  "Build conversation stores with the product's one session-stores factory (packages/agent-cli/src/product/session-stores.ts, apps/personal-agent/src/base/sessions/session-stores.ts), which states how they seal.",
              },
              {
                name: '@robota-sdk/agent-framework/node',
                importNames: FRAMEWORK_STORE_CONSTRUCTORS,
                allowTypeImports: true,
                message:
                  "Build conversation stores with the product's one session-stores factory (packages/agent-cli/src/product/session-stores.ts, apps/personal-agent/src/base/sessions/session-stores.ts), which states how they seal.",
              },
              {
                name: '@robota-sdk/agent-session/node',
                importNames: [
                  'NodeSessionStore',
                  'NodePromptHistoryFile',
                  'NodeSessionLogSink',
                  'NodeSessionLogSource',
                  'NodeToolResultSpillStore',
                  'NodeExecutionJournalStore',
                ],
                allowTypeImports: true,
                message:
                  "Build conversation stores with the product's one session-stores factory (packages/agent-cli/src/product/session-stores.ts, apps/personal-agent/src/base/sessions/session-stores.ts), which states how they seal.",
              },
            ],
          },
        ],
      },
    },
    {
      files: ['packages/**/*.ts', 'packages/**/*.tsx'],
      excludedFiles: ['**/*.d.ts'],
      parserOptions: {
        tsconfigRootDir: __dirname,
        project: [
          './packages/*/tsconfig.eslint.json',
        ],
      },
      rules: {
        '@typescript-eslint/no-floating-promises': 'error',
      },
    },
    {
      files: ['packages/*/src/**/*.{ts,tsx}'],
      excludedFiles: ['**/*.test.ts', '**/*.test.tsx', '**/*.spec.ts', '**/__tests__/**'],
      rules: {
        'no-restricted-syntax': [
          'error',
          ...COMMON_SYNTAX,
          ...LEGACY_EFFECT_SYNTAX,
          BARE_BUNDLE_SYNTAX,
        ],
      },
    },
    {
      files: ['packages/agent-framework/src/plugins/host-bundle-plugin-loader.ts'],
      rules: { 'no-restricted-syntax': ['error', ...COMMON_SYNTAX, ...LEGACY_EFFECT_SYNTAX] },
    },
    {
      files: ['apps/*/src/**/*.{ts,tsx}'],
      excludedFiles: ['**/*.test.ts', '**/*.test.tsx', '**/__tests__/**'],
      rules: { 'no-restricted-syntax': ['error', BARE_BUNDLE_SYNTAX] },
    },
  ],
  // The one list of what no lint reads. ESLint finds an ignore file only in the directory it is
  // started in, so a pattern kept there would not hold for a package's own `lint` script. Test files
  // are linted: a pattern that names them would blind the lint to them.
  ignorePatterns: [
    // Build output
    'dist/',
    'build/',
    'coverage/',
    'out/',
    '*.d.ts',
    // Tool configuration, test setup and scripts. Most of the typed rules' projects cover the sources of
    // the whole workspace, so a TypeScript file that none of them holds, such as a package's
    // `vitest.config.ts`, makes the parser build one after the other until memory runs out.
    '*.config.js',
    '*.config.mjs',
    '*.config.ts',
    'vitest.setup.ts',
    'jest.setup.js',
    'scripts/',
    '.eslintrc.cjs',
    // Documentation, the examples inside a package and product surfaces this configuration does not judge
    'docs/',
    '/packages/*/examples/',
    '/apps/agent-web/',
    '/apps/blog/src/plugins/',
  ],
};
