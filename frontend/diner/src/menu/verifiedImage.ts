export async function decodeVerifiedImage(
  blob: Blob,
  { width, height }: { width: number; height: number },
  signal: AbortSignal,
  allowRotatedCapture = false,
) {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const image = new Image();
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
    const exact = image.naturalWidth === width && image.naturalHeight === height;
    const rotated =
      allowRotatedCapture && image.naturalWidth === height && image.naturalHeight === width;
    if (!exact && !rotated) throw new Error('Image dimensions mismatch');
    return { image, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
