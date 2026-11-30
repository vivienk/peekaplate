// "PeekaPlate AI" chat for the demo. Answers are canned samples built from data.ts; nothing is
// sent to any model or server.
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  executeChatSubmit,
  handleComposerKeyDown,
  isNearBottom,
  type SelectedSuggestion,
  syncTextareaHeight,
  visibleSuggestions,
} from './chat-state';
import { type Answer, INSIGHTS, QUESTIONS, QUICK, REST, SEC } from './data';
import { Btn, Icon, Lab, TodayChip } from './ui';

export type Message =
  | { role: 'user'; id: string; text: string }
  | { role: 'ai'; id: string; ans: Answer };
export type Chat = {
  msgs: Message[];
  busy: boolean;
  ask: (q: string, isKey?: boolean) => void | Promise<void>;
  /** Suggestion keys already submitted in this thread, persisted across rerenders/drawer toggles. */
  submittedSuggestions?: ReadonlySet<string>;
  onSuggestionSubmitted?: (key: string) => void;
};

function AnswerView({ a }: { a: Answer }) {
  return (
    <div className="ans">
      <div className="head">
        <span className="av">AI</span>PeekaPlate AI <Lab k="st">Illustrative answer</Lab>{' '}
        <span className="lab good">Evidence check passed</span>
      </div>
      <p className="short">{a.short}</p>
      {a.secs.map((s) => (
        <div className="asec" key={s.k}>
          <div>
            <Lab k={s.k}>{SEC[s.k]}</Lab>
          </div>
          <ul>
            {s.items.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      ))}
      {a.ev.length > 0 && (
        <details className="ev">
          <summary>
            <Icon n="info" s={16} />
            Show evidence
          </summary>
          <ul>
            {a.ev.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

export function ChatBox({
  chat,
  drawer,
  onClose,
  embedded,
  panel,
  ctxBar,
}: {
  chat: Chat;
  drawer?: boolean;
  onClose?: () => void;
  embedded?: boolean;
  panel?: boolean;
  ctxBar?: ReactNode;
}) {
  const { msgs, busy, ask, submittedSuggestions, onSuggestionSubmitted } = chat;
  const [v, setV] = useState('');
  const [more, setMore] = useState(false);
  const [selectedSuggestion, setSelectedSuggestion] = useState<SelectedSuggestion | null>(null);
  const [localSubmitted, setLocalSubmitted] = useState<ReadonlySet<string>>(() => new Set());
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const shouldAutoScrollRef = useRef(true);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const ui = !!(panel || drawer);
  const isBusy = busy || submitting;

  useLayoutEffect(() => {
    syncTextareaHeight(inputRef.current);
  }, [v]);

  const submittedKeys = submittedSuggestions
    ? new Set<string>([...submittedSuggestions, ...localSubmitted])
    : localSubmitted;

  const lastMessage = msgs[msgs.length - 1];
  const lastMessageSignature = lastMessage
    ? lastMessage.role === 'user'
      ? `u:${lastMessage.id}:${lastMessage.text.length}`
      : `a:${lastMessage.id}:${lastMessage.ans.short.length}:${lastMessage.ans.secs.length}`
    : '';

  const handleScroll = () => {
    const el = listRef.current;
    if (!el) return;
    shouldAutoScrollRef.current = isNearBottom({
      scrollTop: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    });
  };

  useEffect(() => {
    const el = listRef.current;
    if (!el || !shouldAutoScrollRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [msgs.length, lastMessageSignature, busy]);

  const lastAi = [...msgs].reverse().find((m) => m.role === 'ai');
  const candidateKeys =
    lastAi && lastAi.role === 'ai' && lastAi.ans.follow.length ? lastAi.ans.follow : QUICK;
  const allAvailableFups = visibleSuggestions(candidateKeys, submittedKeys, candidateKeys.length);
  const fups = allAvailableFups.slice(0, ui && !more ? 2 : allAvailableFups.length);
  const hasMoreToggle = ui && allAvailableFups.length > 2;

  const selectSuggestion = (key: string) => {
    if (isBusy) return;
    const text = QUESTIONS[key];
    if (!text) return;
    setV(text);
    setSelectedSuggestion({ key, text });
    setMore(false);
    setSubmitError(null);
    inputRef.current?.focus();
  };

  const handleInputChange = (nextValue: string) => {
    setV(nextValue);
    setSubmitError(null);
    if (selectedSuggestion && nextValue.trim() !== selectedSuggestion.text.trim()) {
      setSelectedSuggestion(null);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!v.trim() || isBusy || submittingRef.current) return;

    const rawInput = v;
    const previousSelection = selectedSuggestion;

    submittingRef.current = true;
    setSubmitting(true);
    setSubmitError(null);
    shouldAutoScrollRef.current = true;
    setV('');
    setSelectedSuggestion(null);

    try {
      const outcome = await executeChatSubmit({
        rawInput,
        selectedSuggestion: previousSelection,
        availableSuggestionKeys: allAvailableFups,
        questions: QUESTIONS,
        busy: false,
        inFlight: false,
        ask,
      });
      if (outcome.kind === 'submitted' && outcome.submittedKey) {
        const key = outcome.submittedKey;
        setLocalSubmitted((prev) => {
          if (prev.has(key)) return prev;
          const next = new Set(prev);
          next.add(key);
          return next;
        });
        onSuggestionSubmitted?.(key);
      } else if (outcome.kind === 'failed') {
        setV(outcome.restoredInput);
        setSelectedSuggestion(outcome.restoredSelection);
        setSubmitError('Could not send your message. Please try again.');
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const inputId = drawer ? 'chat-in-d' : panel ? 'chat-in-p' : embedded ? 'chat-in-r' : 'chat-in';
  return (
    <div
      className={`chatbox${drawer ? ' drawer' : ''}${embedded ? ' embedded' : ''}${panel ? ' panel' : ''}${ui ? ' ai' : ''}`}
    >
      {ui && (
        <div className="aih">
          <div className="aih-top">
            <span className="aih-icon">
              <Icon n="spark" s={16} />
            </span>
            <h3>PeekaPlate AI</h3>
            {drawer && (
              <Btn
                kind="text"
                icon="x"
                type="button"
                onClick={onClose}
                aria-label="Close chat"
              ></Btn>
            )}
          </div>
          <div className="aih-chips">
            <span>{REST.name}</span>
            <span>
              <TodayChip />
            </span>
          </div>
        </div>
      )}
      {ctxBar}
      <div
        className="msgs"
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        aria-label="Conversation with PeekaPlate AI"
      >
        {ui && (
          <p className="aih-intro">
            Ask about dish activity or the latest report. Answers use only the records shown on
            these pages.
          </p>
        )}
        {msgs.map((m) =>
          m.role === 'user' ? (
            <div key={m.id} className="msg user">
              <div className="bubble">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="msg">
              <AnswerView a={m.ans} />
            </div>
          ),
        )}
        {busy && (
          <div className="msg">
            <span className="typing" role="img" aria-label="PeekaPlate AI is writing">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
      </div>
      <div className="composer">
        {fups.length > 0 && (
          <>
            {ui && (
              <div className="sq-head">
                <span>Suggested questions</span>
                {hasMoreToggle && (
                  <Btn kind="text" type="button" onClick={() => setMore((m) => !m)}>
                    {more ? 'Show fewer questions' : 'Show more questions'}
                  </Btn>
                )}
              </div>
            )}
            <div className="followups" aria-label="Suggested questions">
              {fups.map((k) => {
                const isSelected = selectedSuggestion?.key === k;
                return (
                  <button
                    type="button"
                    key={k}
                    className={`qchip${isSelected ? ' selected' : ''}`}
                    aria-pressed={isSelected}
                    disabled={isBusy}
                    onClick={() => selectSuggestion(k)}
                  >
                    {QUESTIONS[k]}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {submitError && (
          <p className="chat-error" role="alert">
            {submitError}
          </p>
        )}
        <form className="askform" onSubmit={(e) => void submit(e)}>
          <textarea
            ref={inputRef}
            id={inputId}
            rows={1}
            aria-label="Ask a question about your menu"
            placeholder={
              ui
                ? 'Ask about your dishes or report…'
                : 'Ask about your dishes, e.g. “Which dishes get the most attention?”'
            }
            value={v}
            onChange={(e) => handleInputChange(e.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
          {ui ? (
            <button
              className={`sendbtn${v.trim() ? ' on' : ''}`}
              type="submit"
              disabled={isBusy || !v.trim()}
              aria-label="Ask"
            >
              <Icon n="send" s={17} />
            </button>
          ) : (
            <Btn kind="primary" size="lg" icon="send" type="submit" disabled={isBusy || !v.trim()}>
              Ask
            </Btn>
          )}
        </form>
      </div>
    </div>
  );
}

export function CtxBar({ ctx, askInsight }: { ctx: string; askInsight: (id: string) => void }) {
  const ins = INSIGHTS.find((i) => i.id === ctx);
  return (
    <div className="ctxbar">
      {ins ? (
        <div className="ctx">
          <Lab k="obs">Context</Lab>
          <b>{ins.title}</b>
        </div>
      ) : (
        <p className="muted" style={{ fontSize: 13.5, margin: 0 }}>
          Choose an insight to ask about it.
        </p>
      )}
      <div className="field">
        <label className="sr" htmlFor="ctx-sel">
          Insight for this conversation
        </label>
        <select
          id="ctx-sel"
          value={ctx || ''}
          onChange={(e) => {
            if (e.target.value) askInsight(e.target.value);
          }}
        >
          <option value="">Choose an insight</option>
          {INSIGHTS.map((i) => (
            <option key={i.id} value={i.id}>
              {i.title}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
