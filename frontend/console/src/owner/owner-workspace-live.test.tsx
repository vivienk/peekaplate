import { describe, expect, it } from 'vitest';
import { nextConversationScrollTop, ownerDashboardPages } from './OwnerWorkspace';

describe('live workspace dashboard admission', () => {
  it('keeps unverified and unknown setup on saved-menu management', () => {
    expect([...ownerDashboardPages('owner', false, null)]).toEqual(['setup', 'menu']);
    expect([...ownerDashboardPages('owner', false, false)]).toEqual(['setup', 'menu']);
  });
  it('opens existing dashboard branches only after verification or confirmed publication', () => {
    for (const [verified, published] of [
      [true, false],
      [false, true],
    ] as const)
      expect([...ownerDashboardPages('owner', verified, published)]).toEqual([
        'setup',
        'overview',
        'report',
        'performance',
        'menu',
        'actions',
      ]);
  });
  it('never grants editors or unknown membership owner reports/actions', () => {
    expect([...ownerDashboardPages('editor', true, true)]).toEqual(['setup', 'menu']);
    expect([...ownerDashboardPages(undefined, true, true)]).toEqual(['setup', 'menu']);
  });
});

describe('live AI conversation auto-scroll', () => {
  it('scrolls to the bottom when a new question is submitted even if the owner scrolled up earlier', () => {
    expect(
      nextConversationScrollTop({
        isNewTurn: true,
        followedScrollTop: null,
        scrollTop: 0,
        scrollHeight: 820,
        clientHeight: 320,
      }),
    ).toBe(500);
  });

  it('continues following the bottom when an answer settles for a followed turn', () => {
    expect(
      nextConversationScrollTop({
        isNewTurn: false,
        followedScrollTop: 500,
        scrollTop: 500,
        scrollHeight: 1120,
        clientHeight: 320,
      }),
    ).toBe(800);
  });

  it('does not yank the viewport back down if the owner scrolled up while waiting for the same turn', () => {
    expect(
      nextConversationScrollTop({
        isNewTurn: false,
        followedScrollTop: null,
        scrollTop: 0,
        scrollHeight: 1120,
        clientHeight: 320,
      }),
    ).toBeNull();
    expect(
      nextConversationScrollTop({
        isNewTurn: false,
        followedScrollTop: 500,
        scrollTop: 120,
        scrollHeight: 1120,
        clientHeight: 320,
      }),
    ).toBeNull();
  });
});
