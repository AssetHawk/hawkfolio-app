'use client';

import { useState } from 'react';
import { ASSET_CLASS_META } from '@/client/lib/assetClasses';
import { cn } from '@/client/lib/utils';
import type { AssetClass } from '@/shared/portfolio';

/**
 * The asset's own brand mark, over the class-tinted chip it replaces.
 *
 * Layered rather than swapped, for two reasons. The chip stays the same size
 * whatever happens, so nothing around it shifts as images load; and the class
 * glyph underneath doubles as the loading state and the permanent fallback — a
 * logo that never arrives simply never covers it.
 *
 * The mark gets a **light backing**, which is not decoration: plenty of brand
 * marks are near-black on transparent (XRP and HBAR both are), and those are
 * invisible on navy. A pale chip is the only way one component renders both a
 * dark mark and a light one legibly.
 */
export function AssetLogo({
  assetClass,
  logoUrl,
  size = 'sm',
}: {
  assetClass: AssetClass;
  logoUrl: string | null;
  size?: 'sm' | 'lg';
}) {
  const [loaded, setLoaded] = useState(false);
  const [broken, setBroken] = useState(false);
  const meta = ASSET_CLASS_META[assetClass];
  const Icon = meta.icon;
  const large = size === 'lg';

  return (
    <span
      className={cn(
        'relative flex shrink-0 items-center justify-center border',
        large ? 'size-12 rounded-lg' : 'size-8 rounded-md'
      )}
      style={{
        borderColor: `${meta.hex}44`,
        backgroundColor: `${meta.hex}14`,
        color: meta.hex,
      }}
    >
      <Icon className={large ? 'size-6' : 'size-4'} aria-hidden="true" />
      {logoUrl && !broken && (
        <img
          src={logoUrl}
          alt=""
          loading="lazy"
          decoding="async"
          /**
           * The logo hosts see the reader's IP either way — unavoidable for a
           * browser-loaded image, and the privacy policy says so plainly. What
           * is avoidable is handing them the page URL alongside it, which on an
           * asset detail route is a statement about what someone holds.
           */
          referrerPolicy="no-referrer"
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
          className={cn(
            'absolute inset-0 size-full bg-bone object-contain transition-opacity duration-300',
            large ? 'rounded-[7px] p-1' : 'rounded-[7px] p-0.5',
            loaded ? 'opacity-100' : 'opacity-0'
          )}
        />
      )}
    </span>
  );
}
