// Only the same-origin owner frame configures this in-memory transport map.
// Public diner entry never installs it. Keep canonical manifest URLs intact so
// source binding and strict schema validation are identical before/after publishing.
let privateUrls = new Map<string, string>();
export function setPrivateAssetUrls(urls: Record<string, string>): void {
  privateUrls = new Map(
    Object.entries(urls).filter(
      ([source, target]) =>
        source.startsWith('https:') && typeof target === 'string' && target.startsWith('blob:'),
    ),
  );
}
export function menuAssetUrl(url: string): string {
  return privateUrls.get(url) ?? url;
}
