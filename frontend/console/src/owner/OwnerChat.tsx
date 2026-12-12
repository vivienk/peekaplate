import { type ReactNode, useState } from 'react';
import { Icon } from '../owner-dashboard/controls';
import './owner-chat.css';

// Shared presentation only. Callers supply authorized answers and their evidence state.
export function OwnerChatQuestion({ children }: { children: ReactNode }) {
  return (
    <div className="owner-chat__question" aria-label="Your question">
      {children}
    </div>
  );
}

export function OwnerChatAnswer({
  children,
  status,
  evidence,
}: {
  children: ReactNode;
  status?: 'verified' | 'unknown' | 'suggested';
  evidence?: ReactNode;
}) {
  return (
    <div className="owner-ai__answer owner-chat__answer">
      <div className="owner-chat__answer-head">
        <span className="owner-chat__avatar" aria-hidden="true">
          AI
        </span>
        <span>PeekaPlate AI</span>
        {status && (
          <span className="owner-chat__status" data-status={status}>
            {status === 'verified'
              ? 'Matches report'
              : status === 'suggested'
                ? 'Suggested action'
                : 'Unknown'}
          </span>
        )}
      </div>
      {children}
      {evidence && (
        <details className="owner-chat__evidence">
          <summary>
            <Icon n="info" s={16} />
            Show evidence
          </summary>
          <div>{evidence}</div>
        </details>
      )}
    </div>
  );
}

export function OwnerChatSuggestions({
  overview,
  followUps,
  submittedQuestions,
  disabled,
  onAsk,
}: {
  overview: boolean;
  followUps?: string[] | undefined;
  submittedQuestions?: ReadonlySet<string> | undefined;
  disabled: boolean;
  onAsk: (question: string) => void;
}) {
  const [more, setMore] = useState(false);
  const defaults = overview
    ? [
        'How many openings?',
        'Which dish had the most visits?',
        'Show me a chart of open rates by dish',
        'What is the suggested action?',
      ]
    : [
        'Show me a chart of open rates by dish',
        'Which dish had the most visits?',
        'How many openings?',
        'What is the suggested action?',
      ];
  const candidates = followUps?.length ? followUps : defaults;
  const seen = new Set<string>();
  const questions = candidates.filter((question) => {
    const trimmed = question.trim();
    if (!trimmed || submittedQuestions?.has(trimmed) || seen.has(trimmed)) return false;
    seen.add(trimmed);
    return true;
  });
  if (questions.length === 0) return null;
  const hasMore = questions.length > 2;
  const visible = questions.slice(0, hasMore && more ? questions.length : 2);
  return (
    <div className="owner-chat__suggestions">
      <div className="owner-chat__suggestions-head">
        <span>Suggested questions</span>
        {hasMore && (
          <button type="button" onClick={() => setMore(!more)} aria-expanded={more}>
            {more ? 'Show fewer questions' : 'Show more questions'}
          </button>
        )}
      </div>
      <div className="owner-chat__question-list" aria-label="Suggested questions">
        {visible.map((question) => (
          <button
            key={question}
            type="button"
            disabled={disabled}
            onClick={() => {
              setMore(false);
              onAsk(question);
            }}
          >
            {question}
          </button>
        ))}
      </div>
    </div>
  );
}
