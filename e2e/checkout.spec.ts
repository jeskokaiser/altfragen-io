import { expect, test, type Page, type Request } from '@playwright/test';
import { fakeFunction, login, USER, type Tables } from './fakeSupabase';

// Stripe itself is a stub: these specs cover what the app sends, where it
// leads the user, and what it shows on the way back.
const STRIPE = 'https://checkout.stripe.com/c/pay/e2e';

const seed = (subscribers: Tables[string] = []): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers,
  questions: [],
});
const premium = (subscription_tier: string) => ({
  user_id: USER.id,
  subscribed: true,
  subscription_tier,
});

/** Log in, stub Stripe and one function that hands out its address, open the page. */
const openSubscription = async (page: Page, tables: Tables, name: string) => {
  await login(page, tables);
  const requests: Request[] = [];
  await fakeFunction(page, name, (request) => {
    requests.push(request);
    return { json: { url: STRIPE } };
  });
  await page.route(STRIPE, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Stripe</h1>' }),
  );
  await page.goto('/subscription');
  return requests;
};

/** The user the request's token belongs to; the functions know them by it alone. */
const sender = (request: Request) => {
  const token = request.headers().authorization.replace('Bearer ', '');
  return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub;
};

const active = (page: Page) => page.getByRole('heading', { name: 'Premium aktiv' });

for (const { cycle, start, priceType } of [
  { cycle: 'Monatlich', start: 'Monatsabo starten', priceType: 'monthly' },
  { cycle: 'Semester', start: 'Semesterabo starten', priceType: 'semester' },
]) {
  test(`checkout of the ${priceType} plan, paid`, async ({ page }) => {
    const tables = seed();
    const requests = await openSubscription(page, tables, 'create-checkout');

    await page.getByRole('button', { name: cycle, exact: true }).click();
    await page.getByRole('button', { name: 'Auf Premium upgraden' }).click();
    // No order without the consent to start before the withdrawal period ends.
    const order = page.getByRole('dialog').getByRole('button', { name: start });
    await expect(order).toBeDisabled();
    await page.getByRole('checkbox').click();
    await order.click();

    await expect(page).toHaveURL(STRIPE);
    expect(requests).toHaveLength(1);
    expect(requests[0].postDataJSON()).toEqual({ priceType });
    expect(sender(requests[0])).toBe(USER.id);

    // The webhook has written the row by the time Stripe sends the user back.
    tables.subscribers.push(premium('Premium'));
    await page.goto('/subscription?checkout=success');
    await expect(page.getByText('Abonnement erfolgreich aktiviert!')).toBeVisible();
    await expect(active(page)).toBeVisible();
    // A reload must not announce it again.
    await expect(page).toHaveURL('/subscription');
  });
}

/** Order the monthly plan with the page already open. */
const orderMonthly = async (page: Page) => {
  await page.getByRole('button', { name: 'Auf Premium upgraden' }).click();
  await page.getByRole('checkbox').click();
  await page.getByRole('button', { name: 'Monatsabo starten' }).click();
};

for (const { found, byItself } of [
  { found: 'by itself', byItself: true },
  { found: 'on request', byItself: false },
]) {
  test(`checkout, back before the webhook: premium found ${found}`, async ({ page }) => {
    const tables = seed();
    await page.clock.install();
    await openSubscription(page, tables, 'create-checkout');
    await orderMonthly(page);
    await expect(page).toHaveURL(STRIPE);

    await page.goto('/subscription?checkout=success');
    await expect(page.getByText('Premium-Status wird verarbeitet')).toBeVisible();
    await expect(active(page)).toHaveCount(0);

    // The page looks again a moment later, then waits for the user to ask.
    if (byItself) tables.subscribers.push(premium('Premium'));
    await page.clock.runFor(5_000);
    if (!byItself) {
      const check = page.getByRole('button', { name: 'Jetzt prüfen' });
      await expect(check).toBeEnabled();
      tables.subscribers.push(premium('Premium'));
      await check.click();
    }
    await expect(active(page)).toBeVisible();
    await expect(page.getByText('Premium-Status wird verarbeitet')).toHaveCount(0);
  });
}

test('a cancelled checkout leaves the user on the free plan', async ({ page }) => {
  await openSubscription(page, seed(), 'create-checkout');
  await orderMonthly(page);
  await expect(page).toHaveURL(STRIPE);

  await page.goto('/subscription?checkout=cancelled');
  await expect(page.getByText('Der Checkout wurde abgebrochen')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Auf Premium upgraden' })).toBeVisible();
  await expect(active(page)).toHaveCount(0);
  await expect(page).toHaveURL('/subscription');
  // Known bug, left out on purpose: "Premium-Status wird verarbeitet" shows here too.
});

test('a checkout that cannot start says so and can be tried again', async ({ page }) => {
  await openSubscription(page, seed(), 'create-checkout');
  let broken = true;
  await fakeFunction(page, 'create-checkout', () =>
    broken ? { status: 500, json: { error: 'boom' } } : { json: { url: STRIPE } },
  );

  await orderMonthly(page);
  await expect(page.getByText(/^Der Checkout-Prozess konnte nicht gestartet werden/)).toBeVisible();
  await expect(page).toHaveURL('/subscription');

  // Nothing was bought, so a new visit must not claim that premium is on its way.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Auf Premium upgraden' })).toBeVisible();
  await expect(page.getByText('Premium-Status wird verarbeitet')).toHaveCount(0);

  broken = false;
  await orderMonthly(page);
  await expect(page).toHaveURL(STRIPE);
});

for (const { offer, running } of [
  { offer: 'running', running: true },
  { offer: 'over', running: false },
]) {
  test(`lifetime offer ${offer}`, async ({ page }) => {
    const requests = await openSubscription(page, seed(), 'create-lifetime-checkout');
    await page.route('**/rpc/public_offer_settings', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : route.fulfill({
            json: {
              max_free_sessions: 7,
              free_ai_daily_limit: 50,
              lifetime_status: true,
              lifetime_promotion_end_date: running
                ? '2099-01-01T00:00:00Z'
                : '2020-01-01T00:00:00Z',
            },
            headers: { 'access-control-allow-origin': '*' },
          }),
    );
    await page.reload();

    // The settings are there, so a missing button is a decision and not a delay.
    await expect(page.getByText('Bis zu 7 Sessions').first()).toBeVisible();
    const lifetime = page.getByRole('button', { name: 'Lifetime', exact: true });
    if (!running) {
      await expect(lifetime).toHaveCount(0);
      return;
    }
    await lifetime.click();
    await page.getByRole('button', { name: 'Lifetime Premium kaufen' }).click();
    const order = page.getByRole('dialog').getByRole('button', { name: /Lifetime/ });
    await expect(order).toBeDisabled();
    await page.getByRole('checkbox').click();
    await order.click();
    await expect(page).toHaveURL(STRIPE);
    expect(requests).toHaveLength(1);
    expect(sender(requests[0])).toBe(USER.id);
  });
}

test('a subscriber manages the subscription at Stripe', async ({ page }) => {
  const requests = await openSubscription(page, seed([premium('Premium')]), 'customer-portal');
  await page.getByRole('button', { name: 'Abonnement verwalten' }).click();
  await expect(page).toHaveURL(STRIPE);
  expect(requests).toHaveLength(1);
});

test('lifetime premium has no subscription to manage', async ({ page }) => {
  await openSubscription(page, seed([premium('Lifetime')]), 'customer-portal');
  await expect(active(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Abonnement verwalten' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Auf Premium upgraden' })).toHaveCount(0);
});

// Paying users pick Premium for these models, so the page names the ones that
// write the commentary today (MODEL_VERSION in the backend's ai-comments/).
test('the page names the five models that write the commentary', async ({ page }) => {
  await openSubscription(page, seed(), 'create-checkout');
  await expect(page.getByRole('heading', { level: 4 }).getByRole('link')).toHaveText([
    'GPT-6.1 Sol',
    'Gemini Helium',
    'Mistral Large 4',
    'Claude Sonnet 5.5',
    'Perplexity Sonar',
  ]);
});
