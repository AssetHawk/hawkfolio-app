/**
 * What DeFi actually is, drawn once.
 *
 * The diagram exists because the word "DeFi" covers several unrelated
 * mechanics, and a list of protocol names explains none of them. What they
 * share is a shape: assets leave your wallet, do a job inside a contract, and
 * come back with something extra. So the drawing is that shape — one source,
 * three jobs, one return — and the three middle nodes are the three jobs
 * Hawkfolio can actually read on chain today.
 *
 * Pure SVG, no library. It carries no live data and never will: the moment a
 * diagram shows real numbers, readers start reading it as a chart, and this is
 * a definition, not a measurement.
 *
 * Colours are the asset-class hues, not gold. Gold means "interactive"
 * everywhere in this app, and nothing here is clickable.
 */

const LANES = [
  {
    label: 'Stake',
    detail: 'Back the network, earn rewards',
    color: 'var(--color-class-crypto)',
    y: 46,
  },
  {
    label: 'Lend',
    detail: 'Supply a pool, earn interest',
    color: 'var(--color-class-stock)',
    y: 100,
  },
  {
    label: 'Provide liquidity',
    detail: 'Seed a market, earn fees',
    color: 'var(--color-class-nft)',
    y: 154,
  },
] as const;

/** Left node right edge, lane column centre, right node left edge. */
const X_FROM = 118;
const X_MID = 280;
const X_TO = 442;

/**
 * An S-curve rather than a straight line: three parallel horizontals read as a
 * table, and the point is that one balance splits and rejoins.
 */
function lanePath(y: number, from: number, to: number) {
  const midY = 100;
  const startY = from === X_FROM ? midY : y;
  const endY = to === X_TO ? midY : y;
  const c = (to - from) / 2;
  return `M ${from} ${startY} C ${from + c} ${startY}, ${to - c} ${endY}, ${to} ${endY}`;
}

export default function DefiFlowDiagram({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 560 200"
      className={className}
      role="img"
      aria-label="Diagram: assets leave your wallet, are staked, lent or supplied as liquidity, and return with yield."
    >
      <defs>
        {/* Faint wash behind the middle column, so the three jobs read as one
            region — the part that is "the protocol" — without a hard border. */}
        <linearGradient id="defi-wash" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="var(--color-navy-light)" stopOpacity="0" />
          <stop offset="50%" stopColor="var(--color-navy-light)" stopOpacity="0.9" />
          <stop offset="100%" stopColor="var(--color-navy-light)" stopOpacity="0" />
        </linearGradient>
      </defs>

      <rect x={150} y={8} width={260} height={184} rx={16} fill="url(#defi-wash)" />

      {LANES.map((lane, index) => (
        <g key={lane.label}>
          {/* Two strokes per connector: a dim static one so the path is legible
              when the animation is suppressed, and a dashed one that travels. */}
          <path
            d={lanePath(lane.y, X_FROM, X_MID - 62)}
            fill="none"
            stroke={lane.color}
            strokeOpacity={0.22}
            strokeWidth={1.5}
          />
          <path
            d={lanePath(lane.y, X_MID + 62, X_TO)}
            fill="none"
            stroke={lane.color}
            strokeOpacity={0.22}
            strokeWidth={1.5}
          />
          <path
            d={lanePath(lane.y, X_FROM, X_MID - 62)}
            fill="none"
            stroke={lane.color}
            strokeWidth={1.5}
            strokeDasharray="4 10"
            className="animate-dash-flow"
            style={{ animationDelay: `${index * 0.22}s` }}
          />
          <path
            d={lanePath(lane.y, X_MID + 62, X_TO)}
            fill="none"
            stroke={lane.color}
            strokeWidth={1.5}
            strokeDasharray="4 10"
            className="animate-dash-flow"
            style={{ animationDelay: `${index * 0.22 + 0.5}s` }}
          />

          <rect
            x={X_MID - 62}
            y={lane.y - 17}
            width={124}
            height={34}
            rx={10}
            fill="var(--color-navy)"
            stroke={lane.color}
            strokeOpacity={0.5}
          />
          <text
            x={X_MID}
            y={lane.y + 4}
            textAnchor="middle"
            className="fill-bone text-[11px] font-semibold"
          >
            {lane.label}
          </text>
        </g>
      ))}

      {/* Source */}
      <rect
        x={18}
        y={72}
        width={100}
        height={56}
        rx={12}
        fill="var(--color-navy)"
        stroke="var(--color-line-bright)"
      />
      <text x={68} y={96} textAnchor="middle" className="fill-bone text-[11px] font-semibold">
        Your wallet
      </text>
      <text x={68} y={112} textAnchor="middle" className="fill-faint text-[9px]">
        assets you hold
      </text>

      {/* Return */}
      <rect
        x={442}
        y={72}
        width={100}
        height={56}
        rx={12}
        fill="var(--color-navy)"
        stroke="var(--color-gain-deep)"
      />
      <text x={492} y={96} textAnchor="middle" className="fill-bone text-[11px] font-semibold">
        Yield
      </text>
      <text x={492} y={112} textAnchor="middle" className="fill-faint text-[9px]">
        rewards + fees
      </text>
    </svg>
  );
}
