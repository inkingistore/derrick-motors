import { config } from './config';
import { createApp } from './app';
import { startChargingScheduler } from './services/charging/scheduler';
import { startDiscoveryScheduler } from './services/discovery/scheduler';
import { runFollowUpReminders } from './services/followup-reminders';

// Created up front so a serverless host can use it directly as the handler.
// The scheduler only runs when this file is started as a long-lived process.
const app = createApp();

if (require.main === module) {
  app.listen(config.port, () => {
    console.log(`========================================`);
    console.log(`  DERRICK Motors - AI Car Dealership`);
    console.log(`  Server running on http://localhost:${config.port}`);
    console.log(`  Admin panel at http://localhost:${config.port}/admin`);
    console.log(`  AI agent: ${config.aiProvider}`);
    console.log(`  Environment: ${config.nodeEnv}`);
    console.log(`========================================`);
  });

  // Charging data syncs on a timer; secrets stay server-side.
  startChargingScheduler();

  // Vehicle discovery syncs on its own timer. Disabled unless
  // DISCOVERY_ENABLED=true, and it never publishes or prices anything.
  startDiscoveryScheduler();

  // Local-only follow-up reminders (in-app). Dedupe prevents repeat spam.
  // Disabled on Vercel/serverless; there the /api/cron/followup-reminders endpoint can be scheduled.
  if (!process.env.VERCEL) {
    const run = () => { void runFollowUpReminders().catch((err) => console.error('[followup-reminders]', (err as Error).message)); };
    setTimeout(run, 30_000);
    setInterval(run, 5 * 60 * 1000);
  }
}

export { createApp };
export default app;