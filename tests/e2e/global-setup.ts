import fs from 'node:fs';
import path from 'node:path';

export default async function globalSetup() {
  const dbPath = path.resolve(process.cwd(), 'data', 'e2e-test.sqlite');
  try { fs.unlinkSync(dbPath); } catch {}
  try { fs.unlinkSync(dbPath + '-wal'); } catch {}
  try { fs.unlinkSync(dbPath + '-shm'); } catch {}
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(path.resolve(process.cwd(), 'test-results', 'screenshots'), { recursive: true });
  // The webServer will create schema on boot. Tests seed data after server is ready.
}
