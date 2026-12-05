import {
  Bitcoin,
  Home,
  ImageIcon,
  Landmark,
  LineChart,
  PiggyBank,
  ShieldCheck,
  type LucideIcon,
} from 'lucide-react';
import type { AssetClass } from '@/shared/portfolio';

export interface AssetClassMeta {
  label: string;
  /** Hex, for inline chart/bar fills. Mirrors the --color-class-* tokens. */
  hex: string;
  icon: LucideIcon;
  /** Placeholder text for the symbol field of this class. */
  symbolHint: string;
  symbolLabel: string;
}

export const ASSET_CLASS_META: Record<AssetClass, AssetClassMeta> = {
  crypto: {
    label: 'Crypto',
    hex: '#35BFA4',
    icon: Bitcoin,
    symbolHint: 'ETH',
    symbolLabel: 'Ticker',
  },
  stock: {
    label: 'Stocks',
    hex: '#8FB4E8',
    icon: LineChart,
    symbolHint: 'AAPL',
    symbolLabel: 'Ticker',
  },
  nft: {
    label: 'NFTs',
    hex: '#BE8CF2',
    icon: ImageIcon,
    // The OpenSea slug, which is what artwork lookups key on — it's the last
    // path segment of the collection's OpenSea URL, not a prettified name.
    symbolHint: 'boredapeyachtclub',
    symbolLabel: 'Collection slug',
  },
  /*
   * The three off-chain classes. Each takes a short name for the *thing* rather
   * than a ticker, because there is no ticker: "Maple Street" is how you will
   * recognise the row, and forcing it into a symbol field would make the list
   * read like a stock screen for assets that are nothing of the sort.
   */
  property: {
    label: 'Property',
    hex: '#C98A5E',
    icon: Home,
    symbolHint: 'Maple Street',
    symbolLabel: 'Name',
  },
  cash: {
    label: 'Cash',
    hex: '#7FA88C',
    icon: PiggyBank,
    symbolHint: 'Savings',
    symbolLabel: 'Name',
  },
  insurance: {
    label: 'Insurance',
    hex: '#A8899E',
    icon: ShieldCheck,
    symbolHint: 'Whole life',
    symbolLabel: 'Name',
  },
  other: {
    label: 'Other',
    hex: '#8A93A8',
    icon: Landmark,
    symbolHint: 'CASH',
    symbolLabel: 'Label',
  },
};
