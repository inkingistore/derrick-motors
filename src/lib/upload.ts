import multer from 'multer';
import path from 'path';
import { config } from '../config';

/**
 * Upload parsing. Files are held in memory and handed to `storeUpload()`
 * (src/lib/storage.ts), which sends them to Supabase Storage in production and
 * to local disk in development. Disk writes never happen in the middleware
 * itself, so a read-only serverless filesystem cannot break uploads.
 */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.upload.maxSize },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (config.upload.allowedExtensions.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only images are allowed (JPG, PNG, WEBP)'));
    }
  },
});