/**
 * Single source of truth for the site's <title>, meta description, and
 * Open Graph defaults.
 *
 * Per-page overrides go through the `<Seo />` component or the `seo` prop on
 * `<Page />`. The static fallback in `src/client/index.html` should mirror
 * `siteName` so non-JS crawlers and the first paint show the right title.
 *
 * The wordmark is lowercase by brand rule, so `siteName` is lowercase too —
 * that carries into the <title>, which is the wordmark's most-seen surface.
 */

export interface SeoConfig {
  siteName: string;
  /**
   * Site-wide default meta description used when a page does not provide one.
   * Aim for 70–160 characters of plain prose (no marketing fluff, no emojis).
   */
  description: string;
  /** Renders the final <title>. Receives the per-page title (if any). */
  formatTitle: (title?: string) => string;
}

const siteName = 'hawkfolio';

const description =
  'Hawkfolio tracks crypto, stocks and NFTs in one place and visualises them together, so everything you own reads as a single, elevated view.';

export const seoConfig: SeoConfig = {
  siteName,
  description,
  formatTitle: (title) => (title ? `${title} · ${siteName}` : siteName),
};
