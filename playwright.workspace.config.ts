import { defineConfig, devices } from '@playwright/test';

const port = process.env.PEEKAPLATE_WORKSPACE_PORT ?? '5174';

// Real SDK and UI, synthetic provider/API HTTP only. No real accounts or restaurant grants.
export default defineConfig({
  testDir: './tests/e2e',
  testMatch: 'owner-workspace.spec.ts',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 30_000,
  use: { trace: 'retain-on-failure' },
  projects: [{ name: 'workspace-chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `pnpm --filter @peekaplate/console exec vite --host 127.0.0.1 --port ${port} --strictPort`,
    url: `http://127.0.0.1:${port}`,
    reuseExistingServer: false,
    env: {
      VITE_OWNER_AUTH_ENABLED: 'true',
      VITE_SUPABASE_URL: 'https://auth-fixture.supabase.co',
      VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic_fixture_only',
      VITE_PUBLIC_API_URL: 'https://peekaplate-api-staging.vxkong.workers.dev',
      // Shows the #164 AI panel beside the live report; analysis HTTP is synthetic too.
      VITE_OWNER_AI_ENABLED: process.env.PEEKAPLATE_TEST_OWNER_AI ?? 'true',
    },
  },
});
