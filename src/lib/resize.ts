import sharp from 'sharp';

export interface ResizeResult {
  buffer: Buffer;
  ext: string;
  mimetype: string;
}

const EXT_BY_FORMAT: Record<string, string> = {
  jpeg: 'jpg',
  jpg: 'jpg',
  png: 'png',
  webp: 'webp',
};

/**
 * Downscales an image to fit a maximum width, preserving its aspect ratio and
 * original format (no cropping — composition is never changed). EXIF rotation
 * is applied so upright photos stay upright. Returns null when the image is
 * already within the target width or cannot be processed, in which case the
 * caller keeps the original bytes untouched.
 */
export async function resizeToWidth(
  buffer: Buffer,
  maxWidth: number
): Promise<ResizeResult | null> {
  try {
    const meta = await sharp(buffer, { failOn: 'none' }).metadata();
    const width = meta.width || 0;
    if (!width || width <= maxWidth) return null;

    const format = meta.format && EXT_BY_FORMAT[meta.format] ? meta.format : 'jpeg';
    const out = await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize({ width: maxWidth, withoutEnlargement: true })
      .toFormat(format, { quality: 82 })
      .toBuffer();
    return {
      buffer: out,
      ext: EXT_BY_FORMAT[format],
      mimetype: format === 'jpeg' ? 'image/jpeg' : `image/${format}`,
    };
  } catch {
    return null; // unreadable or unresizable -> leave the original file alone
  }
}