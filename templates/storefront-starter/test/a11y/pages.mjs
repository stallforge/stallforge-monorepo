export const SITE = 'http://127.0.0.1:3100';
export const ACCOUNT = {
  email: 'shopper@example.test',
  password: 'correct horse battery staple',
  first: 'Asha',
  last: 'Rao',
};
export const ADDRESS = {
  line1: '12 Example Lane',
  city: 'Pune',
  postal_code: '411001',
  country: 'IN',
  region: 'IN-MH',
  phone: '+91 20 5550 0100',
};

const goto = (page, path) => page.goto(`${SITE}${path}`, { waitUntil: 'load', timeout: 15_000 });

const fill = async (page, pairs) => {
  for (const [label, value] of pairs) await page.getByLabel(label).first().fill(value);
};

/** Registers through the pages, then signs in. Registration does not open a session, so sign-in is its own step. */
export async function signUp(page) {
  await goto(page, '/account/register');
  await fill(page, [
    [/^email/i, ACCOUNT.email],
    [/^password/i, ACCOUNT.password],
    [/first name/i, ACCOUNT.first],
    [/last name/i, ACCOUNT.last],
  ]);
  await page.getByRole('button', { name: /create account/i }).click();
  await page.getByRole('heading', { name: /check your email/i }).waitFor({ timeout: 15_000 });
  await signInThroughPage(page);
}

export async function signInThroughPage(page) {
  await goto(page, '/account/sign-in');
  await fill(page, [
    [/^email/i, ACCOUNT.email],
    [/^password/i, ACCOUNT.password],
  ]);
  await page.getByRole('button', { name: /^sign in/i }).click();
  await page.waitForURL(`${SITE}/account**`, { timeout: 15_000 });
}

export async function addToCart(page, handle) {
  await goto(page, `/products/${handle}`);
  const choices = page.getByRole('radio').first();
  if ((await choices.count()) > 0) await choices.check();
  await page.getByRole('button', { name: /add to cart/i }).click();
  await page.getByRole('status').filter({ hasText: /added/i }).first().waitFor({ timeout: 15_000 });
}

export async function refuseCode(page) {
  await goto(page, '/cart');
  await page.getByLabel(/discount code/i).fill('NOSUCHCODE');
  await page.getByRole('button', { name: /^apply$/i }).click();
  await page.getByRole('alert').first().waitFor({ timeout: 15_000 });
}

export async function fillCheckout(page) {
  await goto(page, '/checkout');
  await fill(page, [
    [/^email$/i, ACCOUNT.email],
    [/^first name$/i, ACCOUNT.first],
    [/^last name$/i, ACCOUNT.last],
    [/^address line 1$/i, ADDRESS.line1],
    [/^city$/i, ADDRESS.city],
    [/^region$/i, ADDRESS.region],
    [/^postal code$/i, ADDRESS.postal_code],
    [/^country$/i, ADDRESS.country],
    [/^phone$/i, ADDRESS.phone],
  ]);
  await page.getByRole('button', { name: /^save address$/i }).click();
  await page
    .getByRole('status')
    .filter({ hasText: /order total is now|updating/i })
    .first()
    .waitFor({
      timeout: 15_000,
    });
  // Shipping options come from the server render; reload once the address is on the cart.
  await goto(page, '/checkout');
  await page.getByRole('radio', { name: /standard/i }).check();
  await page
    .getByRole('status')
    .filter({ hasText: /order total is now|updating/i })
    .first()
    .waitFor({
      timeout: 15_000,
    });
}

/** Places an order through the page and returns the order number from the confirmation address. */
export async function placeOrder(page) {
  await fillCheckout(page);
  await page.getByLabel(/i accept the|terms of sale/i).check();
  await page.getByRole('button', { name: /place order/i }).click();
  await page.getByLabel(/payment token/i).waitFor({ timeout: 15_000 });
  await page.getByLabel(/payment token/i).fill('ok-test-token');
  await page.getByRole('button', { name: /confirm payment/i }).click();
  await page.waitForURL(/\/order\/[^/]+\/confirmed/, { timeout: 30_000 });
  return decodeURIComponent(new URL(page.url()).pathname.split('/')[2]);
}

export async function saveAccountAddress(page) {
  await goto(page, '/account/addresses');
  const add = page.getByRole('button', { name: /add address/i });
  if ((await add.count()) > 0) await add.click();
  await fill(page, [
    [/^first name$/i, ACCOUNT.first],
    [/^last name$/i, ACCOUNT.last],
    [/address line 1|^line 1|street/i, ADDRESS.line1],
    [/^city$/i, ADDRESS.city],
    [/postal|pin/i, ADDRESS.postal_code],
    [/country/i, ADDRESS.country],
  ]);
  await page.getByRole('button', { name: /save address|save/i }).click();
  await page
    .getByRole('button', { name: /^delete$/i })
    .first()
    .waitFor({ timeout: 15_000 });
}

export async function openFirstDialog(page, name) {
  await page.getByRole('button', { name }).first().click();
  await page.getByRole('dialog').waitFor();
}

/**
 * `needs` picks the browser state: guest (fresh), cart (a line in the cart), signed-in (the account and order made by the run).
 * `path` may be a function of the seed data. `prepare` leaves the page in the state under test. `strict` turns a
 * target-size or colour-contrast "incomplete" into a failure so a person reviews it.
 */
export const PAGES = [
  { name: 'Home', path: () => '/', needs: 'guest', noScript: true },
  { name: 'Shop listing', path: () => '/shop', needs: 'guest', noScript: true },
  // Listing min is a major-unit display amount (INR); 500 becomes 50000 minor units for the chip.
  { name: 'Listing with an active filter', path: () => '/shop?min=500&sort=price_asc', needs: 'guest' },
  { name: 'Search results', path: () => '/search?q=mug', needs: 'guest', noScript: true },
  {
    name: 'Product with two options',
    path: (seed) => `/products/${seed.handles.shirt}`,
    needs: 'guest',
    noScript: true,
  },
  {
    name: 'Cart with a line and a refused code',
    path: () => '/cart',
    needs: 'cart',
    prepare: refuseCode,
    noScript: true,
  },
  { name: 'Checkout', path: () => '/checkout', needs: 'cart', prepare: fillCheckout, strict: true },
  { name: 'Order lookup', path: () => '/order-lookup', needs: 'guest' },
  { name: 'Sign in', path: () => '/account/sign-in', needs: 'guest' },
  { name: 'Register', path: () => '/account/register', needs: 'guest' },
  { name: 'Forgot password', path: () => '/account/forgot-password', needs: 'guest' },
  {
    name: 'Reset password with a token',
    path: () => '/account/reset-password?token=ZmFrZS10b2tlbi1mb3ItdGhlLXRlc3Q',
    needs: 'guest',
    strict: true,
  },
  {
    name: 'Verify email with a token',
    path: () => '/account/verify-email?token=ZmFrZS10b2tlbi1mb3ItdGhlLXRlc3Q',
    needs: 'guest',
    strict: true,
  },
  { name: 'Account home', path: () => '/account', needs: 'signed-in', strict: true },
  { name: 'Orders', path: () => '/account/orders', needs: 'signed-in', strict: true },
  {
    name: 'Order detail',
    path: (seed) => `/account/orders/${seed.orderId}`,
    needs: 'signed-in',
    strict: true,
  },
  {
    name: 'Addresses with the delete dialog open',
    path: () => '/account/addresses',
    needs: 'signed-in',
    prepare: (page) => openFirstDialog(page, /^delete$/i),
    strict: true,
  },
  { name: 'Profile', path: () => '/account/profile', needs: 'signed-in', strict: true },
  {
    name: 'Privacy with the deletion dialog open',
    path: () => '/account/privacy',
    needs: 'signed-in',
    prepare: (page) => openFirstDialog(page, /delete my account/i),
    strict: true,
  },
  { name: 'Not found', path: () => '/no-such-page', needs: 'guest', expectStatus: 404 },
];
