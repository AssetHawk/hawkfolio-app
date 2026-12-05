/**
 * Deterministic stand-in artwork for collections whose real image we don't have.
 *
 * A gallery where a third of the tiles are grey boxes is a broken gallery, so
 * every tile gets *something*. The variation is entirely geometric — angle and
 * offsets derived from the slug — because the palette is fixed: the NFT class
 * violet plus gold at low alpha. Hashing the slug to a random hue would give
 * livelier tiles and wreck the rule that a colour always means one thing.
 *
 * Same slug always yields the same pattern, so a collection stays recognisable
 * between visits even before its real art resolves.
 */

/** FNV-1a. Small, fast, and stable across runs (unlike anything seeded). */
function hash(input: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export interface FallbackArt {
  /** Ready for a `style={{ background }}` — layered gradients over navy. */
  background: string;
  /** Single capital letter used as a monogram. */
  initial: string;
}

export function fallbackArt(slug: string, name: string): FallbackArt {
  const h = hash(slug || name);

  // Spread the two glows around the tile and rotate the banding, so adjacent
  // tiles in the grid don't read as copies of each other.
  const ax = 18 + (h % 64);
  const ay = 12 + ((h >> 6) % 60);
  const bx = 26 + ((h >> 12) % 60);
  const by = 30 + ((h >> 18) % 58);
  const angle = (h >> 24) % 180;

  const background = [
    `radial-gradient(120% 120% at ${ax}% ${ay}%, rgba(190, 140, 242, 0.42), transparent 58%)`,
    `radial-gradient(100% 100% at ${bx}% ${by}%, rgba(212, 175, 55, 0.16), transparent 62%)`,
    `repeating-linear-gradient(${angle}deg, rgba(244, 239, 224, 0.05) 0 2px, transparent 2px 12px)`,
    'linear-gradient(160deg, #152D4D, #071A2E)',
  ].join(', ');

  const letter = (name || slug).trim().charAt(0);
  return {
    background,
    initial: letter ? letter.toUpperCase() : '?',
  };
}
