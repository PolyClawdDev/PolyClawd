'use client';

import { useMarket, MarketType } from '@/contexts/MarketContext';
import { cn } from '@/lib/utils';
import { useState, useRef, useEffect } from 'react';
import Image from 'next/image';

export function MarketSelector() {
  const { market, config, setMarket, markets } = useMarket();
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Close dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const getLogoSrc = (marketId: MarketType) => {
    return marketId === 'BTC' ? '/btc-logo.png' : '/SOL.png';
  };

  const getDisplayName = (marketId: MarketType) => {
    return marketId === 'BTC' ? 'BTC' : 'SOL';
  };

  return (
    <div className="relative" ref={dropdownRef}>
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={cn(
          'flex items-center gap-1.5 sm:gap-2 px-2 sm:px-3 py-1.5 rounded-lg border transition-all duration-200',
          'bg-gradient-to-br from-white/5 to-white/[0.02] hover:from-white/10 hover:to-white/5',
          'border-white/10 hover:border-white/20'
        )}
      >
        <Image 
          src={getLogoSrc(market)}
          alt={market}
          width={20}
          height={20}
          className="rounded-full w-4 h-4 sm:w-5 sm:h-5"
        />
        <span className="text-xs sm:text-sm font-medium text-white">{market}</span>
        <svg 
          className={cn('w-3 h-3 text-muted transition-transform', isOpen && 'rotate-180')} 
          fill="none" 
          viewBox="0 0 24 24" 
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {isOpen && (
        <div className="absolute top-full left-0 mt-2 w-48 rounded-xl border border-white/10 bg-card/95 backdrop-blur-xl shadow-2xl overflow-hidden z-50">
          <div className="p-2">
            <div className="text-[10px] text-muted uppercase tracking-wider px-2 mb-2">Select Market</div>
            {markets.map((m) => (
              <button
                key={m.id}
                onClick={() => {
                  setMarket(m.id);
                  setIsOpen(false);
                }}
                className={cn(
                  'w-full flex items-center gap-3 px-3 py-2.5 rounded-lg transition-all duration-200',
                  market === m.id 
                    ? 'bg-white/10 border border-white/20' 
                    : 'hover:bg-white/5 border border-transparent'
                )}
              >
                <Image 
                  src={getLogoSrc(m.id)}
                  alt={m.id}
                  width={32}
                  height={32}
                  className="rounded-lg"
                />
                <div className="text-left">
                  <div className="text-sm font-medium text-white">{m.id}</div>
                  <div className="text-[10px] text-muted">{m.name}</div>
                </div>
                {market === m.id && (
                  <svg className="w-4 h-4 ml-auto text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                )}
              </button>
            ))}
          </div>
          <div className="px-4 py-2 bg-white/[0.02] border-t border-white/5">
            <div className="text-[9px] text-muted">
              Each market runs on a separate bot instance
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


