import { config } from './config';
import { createApp } from './app';
import { startChargingScheduler } from './services/charging/scheduler';

if (require.main === module) {
  const app = createApp();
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
}

export { createApp };