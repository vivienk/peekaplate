import type { PublicAngledPortionV1 } from '@peekaplate/contracts';

// Display only server-approved angle renders from the immutable signed menu.
// An AI-inferred three-quarter view is visual guidance, not photo evidence.
export async function mountApprovedAngle(
  stage: HTMLElement,
  angled: PublicAngledPortionV1,
  signal: AbortSignal,
): Promise<() => void> {
  signal.throwIfAborted();
  const response = await fetch(angled.url, {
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
  signal.throwIfAborted();
  const url = URL.createObjectURL(new Blob([bytes], { type: angled.mime_type }));
  const image = new Image();
  image.className = 'pp-portion__approved-angle';
  image.alt = angled.geometry_is_estimated
    ? 'Reviewed, AI-estimated three-quarter view of this dish'
    : 'Owner-approved three-quarter photograph of this dish';
  image.draggable = false;
  image.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;object-fit:contain;z-index:2;pointer-events:none;';
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    image.remove();
    image.removeAttribute('src');
    URL.revokeObjectURL(url);
    signal.removeEventListener('abort', dispose);
  };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    image.src = url;
    await image.decode();
    signal.throwIfAborted();
    const exact = image.naturalWidth === angled.width && image.naturalHeight === angled.height;
    // Captures sign the original frame dimensions. EXIF may rotate it after decoding.
    const rotatedCapture =
      !angled.geometry_is_estimated &&
      image.naturalWidth === angled.height &&
      image.naturalHeight === angled.width;
    if (!exact && !rotatedCapture) throw new Error('Angled preview dimensions mismatch');
    stage.append(image);
    return dispose;
  } catch (error) {
    dispose();
    throw error;
  }
}
