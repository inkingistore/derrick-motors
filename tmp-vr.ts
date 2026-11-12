import request from 'supertest';
import { createApp } from './src/app';

async function main() {
  const app = createApp();
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: 'testpass' }).expect(200);
  const customer = await (async () => {
    // create via direct DB? Instead just create request
    return null;
  })();
  const created = await agent.post('/api/vehicle-requests').send({ make: 'BYD', model: 'Dolphin' }).expect(201);
  const requestId = created.body.request.id;
  const res = await agent.patch(`/api/vehicle-requests/${requestId}/status`).send({ status: 'OPEN' });
  console.log('status code', res.status, JSON.stringify(res.body));
}

main().catch((e) => { console.error(e); process.exit(1); });
