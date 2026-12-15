import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'node_modules/**/*',
      'tests/**/*',
      'e2e/**/*',
      'scripts/**/*',
      'docs/**/*',
      'frontend/**/*',
      'backend/**/*',
      'server/**/*',
      'landing/**/*',
      'eslint.config.mjs',
      '*.ts',
      '*.tsx',
      '*.js',
    ],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
