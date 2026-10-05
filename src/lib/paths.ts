import path from 'path';
import fs from 'fs';

export const ROOT = path.resolve(__dirname, '../..');
export const PUBLIC_DIR = path.join(ROOT, 'public');
export const DATA_DIR = path.join(ROOT, 'data');
export const UPLOAD_DIR = path.join(PUBLIC_DIR, 'images', 'cars');
export const HERO_UPLOAD_DIR = path.join(PUBLIC_DIR, 'images', 'hero');

export function ensureDirs(): void {
  for (const dir of [DATA_DIR, UPLOAD_DIR, HERO_UPLOAD_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}