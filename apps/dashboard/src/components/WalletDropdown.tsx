'use client';

import { getWallet, setTradingMode } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useEffect, useRef, useState } from 'react';
import Image from 'next/image';

interface WalletDropdownProps {
  tradingMode: 'PAPER' | 'LIVE';
  onTradingModeChange: (mode: 'PAPER' | 'LIVE') => void;
  paperBalance?: number;
}

export function WalletDropdown({ tradingMode, onTradingModeChange, paperBalance = 1000 }: WalletDropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [liveWallet, setLiveWallet] = useState<{
    hasWallet: boolean;
    address: string | null;
    balance: { usdc: number; pol: number };
  } | null>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showModeConfirm, setShowModeConfirm] = useState(false);
  const [password, setPassword] = useState('');

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setShowModeConfirm(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const fetchWallet = async () => {
    try {
      setLoading(true);
      const response = await getWallet();
      if (response.success) {
        setLiveWallet({
          hasWallet: response.data.hasWallet,
          address: response.data.address,
          balance: {
            usdc: response.data.balance.usdc,
            pol: response.data.balance.matic || 0
          }
        });
      }
    } catch (err) {
      setLiveWallet({ hasWallet: false, address: null, balance: { usdc: 0, pol: 0 } });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchWallet();
    const interval = setInterval(fetchWallet, 15000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(null), 5000);
      return () => clearTimeout(timer);
    }
  }, [error]);

  const handleModeSwitch = async () => {
    const newMode = tradingMode === 'PAPER' ? 'LIVE' : 'PAPER';

    // If switching to LIVE mode (real money), require password confirmation
    if (newMode === 'LIVE') {
      const storedAuth = localStorage.getItem('poly_auth');
      if (!storedAuth || !password) {
        setError('Please enter your dashboard password to enable live trading');
        return;
      }
    }

    try {
      const response = await setTradingMode(newMode);
      if (response.success) {
        onTradingModeChange(newMode);
        setPassword('');
      } else {
        setError(response.error || 'Failed to switch');
      }
    } catch {
      setError('Failed to switch mode');
    }
    setShowModeConfirm(false);
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const currentBalance = tradingMode === 'PAPER'
    ? paperBalance
    : (liveWallet?.balance.usdc || 0);

  return (
    <div className="relative flex items-center gap-2" ref={dropdownRef}>
      {/* Trigger Button */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        className={cn(
          'flex items-center gap-1.5 sm:gap-2 px-2 sm:px-3 py-1.5 rounded-lg text-xs sm:text-sm font-medium border transition-colors',
          tradingMode === 'LIVE'
            ? 'bg-accent/10 border-accent/30 text-accent hover:bg-accent/20'
            : 'bg-card border-border text-muted hover:text-white hover:bg-white/5'
        )}
      >
        <span className={cn(
          'w-2 h-2 rounded-full shrink-0',
          tradingMode === 'LIVE' ? 'bg-accent animate-pulse' : 'bg-warning'
        )} />
        <span className="hidden sm:inline">{tradingMode === 'LIVE' ? 'USDC' : tradingMode}</span>
        <span className="hidden sm:inline text-muted">|</span>
        <span className="font-mono">${currentBalance.toFixed(0)}</span>
        <svg className={cn('w-3 h-3 sm:w-4 sm:h-4 transition-transform shrink-0', isOpen && 'rotate-180')} fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      {/* X (Twitter) Link - Hidden on mobile */}
      <a
        href="https://x.com/TwoLegBandit"
        target="_blank"
        rel="noopener noreferrer"
        className="hidden sm:flex items-center justify-center w-8 h-8 rounded-lg text-muted hover:text-white hover:bg-white/5 transition-colors"
        title="Follow on X"
      >
        <svg className="w-5 h-5" viewBox="0 0 24 24" fill="currentColor">
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
        </svg>
      </a>


      {/* Dropdown Panel */}
      {isOpen && (
        <div className="absolute right-0 top-full mt-2 w-80 rounded-xl border border-border bg-card shadow-card z-50 overflow-hidden">

          {/* Header */}
          <div className="flex items-center justify-between px-3 py-2.5 border-b border-white/5 bg-black/20">
            <div className="flex items-center gap-2">
              <div className={cn(
                'w-6 h-6 rounded-lg flex items-center justify-center',
                tradingMode === 'LIVE'
                  ? 'bg-gradient-to-br from-danger/20 to-danger/5 border border-danger/20'
                  : 'bg-gradient-to-br from-warning/20 to-warning/5 border border-warning/20'
              )}>
                {tradingMode === 'LIVE' ? (
                  <svg className="w-3 h-3 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                ) : (
                  <svg className="w-3 h-3 text-warning" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                )}
              </div>
              <div>
                <span className="text-xs font-medium text-white">
                  {tradingMode === 'LIVE' ? 'Live Trading' : 'Paper Trading'}
                </span>
                <p className="text-[10px] text-muted">
                  {tradingMode === 'LIVE' ? 'Active' : 'Simulated'}
                </p>
              </div>
            </div>
            <button
              onClick={() => setShowModeConfirm(true)}
              className={cn(
                'px-2 py-1 rounded text-[10px] font-medium border transition-colors',
                tradingMode === 'PAPER'
                  ? 'border-danger/30 text-danger hover:bg-danger/10'
                  : 'border-warning/30 text-warning hover:bg-warning/10'
              )}
            >
              Switch to {tradingMode === 'PAPER' ? 'LIVE' : 'PAPER'}
            </button>
          </div>

          {/* Error */}
          {error && (
            <div className="mx-3 mt-3 p-2 bg-danger/10 border border-danger/30 rounded-lg text-danger text-[10px]">
              {error}
            </div>
          )}

          {/* Content */}
          <div className="p-3 space-y-3">

            {/* PAPER MODE CONTENT */}
            {tradingMode === 'PAPER' && (
              <div className="bg-gradient-to-br from-warning/10 to-warning/5 border border-warning/20 rounded-lg p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[10px] text-muted uppercase tracking-wide">Paper Balance</span>
                  <span className="text-[10px] text-warning font-medium">ACTIVE</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted">USDC</span>
                  <span className="font-mono text-lg font-bold text-white">${paperBalance.toFixed(2)}</span>
                </div>
                <p className="text-[10px] text-muted mt-2 pt-2 border-t border-warning/10">
                  Paper trades don't use real funds
                </p>
              </div>
            )}

            {/* LIVE MODE CONTENT */}
            {tradingMode === 'LIVE' && (
              <>
                {loading && !liveWallet ? (
                  <div className="text-center py-4">
                    <div className="w-6 h-6 border-2 border-danger/30 border-t-danger rounded-full animate-spin mx-auto mb-2" />
                    <p className="text-xs text-muted">Loading wallet...</p>
                  </div>
                ) : liveWallet?.hasWallet ? (
                  <div className="space-y-3">
                    {/* Address */}
                    <div className="bg-white/[0.02] border border-white/5 rounded-lg p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] text-muted uppercase">Address</span>
                        <button
                          onClick={() => liveWallet.address && copyToClipboard(liveWallet.address)}
                          className="font-mono text-[10px] text-muted hover:text-white transition-colors"
                        >
                          {liveWallet.address?.slice(0, 6)}...{liveWallet.address?.slice(-4)}
                        </button>
                      </div>
                    </div>

                    {/* Balance */}
                    <div className="bg-gradient-to-br from-accent/10 to-accent/5 border border-accent/20 rounded-lg p-3">
                      <div className="text-[10px] text-muted uppercase mb-1">USDC Balance</div>
                      <div className="font-mono text-lg font-bold text-accent">
                        ${liveWallet.balance.usdc.toFixed(2)}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-4">
                    <p className="text-xs text-muted">No wallet configured</p>
                  </div>
                )}
              </>
            )}

            {/* Mode Switch Confirmation */}
            {showModeConfirm && (
              <div className={cn(
                'rounded-lg border p-3',
                tradingMode === 'PAPER' ? 'border-danger/30 bg-danger/5' : 'border-warning/30 bg-warning/5'
              )}>
                {tradingMode === 'PAPER' ? (
                  <div className="text-[10px] text-danger space-y-1 mb-3">
                    <p className="font-medium">⚠️ Enable LIVE trading?</p>
                    <p>• Real money will be used</p>
                    <p>• You are responsible for losses</p>
                  </div>
                ) : (
                  <div className="space-y-2 mb-3">
                    <p className="text-[10px] text-warning font-medium">🔒 Enter password to switch to PAPER mode:</p>
                    <input
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      onKeyPress={(e) => e.key === 'Enter' && handleModeSwitch()}
                      placeholder="Password"
                      className="w-full bg-white/[0.03] border border-white/10 rounded px-2 py-1.5 text-xs text-white placeholder-muted focus:outline-none focus:border-warning/50"
                      autoFocus
                    />
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setShowModeConfirm(false);
                      setPassword('');
                    }}
                    className="flex-1 py-1.5 text-[10px] border border-border rounded-lg hover:bg-white/5 transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleModeSwitch}
                    className={cn(
                      'flex-1 py-1.5 text-[10px] rounded-lg font-medium transition-colors',
                      tradingMode === 'PAPER'
                        ? 'bg-danger text-white hover:bg-danger/90'
                        : 'bg-warning text-black hover:bg-warning/90'
                    )}
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="px-3 py-2 border-t border-white/5 flex items-center justify-between text-[10px] text-muted bg-black/20">
            <span>Polygon Network</span>
            <button onClick={fetchWallet} className="hover:text-white transition-colors">
              Refresh
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
