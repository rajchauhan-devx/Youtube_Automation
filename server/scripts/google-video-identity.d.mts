import type { Page } from 'playwright';
export function googleGeminiHome(email?: string): string;
export function googleVidsHome(email?: string): string;
export function readGoogleAccountEmail(page: Page): Promise<string>;
