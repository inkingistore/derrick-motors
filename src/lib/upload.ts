import multer from 'multer';
import path from 'path';
import { UPLOAD_DIR, HERO_UPLOAD_DIR } from './paths';
import { config } from '../config';

const storage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
    cb(null, purpose === 'hero' ? HERO_UPLOAD_DIR : UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const purpose = req.body && req.body.purpose === 'hero' ? 'hero' : 'car';
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `${purpose}-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
  },
});

export const upload = multer({
  storage,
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