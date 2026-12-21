import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';
import esbuild from 'esbuild';
import * as espree from 'espree';

/**
 * TypeScript 7.0 + TSX ESLint Parser Adapter using already-installed `esbuild` + `espree`.
 * Note: TypeScript 7.0 (`@typescript/native-preview`) removed the legacy JS `ts.SyntaxKind` API
 * required by `@typescript-eslint/parser`. Stripping TS type annotations synchronously via esbuild
 * (while preserving JSX and ESNext module syntax) allows ESLint to perform genuine AST analysis
 * across all `.ts` and `.tsx` files without adding external packages.
 */
const tsEsbuildEspreeParser = {
  meta: {
    name: 'ultron-esbuild-espree-ts-parser',
    version: '1.0.0',
  },
  parseForESLint(code, options = {}) {
    const filePath = typeof options.filePath === 'string' ? options.filePath : 'file.tsx';
    const loader = filePath.endsWith('.tsx') ? 'tsx' : 'ts';
    const transformed = esbuild.transformSync(code, {
      loader,
      jsx: 'preserve',
      format: 'esm',
      target: 'esnext',
      sourcemap: false,
      legalComments: 'inline',
    });

    // esbuild transpiles TypeScript `enum` declarations into `var EnumName = /* @__PURE__ */ ...`
    // Convert only esbuild's synthetic @__PURE__ enum IIFE binding to `const` so real `var` usage is still flagged by `no-var`.
    const normalizedCode = transformed.code.replace(
      /\bvar\s+([A-Za-z_$][\w$]*)\s*=\s*\/\*\s*@__PURE__\s*\*\//g,
      'const $1 = /* @__PURE__ */',
    );

    const ast = espree.parse(normalizedCode, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: {
        jsx: true,
      },
      loc: true,
      range: true,
      raw: true,
      tokens: true,
      comment: true,
    });

    return {
      ast,
      services: {},
      scopeManager: null,
      visitorKeys: espree.VisitorKeys,
    };
  },
};

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
  {
    files: ['src/**/*.{ts,tsx}', 'server.ts', 'server/**/*.ts', 'tests/**/*.ts'],
    languageOptions: {
      parser: tsEsbuildEspreeParser,
      ecmaVersion: 'latest',
      sourceType: 'module',
    },
    rules: {
      'no-debugger': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-constant-binary-expression': 'error',
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-self-compare': 'error',
      'no-unreachable': 'error',
      'no-unsafe-finally': 'error',
      'no-var': 'error',
      'prefer-const': 'error',
    },
  },
];



