import request from 'supertest';
import { createApp } from './src/app';

async function main() {
  const app = createApp();
  const agent = request.agent(app);
  await agent.post('/api/admin/login').send({ password: '11223344' });
  const url = 'https://zhaoqincar.en.made-in-china.com/product/RgxrSmvCHUVy/China-Dongfeng-Nammi-06-Model-Year-2025-471-Ultra-Pure-Electric-5-Seat-Compact-SUV.html';
  const scan = await agent.post('/api/scrape/scan').send({ url });
  console.log('scan count', scan.body.count);
  if (scan.body.count) {
    const imported = await agent.post('/api/scrape/import').send({ items: scan.body.cars });
    console.log('import', JSON.stringify(imported.body.summary));
    console.log('results', JSON.stringify(imported.body.results));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
