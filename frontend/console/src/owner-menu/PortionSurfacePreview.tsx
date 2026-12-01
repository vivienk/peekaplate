import type { PortionSurface } from '@peekaplate/ui/portion-surface';
import { useEffect, useRef, useState } from 'react';

export function PortionSurfacePreview({
  surface,
  onReady,
}: {
  surface: PortionSurface;
  onReady: (ready: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const callback = useRef(onReady);
  callback.current = onReady;
  const [message, setMessage] = useState('Loading the interactive depth preview…');
  useEffect(() => {
    const controller = new AbortController();
    let dispose: (() => void) | undefined;
    callback.current(false);
    void import('@peekaplate/ui/portion-surface')
      .then(async ({ mountSurfaceReview }) => {
        if (controller.signal.aborted || !host.current) return;
        dispose = await mountSurfaceReview(host.current, surface, controller.signal, (ready) => {
          if (controller.signal.aborted) return;
          callback.current(ready);
          setMessage(
            ready
              ? 'Tilt to review the estimated depth before approving.'
              : 'Depth preview unavailable. Approval requires the interactive preview.',
          );
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          callback.current(false);
          setMessage(
            'Depth preview unavailable. The flat image above is retained; approval requires the interactive preview.',
          );
        }
      });
    return () => {
      controller.abort();
      dispose?.();
    };
  }, [surface]);
  return (
    <div>
      <div ref={host} />
      <p role="status">{message}</p>
    </div>
  );
}
