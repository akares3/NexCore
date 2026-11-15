import { defineConfig, type Plugin } from 'vitest/config';

function externalizeNodeSqlitePlugin(): Plugin {
  return {
    name: 'externalize-node-sqlite',
    enforce: 'pre',
    resolveId(source) {
      if (source === 'node:sqlite' || source === 'sqlite') {
        return { id: 'node:sqlite', external: true };
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [externalizeNodeSqlitePlugin()],
  ssr: {
    external: ['node:sqlite'],
  },
  test: {
    include: [
      'packages/*/test/**/*.test.ts',
      'modules/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
    ],
    environment: 'node',
    testTimeout: 15000,
  },
});
