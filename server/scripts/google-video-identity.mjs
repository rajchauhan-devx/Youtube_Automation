export function googleGeminiHome(email = '') {
  const url = new URL('https://gemini.google.com/app?hl=en');
  if (email) url.searchParams.set('authuser', email);
  return url.href;
}

export function googleVidsHome(email = '') {
  const url = new URL('https://docs.google.com/videos/u/0/?hl=en');
  if (email) url.searchParams.set('authuser', email);
  return url.href;
}

export async function readGoogleAccountEmail(page) {
  const account = page.locator('[aria-label^="Google Account:" i], [title^="Google Account:" i]');
  for (const item of await account.all()) {
    if (!await item.isVisible()) continue;
    for (const attribute of ['aria-label', 'title']) {
      const label = await item.getAttribute(attribute);
      const email = label?.match(/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i)?.[0];
      if (email) return email.toLowerCase();
    }
  }
  return '';
}
