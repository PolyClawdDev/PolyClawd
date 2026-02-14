'use client';

import { Navigation } from '@/components/Navigation';
import { ConfigBar } from '@/components/ConfigBar';
import RotateDeviceOverlay from '@/components/RotateDeviceOverlay';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useState, useEffect, useCallback, useRef } from 'react';

// ═══════════════════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════════════════

interface BinancePrice {
  price: number;
  change24h: number;
  high24h: number;
  low24h: number;
}

interface PolymarketData {
  upPrice: number;
  downPrice: number;
  sum: number;
  timeLeft: number;
  marketSlug: string;
}

interface TraderTrade {
  side: string;
  size: number;
  price: number;
  cost: number;
}

interface TechnicalData {
  rsi: number;
  priceChange1m: number;
  priceChange5m: number;
  priceChange15m: number;
}

interface AIAnalysis {
  edges: Array<{ type: string; description: string; confidence: number; action: string }>;
  patterns: Array<{ name: string; description: string; significance: string }>;
  traderInsight: string;
  recommendation: { action: string; reason: string; confidence: number };
  summary: string;
}

interface DataStats {
  totalDataPoints: number;
  totalWindows: number;
  upWinRate: string;
  avgSum: string;
}

const TRACKED_WALLET = '0x63ce342161250d705dc0b16df89036c8e5f9ba9a';

// ═══════════════════════════════════════════════════════════════════════════════
// MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════════════════════

export default function ResearchPage() {
  const { isConnected, status } = useWebSocket();
  
  // Market Data State
  const [btcPrice, setBtcPrice] = useState<BinancePrice | null>(null);
  const [polymarket, setPolymarket] = useState<PolymarketData | null>(null);
  const [traderTrades, setTraderTrades] = useState<TraderTrade[]>([]);
  const [technicals, setTechnicals] = useState<TechnicalData | null>(null);
  const [binanceConnected, setBinanceConnected] = useState(false);
  const [fearGreed, setFearGreed] = useState(50);
  const [fundingRate, setFundingRate] = useState(0);
  
  // AI Analysis State
  const [aiAnalysis, setAiAnalysis] = useState<AIAnalysis | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [lastAnalysisTime, setLastAnalysisTime] = useState<Date | null>(null);
  const [dataStats, setDataStats] = useState<DataStats | null>(null);
  
  const priceHistoryRef = useRef<number[]>([]);
  const binanceWsRef = useRef<WebSocket | null>(null);

  // ═══════════════════════════════════════════════════════════════════════════════
  // BINANCE WEBSOCKET
  // ═══════════════════════════════════════════════════════════════════════════════
  
  useEffect(() => {
    const connect = () => {
      const ws = new WebSocket('wss://stream.binance.com:9443/ws/btcusdt@ticker');
      
      ws.onopen = () => setBinanceConnected(true);
      
      ws.onmessage = (e) => {
        const d = JSON.parse(e.data);
        const price = parseFloat(d.c);
        
        priceHistoryRef.current.push(price);
        if (priceHistoryRef.current.length > 1000) priceHistoryRef.current.shift();
        
        setBtcPrice({
          price,
          change24h: parseFloat(d.P),
          high24h: parseFloat(d.h),
          low24h: parseFloat(d.l),
        });
        
        calculateTechnicals(priceHistoryRef.current);
      };
      
      ws.onclose = () => {
        setBinanceConnected(false);
        setTimeout(connect, 2000);
      };
      
      ws.onerror = () => ws.close();
      binanceWsRef.current = ws;
    };
    
    connect();
    return () => binanceWsRef.current?.close();
  }, []);

  const calculateTechnicals = (prices: number[]) => {
    if (prices.length < 14) return;
    
    const current = prices[prices.length - 1];
    const prev1m = prices[Math.max(0, prices.length - 60)] || current;
    const prev5m = prices[Math.max(0, prices.length - 300)] || current;
    const prev15m = prices[Math.max(0, prices.length - 900)] || current;
    
    const gains: number[] = [];
    const losses: number[] = [];
    for (let i = Math.max(1, prices.length - 14); i < prices.length; i++) {
      const change = prices[i] - prices[i - 1];
      if (change > 0) gains.push(change);
      else losses.push(Math.abs(change));
    }
    const avgGain = gains.length ? gains.reduce((a, b) => a + b, 0) / 14 : 0;
    const avgLoss = losses.length ? losses.reduce((a, b) => a + b, 0) / 14 : 0;
    const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
    const rsi = 100 - (100 / (1 + rs));
    
    setTechnicals({
      rsi,
      priceChange1m: ((current - prev1m) / prev1m) * 100,
      priceChange5m: ((current - prev5m) / prev5m) * 100,
      priceChange15m: ((current - prev15m) / prev15m) * 100,
    });
  };

  // ═══════════════════════════════════════════════════════════════════════════════
  // DATA FETCHING
  // ═══════════════════════════════════════════════════════════════════════════════
  
  const fetchPolymarket = useCallback(async () => {
    try {
      const res = await fetch('https://gamma-api.polymarket.com/markets?closed=false&limit=10');
      const markets = await res.json();
      
      const btc = markets.find((m: { question: string }) => 
        m.question?.includes('Bitcoin') && m.question?.includes('Up or Down')
      );
      
      if (btc) {
        const prices = JSON.parse(btc.outcomePrices || '[]');
        const outcomes = JSON.parse(btc.outcomes || '[]');
        
        const upIdx = outcomes.findIndex((o: string) => o === 'Up');
        const downIdx = outcomes.findIndex((o: string) => o === 'Down');
        
        const upPrice = parseFloat(prices[upIdx] || '0.5');
        const downPrice = parseFloat(prices[downIdx] || '0.5');
        
        const endTime = new Date(btc.endDateIso).getTime();
        const timeLeft = Math.max(0, Math.floor((endTime - Date.now()) / 1000));
        
        setPolymarket({
          upPrice,
          downPrice,
          sum: upPrice + downPrice,
          timeLeft,
          marketSlug: btc.slug || btc.conditionId,
        });
        
        // Collect data point for AI analysis
        if (btcPrice) {
          collectDataPoint({
            marketSlug: btc.slug || btc.conditionId,
            btcPrice: btcPrice.price,
            upPrice,
            downPrice,
            timeLeft,
            rsi: technicals?.rsi,
            momentum1m: technicals?.priceChange1m,
            momentum5m: technicals?.priceChange5m,
            fearGreed,
            fundingRate,
          });
        }
      }
    } catch (err) {
      console.error('Polymarket error:', err);
    }
  }, [btcPrice, technicals, fearGreed, fundingRate]);

  const fetchTrader = useCallback(async () => {
    try {
      const res = await fetch(`https://data-api.polymarket.com/activity?user=${TRACKED_WALLET}&limit=30`);
      const data = await res.json();
      
      const trades: TraderTrade[] = data
        .filter((t: Record<string, unknown>) => (t.title as string)?.includes('Bitcoin'))
        .slice(0, 15)
        .map((t: Record<string, unknown>) => ({
          side: t.outcome as string || '',
          size: parseFloat(t.size as string || '0'),
          price: parseFloat(t.price as string || '0'),
          cost: parseFloat(t.usdcSize as string || '0'),
        }));
      
      setTraderTrades(trades);
    } catch (err) {
      console.error('Trader error:', err);
    }
  }, []);

  const fetchExternalData = useCallback(async () => {
    try {
      const fgRes = await fetch('https://api.alternative.me/fng/?limit=1');
      const fgData = await fgRes.json();
      setFearGreed(parseInt(fgData.data?.[0]?.value || '50'));
      
      const fundRes = await fetch('https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=1');
      const fundData = await fundRes.json();
      setFundingRate(parseFloat(fundData[0]?.fundingRate || '0') * 100);
    } catch (err) {
      console.error('External data error:', err);
    }
  }, []);

  const fetchDataStats = useCallback(async () => {
    try {
      const res = await fetch('/api/collect-data');
      const data = await res.json();
      if (data.success) {
        setDataStats(data.stats);
      }
    } catch (err) {
      console.error('Stats error:', err);
    }
  }, []);

  // ═══════════════════════════════════════════════════════════════════════════════
  // DATA COLLECTION (for AI training)
  // ═══════════════════════════════════════════════════════════════════════════════
  
  const collectDataPoint = async (data: Record<string, unknown>) => {
    try {
      await fetch('/api/collect-data', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
    } catch (err) {
      // Silent fail - data collection is background task
    }
  };

  // ═══════════════════════════════════════════════════════════════════════════════
  // AI ANALYSIS
  // ═══════════════════════════════════════════════════════════════════════════════
  
  const runAIAnalysis = async () => {
    setAiLoading(true);
    setAiError(null);
    
    try {
      const res = await fetch('/api/ai-analysis', {
        method: 'POST',
      });
      
      const data = await res.json();
      
      if (!res.ok) {
        throw new Error(data.error || 'Analysis failed');
      }
      
      setAiAnalysis(data.analysis);
      setLastAnalysisTime(new Date());
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Analysis failed');
    } finally {
      setAiLoading(false);
    }
  };

  // ═══════════════════════════════════════════════════════════════════════════════
  // POLLING
  // ═══════════════════════════════════════════════════════════════════════════════
  
  useEffect(() => {
    fetchPolymarket();
    fetchTrader();
    fetchExternalData();
    fetchDataStats();
    
    const polyInt = setInterval(fetchPolymarket, 2000); // Collect data every 2s
    const traderInt = setInterval(fetchTrader, 5000);
    const extInt = setInterval(fetchExternalData, 30000);
    const statsInt = setInterval(fetchDataStats, 10000);
    
    return () => {
      clearInterval(polyInt);
      clearInterval(traderInt);
      clearInterval(extInt);
      clearInterval(statsInt);
    };
  }, [fetchPolymarket, fetchTrader, fetchExternalData, fetchDataStats]);

  const botConfig = status?.bot?.config;
  const uptime = status?.bot?.uptime;

  // ═══════════════════════════════════════════════════════════════════════════════
  // RENDER
  // ═══════════════════════════════════════════════════════════════════════════════
  
  return (
    <>
      <RotateDeviceOverlay />
      <div className="min-h-screen flex flex-col">
        <Navigation
          isConnected={isConnected}
          botEnabled={status?.bot?.enabled}
          tradingMode="LIVE"
          onTradingModeChange={() => {}}
          paperBalance={0}
        />
        <ConfigBar
          config={botConfig}
          server="AWS London (eu-west-2)"
          uptime={uptime}
          isConnected={isConnected}
          botEnabled={status?.bot?.enabled}
        />

        <main className="flex-1 max-w-7xl mx-auto px-4 py-4 w-full">
          {/* Header */}
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h1 className="text-xl font-bold text-white">Research Lab</h1>
              <p className="text-xs text-muted">AI-powered edge detection</p>
            </div>
            <div className="flex gap-2">
              <div className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs ${binanceConnected ? 'bg-accent/10 text-accent' : 'bg-danger/10 text-danger'}`}>
                <div className={`w-1.5 h-1.5 rounded-full ${binanceConnected ? 'bg-accent' : 'bg-danger'}`} />
                Binance
              </div>
              <div className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs ${polymarket ? 'bg-accent/10 text-accent' : 'bg-danger/10 text-danger'}`}>
                <div className={`w-1.5 h-1.5 rounded-full ${polymarket ? 'bg-accent' : 'bg-danger'}`} />
                Polymarket
              </div>
            </div>
          </div>

          {/* AI Analysis Section - TOP PRIORITY */}
          <div className="mb-4 rounded-xl border border-border bg-gradient-to-br from-card to-black p-4">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center">
                  <span className="text-lg">🧠</span>
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">Claude Opus Analysis</h2>
                  <p className="text-[10px] text-muted">
                    {lastAnalysisTime 
                      ? `Last run: ${lastAnalysisTime.toLocaleTimeString()}`
                      : 'Click to run analysis'
                    }
                  </p>
                </div>
              </div>
              <button
                onClick={runAIAnalysis}
                disabled={aiLoading}
                className={`px-4 py-2 rounded-lg text-sm font-medium transition-all ${
                  aiLoading 
                    ? 'bg-white/5 text-muted cursor-not-allowed' 
                    : 'bg-accent/20 text-accent hover:bg-accent/30 border border-accent/30'
                }`}
              >
                {aiLoading ? 'Analyzing...' : 'Run Analysis'}
              </button>
            </div>
            
            {aiError && (
              <div className="mb-4 p-3 rounded-lg bg-danger/10 border border-danger/30 text-danger text-sm">
                {aiError}
              </div>
            )}
            
            {aiAnalysis ? (
              <div className="space-y-4">
                {/* Summary */}
                <div className="p-3 rounded-lg bg-white/5 border border-white/10">
                  <div className="text-xs text-muted mb-1">Summary</div>
                  <div className="text-sm text-white">{aiAnalysis.summary}</div>
                </div>
                
                {/* Recommendation */}
                <div className={`p-3 rounded-lg border ${
                  aiAnalysis.recommendation.action === 'BUY_UP' ? 'bg-accent/10 border-accent/30' :
                  aiAnalysis.recommendation.action === 'BUY_DOWN' ? 'bg-danger/10 border-danger/30' :
                  aiAnalysis.recommendation.action === 'BUY_BOTH' ? 'bg-warning/10 border-warning/30' :
                  'bg-white/5 border-white/10'
                }`}>
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-xs text-muted">Recommendation</div>
                    <div className={`px-2 py-0.5 rounded text-xs font-bold ${
                      aiAnalysis.recommendation.action === 'BUY_UP' ? 'bg-accent/20 text-accent' :
                      aiAnalysis.recommendation.action === 'BUY_DOWN' ? 'bg-danger/20 text-danger' :
                      aiAnalysis.recommendation.action === 'BUY_BOTH' ? 'bg-warning/20 text-warning' :
                      'bg-white/10 text-muted'
                    }`}>
                      {aiAnalysis.recommendation.action}
                    </div>
                  </div>
                  <div className="text-sm text-white">{aiAnalysis.recommendation.reason}</div>
                  <div className="mt-2 text-xs text-muted">
                    Confidence: {aiAnalysis.recommendation.confidence}%
                  </div>
                </div>
                
                {/* Edges */}
                {aiAnalysis.edges.length > 0 && (
                  <div>
                    <div className="text-xs text-muted mb-2">Detected Edges</div>
                    <div className="space-y-1">
                      {aiAnalysis.edges.map((edge, i) => (
                        <div key={i} className="flex items-center justify-between text-xs bg-black/30 rounded px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span className="text-muted">{edge.type}</span>
                            <span className="text-white">{edge.description}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-muted">{edge.confidence}%</span>
                            <span className="text-accent font-medium">{edge.action}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                
                {/* Trader Insight */}
                {aiAnalysis.traderInsight && (
                  <div className="p-3 rounded-lg bg-black/30">
                    <div className="text-xs text-muted mb-1">Profitable Trader Insight</div>
                    <div className="text-sm text-white">{aiAnalysis.traderInsight}</div>
                  </div>
                )}
              </div>
            ) : (
              <div className="text-center py-8 text-muted text-sm">
                <div className="mb-2">No analysis yet</div>
                <div className="text-xs">Click &quot;Run Analysis&quot; to get AI insights</div>
              </div>
            )}
          </div>

          {/* Data Collection Stats */}
          <div className="mb-4 grid grid-cols-4 gap-3">
            <div className="rounded-xl border border-border bg-card p-3 text-center">
              <div className="text-2xl font-bold text-white font-mono">
                {dataStats?.totalDataPoints || 0}
              </div>
              <div className="text-[10px] text-muted">Data Points</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 text-center">
              <div className="text-2xl font-bold text-white font-mono">
                {dataStats?.totalWindows || 0}
              </div>
              <div className="text-[10px] text-muted">Windows</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 text-center">
              <div className="text-2xl font-bold text-accent font-mono">
                {dataStats?.upWinRate || '---'}%
              </div>
              <div className="text-[10px] text-muted">UP Win Rate</div>
            </div>
            <div className="rounded-xl border border-border bg-card p-3 text-center">
              <div className="text-2xl font-bold text-white font-mono">
                ${dataStats?.avgSum || '---'}
              </div>
              <div className="text-[10px] text-muted">Avg Sum</div>
            </div>
          </div>

          {/* Main Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            
            {/* Column 1: BTC Price */}
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-card p-4">
                <div className="text-xs text-muted mb-1">BTC/USDT</div>
                <div className="text-2xl font-bold text-white font-mono">
                  ${btcPrice?.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) || '---'}
                </div>
                <div className={`text-sm font-mono ${(btcPrice?.change24h || 0) >= 0 ? 'text-accent' : 'text-danger'}`}>
                  {(btcPrice?.change24h || 0) >= 0 ? '+' : ''}{btcPrice?.change24h?.toFixed(2) || '0'}%
                </div>
              </div>

              <div className="rounded-xl border border-border bg-card p-4">
                <div className="text-xs text-muted mb-3">Momentum</div>
                <div className="space-y-2">
                  {[
                    { label: '1m', value: technicals?.priceChange1m },
                    { label: '5m', value: technicals?.priceChange5m },
                    { label: '15m', value: technicals?.priceChange15m },
                  ].map(({ label, value }) => (
                    <div key={label} className="flex justify-between items-center text-sm">
                      <span className="text-muted">{label}</span>
                      <span className={`font-mono ${(value || 0) >= 0 ? 'text-accent' : 'text-danger'}`}>
                        {(value || 0) >= 0 ? '+' : ''}{value?.toFixed(3) || '0'}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-border bg-card p-4">
                <div className="text-xs text-muted mb-3">RSI (14)</div>
                <div className="flex items-center gap-3">
                  <div className={`text-2xl font-bold font-mono ${
                    (technicals?.rsi || 50) > 70 ? 'text-danger' : 
                    (technicals?.rsi || 50) < 30 ? 'text-accent' : 'text-white'
                  }`}>
                    {technicals?.rsi?.toFixed(0) || '50'}
                  </div>
                  <div className="flex-1">
                    <div className="h-2 bg-border rounded-full overflow-hidden">
                      <div 
                        className={`h-full ${
                          (technicals?.rsi || 50) > 70 ? 'bg-danger' : 
                          (technicals?.rsi || 50) < 30 ? 'bg-accent' : 'bg-white/30'
                        }`}
                        style={{ width: `${technicals?.rsi || 50}%` }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Column 2: Polymarket */}
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-card p-4">
                <div className="text-xs text-muted mb-3">Polymarket BTC</div>
                <div className="grid grid-cols-2 gap-3 mb-3">
                  <div className="rounded-lg bg-accent/5 border border-accent/20 p-3 text-center">
                    <div className="text-[10px] text-accent mb-1">UP</div>
                    <div className="text-xl font-bold text-white font-mono">
                      ${polymarket?.upPrice?.toFixed(2) || '---'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-danger/5 border border-danger/20 p-3 text-center">
                    <div className="text-[10px] text-danger mb-1">DOWN</div>
                    <div className="text-xl font-bold text-white font-mono">
                      ${polymarket?.downPrice?.toFixed(2) || '---'}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-muted">Sum</span>
                    <div className={`font-mono font-medium ${
                      (polymarket?.sum || 1) < 0.99 ? 'text-accent' : 'text-white'
                    }`}>
                      ${polymarket?.sum?.toFixed(4) || '---'}
                    </div>
                  </div>
                  <div>
                    <span className="text-muted">Time Left</span>
                    <div className="text-white font-mono">
                      {polymarket?.timeLeft ? `${Math.floor(polymarket.timeLeft / 60)}:${(polymarket.timeLeft % 60).toString().padStart(2, '0')}` : '---'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-border bg-card p-4">
                <div className="text-xs text-muted mb-3">Sentiment</div>
                <div className="space-y-3">
                  <div>
                    <div className="flex justify-between text-xs mb-1">
                      <span className="text-muted">Fear & Greed</span>
                      <span className={`${fearGreed > 60 ? 'text-accent' : fearGreed < 40 ? 'text-danger' : 'text-warning'}`}>
                        {fearGreed}
                      </span>
                    </div>
                    <div className="h-1.5 bg-border rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-gradient-to-r from-danger via-warning to-accent"
                        style={{ width: `${fearGreed}%` }}
                      />
                    </div>
                  </div>
                  <div className="flex justify-between text-xs pt-2 border-t border-border">
                    <span className="text-muted">Funding</span>
                    <span className={`font-mono ${fundingRate >= 0 ? 'text-accent' : 'text-danger'}`}>
                      {fundingRate >= 0 ? '+' : ''}{fundingRate.toFixed(4)}%
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Column 3: Trader */}
            <div className="space-y-4">
              <div className="rounded-xl border border-border bg-card p-4">
                <div className="flex items-center justify-between mb-3">
                  <div className="text-xs text-muted">Profitable Trader</div>
                  <div className="text-[10px] text-muted font-mono">
                    {TRACKED_WALLET.slice(0, 8)}...
                  </div>
                </div>
                <div className="max-h-[300px] overflow-y-auto space-y-1">
                  {traderTrades.length > 0 ? (
                    traderTrades.map((trade, i) => (
                      <div key={i} className="flex items-center justify-between text-xs bg-black/30 rounded px-2 py-1.5">
                        <div className="flex items-center gap-2">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                            trade.side === 'Up' ? 'bg-accent/20 text-accent' : 'bg-danger/20 text-danger'
                          }`}>
                            {trade.side}
                          </span>
                          <span className="text-muted">{trade.size.toFixed(0)} @ ${trade.price.toFixed(2)}</span>
                        </div>
                        <span className="text-white font-mono">${trade.cost.toFixed(2)}</span>
                      </div>
                    ))
                  ) : (
                    <div className="text-center text-muted text-xs py-4">Loading...</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>
    </>
  );
}
