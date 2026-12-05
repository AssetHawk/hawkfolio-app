/**
 * Shared shell for the privacy policy and the terms.
 *
 * Clauses are passed as data and numbered from their index rather than typed
 * into each heading. Hand-numbered legal documents drift the moment a clause is
 * inserted, and a policy that refers to "clause 7" while the heading says 8 is
 * the kind of error nobody notices until it matters.
 *
 * Long-form reading, so the measure is capped near 70 characters and the type
 * is left at body size — legal text that has been shrunk to look less
 * intimidating is a dark pattern, and a mild one is still one.
 */

import React from 'react';
import { Link } from 'react-router-dom';
import { Mail } from 'lucide-react';
import Page from '@/client/components/Page';
import { CONTACT_EMAIL, LAST_UPDATED } from '@/shared/legal';

export type Clause = {
  title: string;
  body: React.ReactNode;
};

/** Anchor id, so a clause can be linked to directly in correspondence. */
function slugify(title: string) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function P({ children }: { children: React.ReactNode }) {
  return <p className="text-sm leading-relaxed text-mute">{children}</p>;
}

/** Emphasis inside prose. Never gold — gold means interactive in this app. */
export function Em({ children }: { children: React.ReactNode }) {
  return <strong className="font-semibold text-bone-dim">{children}</strong>;
}

export function Bullets({ items }: { items: React.ReactNode[] }) {
  return (
    <ul className="flex flex-col gap-2">
      {items.map((item, index) => (
        <li key={index} className="flex gap-2.5 text-sm leading-relaxed text-mute">
          <span aria-hidden className="mt-[0.55rem] size-1 shrink-0 rounded-full bg-gold/60" />
          <span>{item}</span>
        </li>
      ))}
    </ul>
  );
}

/** For the handful of statements a reader must not skim past. */
export function Callout({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-line-bright bg-navy-light/60 p-4 text-sm leading-relaxed text-bone-dim">
      {children}
    </div>
  );
}

export function LegalDocument({
  title,
  description,
  summary,
  clauses,
}: {
  title: string;
  /** Meta description. */
  description: string;
  /** One short paragraph in plain language, before the numbered clauses. */
  summary: React.ReactNode;
  clauses: Clause[];
}) {
  return (
    <Page seo={{ title: `${title} — hawkfolio`, description }}>
      <article className="mx-auto w-full max-w-[68ch] animate-fade-in pb-4">
        <header className="border-b border-line pb-6">
          <h1 className="font-display text-2xl font-extrabold tracking-[-0.02em] text-bone sm:text-3xl">
            {title}
          </h1>
          <p className="mt-2 text-xs text-faint">Last updated {LAST_UPDATED}</p>
          <div className="mt-4">{summary}</div>
        </header>

        {/* Contents. Worth the space: nobody reads these top to bottom. */}
        <nav aria-label="Contents" className="mt-6 rounded-lg border border-line bg-navy/60 p-4">
          <h2 className="text-xs font-semibold tracking-wide text-faint">Contents</h2>
          <ol className="mt-2.5 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {clauses.map((clause, index) => (
              <li key={clause.title} className="text-sm">
                <a
                  href={`#${slugify(clause.title)}`}
                  className="text-mute transition-colors hover:text-gold"
                >
                  <span className="tabular-nums text-faint">{index + 1}.</span> {clause.title}
                </a>
              </li>
            ))}
          </ol>
        </nav>

        <div className="mt-8 flex flex-col gap-8">
          {clauses.map((clause, index) => (
            <section
              key={clause.title}
              id={slugify(clause.title)}
              className="animate-rise scroll-mt-20"
            >
              <h2 className="font-display text-base font-bold tracking-[-0.01em] text-bone">
                <span className="tabular-nums text-gold">{index + 1}.</span> {clause.title}
              </h2>
              <div className="mt-2.5 flex flex-col gap-3">{clause.body}</div>
            </section>
          ))}
        </div>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-6">
          <a
            href={`mailto:${CONTACT_EMAIL}`}
            className="inline-flex items-center gap-2 text-sm text-gold transition-colors hover:text-gold-glow"
          >
            <Mail className="size-4" />
            {CONTACT_EMAIL}
          </a>
          <div className="flex gap-4 text-sm text-faint">
            <Link to="/terms" className="transition-colors hover:text-mute">
              Terms
            </Link>
            <Link to="/privacy" className="transition-colors hover:text-mute">
              Privacy
            </Link>
          </div>
        </footer>
      </article>
    </Page>
  );
}
