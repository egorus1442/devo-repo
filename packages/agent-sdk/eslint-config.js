// Правила ТЗ 1.3 для агентов. Используются в eslint.config.js шаблона и в `office-agent validate`.
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

const NETWORK_MODULES = ['axios', 'node-fetch', 'got', 'undici', 'http', 'https', 'node:http', 'node:https', 'net', 'node:net', 'child_process', 'node:child_process'];

// В ui/ разрешены react, react-dom, относительные импорты и @office/office-ui; CSS запрещён.
const UI_ALLOWED = String.raw`^(?!(@office/office-ui|react|react/.+|react-dom|react-dom/.+|\.{1,2}(/.+)?)$).+`;

export default [
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.data/**', '**/.office-cache/**'] },
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      parserOptions: { sourceType: 'module', ecmaFeatures: { jsx: true } },
    },
    plugins: { '@typescript-eslint': tseslint },
    rules: {
      ...tseslint.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    rules: {
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'Прямой fetch из агента запрещён: LLM — через ctx.llm, внешние API — через ctx.tools.fetch.' },
        { name: 'XMLHttpRequest', message: 'Сеть из агента запрещена.' },
        { name: 'WebSocket', message: 'Сеть из агента запрещена.' },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'process', property: 'env', message: 'Ключи и настройки — только через ctx.secrets.' },
        { object: 'globalThis', property: 'fetch', message: 'Сеть из агента запрещена.' },
        { object: 'global', property: 'fetch', message: 'Сеть из агента запрещена.' },
      ],
      'no-restricted-imports': [
        'error',
        { paths: NETWORK_MODULES.map((name) => ({ name, message: 'Сетевые модули в агентах запрещены.' })) },
      ],
    },
  },
  {
    files: ['ui/**/*.ts', 'ui/**/*.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: UI_ALLOWED, message: 'В ui/ разрешены только импорты из @office/office-ui (и react).' },
            { regex: String.raw`\.(css|scss|sass|less)(\?.*)?$`, message: 'Свои CSS-файлы в ui/ запрещены.' },
          ],
        },
      ],
    },
  },
];
