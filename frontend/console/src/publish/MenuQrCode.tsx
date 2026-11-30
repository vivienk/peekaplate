// QR code for the published menu link on S13. Drawn as an SVG from the code's modules so the colours
// come from the design tokens (publish.css) and it stays sharp at any size or when printed.
import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

/** Quiet zone around the code, in modules (the QR standard asks for 4). */
const QUIET_ZONE = 4;

/** One SVG path for the dark modules of the link's QR code, and the full size in modules. */
export function qrPath(text: string): { size: number; d: string } {
  // Level M recovers from about 15% damage (a smudged print), with room for a long link.
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  let d = '';
  for (let row = 0; row < count; row++) {
    for (let col = 0; col < count; col++) {
      if (qr.isDark(row, col)) d += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }
  return { size: count + QUIET_ZONE * 2, d };
}

export function MenuQrCode({ url }: { url: string }) {
  const { size, d } = useMemo(() => qrPath(url), [url]);
  return (
    <svg
      className="pp-menu-preview__qr-code"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="QR code for your menu link"
      shapeRendering="crispEdges"
    >
      <rect className="pp-menu-preview__qr-bg" width={size} height={size} />
      <path className="pp-menu-preview__qr-fg" d={d} />
    </svg>
  );
}
