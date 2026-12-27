import { expect, test } from '@playwright/test';

const demo = 'http://127.0.0.1:5174/owner-dashboard.html';

test.describe('Owner Dashboard AI Chat UI', () => {
  test('selecting a suggestion populates input, Enter submits and removes it without reappearing', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(demo);

    const panel = page.locator('.aipanel');
    const input = panel.getByRole('textbox', { name: 'Ask a question about your menu' });
    const firstSuggestion = panel.locator('.followups .qchip').first();
    const suggestionText = (await firstSuggestion.textContent())?.trim() ?? '';
    const unselectedBackground = await firstSuggestion.evaluate(
      (chip) => getComputedStyle(chip).backgroundColor,
    );
    expect(suggestionText.length).toBeGreaterThan(0);

    // 1. Selecting a suggestion populates the input without submitting yet and expands height if long.
    await firstSuggestion.click();
    await expect(input).toHaveValue(suggestionText);
    await expect(firstSuggestion).toHaveAttribute('aria-pressed', 'true');
    await expect(firstSuggestion).not.toHaveCSS('background-color', unselectedBackground);
    await expect(panel.locator('.msg.user')).toHaveCount(0);

    // Typing a long custom message expands the composer height, and Enter submits + resets height.
    const singleLineHeight = await input.evaluate((el) => {
      const target = el as HTMLTextAreaElement;
      target.value = '';
      target.dispatchEvent(new Event('input', { bubbles: true }));
      return target.getBoundingClientRect().height;
    });
    await input.fill(
      'Which dishes are viewed often by diners on weekends but have fewer verified orders compared to last week?',
    );
    const expandedHeight = await input.evaluate((el) => el.getBoundingClientRect().height);
    expect(expandedHeight).toBeGreaterThan(singleLineHeight);

    // Re-select the suggestion and press Enter to submit.
    await firstSuggestion.click();
    await expect(input).toHaveValue(suggestionText);

    // 2. Pressing Enter submits the message, removes the suggestion, and keeps input visible.
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeVisible();
    const resetHeight = await input.evaluate((el) => el.getBoundingClientRect().height);
    expect(resetHeight).toBeLessThanOrEqual(singleLineHeight + 2);
    await expect(panel.locator('.msg.user .bubble').first()).toHaveText(suggestionText);
    await expect(panel.locator('.followups .qchip', { hasText: suggestionText })).toHaveCount(0);

    // 3. Input stays visible during loading and after the AI response arrives.
    await expect(panel.getByRole('img', { name: 'PeekaPlate AI is writing' })).toBeVisible();
    await expect(input).toBeVisible();
    await expect(panel.locator('.ans').first()).toBeVisible();
    await expect(input).toBeVisible();

    // 4. Suggestion does not reappear after rerendering (navigating pages / toggling views).
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(panel.locator('.followups .qchip', { hasText: suggestionText })).toHaveCount(0);
    await page.getByRole('button', { name: 'AI Insight Report', exact: true }).click();
    await expect(panel.locator('.followups .qchip', { hasText: suggestionText })).toBeVisible();
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await expect(panel.locator('.followups .qchip', { hasText: suggestionText })).toHaveCount(0);
  });

  test('clicking Send matches Enter, ignores empty input, and prevents duplicate submissions', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(demo);

    const panel = page.locator('.aipanel');
    const input = panel.getByRole('textbox', { name: 'Ask a question about your menu' });
    const sendBtn = panel.getByRole('button', { name: 'Ask', exact: true });

    // Empty / whitespace input cannot be submitted.
    await expect(sendBtn).toBeDisabled();
    await input.fill('   ');
    await expect(sendBtn).toBeDisabled();
    await input.press('Enter');
    await expect(panel.locator('.msg.user')).toHaveCount(0);

    // Selecting a suggestion and clicking Send submits and removes it.
    await page.clock.install();
    await page.goto(demo);
    const chip = panel.locator('.followups .qchip').first();
    const chipText = (await chip.textContent())?.trim() ?? '';
    await chip.click();
    await expect(sendBtn).toBeEnabled();
    await sendBtn.click();

    // While loading, attempting a second submission does not duplicate.
    await expect(panel.getByRole('img', { name: 'PeekaPlate AI is writing' })).toBeVisible();
    await expect(sendBtn).toBeDisabled();
    await input.fill('Second rapid message');
    await input.press('Enter');
    await expect(panel.locator('.msg.user')).toHaveCount(1);
    await expect(panel.locator('.msg.user .bubble').first()).toHaveText(chipText);
    await expect(panel.locator('.followups .qchip', { hasText: chipText })).toHaveCount(0);

    await page.clock.runFor(900);
    await expect(panel.locator('.ans')).toHaveCount(1);
    await expect(panel.locator('.msg.user')).toHaveCount(1);
  });

  test('long conversations scroll internally, keep input anchored without overlap, and respect scroll position', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 640 });
    await page.goto(demo);

    const panel = page.locator('.aipanel');
    const msgs = panel.locator('.msgs');
    const composer = panel.locator('.composer');
    const input = panel.getByRole('textbox', { name: 'Ask a question about your menu' });

    // Send several messages so the conversation overflows the message area.
    const questions = [
      'Which dishes get the most attention?',
      'Which dishes have verified order records?',
      'How long do diners spend on each dish?',
    ];
    for (let i = 0; i < questions.length; i += 1) {
      await input.fill(questions[i]!);
      await input.press('Enter');
      await expect(panel.locator('.ans')).toHaveCount(i + 1);
    }

    // Input must remain fully visible inside the viewport and below the message area (no overlap).
    const msgsBox = await msgs.boundingBox();
    const composerBox = await composer.boundingBox();
    const inputBox = await input.boundingBox();
    expect(msgsBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    expect(msgsBox!.y + msgsBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
    expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(640);

    // Message list must be scrollable internally.
    const scrollMetrics = await msgs.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    }));
    expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);
    expect(
      scrollMetrics.scrollHeight - scrollMetrics.scrollTop - scrollMetrics.clientHeight,
    ).toBeLessThanOrEqual(48);

    // When the user intentionally scrolls up to read older messages, we do not yank them back
    // when an AI response finishes rendering.
    await input.fill('What should I improve first?');
    await input.press('Enter');
    await expect(panel.getByRole('img', { name: 'PeekaPlate AI is writing' })).toBeVisible();
    await msgs.evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    await expect(panel.locator('.ans')).toHaveCount(4);
    const scrollAfterAnswer = await msgs.evaluate((el) => el.scrollTop);
    expect(scrollAfterAnswer).toBeLessThan(40);

    // Asking a new question while scrolled up brings the new turn and its answer back into view.
    await input.fill('Which dishes have high saves?');
    await input.press('Enter');
    await expect(panel.locator('.ans')).toHaveCount(5);
    const scrollAfterNewQuestion = await msgs.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
    }));
    expect(
      scrollAfterNewQuestion.scrollHeight -
        scrollAfterNewQuestion.scrollTop -
        scrollAfterNewQuestion.clientHeight,
    ).toBeLessThanOrEqual(48);
  });

  test('mobile drawer keeps chat input visible and removes submitted suggestions', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 667 });
    await page.goto(demo);

    await page.getByRole('button', { name: 'Ask AI' }).click();
    const drawer = page.getByRole('dialog', { name: 'Ask PeekaPlate AI' });
    const input = drawer.getByRole('textbox', { name: 'Ask a question about your menu' });
    await expect(input).toBeVisible();

    const chip = drawer.locator('.followups .qchip').first();
    const chipText = (await chip.textContent())?.trim() ?? '';
    await chip.click();
    await expect(input).toHaveValue(chipText);
    await input.press('Enter');

    await expect(drawer.locator('.followups .qchip', { hasText: chipText })).toHaveCount(0);
    await expect(drawer.locator('.ans').first()).toBeVisible();

    const inputBox = await input.boundingBox();
    expect(inputBox).not.toBeNull();
    expect(inputBox!.y + inputBox!.height).toBeLessThanOrEqual(667);
  });
});
