const root = require('../../.eslintrc.cjs');
const tests = root.overrides.find((o) => o.env?.jest).files;
const disable = root.overrides.find(
  (o) => o.rules?.['eslint-comments/no-restricted-disable'],
).rules;
const kept = Object.fromEntries(
  ['no-console', 'no-restricted-syntax', '@typescript-eslint/no-unused-vars'].map((name) => [
    name,
    root.rules[name],
  ]),
);
const appSyntax = root.overrides.find(
  (o) => o.files?.includes('apps/*/src/**/*.{ts,tsx}') && o.rules?.['no-restricted-syntax'],
).rules['no-restricted-syntax'];
kept['no-restricted-syntax'] = [
  'error',
  ...kept['no-restricted-syntax'].slice(1),
  ...appSyntax.slice(1),
];
const promises = { '@typescript-eslint/no-floating-promises': 'error' };
/** This app holds code that packages/ used to hold; it keeps the rules packages/ has. */
module.exports = {
  overrides: [
    {
      files: ['src/**/*.ts', 'web/**/*.{ts,tsx}'],
      excludedFiles: [...tests, '**/*.config.ts'],
      rules: { ...kept, ...disable },
    },
    {
      files: ['src/**/*.ts'],
      parserOptions: { project: './tsconfig.json', tsconfigRootDir: __dirname },
      rules: promises,
    },
    {
      files: ['web/**/*.{ts,tsx}'],
      parserOptions: { project: './web/tsconfig.test.json', tsconfigRootDir: __dirname },
      rules: promises,
    },
    {
      // The composition root reads top to bottom: nothing is used before it is made, not even inside a
      // function that runs later, which the compiler cannot catch.
      files: ['src/compose.ts'],
      rules: { '@typescript-eslint/no-use-before-define': 'error' },
    },
  ],
};
