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
  ],
};
