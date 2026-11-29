import { describe, expect, it } from 'vitest';
import {
  discoverMenuAssets,
  extractEmbeddedMenuItems,
  extractStructuredMenuItems,
  parseHtmlSource,
} from './parser';

describe('restaurant URL structured menu parsing', () => {
  it('leaves competing offers unpriced instead of selecting the first price', () => {
    expect(
      extractStructuredMenuItems({
        '@type': 'MenuItem',
        name: 'Soup',
        offers: [
          { price: '8', priceCurrency: 'USD' },
          { price: '12', priceCurrency: 'USD' },
        ],
      }),
    ).toEqual([{ name: 'Soup' }]);
    expect(
      extractStructuredMenuItems({
        '@type': 'MenuItem',
        name: 'Soup',
        offers: [{ price: '8', priceCurrency: 'USD' }],
      }),
    ).toEqual([{ name: 'Soup', price_text: '8', price_currency: 'USD' }]);
  });
  it('preserves genuine JSON-LD MenuItem names, descriptions and prices as review evidence', () => {
    const html = `<html><head><script type="application/ld+json">
    {"@context":"https://schema.org","@type":"Restaurant","name":"Cafe",
      "hasMenu":{"@type":"Menu","hasMenuSection":[{"@type":"MenuSection",
        "hasMenuItem":[{"@type":"MenuItem","name":"Miso Ramen",
          "description":"Miso broth, noodles","offers":{"@type":"Offer",
          "price":"18.50","priceCurrency":"USD"}}]}]}}
    </script></head><body><nav>Privacy Contact</nav><main><h1>Welcome</h1></main></body></html>`;
    const parsed = parseHtmlSource(html, 'restaurant', 'https://restaurant.example/');
    expect(parsed.hasStructuredMenu).toBe(true);
    expect(parsed.segments[0]).toMatchObject({
      text: 'Miso Ramen — Miso broth, noodles — 18.50',
      is_menu_scope: true,
      metadata: {
        schema_type: 'MenuItem',
        name: 'Miso Ramen',
        description: 'Miso broth, noodles',
        price_text: '18.50',
        price_currency: 'USD',
      },
    });
    expect(parsed.segments.some((segment) => segment.text.includes('Privacy Contact'))).toBe(false);
  });

  it('does not misclassify generic Product or Restaurant structured data as dishes', () => {
    const result = extractStructuredMenuItems({
      '@graph': [
        { '@type': 'Restaurant', name: 'Restaurant Name' },
        { '@type': 'Product', name: 'Gift Card', offers: { price: '20' } },
      ],
    });
    expect(result).toEqual([]);
  });

  it('does not invent missing prices, currency or names', () => {
    const result = extractStructuredMenuItems({
      '@graph': [
        { '@type': 'MenuItem', name: 'Garlic Noodles', offers: { price: 'call us' } },
        { '@type': 'MenuItem', offers: { price: '10.00', priceCurrency: 'USD' } },
      ],
    });
    expect(result).toEqual([{ name: 'Garlic Noodles' }]);
  });

  it('caps nested menu items and handles malformed JSON without throwing', () => {
    const parsed = parseHtmlSource(
      '<script type="application/ld+json">{invalid}</script><p>Soup $8</p>',
      'restaurant',
    );
    expect(parsed.hasStructuredMenu).toBe(false);
    expect(parsed.segments.some((segment) => segment.text.includes('Soup $8'))).toBe(true);
    expect(
      extractStructuredMenuItems(
        Array.from({ length: 200 }, (_, i) => ({
          '@type': 'MenuItem',
          name: `Dish ${i}`,
        })),
      ),
    ).toHaveLength(150);
  });

  it('discovers menu PDFs, embeds, and menu-labeled images while ignoring logos and script templates', () => {
    const html = `
      <html><body>
        <nav>
          <a href="/about">About</a>
          <a href="/hours">Hours</a>
          <a href="/catering">Catering</a>
          <a href="/gift-cards">Gift Cards</a>
          <a href="/contact">Contact</a>
          <a href="/menu">Menu</a>
        </nav>
        <img src="/assets/logo.png" alt="Restaurant Logo" />
        <img src="/assets/hero.jpg" alt="Dining room" />
        <img src="/uploads/dinner-page.jpg" alt="Dinner Menu" />
        <iframe src="/docs/wine-list.pdf"></iframe>
        <script>const tpl = '<img src="/menu-template.jpg"><a href="/fake-menu.pdf">Fake</a>';</script>
      </body></html>`;
    const assets = discoverMenuAssets(html, 'https://restaurant.example/');
    expect(assets.fileUrls).toEqual([
      'https://restaurant.example/docs/wine-list.pdf',
      'https://restaurant.example/uploads/dinner-page.jpg',
    ]);
    expect(assets.pageUrls).toEqual(['https://restaurant.example/menu']);
  });

  it('safely extracts static embedded MENU literals without executing arbitrary JS', () => {
    const html = `
      <script>
        const MENU = [
          {
            sec: "tacos",
            items: [
              { id: "taco", name: { en: "Tacos", es: "Tacos" }, price: 4, d: { en: "Corn tortillas.<br><b>Fresh salsa.</b>" } },
              { id: "soda", name: { en: "Canned Soda" }, price: 2 }
            ]
          }
        ];
      </script>
      <script>const MENU = [{ name: computeName(), price: 10 }];</script>
      <script>const MENU = [{ name: "Concat", price: 10 }] + extra;</script>
      <script src="/app.js">const MENU = [{ name: "Ignored External", price: 9 }];</script>
    `;
    expect(extractEmbeddedMenuItems(html)).toEqual([
      {
        name: 'Tacos',
        description: 'Corn tortillas. Fresh salsa.',
        price_text: '4',
      },
      {
        name: 'Canned Soda',
        price_text: '2',
      },
    ]);
  });
});
