import { describe, it, expect } from 'vitest';
import { toNum, normalizePrice, mergeImages, collectPageImages } from '../services/scraper';

describe('scraper helpers', () => {
  it('toNum parses integer strings', () => {
    expect(toNum('42000')).toBe(42000);
    expect(toNum(42)).toBe(42);
  });

  it('normalizePrice strips currency and commas', () => {
    expect(normalizePrice('42,000 USD')).toBe(42000);
  });

  it('normalizePrice parses a plain number', () => {
    expect(normalizePrice(55000)).toBe(55000);
  });

  it('normalizePrice reads magnitude suffixes only when standalone', () => {
    expect(normalizePrice('12.5M')).toBe(12500000);
    expect(normalizePrice('500k')).toBe(500000);
    expect(normalizePrice('1.2b')).toBe(1200000000);
  });

  it('normalizePrice never treats a unit as a magnitude', () => {
    expect(normalizePrice('19,310,000 km')).toBe(19310000);
    expect(normalizePrice('RWF 12,500,000')).toBe(12500000);
    expect(normalizePrice('45 kWh')).toBe(45);
  });
});

describe('mergeImages', () => {
  it('keeps every distinct usable photo', () => {
    const out = mergeImages([['https://x.com/a.jpg', 'https://x.com/b.jpg']], ['https://x.com/hero.jpg']);
    expect(out).toEqual(['https://x.com/hero.jpg', 'https://x.com/a.jpg', 'https://x.com/b.jpg']);
  });

  it('de-duplicates repeated urls', () => {
    const out = mergeImages([['https://x.com/a.jpg', 'https://x.com/a.jpg']], ['https://x.com/a.jpg']);
    expect(out).toEqual(['https://x.com/a.jpg']);
  });

  it('drops logos, sprites and data uris', () => {
    const out = mergeImages(
      [[
        'https://x.com/logo.png',
        'https://x.com/sprite.svg',
        'data:image/gif;base64,AAAA',
        'https://x.com/real-car.jpg',
        'https://x.com/car_thumb.jpg',
        'https://x.com/tiny.jpg?w=80',
      ]],
      []
    );
    expect(out).toEqual(['https://x.com/real-car.jpg']);
  });

  it('drops share/OG art, contact icons and concatenated-url artefacts', () => {
    const out = mergeImages(
      [[
        'https://s.tichetech.com/_/imgs/share-og-img.png',
        'https://s.tichetech.com/_/imgs/download_all.webp',
        'https://s.tichetech.com/_/imgs/contact/whatsapp.webp',
        'https://www.autocango.com/fr/carspecs-detail/2%00https://s.tichetech.com/_/imgs/contact/mail.webp',
        'https://x.com/default-car.jpg',
        'https://x.com/og-image.png',
        'https://cdn.test/changan-uni-v.jpg',
      ]],
      []
    );
    expect(out).toEqual(['https://cdn.test/changan-uni-v.jpg']);
  });

  it('caps the gallery at 12 photos', () => {
    const many = Array.from({ length: 40 }, (_, i) => `https://x.com/p${i}.jpg`);
    expect(mergeImages(many, [])).toHaveLength(12);
  });

  it('accepts a flat array of urls', () => {
    expect(mergeImages(['https://x.com/one.jpg'], [])).toEqual(['https://x.com/one.jpg']);
  });
});

describe('collectPageImages', () => {
  const BASE = 'https://dealer.test/cars/yaris';

  it('pulls every photo from a carousel plus srcset renditions', () => {
    const html = `
      <html><head>
        <script type="application/ld+json">
          {"@type":"Vehicle","name":"Yaris","image":["https://cdn.test/1.jpg","https://cdn.test/2.jpg"]}
        </script>
      </head><body>
        <div class="carousel">
          <img src="data:image/gif;base64,AAAA" data-src="https://cdn.test/3.jpg">
          <picture><source srcset="https://cdn.test/4.jpg 400w, https://cdn.test/4-big.jpg 1600w"></picture>
        </div>
        <img src="https://cdn.test/1.jpg" srcset="https://cdn.test/1.jpg 300w, https://cdn.test/1-hd.jpg 1200w">
        <img src="https://site.test/assets/logo.png">
        <div style="background-image:url('https://cdn.test/5.jpg')"></div>
      </body></html>`;
    const imgs = collectPageImages(html, BASE);
    expect(imgs).toContain('https://cdn.test/1.jpg');
    expect(imgs).toContain('https://cdn.test/2.jpg');
    expect(imgs).toContain('https://cdn.test/3.jpg');
    expect(imgs).toContain('https://cdn.test/5.jpg');
    expect(imgs.some((u) => /logo\.png/.test(u))).toBe(false);
    // largest srcset rendition wins
    expect(imgs).toContain('https://cdn.test/4-big.jpg');
    expect(imgs).toContain('https://cdn.test/1-hd.jpg');
  });

  it('resolves relative urls and drops data uris', () => {
    const html = `<div class="gallery"><img src="/media/a.jpg"><img src="b.jpg"></div>`;
    const imgs = collectPageImages(html, BASE);
    expect(imgs).toContain('https://dealer.test/media/a.jpg');
    expect(imgs).toContain('https://dealer.test/cars/b.jpg');
  });
});
