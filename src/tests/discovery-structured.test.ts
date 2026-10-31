import { describe, it, expect } from 'vitest';
import {
  extractJsonLdNodes,
  extractStateBlobs,
  extractVehiclesFromPage,
  findVehicleObjects,
  fromJsonLdNode,
  fromMetaTags,
} from '../services/discovery/structured';
import { assembleCandidate, classifyPowertrain } from '../services/discovery/normalize';

/**
 * Page extraction must prefer what the site published for machines, fall back to
 * its own hydration state, and only then read meta tags — and it must never
 * invent a field the page did not state.
 */

const JSONLD_PAGE = `<!doctype html><html><head>
<script type="application/ld+json">
{
  "@context": "https://schema.org",
  "@type": "Car",
  "name": "BYD Yuan Plus Flagship",
  "brand": { "@type": "Brand", "name": "BYD" },
  "model": "Yuan Plus",
  "vehicleConfiguration": "Flagship",
  "vehicleModelDate": "2023",
  "bodyType": "SUV",
  "vehicleIdentificationNumber": "LGXCE6CB0P0123456",
  "image": ["https://cdn.example.com/yuan-front.jpg", "https://cdn.example.com/yuan-side.jpg"],
  "offers": { "@type": "Offer", "price": 150000, "priceCurrency": "CNY" },
  "additionalProperty": [
    { "@type": "PropertyValue", "name": "续航里程", "value": "430km" },
    { "@type": "PropertyValue", "name": "电池容量", "value": "60.5 kWh" }
  ]
}
</script></head><body></body></html>`;

describe('extractJsonLdNodes', () => {
  it('finds a Vehicle/Car node', () => {
    const nodes = extractJsonLdNodes(JSONLD_PAGE);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].name).toBe('BYD Yuan Plus Flagship');
  });

  it('descends into an ItemList wrapper', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'ItemList',
      itemListElement: [
        { '@type': 'Car', name: 'Car One', offers: { price: 1 } },
        { '@type': 'Car', name: 'Car Two', offers: { price: 2 } },
      ],
    })}</script>`;
    expect(extractJsonLdNodes(html).map((n) => n.name)).toEqual(['Car One', 'Car Two']);
  });

  it('ignores malformed JSON-LD rather than throwing', () => {
    const html = '<script type="application/ld+json">{ not valid json </script>';
    expect(extractJsonLdNodes(html)).toEqual([]);
  });
});

describe('fromJsonLdNode', () => {
  it('maps a Car node into loose fields', () => {
    const node = extractJsonLdNodes(JSONLD_PAGE)[0];
    const fields = fromJsonLdNode(node, 'https://example.com/car/1');
    expect(fields).not.toBeNull();
    expect(fields!.make).toBe('BYD');
    expect(fields!.model).toBe('Yuan Plus');
    expect(fields!.modelYear).toBe('2023');
    expect(fields!.price).toBe(150000);
    expect(fields!.priceText).toContain('CNY');
    expect(fields!.images).toContain('https://cdn.example.com/yuan-front.jpg');
    expect(fields!.vin).toBe('LGXCE6CB0P0123456');
    // Chinese additionalProperty names are matched by their characters.
    expect(fields!.range).toContain('430');
    expect(fields!.battery).toContain('60.5');
  });

  /**
   * A dealer's product page states the powertrain in its structured `category`
   * ("Electric Vehicle") or only in the description, not always in a `fuelType`
   * field. What the page said must still reach the classifier — while a
   * specific hybrid/petrol wording on the same page still beats it.
   */
  it('offers category and description wording to the powertrain classifier', () => {
    const node = {
      '@type': 'Product',
      name: '2025 Leapmotor C16',
      category: 'Electric Vehicle',
      description: 'A premium electric SUV with a long range.',
      brand: { '@type': 'Brand', name: 'LEAPMOTOR' },
    };
    const fields = fromJsonLdNode(node, 'https://dealer.example/vehicle/leapmotor-c16');
    expect(fields).not.toBeNull();
    expect(fields!.powertrainText).toContain('Electric Vehicle');

    const { candidate } = assembleCandidate({
      sourceKey: 'rwanda-dealers',
      sourceName: 'Rwanda',
      sourceUrl: 'https://dealer.example/vehicle/leapmotor-c16',
      title: fields!.title ?? null,
      body: fields!.body ?? null,
      make: fields!.make,
      model: fields!.model,
      powertrainText: fields!.powertrainText,
    });
    expect(candidate.powertrainType).toBe('BEV');
  });

  it('still classifies a mislabelled hybrid from its own description', () => {
    const node = {
      '@type': 'Product',
      name: '2025 BYD Tang DM-i',
      // The dealer files it under an electric category, but the page itself
      // says what it is.
      category: 'Electric Vehicle',
      description: 'The BYD Tang DM-i is a full-size plug-in hybrid SUV with 7 seats.',
      brand: { '@type': 'Brand', name: 'BYD' },
    };
    const fields = fromJsonLdNode(node, 'https://dealer.example/vehicle/byd-tang-dmi');
    expect(fields!.powertrainText).toContain('plug-in hybrid');
    expect(classifyPowertrain(fields!.powertrainText)).toBe('PHEV');
  });
});

describe('findVehicleObjects', () => {
  it('recognizes a vehicle from two or more specification signals', () => {
    const objects = findVehicleObjects({
      page: {
        items: [
          { carName: 'BYD Dolphin', guidePrice: 99800, cltcRange: '420km' },
          { label: 'Home', href: '/' },
        ],
      },
    });
    expect(objects).toHaveLength(1);
    expect(objects[0].carName).toBe('BYD Dolphin');
  });

  it('does not mistake a navigation entry for a vehicle', () => {
    expect(findVehicleObjects({ nav: [{ name: 'About Us', url: '/about' }] })).toEqual([]);
  });
});

describe('extractStateBlobs', () => {
  it('reads a __NEXT_DATA__ block', () => {
    const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { x: 1 } } })}</script>`;
    expect(extractStateBlobs(html)).toHaveLength(1);
  });

  it('reads a generic application/json block', () => {
    const html = `<script type="application/json">{"a":1}</script>`;
    expect(extractStateBlobs(html)).toEqual([{ a: 1 }]);
  });
});

describe('extractVehiclesFromPage', () => {
  it('prefers JSON-LD over everything else', () => {
    const page = JSONLD_PAGE.replace('<body></body>', '<body><meta property="og:title" content="Wrong"/></body>');
    const fields = extractVehiclesFromPage(page, 'https://example.com/car/1');
    expect(fields).toHaveLength(1);
    expect(fields[0].title).toBe('BYD Yuan Plus Flagship');
  });

  it('falls back to hydration state when there is no JSON-LD', () => {
    const html = `<html><head></head><body>
      <script id="__NEXT_DATA__" type="application/json">${JSON.stringify({
        props: { car: { carName: 'AION Y Plus', guidePrice: 129800, cltcRange: '510km', brandName: 'AION' } },
      })}</script>
    </body></html>`;
    const fields = extractVehiclesFromPage(html, 'https://example.com/list');
    expect(fields).toHaveLength(1);
    expect(fields[0].title).toContain('AION Y Plus');
    expect(fields[0].price).toBe(129800);
  });

  it('falls back to meta tags for a single-vehicle page', () => {
    const html = `<html><head>
      <title>NIO ES6 2024</title>
      <meta property="og:title" content="NIO ES6 2024" />
      <meta property="og:image" content="/images/es6.jpg" />
      <meta property="og:description" content="Battery electric SUV" />
    </head><body></body></html>`;
    const fields = extractVehiclesFromPage(html, 'https://example.com/nio/es6');
    expect(fields).toHaveLength(1);
    expect(fields[0].title).toBe('NIO ES6 2024');
    expect(fields[0].images[0]).toBe('https://example.com/images/es6.jpg');
  });

  it('returns nothing for a page with no vehicle data at all', () => {
    expect(extractVehiclesFromPage('<html><body>Hello</body></html>', 'https://example.com')).toEqual([]);
  });
});

describe('fromMetaTags', () => {
  it('does not invent a price from meta tags', () => {
    const fields = fromMetaTags('<meta property="og:title" content="Some Car" />', 'https://example.com');
    expect(fields).not.toBeNull();
    expect(fields!.price).toBeUndefined();
    expect(fields!.priceText).toBeUndefined();
  });
});

describe('Next.js App Router flight data', () => {
  it('extracts a vehicle from self.__next_f payloads', () => {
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
              images: ['uploads/vehicle/old/a.webp', 'uploads/vehicle/old/b.webp'],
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
</head><body>
<img src="https://api.example.com/uploads/vehicle/old/a.webp" />
<img src="https://api.example.com/uploads/vehicle/old/b.webp" />
<script>self.__next_f.push([1, ${JSON.stringify(row)}])</script>
</body></html>`;
    const fields = extractVehiclesFromPage(html, 'https://example.com/buy/byd/yuan-up/2025/35000000/shk960');
    expect(fields).toHaveLength(1);
    expect(fields[0].title).toBe('BYD YUAN UP 2025');
    expect(fields[0].make).toBe('BYD');
    expect(fields[0].model).toBe('YUAN UP');
    expect(fields[0].mileage).toBe('2');
    expect(fields[0].transmission).toBe('automatic');
    expect(fields[0].bodyStyle).toBe('SUV');
    expect(fields[0].price).toBe(35000000);
    expect(fields[0].images).toEqual([
      'https://api.example.com/uploads/vehicle/old/a.webp',
      'https://api.example.com/uploads/vehicle/old/b.webp',
    ]);
  });
});
