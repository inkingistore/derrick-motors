import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'http';
import { scanCarUrl } from '../services/scraper';

describe('scanCarUrl with a Next.js App Router page', () => {
  let server: Server;
  let base = '';

  beforeAll(async () => {
    const flight = {
      type: 'next',
      value: {
        data: {
          vehicle: {
            success: true,
            vehicle: {
              title: 'BYD YUAN UP 2025',
              make: { name: 'BYD' },
              makeModel: { name: 'YUAN UP' },
              modelYear: 2025,
              mileage: 2,
              fuelType: { name: 'Electric' },
              transmission: 'automatic',
              bodyType: { name: 'SUV' },
              price: 35000000,
              images: ['uploads/vehicle/old/a.webp'],
              details: { en: 'Electric SUV' },
              conditionType: 'new',
            },
          },
        },
      },
    };
    const row = `25:${JSON.stringify(flight)}`;
    const html = `<!doctype html><html><head>
<meta property="og:description" content="New 2025 BYD YUAN UP for sale at 35 000 000 RWF - Automatic, Electric, 2 km." />
<title>BYD YUAN UP 2025 for Sale in Rwanda | AUTO24.rw</title>
</head><body>
<h1>BYD YUAN UP 2025</h1>
<img src="https://api.example.com/uploads/vehicle/old/a.webp" />
<script>self.__next_f.push([1, ${JSON.stringify(row)}])</script>
</body></html>`;
    server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    base = `http://127.0.0.1:${port}/buy/byd/yuan-up/2025/35000000/shk960`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns the vehicle with preserved RWF price and image', async () => {
    const result = await scanCarUrl(base);
    expect(result.count).toBe(1);
    expect(result.cars[0].name).toBe('BYD YUAN UP 2025');
    expect(result.cars[0].price).toBe(35000000);
    expect(result.cars[0].currency).toBe('RWF');
    expect(result.cars[0].mileage).toBe('2');
    expect(result.cars[0].fuel).toBe('Electric');
    expect(result.cars[0].transmission).toBe('automatic');
    expect(result.cars[0].image).toBe('https://api.example.com/uploads/vehicle/old/a.webp');
  });
});
