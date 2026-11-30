import type { ArtworkCandidate } from '@peekaplate/contracts';
import { useEffect, useRef, useState } from 'react';
import { createOwnerMenuClient, OwnerMenuApiError } from '../owner-menu/api';

export function IngredientArtwork({
  apiBase,
  venueId,
  jobIds,
  getAccessToken,
  onAccessFailure,
}: {
  apiBase: string;
  venueId: string;
  jobIds: string;
  getAccessToken: () => Promise<string | null>;
  onAccessFailure: (kind: 'signed_out' | 'denied') => void;
}) {
  const callbacks = useRef({ getAccessToken, onAccessFailure });
  callbacks.current = { getAccessToken, onAccessFailure };
  const [candidates, setCandidates] = useState<ArtworkCandidate[]>([]);
  const [selected, setSelected] = useState<ArtworkCandidate | null>(null);
  const [imageReady, setImageReady] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [client, setClient] = useState<ReturnType<typeof createOwnerMenuClient> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const next = createOwnerMenuClient({
      baseUrl: apiBase,
      getToken: () => callbacks.current.getAccessToken(),
      signal: controller.signal,
    });
    setClient(next);
    setCandidates([]);
    setSelected(null);
    let poll: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      const rows = await next.artworkCandidates(venueId);
      if (!controller.signal.aborted) setCandidates(rows);
      return rows.some((row) => row.status === 'generating');
    };
    const unavailable = (error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof OwnerMenuApiError && (error.status === 401 || error.status === 403)) {
        setCandidates([]);
        setSelected(null);
        callbacks.current.onAccessFailure(error.status === 401 ? 'signed_out' : 'denied');
        return;
      }
      setMessage(
        'Ingredient illustrations are unavailable right now. You can keep reviewing dishes.',
      );
      if (!(error instanceof OwnerMenuApiError && error.status === 404))
        poll = setTimeout(() => void pollPending(), 30_000);
    };
    const pollPending = async () => {
      try {
        const generating = await refresh();
        if (!controller.signal.aborted) {
          setMessage('Review each illustration before it appears on your diner menu.');
          poll = setTimeout(() => void pollPending(), generating ? 3000 : 30000);
        }
      } catch (error) {
        unavailable(error);
      }
    };
    void (async () => {
      try {
        await refresh();
        for (const jobId of jobIds.split(',').filter(Boolean)) {
          for (let attempt = 0; attempt < 20 && !controller.signal.aborted; attempt++) {
            setMessage('Creating ingredient illustrations. You can keep reviewing your dishes.');
            if (!(await next.generateArtwork(venueId, jobId))) break;
            await refresh();
          }
        }
        if (!controller.signal.aborted) await pollPending();
      } catch (error) {
        unavailable(error);
      }
    })();
    return () => {
      controller.abort();
      clearTimeout(poll);
    };
  }, [apiBase, venueId, jobIds, reload]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      if (error instanceof OwnerMenuApiError && (error.status === 401 || error.status === 403)) {
        setCandidates([]);
        setSelected(null);
        callbacks.current.onAccessFailure(error.status === 401 ? 'signed_out' : 'denied');
        return;
      }
      setMessage(
        'This illustration could not be updated. Reload artwork to check its current state.',
      );
    } finally {
      setBusy(false);
    }
  };
  if (!jobIds && candidates.length === 0) return null;
  return (
    <section aria-label="Ingredient illustrations" className="card">
      <h2>Ingredient illustrations</h2>
      <p role="status">{message}</p>
      <p>
        Illustrations decorate ingredient names. Approving one does not verify ingredients or
        allergens.
      </p>
      <button type="button" disabled={busy} onClick={() => setReload((value) => value + 1)}>
        Reload artwork
      </button>
      <ul>
        {candidates.map((candidate) => (
          <li key={candidate.id}>
            {candidate.label} —{' '}
            {candidate.status === 'needs_review'
              ? 'Ready to review'
              : candidate.status === 'failed'
                ? 'Illustration unavailable'
                : candidate.status}
            {candidate.status === 'needs_review' && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    if (!client) return;
                    setSelected(null);
                    setImageReady(false);
                    setSelected(await client.artworkCandidate(venueId, candidate.id));
                  })
                }
              >
                Review {candidate.label}
              </button>
            )}
          </li>
        ))}
      </ul>
      {selected?.approval?.status === 'approved' && (
        <div>
          <h3>{selected.label}</h3>
          <img
            key={selected.id}
            src={`data:image/png;base64,${selected.approval.pngBase64}`}
            alt={`${selected.label} illustration awaiting review`}
            width="96"
            height="96"
            onLoad={(event) => setImageReady(event.currentTarget.naturalWidth > 0)}
            onError={() => {
              setImageReady(false);
              setMessage('This preview could not be displayed. Reload artwork to try again.');
            }}
          />
          <button
            type="button"
            disabled={busy || !imageReady}
            onClick={() =>
              void act(async () => {
                if (!client || !selected.approval) return;
                await client.approveArtworkCandidate(venueId, selected.id, selected.approval);
                setCandidates(await client.artworkCandidates(venueId));
                setSelected(null);
              })
            }
          >
            Approve illustration
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                if (!client) return;
                await client.rejectArtwork(venueId, selected.id);
                setCandidates(await client.artworkCandidates(venueId));
                setSelected(null);
              })
            }
          >
            Reject illustration
          </button>
        </div>
      )}
    </section>
  );
}
