'use client';

import { MarketProvider } from '@/contexts/MarketContext';
import { PolymarketCategoryProvider } from '@/contexts/PolymarketCategoryContext';
import { ReactNode } from 'react';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <MarketProvider>
      <PolymarketCategoryProvider>
        {children}
      </PolymarketCategoryProvider>
    </MarketProvider>
  );
}


