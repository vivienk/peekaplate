// Existing prepared-menu presentation, shared without importing its API controller.
import { useEffect, useRef } from 'react';

export function DraftMenu({
  preview,
}: {
  preview: {
    content: {
      restaurant: { name: string };
      categories: {
        category_id: string;
        name: string;
        dishes: (
          | { complete: false; dish_id: string }
          | {
              complete: true;
              dish_id: string;
              name: string;
              description: string | null;
              price: { amount: string; currency: string };
              images: { card: { url: string; alt: string } } | null;
              ingredients: { name: string }[];
              allergens: string[] | null;
            }
        )[];
      }[];
    };
  };
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const send = () =>
    frame.current?.contentWindow?.postMessage(
      { type: 'peekaplate:draft-menu', content: preview.content },
      window.location.origin,
    );
  useEffect(send, [preview]);
  return (
    <iframe
      ref={frame}
      className="pp-menu-preview__frame"
      title="Draft diner menu"
      src="/diner-draft.html"
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      onLoad={send}
    />
  );
}
