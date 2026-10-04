// ESLint flat config. Besides the usual TS rules it enforces the architecture boundaries:
// the physics (src/sim), world functions (src/world) and control logic (src/control) must stay
// renderer- and DOM-free so they can run headless under Vitest/Node.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import globals from 'globals';

const headlessRestriction = {
  'no-restricted-imports': [
    'error',
    {
      patterns: [
        { group: ['three', 'three/*'], message: 'Headless modules must not depend on three.js.' },
        { group: ['lil-gui'], message: 'Headless modules must not depend on UI libraries.' },
        { group: ['**/render/**', '**/ui/**', '**/input/**', '**/app/**'], message: 'Headless modules must not import render/ui/input/app.' },
      ],
    },
  ],
  'no-restricted-globals': ['error', 'window', 'document', 'navigator', 'requestAnimationFrame', 'localStorage'],
};

export default defineConfig(
  { ignores: ['dist/**', 'node_modules/**', 'vendor/**', 'public/**', 'data/**', 'tmp/**', 'tools/out/**', 'release/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-constant-condition': ['error', { checkLoops: false }],
    },
  },
  {
    // the desktop app's Electron main process is CommonJS
    files: ['desktop/**/*.cjs'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['src/sim/**/*.ts', 'src/world/**/*.ts', 'src/control/**/*.ts'],
    languageOptions: { globals: { ...globals.es2023 } },
    rules: headlessRestriction,
  },
);
