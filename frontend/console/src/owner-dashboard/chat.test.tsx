import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { OwnerChatSuggestions } from '../owner/OwnerChat';
import { type Chat, ChatBox, type Message } from './chat';
import {
  executeChatSubmit,
  handleComposerKeyDown,
  isNearBottom,
  MAX_COMPOSER_HEIGHT_PX,
  matchSubmittedSuggestion,
  syncTextareaHeight,
  visibleSuggestions,
} from './chat-state';
import { ANSWERS, QUESTIONS, QUICK } from './data';

describe('AI chat scroll and suggestion state helpers', () => {
  it('treats containers at or near the bottom as eligible for auto-scroll', () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 })).toBe(true);
    expect(isNearBottom({ scrollTop: 560, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
    expect(isNearBottom({ scrollTop: 552, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
  });

  it('respects users who intentionally scrolled up to read older messages', () => {
    expect(isNearBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 1200, clientHeight: 400 })).toBe(false);
  });

  it('filters out submitted suggestions and deduplicates candidates', () => {
    const submitted = new Set<string>(['top', 'orders']);
    const list = visibleSuggestions(
      ['top', 'orders', 'interact', 'interact', 'improve'],
      submitted,
      2,
    );
    expect(list).toEqual(['interact', 'improve']);
  });

  it('matches submitted text against explicit selection or visible suggestion text', () => {
    const selected = { key: 'top', text: QUESTIONS.top! };
    expect(matchSubmittedSuggestion(QUESTIONS.top!, selected, QUICK, QUESTIONS)).toBe('top');
    // Edited text no longer matches the selected suggestion.
    expect(matchSubmittedSuggestion('Custom question', selected, QUICK, QUESTIONS)).toBeNull();
    // Exact match against an available suggestion key still resolves cleanly.
    expect(matchSubmittedSuggestion(QUESTIONS.interact!, null, QUICK, QUESTIONS)).toBe('interact');
    expect(matchSubmittedSuggestion(QUESTIONS.orders!, null, QUICK, QUESTIONS)).toBeNull();
    // Empty input never matches.
    expect(matchSubmittedSuggestion('', selected, QUICK, QUESTIONS)).toBeNull();
  });
});

describe('ChatBox rendering and visibility invariants', () => {
  const baseChat = (overrides: Partial<Chat> = {}): Chat => ({
    msgs: [],
    busy: false,
    ask: vi.fn(),
    ...overrides,
  });

  it('keeps the chat input rendered during loading, user messages, and AI responses', () => {
    const messages: Message[] = [
      { role: 'user', id: 'u1', text: QUESTIONS.top! },
      { role: 'ai', id: 'a1', ans: ANSWERS.top!() },
    ];

    for (const chat of [
      baseChat({ msgs: [], busy: true }),
      baseChat({ msgs: [messages[0]!], busy: true }),
      baseChat({ msgs: messages, busy: false }),
    ]) {
      const html = renderToStaticMarkup(<ChatBox chat={chat} panel />);
      expect(html).toContain('aria-label="Ask a question about your menu"');
      expect(html).toContain('aria-label="Ask"');
    }
  });

  it('omits already-submitted suggestions so they do not reappear on rerender', () => {
    const submitted = new Set<string>(['top']);
    const html = renderToStaticMarkup(
      <ChatBox chat={baseChat({ submittedSuggestions: submitted })} panel />,
    );
    expect(html).not.toContain(QUESTIONS.top!);
    expect(html).toContain(QUESTIONS.interact!);
    expect(html).not.toContain(QUESTIONS.orders!);
  });

  it('hides the suggested questions header when all suggestions have been submitted', () => {
    const submitted = new Set<string>(QUICK);
    const html = renderToStaticMarkup(
      <ChatBox chat={baseChat({ submittedSuggestions: submitted })} panel />,
    );
    expect(html).not.toContain('Suggested questions');
    expect(html).toContain('aria-label="Ask a question about your menu"');
  });

  it('prevents empty and duplicate submissions and restores input on failed submission', async () => {
    const ask = vi.fn();

    expect(
      await executeChatSubmit({
        rawInput: '   ',
        selectedSuggestion: null,
        availableSuggestionKeys: QUICK,
        questions: QUESTIONS,
        busy: false,
        inFlight: false,
        ask,
      }),
    ).toEqual({ kind: 'ignored' });

    expect(
      await executeChatSubmit({
        rawInput: QUESTIONS.top!,
        selectedSuggestion: { key: 'top', text: QUESTIONS.top! },
        availableSuggestionKeys: QUICK,
        questions: QUESTIONS,
        busy: true,
        inFlight: false,
        ask,
      }),
    ).toEqual({ kind: 'ignored' });

    expect(
      await executeChatSubmit({
        rawInput: QUESTIONS.top!,
        selectedSuggestion: { key: 'top', text: QUESTIONS.top! },
        availableSuggestionKeys: QUICK,
        questions: QUESTIONS,
        busy: false,
        inFlight: true,
        ask,
      }),
    ).toEqual({ kind: 'ignored' });
    expect(ask).not.toHaveBeenCalled();

    const failingAsk = vi.fn().mockRejectedValue(new Error('network error'));
    const selection = { key: 'top', text: QUESTIONS.top! };
    const failedOutcome = await executeChatSubmit({
      rawInput: QUESTIONS.top!,
      selectedSuggestion: selection,
      availableSuggestionKeys: QUICK,
      questions: QUESTIONS,
      busy: false,
      inFlight: false,
      ask: failingAsk,
    });
    expect(failedOutcome).toEqual({
      kind: 'failed',
      restoredInput: QUESTIONS.top!,
      restoredSelection: selection,
    });

    const okAsk = vi.fn().mockResolvedValue(undefined);
    const okOutcome = await executeChatSubmit({
      rawInput: QUESTIONS.top!,
      selectedSuggestion: selection,
      availableSuggestionKeys: QUICK,
      questions: QUESTIONS,
      busy: false,
      inFlight: false,
      ask: okAsk,
    });
    expect(okAsk).toHaveBeenCalledWith('top', true);
    expect(okOutcome).toEqual({ kind: 'submitted', submittedKey: 'top' });
  });
  it('auto-resizes composer textarea up to maxHeight and submits on Enter without Shift', () => {
    const fakeTextarea = {
      scrollHeight: 84,
      style: { height: '', overflowY: '' },
    } as unknown as HTMLTextAreaElement;
    syncTextareaHeight(fakeTextarea);
    expect(fakeTextarea.style.height).toBe('84px');
    expect(fakeTextarea.style.overflowY).toBe('hidden');

    const tallTextarea = {
      scrollHeight: 240,
      style: { height: '', overflowY: '' },
    } as unknown as HTMLTextAreaElement;
    syncTextareaHeight(tallTextarea);
    expect(tallTextarea.style.height).toBe(`${MAX_COMPOSER_HEIGHT_PX}px`);
    expect(tallTextarea.style.overflowY).toBe('auto');

    const requestSubmit = vi.fn();
    const preventDefault = vi.fn();
    handleComposerKeyDown({
      key: 'Enter',
      shiftKey: false,
      preventDefault,
      currentTarget: { form: { requestSubmit } as unknown as HTMLFormElement },
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(requestSubmit).toHaveBeenCalledTimes(1);

    // Shift+Enter inserts a newline instead of submitting.
    handleComposerKeyDown({
      key: 'Enter',
      shiftKey: true,
      preventDefault,
      currentTarget: { form: { requestSubmit } as unknown as HTMLFormElement },
    });
    expect(requestSubmit).toHaveBeenCalledTimes(1);
  });
});

describe('OwnerChatSuggestions presentation and filtering', () => {
  it('filters out already-submitted suggestions and hides Show more when <= 2 remain', () => {
    const html = renderToStaticMarkup(
      <OwnerChatSuggestions
        overview
        submittedQuestions={new Set(['How many openings?', 'Which dish had the most visits?'])}
        disabled={false}
        onAsk={vi.fn()}
      />,
    );
    expect(html).not.toContain('How many openings?');
    expect(html).not.toContain('Which dish had the most visits?');
    expect(html).toContain('Show me a chart of open rates by dish');
    expect(html).toContain('What is the suggested action?');
    expect(html).not.toContain('Show more questions');
  });

  it('renders nothing when all suggested questions have been submitted', () => {
    const html = renderToStaticMarkup(
      <OwnerChatSuggestions
        overview
        submittedQuestions={
          new Set([
            'How many openings?',
            'Which dish had the most visits?',
            'Show me a chart of open rates by dish',
            'What is the suggested action?',
          ])
        }
        disabled={false}
        onAsk={vi.fn()}
      />,
    );
    expect(html).toBe('');
  });
});
