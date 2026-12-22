import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['packages/*/src/**/*.test.ts', 'packages/extension-kit/*.test.ts', 'apps/*/src/**/*.test.ts'],
  },
})
