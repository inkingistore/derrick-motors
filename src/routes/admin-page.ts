import { Router } from 'express';
import path from 'path';
import { PUBLIC_DIR } from '../lib/paths';

export const adminPageRouter = Router();

adminPageRouter.get('/', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'admin', 'index.html'));
});