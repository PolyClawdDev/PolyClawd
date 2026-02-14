'use client';

import { CategoryNav } from '@/components/CategoryNav';
import { PolymarketMarketsGrid } from '@/components/PolymarketMarketsGrid';
import { DirectionalStatus } from '@/components/DirectionalStatus';
import { LogViewer } from '@/components/LogViewer';
import { MarketInfo } from '@/components/MarketInfo';
import { Navigation } from '@/components/Navigation';
import { OrderbookDisplay } from '@/components/OrderbookDisplay';
import { StatusCard } from '@/components/StatusCard';
import RotateDeviceOverlay from '@/components/RotateDeviceOverlay';
import { useOrderbookWebSocket } from '@/hooks/useOrderbookWebSocket';
import { useWebSocket } from '@/hooks/useWebSocket';
import { getEquity, getStatus, getWallet, getTrades, sendCommand } from '@/lib/api';
import type { MarketType } from '@/lib/api';
import { formatCurrency, cn } from '@/lib/utils';
import { usePolymarketCategory } from '@/contexts/PolymarketCategoryContext';
import { useEffect, useState } from 'react';

export default function DashboardPage() {
  const [selectedMarket, setSelectedMarket] = useState<MarketType | null>(null);
  const { categorySlug, categoryTagId, categoryLabel, searchQuery } = usePolymarketCategory();

  const { isConnected, status, logs: wsLogs, orderbookTick } = useWebSocket();
  const { isConnected: obConnected, orderbook: liveOrderbook } = useOrderbookWebSocket();
  const [equityHistory, setEquityHistory] = useState<any[]>([]);
  const [initialStatus, setInitialStatus] = useState<any>(null);
  const [tradingMode, setTradingMode] = useState<'PAPER' | 'LIVE'>('PAPER');
  const [walletBalance, setWalletBalance] = useState<number>(0);
  const [trades, setTrades] = useState<any[]>([]);
  const [totalPlatformPnL, setTotalPlatformPnL] = useState<number>(0);
  const [closeLoading, setCloseLoading] = useState(false);

  useEffect(() => {
    const fetchWallet = async () => {
      try {
        const response = await getWallet();
        if (response.success && response.data?.balance?.usdc !== undefined) {
          setWalletBalance(response.data.balance.usdc);
        }
      } catch (err) {
        console.error('Failed to fetch wallet:', err);
      }
    };
    fetchWallet();
    const interval = setInterval(fetchWallet, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const fetchTotalPnL = async () => {
      try {
        const [btcRes, solRes] = await Promise.all([
          getTrades('BTC', 1000),
          getTrades('SOL', 1000),
        ]);
        let totalPnL = 0;
        const btcTrades = btcRes.data || [];
        const solTrades = solRes.data || [];
        [...btcTrades, ...solTrades].forEach((t: any) => {
          if (t.leg === 2 && t.pnl) {
            totalPnL += t.pnl;
          }
        });
        setTotalPlatformPnL(totalPnL);
      } catch (err) {
        console.error('Failed to fetch total P&L:', err);
      }
    };
    fetchTotalPnL();
    const interval = setInterval(fetchTotalPnL, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const saved = localStorage.getItem('selected_market') as MarketType;
    const market = (saved === 'BTC' || saved === 'SOL') ? saved : 'BTC';
    setSelectedMarket(market);
  }, []);

  useEffect(() => {
    if (!selectedMarket) return;
    const fetchInitialData = async () => {
      try {
        const [equityRes, statusRes, tradesRes] = await Promise.all([
          getEquity(500, selectedMarket),
          getStatus(selectedMarket),
          getTrades(selectedMarket),
        ]);
        setEquityHistory(equityRes.data || []);
        setInitialStatus(statusRes.data);
        setTrades(tradesRes.data || []);
        if (statusRes.data?.bot?.tradingMode) {
          setTradingMode(statusRes.data.bot.tradingMode);
        }
      } catch (err) {
        console.error('Failed to fetch initial data:', err);
      }
    };
    fetchInitialData();
    const tradesInterval = setInterval(async () => {
      try {
        const tradesRes = await getTrades(selectedMarket);
        setTrades(tradesRes.data || []);
      } catch (err) {
        console.error('Failed to refresh trades:', err);
      }
    }, 10000);
    return () => clearInterval(tradesInterval);
  }, [selectedMarket]);

  useEffect(() => {
    if (status?.bot?.tradingMode) {
      setTradingMode(status.bot.tradingMode);
    }
  }, [status?.bot?.tradingMode]);

  const currentStatus = status || initialStatus;

  const portfolio = currentStatus?.portfolio || {};
  const safePortfolio = {
    cash: portfolio.cash ?? 1000,
    positions: portfolio.positions ?? { UP: 0, DOWN: 0 },
    positionValue: portfolio.positionValue ?? 0,
    unrealizedPnL: portfolio.unrealizedPnL ?? 0,
    realizedPnL: portfolio.realizedPnL ?? 0,
    equity: portfolio.equity ?? 1000,
    totalBalance: portfolio.totalBalance ?? 1000,
  };

  const displayTotalBalance = tradingMode === 'LIVE'
    ? walletBalance
    : (safePortfolio.totalBalance || safePortfolio.equity);

  const displayCash = tradingMode === 'LIVE' ? walletBalance : safePortfolio.cash;

  const botConfig = currentStatus?.bot?.config;
  const windowData = currentStatus?.window;
  const currentCycle = currentStatus?.currentCycle;
  const orderbooks = currentStatus?.orderbooks || { UP: null, DOWN: null };
  const activeHedges = currentStatus?.activeHedges || [];

  const activeHedge = activeHedges?.[0];
  const leg1 = activeHedge?.leg1;
  const leg2 = activeHedge?.leg2;

  const upLeg = leg1?.side === 'UP' ? leg1 : (leg2?.side === 'UP' ? leg2 : null);
  const downLeg = leg1?.side === 'DOWN' ? leg1 : (leg2?.side === 'DOWN' ? leg2 : null);

  const positionData = currentStatus?.position || currentStatus?.arbitrage || {};
  const upShares = upLeg?.shares ?? positionData.upShares ?? currentStatus?.upShares ?? 0;
  const upAvgPrice = upLeg?.entryPrice ?? positionData.upAvgPrice ?? currentStatus?.upAvgPrice ?? 0;
  const downShares = downLeg?.shares ?? positionData.downShares ?? currentStatus?.downShares ?? 0;
  const downAvgPrice = downLeg?.entryPrice ?? positionData.downAvgPrice ?? currentStatus?.downAvgPrice ?? 0;

  const totalCostCalc = (upShares * upAvgPrice) + (downShares * downAvgPrice);
  const profitIfUpCalc = upShares - totalCostCalc;
  const profitIfDownCalc = downShares - totalCostCalc;

  const profitIfUp = positionData.profitIfUp ?? currentStatus?.profitIfUp ?? profitIfUpCalc;
  const profitIfDown = positionData.profitIfDown ?? currentStatus?.profitIfDown ?? profitIfDownCalc;

  const totalOrders = currentStatus?.arbitrage?.totalOrders ?? positionData.totalOrders ?? currentStatus?.totalOrders ?? currentStatus?.tradeStats?.total ?? 0;
  const ordersThisWindow = currentStatus?.arbitrage?.ordersThisWindow ?? positionData.ordersThisWindow ?? currentStatus?.ordersThisWindow ?? currentStatus?.tradeStats?.thisWindow ?? 0;

  const leg1Trades = trades.filter((t: any) => t.leg === 'LEG1' || t.leg === 1);
  const leg2Trades = trades.filter((t: any) => t.leg === 'LEG2' || t.leg === 2);
  const completedCycles = leg2Trades;

  const profitableCycles = completedCycles.filter((t: any) => (t.pnl || 0) > 0.01).length;
  const lossCycles = completedCycles.filter((t: any) => (t.pnl || 0) < -0.01).length;
  const breakevenCycles = completedCycles.length - profitableCycles - lossCycles;

  const cycleStats = {
    total: leg1Trades.length,
    profitable: profitableCycles,
    breakeven: breakevenCycles,
    loss: lossCycles
  };

  const currentHedgeProfit = activeHedges
    .filter((h: any) => !h.pending && !h.resolved && h.guaranteedProfit !== undefined)
    .reduce((sum: number, h: any) => sum + (h.guaranteedProfit || 0), 0);

  const hedgePositionValue = activeHedges
    .filter((h: any) => !h.resolved && !h.sold)
    .reduce((sum: number, h: any) => sum + (h.totalCost || 0), 0);

  const hedgePositionShares = activeHedges
    .filter((h: any) => !h.resolved && !h.sold)
    .reduce((sum: number, h: any) => sum + (h.leg1?.shares || 0) + (h.leg2?.shares || 0), 0);

  const displayPositionValue = tradingMode === 'LIVE' ? hedgePositionValue : (safePortfolio.positionValue || 0);
  const displayRealizedPnL = (safePortfolio.realizedPnL != null ? safePortfolio.realizedPnL : totalPlatformPnL);
  const displayPositionShares = tradingMode === 'LIVE' ? hedgePositionShares : (safePortfolio.positions.UP + safePortfolio.positions.DOWN);

  const windowSecondsLeft = currentStatus?.currentMarket?.timeLeft ?? 0;
  const rawMarket = currentStatus?.currentMarket;

  const displayMarket = rawMarket ? {
    slug: rawMarket.slug,
    status: windowSecondsLeft > 0 ? 'live' : 'ended',
    secondsLeft: currentStatus?.currentMarket?.timeLeft ?? 0,
    startTime: windowData?.windowStart ? new Date(windowData.windowStart * 1000).toISOString() : undefined,
    endTime: windowData?.windowEnd ? new Date(windowData.windowEnd * 1000).toISOString() : undefined,
  } : null;

  const upAsk = liveOrderbook.upAsk ?? orderbooks.UP?.asks?.[0]?.price ?? orderbooks.UP?.bestAsk;
  const downAsk = liveOrderbook.downAsk ?? orderbooks.DOWN?.asks?.[0]?.price ?? orderbooks.DOWN?.bestAsk;
  const upBid = liveOrderbook.upBid ?? orderbooks.UP?.bids?.[0]?.price ?? orderbooks.UP?.bestBid;
  const downBid = liveOrderbook.downBid ?? orderbooks.DOWN?.bids?.[0]?.price ?? orderbooks.DOWN?.bestBid;

  const pnlPct = ((safePortfolio.equity - 1000) / 1000) * 100;

  return (
    <>
      <RotateDeviceOverlay />
      <div className="min-h-screen flex flex-col">
        <Navigation />

        <CategoryNav />

        <main className="flex-1 max-w-[96rem] mx-auto px-4 py-4 w-full">
          {/* ── Search results ── */}
          {searchQuery && (
            <PolymarketMarketsGrid
              tagId={null}
              tagSlug={null}
              tagLabel={null}
              searchQuery={searchQuery}
            />
          )}

          {/* ── Markets tab (category selected, but NOT __overview__) ── */}
          {!searchQuery && (categorySlug || categoryTagId) && categorySlug !== '__overview__' && (
            <PolymarketMarketsGrid
              tagId={categoryTagId}
              tagSlug={categorySlug}
              tagLabel={categoryLabel}
            />
          )}

          {/* ── Overview tab (only when explicitly selected) ── */}
          {!searchQuery && categorySlug === '__overview__' && (
          <>
          {/* Wallet / Trading Mode Bar */}
          <div className="rounded-xl border border-border bg-card p-3 mb-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={cn(
                  'w-8 h-8 rounded-lg flex items-center justify-center',
                  tradingMode === 'LIVE'
                    ? 'bg-gradient-to-br from-danger/20 to-danger/5 border border-danger/20'
                    : 'bg-gradient-to-br from-warning/20 to-warning/5 border border-warning/20'
                )}>
                  {tradingMode === 'LIVE' ? (
                    <svg className="w-4 h-4 text-danger" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4 text-warning" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                  )}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">
                      {tradingMode === 'LIVE' ? 'Live Trading' : 'Paper Trading'}
                    </span>
                    <span className={cn(
                      'px-1.5 py-0.5 rounded text-[9px] font-bold border',
                      tradingMode === 'LIVE'
                        ? 'bg-danger/20 text-danger border-danger/30'
                        : 'bg-warning/20 text-warning border-warning/30'
                    )}>
                      {tradingMode === 'LIVE' ? 'REAL FUNDS' : 'SIMULATED'}
                    </span>
                  </div>
                  <p className="text-[10px] text-muted">Polygon Network</p>
                </div>
              </div>

              <div className="flex items-center gap-4">
                {/* Balance */}
                <div className="text-right">
                  <div className="text-[10px] text-muted uppercase tracking-wide">Balance</div>
                  <div className="text-lg font-black font-mono text-white">
                    ${tradingMode === 'LIVE' ? walletBalance.toFixed(2) : safePortfolio.cash.toFixed(0)}
                  </div>
                </div>
                {/* Connection status */}
                <div className="flex items-center gap-1.5 px-2 py-1 rounded-full bg-white/5 border border-white/10">
                  <div className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-accent animate-pulse' : 'bg-danger'}`} />
                  <span className="text-[10px] text-muted">{isConnected ? 'Connected' : 'Offline'}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
            <div className="relative overflow-hidden rounded-xl border border-border bg-card p-4">
              <div className="absolute top-0 right-0 w-48 h-48 bg-accent/5 rounded-full blur-3xl -translate-y-1/2 translate-x-1/2" />
              <div className="absolute bottom-0 left-0 w-32 h-32 bg-blue-500/5 rounded-full blur-3xl translate-y-1/2 -translate-x-1/2" />

              <div className="relative flex items-center gap-2 mb-4">
                <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-accent/20 to-accent/5 border border-accent/20 flex items-center justify-center">
                  <svg className="w-3.5 h-3.5 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
                  </svg>
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">Portfolio Overview</h2>
                  <p className="text-[10px] text-muted">Real-time metrics</p>
                </div>
                <div className="ml-auto flex items-center gap-1.5 px-2 py-1 rounded-full bg-white/5 border border-white/10">
                  <div className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-accent animate-pulse' : 'bg-danger'}`} />
                  <span className="text-[10px] text-muted">{isConnected ? 'Connected' : 'Disconnected'}</span>
                </div>
              </div>

              <div className="relative grid grid-cols-3 gap-3">
                <StatusCard
                  title="Total Balance"
                  value={formatCurrency(displayTotalBalance)}
                  subtitle={`Cash: ${formatCurrency(displayCash)}`}
                  trend={pnlPct > 0 ? 'up' : pnlPct < 0 ? 'down' : 'neutral'}
                  icon={
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  }
                />
                <StatusCard
                  title="Position Value"
                  value={formatCurrency(displayPositionValue)}
                  subtitle={tradingMode === 'LIVE' ? (displayPositionShares > 0 ? `${displayPositionShares} shares` : 'Live trading') : `${safePortfolio.positions.UP + safePortfolio.positions.DOWN} shares`}
                  icon={
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
                    </svg>
                  }
                />
                <StatusCard
                  title="Realized P&L"
                  value={formatCurrency(displayRealizedPnL)}
                  trend={displayRealizedPnL > 0 ? 'up' : displayRealizedPnL < 0 ? 'down' : 'neutral'}
                  subtitle="Locked profits"
                  icon={
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  }
                />
              </div>

              <div className="relative mt-4 pt-4 border-t border-white/5">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">Current Position</span>
                    {currentStatus?.directional?.position?.side ? (
                      <span className={cn(
                        'px-2 py-0.5 rounded text-[10px] font-bold border',
                        currentStatus.directional.position.side === 'UP'
                          ? 'bg-accent/20 text-accent border-accent/30'
                          : 'bg-danger/20 text-danger border-danger/30'
                      )}>
                        LIVE
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-white/10 text-muted border border-white/10">
                        WAITING
                      </span>
                    )}
                  </div>
                </div>

                {currentStatus?.directional?.position?.side ? (() => {
                  const pos = currentStatus.directional.position;
                  const isHedged = pos.isHedged || pos.side === 'HEDGED';

                  let livePnL: number;
                  let liveBid: number;

                  if (isHedged) {
                    const upPnL = pos.upLeg ? ((upBid || 0) - pos.upLeg.entryPrice) * pos.upLeg.shares : 0;
                    const downPnL = pos.downLeg ? ((downBid || 0) - pos.downLeg.entryPrice) * pos.downLeg.shares : 0;
                    livePnL = upPnL + downPnL;
                    liveBid = 0;
                  } else {
                    liveBid = pos.side === 'UP' ? (upBid || 0) : (downBid || 0);
                    livePnL = liveBid > 0 && pos.entryPrice > 0
                      ? (liveBid - pos.entryPrice) * pos.shares
                      : (pos.unrealizedPnl || 0);
                  }

                  return (
                    <div className="space-y-3">
                      {isHedged && (
                        <div className="bg-gradient-to-r from-accent/20 to-warning/20 rounded-lg p-3 border border-accent/30">
                          <div className="flex items-center justify-between mb-2">
                            <div className="flex items-center gap-2">
                              <span className="text-xl">🛡️</span>
                              <span className="text-sm font-bold text-white">HEDGED POSITION</span>
                            </div>
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-accent/20 text-accent border border-accent/30">
                              PROTECTED
                            </span>
                          </div>
                          <div className="text-[10px] text-muted mb-2">
                            Both legs open – bot closes when combined position is in profit (loser first, then winner). Not waiting for resolution.
                          </div>
                          {pos.pnlIfUpWins !== undefined && pos.pnlIfDownWins !== undefined ? (
                            <div className="space-y-1">
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] text-muted">If UP wins:</span>
                                <span className={cn('text-xs font-bold font-mono', pos.pnlIfUpWins >= 0 ? 'text-accent' : 'text-danger')}>
                                  {pos.pnlIfUpWins >= 0 ? '+' : ''}${pos.pnlIfUpWins.toFixed(2)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between">
                                <span className="text-[10px] text-muted">If DOWN wins:</span>
                                <span className={cn('text-xs font-bold font-mono', pos.pnlIfDownWins >= 0 ? 'text-accent' : 'text-danger')}>
                                  {pos.pnlIfDownWins >= 0 ? '+' : ''}${pos.pnlIfDownWins.toFixed(2)}
                                </span>
                              </div>
                              {pos.totalCost && (
                                <div className="text-[10px] text-muted mt-1">Total invested: ${pos.totalCost.toFixed(2)}</div>
                              )}
                            </div>
                          ) : pos.guaranteedProfit !== undefined && (
                            <div className="flex items-center gap-2">
                              <span className="text-[10px] text-muted">Worst case at resolution:</span>
                              <span className={cn('text-sm font-bold font-mono', pos.guaranteedProfit >= 0 ? 'text-accent' : 'text-danger')}>
                                {pos.guaranteedProfit >= 0 ? '+' : ''}${pos.guaranteedProfit.toFixed(2)}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-4 gap-2">
                        <div className="bg-black/30 rounded-lg p-2 text-center border border-white/5">
                          <div className="text-[10px] text-muted mb-1">Side</div>
                          <div className={cn('text-lg font-bold', isHedged ? 'text-warning' : pos.side === 'UP' ? 'text-accent' : 'text-danger')}>
                            {isHedged ? 'HEDGED ' : ''}{pos.side}
                          </div>
                        </div>
                        <div className="bg-black/30 rounded-lg p-2 text-center border border-white/5">
                          <div className="text-[10px] text-muted mb-1">Shares</div>
                          <div className="text-lg font-bold text-white font-mono">{pos.shares}</div>
                        </div>
                        <div className="bg-black/30 rounded-lg p-2 text-center border border-white/5">
                          <div className="text-[10px] text-muted mb-1">{isHedged ? 'Total Cost' : 'Entry'}</div>
                          <div className="text-lg font-bold text-white font-mono">${pos.entryPrice?.toFixed(2)}</div>
                        </div>
                        <div className="bg-black/30 rounded-lg p-2 text-center border border-white/5">
                          <div className="text-[10px] text-muted mb-1">P&L</div>
                          <div className={cn('text-lg font-bold font-mono', livePnL >= 0 ? 'text-accent' : 'text-danger')}>
                            {livePnL >= 0 ? '+' : ''}${livePnL.toFixed(2)}
                          </div>
                        </div>
                      </div>

                      {isHedged && pos.upLeg && pos.downLeg && (
                        <div className="grid grid-cols-2 gap-2">
                          <div className="bg-accent/10 rounded-lg p-2 border border-accent/20">
                            <div className="flex items-center gap-1 mb-1">
                              <span className="text-[10px] font-bold text-accent">UP LEG</span>
                            </div>
                            <div className="text-xs text-white font-mono">{pos.upLeg.shares} @ ${pos.upLeg.entryPrice?.toFixed(2)}</div>
                            <div className="text-[10px] text-muted">Bid: ${(upBid || pos.upLeg.currentBid || 0).toFixed(2)}</div>
                            <div className={cn('text-xs font-mono', (pos.upLeg.pnl || 0) >= 0 ? 'text-accent' : 'text-danger')}>
                              P&L: {(pos.upLeg.pnl || 0) >= 0 ? '+' : ''}${(pos.upLeg.pnl || 0).toFixed(2)}
                            </div>
                          </div>
                          <div className="bg-danger/10 rounded-lg p-2 border border-danger/20">
                            <div className="flex items-center gap-1 mb-1">
                              <span className="text-[10px] font-bold text-danger">DOWN LEG</span>
                            </div>
                            <div className="text-xs text-white font-mono">{pos.downLeg.shares} @ ${pos.downLeg.entryPrice?.toFixed(2)}</div>
                            <div className="text-[10px] text-muted">Bid: ${(downBid || pos.downLeg.currentBid || 0).toFixed(2)}</div>
                            <div className={cn('text-xs font-mono', (pos.downLeg.pnl || 0) >= 0 ? 'text-accent' : 'text-danger')}>
                              P&L: {(pos.downLeg.pnl || 0) >= 0 ? '+' : ''}${(pos.downLeg.pnl || 0).toFixed(2)}
                            </div>
                          </div>
                        </div>
                      )}

                      {!isHedged && (
                        <div className="flex items-center justify-between bg-black/20 rounded-lg px-3 py-2 border border-white/5">
                          <div className="flex items-center gap-2">
                            <span className="text-danger text-xs">🛑</span>
                            <span className="text-[10px] text-muted">Stop Loss:</span>
                            <span className="text-xs font-mono text-danger font-bold">${pos.stopLoss?.toFixed(2)}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-muted">Current Bid:</span>
                            <span className={cn('text-xs font-mono font-bold', pos.side === 'UP' ? 'text-accent' : 'text-danger')}>
                              ${liveBid.toFixed(2)}
                            </span>
                          </div>
                        </div>
                      )}

                      {!isHedged && pos.maxHoldSeconds > 0 && (
                        <div className="flex items-center justify-between bg-black/20 rounded-lg px-3 py-2 border border-white/5">
                          <div className="flex items-center gap-2">
                            <span className="text-warning text-xs">⏱️</span>
                            <span className="text-[10px] text-muted">Max Hold:</span>
                            <span className="text-xs font-mono text-warning font-bold">
                              {Math.floor((pos.maxHoldSeconds - (pos.holdSeconds || 0)) / 60)}:
                              {String(Math.max(0, (pos.maxHoldSeconds - (pos.holdSeconds || 0)) % 60)).padStart(2, '0')}
                            </span>
                            <span className="text-[9px] text-muted">remaining</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-[10px] text-muted">Held:</span>
                            <span className="text-xs font-mono text-white">
                              {Math.floor((pos.holdSeconds || 0) / 60)}:
                              {String((pos.holdSeconds || 0) % 60).padStart(2, '0')}
                            </span>
                          </div>
                        </div>
                      )}

                      {!isHedged && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={async () => {
                              setCloseLoading(true);
                              try {
                                const res = await sendCommand('exit');
                                if (res?.success !== true) {
                                  console.error('Close failed:', res?.error || res?.message);
                                }
                              } catch (e) {
                                console.error('Close error:', e);
                              } finally {
                                setCloseLoading(false);
                              }
                            }}
                            disabled={closeLoading}
                            className={cn(
                              'w-full py-2.5 rounded-lg text-sm font-bold border transition-colors',
                              closeLoading
                                ? 'bg-white/5 text-muted border-white/10 cursor-not-allowed'
                                : 'bg-danger/20 text-danger border-danger/40 hover:bg-danger/30 active:bg-danger/40'
                            )}
                          >
                            {closeLoading ? 'Closing…' : '🛑 Close trade'}
                          </button>
                        </div>
                      )}

                      {isHedged && (() => {
                        const totalCost = (pos.totalCost != null && pos.totalCost > 0)
                          ? pos.totalCost
                          : (pos.upLeg && pos.downLeg
                              ? (pos.upLeg.entryPrice || 0) * (pos.upLeg.shares || 0) + (pos.downLeg.entryPrice || 0) * (pos.downLeg.shares || 0)
                              : 0);
                        const pct = totalCost > 0 ? (livePnL / totalCost) * 100 : 0;
                        const inProfit = livePnL >= 0;
                        const secondsToEnd = pos.secondsToWindowEnd ?? currentStatus?.directional?.timeLeft ?? windowSecondsLeft ?? null;
                        const recommendForceClose = !inProfit && secondsToEnd != null && secondsToEnd <= 90;
                        return (
                          <div className="space-y-2">
                            <div className={cn(
                              'flex items-center justify-center rounded-lg px-3 py-2 border',
                              inProfit ? 'bg-accent/10 border-accent/20' : 'bg-warning/10 border-warning/20'
                            )}>
                              {inProfit ? (
                                <span className="text-accent text-xs font-medium">
                                  ✅ In profit (+${livePnL.toFixed(2)}, +{pct.toFixed(1)}%) – bot will close both legs (loser first, then winner)
                                </span>
                              ) : (
                                <span className="text-warning text-xs">
                                  In loss (P&L ${livePnL.toFixed(2)}). Bot closes the losing leg and buys more of the winning leg to get in profit; if still in loss, auto force-close at 60s to window end. {secondsToEnd != null ? `${secondsToEnd}s to window end.` : ''}
                                </span>
                              )}
                            </div>
                            {recommendForceClose && (
                              <button
                                type="button"
                                onClick={async () => {
                                  setCloseLoading(true);
                                  try {
                                    await sendCommand('exit');
                                  } catch (e) {
                                    console.error(e);
                                  } finally {
                                    setCloseLoading(false);
                                  }
                                }}
                                disabled={closeLoading}
                                className={cn(
                                  'w-full py-2 rounded-lg text-sm font-bold border',
                                  closeLoading ? 'bg-white/5 text-muted border-white/10' : 'bg-warning/20 text-warning border-warning/40 hover:bg-warning/30'
                                )}
                              >
                                {closeLoading ? 'Closing…' : '⏰ Force close hedge (lock in loss, free capital)'}
                              </button>
                            )}
                          </div>
                        );
                      })()}

                      <div className="h-2 bg-black/40 rounded-full overflow-hidden">
                        <div
                          className={cn(
                            'h-full transition-all duration-300',
                            livePnL >= 0
                              ? 'bg-gradient-to-r from-accent/60 to-accent'
                              : 'bg-gradient-to-r from-danger to-danger/60'
                          )}
                          style={{
                            width: `${Math.min(100, Math.abs(livePnL) / ((pos.shares || 1) * (pos.entryPrice || 1)) * 500)}%`,
                          }}
                        />
                      </div>
                    </div>
                  );
                })() : (
                  <div className="text-center py-6 text-muted bg-white/[0.02] rounded-lg border border-white/5">
                    <div className="text-3xl mb-2">⏳</div>
                    <div className="text-sm">No active position</div>
                    <div className="text-xs text-muted/60 mt-1">Waiting for entry signal...</div>
                  </div>
                )}
              </div>

              {currentStatus?.directional?.hedgedPairs && currentStatus.directional.hedgedPairs.length > 0 && (
                <div className="relative mt-4 pt-4 border-t border-white/5">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted font-medium">🛡️ Background Hedges</span>
                      <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-warning/20 text-warning border border-warning/30">
                        {currentStatus.directional.hedgedPairs.length}/3
                      </span>
                    </div>
                    <span className="text-[10px] text-muted">Waiting for resolution</span>
                  </div>
                  <div className="space-y-2">
                    {currentStatus.directional.hedgedPairs.map((hedge: any) => (
                      <div key={hedge.id} className="bg-gradient-to-r from-warning/10 to-accent/10 rounded-lg p-3 border border-warning/20">
                        <div className="flex items-center justify-between mb-2">
                          <div className="flex items-center gap-2">
                            <span className="text-warning font-bold">Hedge #{hedge.id}</span>
                            <span className="text-[10px] text-muted">Cost: ${hedge.totalCost?.toFixed(2)}</span>
                          </div>
                          <span className={cn('text-sm font-bold', hedge.guaranteedProfit >= 0 ? 'text-accent' : 'text-danger')}>
                            ${hedge.guaranteedProfit?.toFixed(2)}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-2 text-[10px]">
                          <div className="bg-accent/10 rounded px-2 py-1">
                            <span className="text-accent">UP:</span> {hedge.upLeg?.shares} @ ${hedge.upLeg?.entryPrice?.toFixed(2)}
                            <span className="text-muted ml-1">→ ${(upBid || hedge.upLeg?.currentBid || 0).toFixed(2)}</span>
                          </div>
                          <div className="bg-danger/10 rounded px-2 py-1">
                            <span className="text-danger">DN:</span> {hedge.downLeg?.shares} @ ${hedge.downLeg?.entryPrice?.toFixed(2)}
                            <span className="text-muted ml-1">→ ${(downBid || hedge.downLeg?.currentBid || 0).toFixed(2)}</span>
                          </div>
                        </div>
                        <div className="flex justify-between text-[10px] text-muted mt-2">
                          <span>If UP wins: <span className={hedge.pnlIfUpWins >= 0 ? 'text-accent' : 'text-danger'}>${hedge.pnlIfUpWins?.toFixed(2)}</span></span>
                          <span>If DOWN wins: <span className={hedge.pnlIfDownWins >= 0 ? 'text-accent' : 'text-danger'}>${hedge.pnlIfDownWins?.toFixed(2)}</span></span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="relative mt-4 pt-4 border-t border-white/5">
                <div className="flex items-center justify-between">
                  <span className="text-xs text-muted font-medium">Session Stats</span>
                  <div className="flex items-center gap-4">
                    <span className="text-sm text-white font-semibold">{currentStatus?.directional?.totalTrades || cycleStats.total} <span className="text-xs text-muted font-normal">trades</span></span>
                    <span className="text-sm text-accent font-semibold">{currentStatus?.directional?.winRate?.toFixed(0) || 0}% <span className="text-xs text-muted font-normal">win</span></span>
                    <span className={cn(
                      'text-sm font-semibold',
                      (currentStatus?.directional?.totalPnl || 0) >= 0 ? 'text-accent' : 'text-danger'
                    )}>
                      {(currentStatus?.directional?.totalPnl || 0) >= 0 ? '+' : ''}${(currentStatus?.directional?.totalPnl || 0).toFixed(2)}
                      <span className="text-xs text-muted font-normal"> P&L</span>
                    </span>
                  </div>
                </div>
              </div>

              <div className="relative mt-4 pt-4 border-t border-white/5">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs text-muted font-medium">Trade History</span>
                  <span className="text-[10px] text-muted">
                    {currentStatus?.directional?.recentTrades?.length || 0} trades
                  </span>
                </div>

                {currentStatus?.directional?.recentTrades && currentStatus.directional.recentTrades.length > 0 ? (
                  <div className="overflow-x-auto overflow-y-auto max-h-[280px]">
                    <table className="w-full text-xs">
                      <thead className="sticky top-0 bg-card z-10">
                        <tr className="text-muted text-[10px] border-b border-white/10">
                          <th className="text-left py-1.5 font-medium">Result</th>
                          <th className="text-left py-1.5 font-medium">Side</th>
                          <th className="text-right py-1.5 font-medium">Shares</th>
                          <th className="text-right py-1.5 font-medium">Entry</th>
                          <th className="text-right py-1.5 font-medium">Exit</th>
                          <th className="text-right py-1.5 font-medium">P&L</th>
                          <th className="text-left py-1.5 font-medium pl-2">Reason</th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentStatus.directional.recentTrades.map((trade: any, idx: number) => (
                          <tr
                            key={idx}
                            className={cn(
                              'border-b border-white/5 hover:bg-white/[0.02]',
                              trade.isWin ? 'bg-accent/5' : 'bg-danger/5'
                            )}
                          >
                            <td className="py-2">
                              <span className={cn('text-sm', trade.isWin ? 'text-accent' : 'text-danger')}>
                                {trade.isWin ? 'WIN' : 'LOSS'}
                              </span>
                            </td>
                            <td className="py-2">
                              <span className={cn('font-bold', trade.side === 'UP' ? 'text-accent' : 'text-danger')}>
                                {trade.side}
                              </span>
                            </td>
                            <td className="py-2 text-right font-mono">{trade.shares}</td>
                            <td className="py-2 text-right font-mono">${trade.entryPrice?.toFixed(2)}</td>
                            <td className="py-2 text-right font-mono">${trade.exitPrice?.toFixed(2)}</td>
                            <td className={cn('py-2 text-right font-mono font-bold', trade.pnl >= 0 ? 'text-accent' : 'text-danger')}>
                              {trade.pnl >= 0 ? '+' : ''}{formatCurrency(trade.pnl)}
                            </td>
                            <td className="py-2 pl-2 text-muted text-[10px] truncate max-w-[120px]">
                              {(() => {
                                let r = trade.reason || '';
                                if (r.includes('STOP_LOSS')) return 'Stop Loss';
                                if (r.includes('MAX_HOLD')) return 'Max Hold';
                                if (r.includes('window ended')) return 'Window End';
                                return r;
                              })()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="flex items-center justify-center py-6 text-muted text-xs bg-white/[0.02] rounded-lg border border-white/5">
                    <span>No trades yet this session</span>
                  </div>
                )}
              </div>
            </div>

            <DirectionalStatus
              market={displayMarket?.slug || ''}
              timeLeft={currentStatus?.directional?.timeLeft ?? currentStatus?.currentMarket?.timeLeft ?? windowSecondsLeft}
              btcPrice={currentStatus?.directional?.btcPrice ?? 0}
              btcOpen={currentStatus?.directional?.btcOpen ?? 0}
              btcDelta={currentStatus?.directional?.btcDelta ?? 0}
              sigma1s={currentStatus?.directional?.sigma1s ?? 0}
              pUp={currentStatus?.directional?.pUp ?? 0.5}
              pDown={currentStatus?.directional?.pDown ?? 0.5}
              zScore={currentStatus?.directional?.zScore ?? 0}
              confidence={currentStatus?.directional?.confidence ?? 0}
              upFee={currentStatus?.directional?.upFee ?? 200}
              downFee={currentStatus?.directional?.downFee ?? 200}
              totalTrades={currentStatus?.directional?.totalTrades ?? 0}
              winRate={currentStatus?.directional?.winRate ?? 0}
              totalPnl={currentStatus?.directional?.totalPnl ?? 0}
              profitFactor={currentStatus?.directional?.profitFactor ?? 0}
              currentDrawdown={currentStatus?.directional?.currentDrawdown ?? 0}
              makerEntries={currentStatus?.directional?.makerEntries ?? 0}
              takerEntries={currentStatus?.directional?.takerEntries ?? 0}
              upBid={upBid}
              upAsk={upAsk}
              downBid={downBid}
              downAsk={downAsk}
              position={currentStatus?.directional?.position}
              recentTrades={currentStatus?.directional?.recentTrades ?? []}
              isConnected={isConnected}
            />
          </div>

          <MarketInfo
            market={displayMarket}
            tradingWindowSec={botConfig?.tradingWindowSec || 900}
            hasActivePosition={!!currentCycle}
            className="mb-4"
          />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 mb-4">
            <div className="lg:col-span-2 space-y-4">
              <LogViewer logs={wsLogs} className="h-[280px]" />
            </div>
            <div className="space-y-4">
              <OrderbookDisplay
                upAsk={upAsk}
                downAsk={downAsk}
                upBid={upBid}
                downBid={downBid}
                upOrderbook={orderbooks.UP}
                downOrderbook={orderbooks.DOWN}
                slug={displayMarket?.slug}
              />
            </div>
          </div>

          </>
          )}
        </main>
      </div>
    </>
  );
}
