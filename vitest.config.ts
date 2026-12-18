import { defineConfig } from 'vitest/config';
// Tests never use a real key or the real task queue file, whatever .env contains.
export default defineConfig({
  test: { include: ['tests/unit/**/*.test.ts'], env: { OFFICE_RESULTS_DIR: ':memory:', ENABLE_MAUSBOT_LIVE_CONTROL: 'false' } },
});
