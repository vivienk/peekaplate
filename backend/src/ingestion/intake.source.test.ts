import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FetchError, type SafeFetchResult, safeFetch } from '../retrieval/fetcher';
import { SecurityValidationError } from '../retrieval/security';
import { retrieveStructuredHtmlMenu } from './html-menu';
import { materializeMenuUrl, selectUnambiguousMenuFile } from './intake';
import { menuPdfFixture } from './pdf-fixture';

const jpegBytes = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const pngBytes = () => new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const webpBytes = () => new TextEncoder().encode('RIFF\x00\x00\x00\x00WEBPVP8 ');

vi.mock('../retrieval/fetcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../retrieval/fetcher')>();
  return { ...actual, safeFetch: vi.fn() };
});
const fetched = (
  finalUrl: string,
  bytes: Uint8Array,
  contentType: string,
  content = '',
): SafeFetchResult => ({
  finalUrl,
  bytes,
  contentType,
  content,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  redirectCount: 1,
  sizeBytes: bytes.length,
  retrievedAt: '2026-11-12T00:00:00.000Z',
});
describe('materialized URL source provenance', () => {
  beforeEach(() => vi.resetAllMocks());
  it('reuses the structured lookup source when falling back to a linked file', async () => {
    const url = 'https://restaurant.example/menu';
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(url, new Uint8Array(), 'text/html', '<a href="/menu.pdf">Menu</a>'),
    );
    const pdf = fetched('https://restaurant.example/menu.pdf', menuPdfFixture(), 'application/pdf');
    vi.mocked(safeFetch).mockResolvedValueOnce(pdf);
    const signal = new AbortController().signal;
    const found = await retrieveStructuredHtmlMenu(url, signal);
    expect(found.items).toEqual([]);
    const upload = await materializeMenuUrl(url, crypto.randomUUID(), found, signal);
    expect(upload.sourceHash).toBe(pdf.sha256);
    expect(vi.mocked(safeFetch).mock.calls.map((call) => call[0])).toEqual([url, pdf.finalUrl]);
    expect(vi.mocked(safeFetch).mock.calls.map((call) => call[1]?.signal)).toEqual([
      signal,
      signal,
    ]);
  });
  it('shares the menu-page hop budget between structured review and file intake', async () => {
    const home = 'https://restaurant.example/';
    const menu = 'https://restaurant.example/menu';
    const nested = 'https://restaurant.example/dinner-menu';
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(
        fetched(home, new Uint8Array(), 'text/html', '<a href="/menu">Menu</a>'),
      )
      .mockResolvedValueOnce(
        fetched(menu, new Uint8Array(), 'text/html', '<a href="/dinner-menu">Dinner menu</a>'),
      )
      .mockResolvedValueOnce(
        fetched(nested, new Uint8Array(), 'text/html', '<a href="/menu.pdf">Menu PDF</a>'),
      )
      .mockResolvedValueOnce(
        fetched('https://restaurant.example/menu.pdf', menuPdfFixture(), 'application/pdf'),
      );
    const found = await retrieveStructuredHtmlMenu(home);
    expect(found.items).toEqual([]);
    await expect(materializeMenuUrl(home, crypto.randomUUID(), found)).rejects.toMatchObject({
      code: 'menu_file_link_required',
    });
    expect(vi.mocked(safeFetch).mock.calls.map(([url]) => url)).toEqual([home, menu]);
  });
  it('retains original and resolved source plus retrieval time while extracting actual file bytes', async () => {
    const original = 'https://restaurant.example/menu';
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(
        'https://restaurant.example/menu-page',
        new Uint8Array(),
        'text/html',
        '<a href="/menu.pdf">Menu</a>',
      ),
    );
    const pdf = fetched('https://cdn.example/actual-menu.pdf', menuPdfFixture(), 'application/pdf');
    vi.mocked(safeFetch).mockResolvedValueOnce(pdf);
    const result = await materializeMenuUrl(original, crypto.randomUUID());
    expect(result.sourceType).toBe('pdf');
    expect(result.sourceHash).toBe(pdf.sha256);
    expect(result.provenance).toEqual({
      originalUrl: original,
      finalUrl: pdf.finalUrl,
      retrievedAt: pdf.retrievedAt,
    });
    expect(vi.mocked(safeFetch).mock.calls.map((call) => call[0])).toEqual([
      original,
      'https://restaurant.example/menu.pdf',
    ]);
  });
  it('selects one explicitly named menu when the site also links unrelated files', async () => {
    const url = 'https://restaurant.example/menu';
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(
        url,
        new Uint8Array(),
        'text/html; charset=utf-8',
        '<a href="/files/catering.pdf">Catering</a><a href="/files/main-menu.pdf">Menu</a>',
      ),
    );
    const pdf = fetched(
      'https://restaurant.example/files/main-menu.pdf',
      menuPdfFixture(),
      'application/pdf',
    );
    vi.mocked(safeFetch).mockResolvedValueOnce(pdf);
    const result = await materializeMenuUrl(url, crypto.randomUUID());
    expect(result.sourceHash).toBe(pdf.sha256);
    expect(vi.mocked(safeFetch).mock.calls.map((call) => call[0])).toEqual([
      url,
      'https://restaurant.example/files/main-menu.pdf',
    ]);
  });

  it('never guesses when multiple different menu assets are identified', () => {
    expect(
      selectUnambiguousMenuFile([
        'https://restaurant.example/lunch-menu.pdf',
        'https://restaurant.example/dinner-menu.pdf',
      ]),
    ).toBeNull();
    expect(
      selectUnambiguousMenuFile([
        'https://restaurant.example/files/one.pdf',
        'https://restaurant.example/files/two.pdf',
      ]),
    ).toBeNull();
  });

  it('handles duplicate links and ignores menu-like folder names', () => {
    expect(
      selectUnambiguousMenuFile([
        'https://restaurant.example/menu/catering.pdf',
        'https://restaurant.example/menu/catering.pdf',
        'https://restaurant.example/menu/dinner-menu.pdf',
      ]),
    ).toBe('https://restaurant.example/menu/dinner-menu.pdf');
    expect(selectUnambiguousMenuFile(['https://restaurant.example/menu'])).toBeNull();
  });

  it('does not choose arbitrarily between menu files', async () => {
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(
        'https://restaurant.example/menu',
        new Uint8Array(),
        'text/html',
        '<a href="/one.pdf">Menu</a><a href="/two.pdf">Menu</a>',
      ),
    );
    await expect(
      materializeMenuUrl('https://restaurant.example/menu', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'menu_file_link_required' });
  });

  it('ingests direct PDF, JPEG, and PNG URLs and rejects unsupported WebP or spoofed bytes', async () => {
    const pdfUrl = 'https://cdn.example/menu.pdf';
    const pdf = fetched(pdfUrl, menuPdfFixture(), 'application/octet-stream');
    vi.mocked(safeFetch).mockResolvedValueOnce(pdf);
    const pdfUpload = await materializeMenuUrl(pdfUrl, crypto.randomUUID());
    expect(pdfUpload.sourceType).toBe('pdf');
    expect(pdfUpload.sourceHash).toBe(pdf.sha256);

    const jpgUrl = 'https://cdn.example/menu.jpg';
    const jpg = fetched(jpgUrl, jpegBytes(), 'image/jpg');
    vi.mocked(safeFetch).mockResolvedValueOnce(jpg);
    const jpgUpload = await materializeMenuUrl(jpgUrl, crypto.randomUUID());
    expect(jpgUpload.sourceType).toBe('photo');
    expect(jpgUpload.sourceHash).toBe(jpg.sha256);

    const pngUrl = 'https://cdn.example/menu.png';
    const png = fetched(pngUrl, pngBytes(), 'image/png');
    vi.mocked(safeFetch).mockResolvedValueOnce(png);
    const pngUpload = await materializeMenuUrl(pngUrl, crypto.randomUUID());
    expect(pngUpload.sourceType).toBe('photo');

    const webpUrl = 'https://cdn.example/menu.webp';
    vi.mocked(safeFetch).mockResolvedValueOnce(fetched(webpUrl, webpBytes(), 'image/webp'));
    await expect(materializeMenuUrl(webpUrl, crypto.randomUUID())).rejects.toMatchObject({
      code: 'unsupported_media_type',
    });

    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(pdfUrl, new TextEncoder().encode('<html>not a pdf</html>'), 'application/pdf'),
    );
    await expect(materializeMenuUrl(pdfUrl, crypto.randomUUID())).rejects.toMatchObject({
      code: 'invalid_upload_format',
    });
  });

  it('discovers menu images and follows at most one unambiguous menu subpage', async () => {
    const home = 'https://restaurant.example/';
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(
        home,
        new Uint8Array(),
        'text/html',
        '<a href="/about">About</a><a href="/menu">Menu</a><img src="/logo.png" alt="Logo">',
      ),
    );
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched(
        'https://restaurant.example/menu',
        new Uint8Array(),
        'text/html',
        '<img src="/uploads/menu-board.png" alt="Our Menu">',
      ),
    );
    const png = fetched(
      'https://restaurant.example/uploads/menu-board.png',
      pngBytes(),
      'image/png',
    );
    vi.mocked(safeFetch).mockResolvedValueOnce(png);

    const upload = await materializeMenuUrl(home, crypto.randomUUID());
    expect(upload.sourceType).toBe('photo');
    expect(upload.provenance).toEqual({
      originalUrl: home,
      finalUrl: png.finalUrl,
      retrievedAt: png.retrievedAt,
    });
    expect(vi.mocked(safeFetch).mock.calls.map((c) => c[0])).toEqual([
      home,
      'https://restaurant.example/menu',
      png.finalUrl,
    ]);
  });

  it('reports menu_file_link_required for client-rendered JS pages without static menu data or linked files', async () => {
    const spaHtml = `<!doctype html><html><body>
      <a href="tel:+15105716259">Call</a>
      <a href="https://maps.app.goo.gl/example">Maps</a>
      <div id="root"></div>
      <script src="/assets/app.js"></script>
      <script>const tpl='<img src="\${IMG[i.id]}">';</script>
    </body></html>`;
    vi.mocked(safeFetch).mockResolvedValueOnce(
      fetched('https://spa-restaurant.example/', new Uint8Array(), 'text/html', spaHtml),
    );
    await expect(
      materializeMenuUrl('https://spa-restaurant.example/', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'menu_file_link_required' });
  });

  it('maps SSRF, invalid URL, timeout, size limit, and HTTP failures to IngestionError', async () => {
    vi.mocked(safeFetch).mockRejectedValueOnce(
      new SecurityValidationError('Private IP blocked', 'PROHIBITED_IP'),
    );
    await expect(
      materializeMenuUrl('https://127.0.0.1/menu.pdf', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'ssrf_destination_prohibited', status: 400 });

    vi.mocked(safeFetch).mockRejectedValueOnce(
      new SecurityValidationError('Invalid URL', 'INVALID_URL'),
    );
    await expect(materializeMenuUrl('not-a-url', crypto.randomUUID())).rejects.toMatchObject({
      code: 'invalid_source_url',
      status: 400,
    });

    vi.mocked(safeFetch).mockRejectedValueOnce(new FetchError('Timeout', 'REQUEST_TIMEOUT'));
    await expect(
      materializeMenuUrl('https://restaurant.example/menu.pdf', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'url_fetch_timeout', status: 504 });

    vi.mocked(safeFetch).mockRejectedValueOnce(new FetchError('Too large', 'RESPONSE_TOO_LARGE'));
    await expect(
      materializeMenuUrl('https://restaurant.example/menu.pdf', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'url_source_too_large', status: 413 });

    vi.mocked(safeFetch).mockRejectedValueOnce(new FetchError('Forbidden', 'HTTP_ERROR', 403));
    await expect(
      materializeMenuUrl('https://restaurant.example/menu.pdf', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'url_access_denied', status: 422 });

    vi.mocked(safeFetch).mockRejectedValueOnce(new FetchError('Not found', 'HTTP_ERROR', 404));
    await expect(
      materializeMenuUrl('https://restaurant.example/menu.pdf', crypto.randomUUID()),
    ).rejects.toMatchObject({ code: 'url_fetch_failed', status: 422 });
  });
});
