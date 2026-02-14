'use client';

import { useState, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { getClaimable, redeemClaimable } from '@/lib/api';

interface ClaimableNotificationProps {
  className?: string;
}

export function ClaimableNotification({ className }: ClaimableNotificationProps) {
  const [claimable, setClaimable] = useState<{
    count: number;
    total: number;
  } | null>(null);
  const [isRedeeming, setIsRedeeming] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const fetchClaimable = async () => {
    try {
      const response = await getClaimable();
      if (response.success && response.data) {
        setClaimable({
          count: response.data.count,
          total: response.data.total,
        });
      }
    } catch (err) {
      console.error('Failed to fetch claimable:', err);
    }
  };

  useEffect(() => {
    fetchClaimable();
    // Check every 2 minutes
    const interval = setInterval(fetchClaimable, 120000);
    return () => clearInterval(interval);
  }, []);

  const handleRedeem = async () => {
    setIsRedeeming(true);
    setMessage(null);
    try {
      const response = await redeemClaimable();
      if (response.success) {
        setMessage('Redemption started! Check logs for progress.');
        // Refresh after a short delay
        setTimeout(fetchClaimable, 5000);
      } else {
        setMessage('Failed to start redemption');
      }
    } catch (err) {
      setMessage('Error starting redemption');
    } finally {
      setIsRedeeming(false);
    }
  };

  // Don't show if nothing claimable
  if (!claimable || claimable.count === 0) {
    return null;
  }

  return (
    <div className={cn(
      'relative overflow-hidden rounded-xl border-2 border-accent/50 bg-gradient-to-r from-accent/20 via-accent/10 to-accent/20 p-4 shadow-lg shadow-accent/20',
      className
    )}>
      {/* Animated background */}
      <div className="absolute inset-0 bg-gradient-to-r from-transparent via-accent/10 to-transparent animate-pulse" />
      
      <div className="relative flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          {/* Icon */}
          <div className="w-12 h-12 rounded-xl bg-gradient-to-br from-accent to-accent/50 flex items-center justify-center shadow-lg">
            <svg className="w-6 h-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          
          {/* Text */}
          <div>
            <div className="flex items-center gap-2">
              <span className="text-lg font-bold text-white">💰 Winnings Available!</span>
              <span className="px-2 py-0.5 bg-accent/30 rounded-full text-xs font-bold text-accent animate-pulse">
                CLAIM NOW
              </span>
            </div>
            <p className="text-sm text-muted">
              <span className="text-accent font-bold">{claimable.count}</span> resolved position{claimable.count > 1 ? 's' : ''} worth approximately{' '}
              <span className="text-accent font-bold">${claimable.total.toFixed(2)}</span>
            </p>
          </div>
        </div>

        {/* Claim button */}
        <button
          onClick={handleRedeem}
          disabled={isRedeeming}
          className={cn(
            'px-6 py-3 rounded-xl font-bold text-sm transition-all shadow-lg',
            isRedeeming
              ? 'bg-accent/30 text-white/50 cursor-not-allowed'
              : 'bg-accent text-black hover:bg-accent/90 hover:scale-105 active:scale-95'
          )}
        >
          {isRedeeming ? (
            <div className="flex items-center gap-2">
              <div className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin" />
              <span>Claiming...</span>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span>Claim Winnings</span>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
              </svg>
            </div>
          )}
        </button>
      </div>

      {/* Message */}
      {message && (
        <div className="mt-3 p-2 bg-black/30 rounded-lg text-xs text-center text-muted">
          {message}
        </div>
      )}
    </div>
  );
}

