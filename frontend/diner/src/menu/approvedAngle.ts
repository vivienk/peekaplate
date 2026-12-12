import type { PublicAngledPortionV1 } from '@peekaplate/contracts';
import { menuAssetUrl } from './privateAssetTransport';
import { decodeVerifiedImage } from './verifiedImage';

// Display only server-approved angle renders from the immutable signed menu.
// An AI-inferred three-quarter view is visual guidance, not photo evidence.
export async function loadApprovedAngle(angled: PublicAngledPortionV1, signal: AbortSignal) {
  signal.throwIfAborted();
  const response = await fetch(menuAssetUrl(angled.url), {
    signal,
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok || !response.body) throw new Error('Angled preview unavailable');
  const type = response.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== angled.mime_type) throw new Error('Angled preview MIME mismatch');
  const bytes = new Uint8Array(angled.size_bytes);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.byteLength) throw new Error('Angled preview too large');
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (offset !== bytes.byteLength) throw new Error('Angled preview size mismatch');
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (value) =>
    value.toString(16).padStart(2, '0'),
  ).join('');
  if (hash !== angled.sha256) throw new Error('Angled preview hash mismatch');
  // Captures sign the original frame dimensions. EXIF may rotate it after decoding.
  return decodeVerifiedImage(
    new Blob([bytes], { type: angled.mime_type }),
    angled,
    signal,
    !angled.geometry_is_estimated,
  );
}

export async function mountApprovedAngle(
  stage: HTMLElement,
  angled: PublicAngledPortionV1,
  signal: AbortSignal,
): Promise<() => void> {
  const { image, dispose } = await loadApprovedAngle(angled, signal);
  image.className = 'pp-portion__approved-angle';
  image.alt = angled.geometry_is_estimated
    ? 'Reviewed, AI-estimated three-quarter view of this dish'
    : 'Owner-approved three-quarter photograph of this dish';
  image.draggable = false;
  image.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;z-index:2;pointer-events:none;';
  signal.throwIfAborted();
  stage.append(image);
  return dispose;
}
