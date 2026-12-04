import type { Locator, Page } from 'playwright';

const songPath = /^\/song\/[a-z0-9-]+$/i;
const libraryPath = '/library/my-songs';

async function songLinks(page: Page) {
  return page.locator('main a[href^="/song/"]').evaluateAll(links => links.map(link => ({
    href: link.getAttribute('href') ?? '', title: link.textContent?.trim() ?? '',
  })));
}

export async function openFlowMusicLibrary(page: Page) {
  const library = await page.context().newPage();
  try {
    await refreshLibrary(library, page.url());
    await library.locator('main a[href^="/song/"]').first().or(
      library.getByText(/no songs yet|no songs found|you haven.t created any songs/i).first(),
    ).first().waitFor({ timeout: 8000 });
    return { library, existing: new Set((await songLinks(library)).map(song => song.href)) };
  } catch (error) {
    await library.close();
    throw error;
  }
}

async function refreshLibrary(library: Page, base: string) {
  await library.goto(new URL(libraryPath, base).href, { waitUntil: 'domcontentloaded', timeout: 15_000 });
  await library.getByRole('heading', { name: 'Songs', exact: true }).waitFor({ timeout: 12_000 });
  await library.getByRole('button', { name: 'Library', exact: true }).waitFor({ timeout: 12_000 });
}

async function downloadFromCard(page: Page, card: Locator, file: string) {
  await card.getByRole('button', { name: /More options for / }).click({ timeout: 8_000 });
  await page.getByRole('menuitem', { name: 'Download', exact: true }).click({ timeout: 8_000 });
  const mp3 = page.getByRole('menuitem', { name: 'MP3', exact: true });
  await mp3.waitFor({ timeout: 8_000 });
  const event = page.waitForEvent('download', { timeout: 20_000 }).catch(() => undefined);
  // Pointer movement between a trigger and its submenu can close the menu.
  await mp3.dispatchEvent('click');
  const download = await event;
  if (!download) throw new Error('Flow Music did not start downloading the selected song.');
  await download.saveAs(file);
}

export async function downloadGeneratedFlowSong(options: {
  page: Page;
  library?: Page;
  existing: ReadonlySet<string>;
  output: string;
  cancelled: () => boolean;
  timeout?: number;
}): Promise<boolean> {
  const { page, library, existing, output, cancelled } = options;
  const deadline = Date.now() + (options.timeout ?? 150_000);
  const cards = page.locator('main').getByRole('button', { name: /^Open details for (?!generating song)/i });
  let lastRefresh = 0;
  while (Date.now() < deadline && !cancelled()) {
    const login = page.getByRole('dialog').getByRole('button', { name: /^(Log in|Sign in)$/i }).first();
    if (await login.isVisible()) throw Object.assign(new Error('Finish signing in to Flow Music before generating.'), { authRequired: true });
    if (!/^\/session\/[a-z0-9-]+$/i.test(new URL(page.url()).pathname)) {
      await page.waitForTimeout(750);
      continue;
    }
    const titles = new Set<string>();
    for (const card of await cards.all()) {
      const link = card.locator('a[href^="/song/"]').first();
      const href = await link.count() ? await link.getAttribute('href') : null;
      const more = card.getByRole('button', { name: /More options for / });
      if (href && songPath.test(href) && !existing.has(href) && await more.isVisible()) {
        await downloadFromCard(page, card, output);
        return true;
      }
      // The comparison view exposes generated titles before their permanent song links.
      if (await card.getByRole('button', { name: 'Choose', exact: true }).isVisible()) {
        const name = await card.getAttribute('aria-label');
        const title = name?.replace(/^Open details for /i, '').trim();
        if (title) titles.add(title);
      }
    }
    if (library && titles.size && Date.now() - lastRefresh > 2500) {
      lastRefresh = Date.now();
      await refreshLibrary(library, page.url());
      const song = (await songLinks(library)).find(item => songPath.test(item.href) && !existing.has(item.href) && titles.has(item.title));
      if (song) {
        const card = library.locator(`main a[href="${song.href}"]`).first()
          .locator('xpath=ancestor::*[.//button[contains(@aria-label,"More options for")]][1]');
        await downloadFromCard(library, card, output);
        return true;
      }
    }
    await page.waitForTimeout(750);
  }
  return false;
}
