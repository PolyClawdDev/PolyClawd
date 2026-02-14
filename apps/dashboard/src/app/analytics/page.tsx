'use client';

import { useEffect, useState, useRef, useMemo, Suspense } from 'react';
import dynamic from 'next/dynamic';
import { Navigation } from '@/components/Navigation';
import { useWebSocket } from '@/hooks/useWebSocket';
import { getTrades, getCycles, getPriceSnapshots, setTradingMode as apiSetTradingMode } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import ReactMarkdown from 'react-markdown';
import RotateDeviceOverlay from '@/components/RotateDeviceOverlay';
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  Area,
  AreaChart,
  Cell,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
} from 'recharts';

type TimeFilter = 'all' | '15m' | '1h' | '6h' | '24h' | '7d' | '30d';

const timeFilters: { value: TimeFilter; label: string }[] = [
  { value: 'all', label: 'All Time' },
  { value: '15m', label: '15m' },
  { value: '1h', label: '1H' },
  { value: '6h', label: '6H' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7D' },
  { value: '30d', label: '30D' },
];

function getFilteredData<T extends { timestamp?: string; createdAt?: string }>(
  data: T[],
  filter: TimeFilter
): T[] {
  if (filter === 'all') return data;
  
  const now = new Date();
  const cutoff = new Date();
  
  switch (filter) {
    case '15m':
      cutoff.setMinutes(now.getMinutes() - 15);
      break;
    case '1h':
      cutoff.setHours(now.getHours() - 1);
      break;
    case '6h':
      cutoff.setHours(now.getHours() - 6);
      break;
    case '24h':
      cutoff.setDate(now.getDate() - 1);
      break;
    case '7d':
      cutoff.setDate(now.getDate() - 7);
      break;
    case '30d':
      cutoff.setDate(now.getDate() - 30);
      break;
  }
  
  return data.filter(item => {
    const dateStr = item.timestamp || item.createdAt;
    if (!dateStr) return false;
    return new Date(dateStr).getTime() >= cutoff.getTime();
  });
}


interface PricePoint {
  timestamp: number;
  upPrice: number;
  downPrice: number;
}

export default function AnalyticsPage() {
  const { isConnected, status } = useWebSocket();
  const [trades, setTrades] = useState<any[]>([]);
  const [cycles, setCycles] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [tradingMode, setTradingMode] = useState<'PAPER' | 'LIVE'>('PAPER');
  const [timeFilter, setTimeFilter] = useState<TimeFilter>('all');
  const [customDate, setCustomDate] = useState<string>(() => {
    // Default to today's date in YYYY-MM-DD format
    const today = new Date();
    return today.toISOString().split('T')[0];
  });
  
  // Extract live prices from status.orderbooks
  const liveUpAsk = status?.orderbooks?.UP?.asks?.[0]?.price || 0;
  const liveUpBid = status?.orderbooks?.UP?.bids?.[0]?.price || 0;
  const liveDownAsk = status?.orderbooks?.DOWN?.asks?.[0]?.price || 0;
  const liveDownBid = status?.orderbooks?.DOWN?.bids?.[0]?.price || 0;
  const [priceHistory, setPriceHistory] = useState<PricePoint[]>([]);
  const [chatMessages, setChatMessages] = useState<Array<{role: 'user' | 'assistant', content: string}>>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatLoading, setChatLoading] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const chatContainerRef = useRef<HTMLDivElement>(null);

  // Calculate time cutoff based on filter or custom date
  const getTimeCutoff = () => {
    if (customDate) {
      return new Date(customDate).getTime();
    }
    
    const now = Date.now();
    switch (timeFilter) {
      case '15m': return now - (15 * 60 * 1000);
      case '1h': return now - (60 * 60 * 1000);
      case '6h': return now - (6 * 60 * 60 * 1000);
      case '24h': return now - (24 * 60 * 60 * 1000);
      case '7d': return now - (7 * 24 * 60 * 60 * 1000);
      case '30d': return now - (30 * 24 * 60 * 60 * 1000);
      case 'all': return 0;
      default: return 0;
    }
  };

  // Load historical price data based on time filter
  useEffect(() => {
    const loadPriceHistory = async () => {
      if (!status?.currentMarket?.slug) return;
      
      try {
        // Calculate how far back to fetch based on filter
        const cutoffMs = getTimeCutoff();
        const since = cutoffMs > 0 ? Math.floor(cutoffMs / 1000) : Math.floor(Date.now() / 1000) - (30 * 24 * 60 * 60); // Default to 30 days for "all"
        const res = await getPriceSnapshots(status.currentMarket.slug, since, 10000);
        if (res.success && res.data) {
          const historical = res.data.map((snap: any) => ({
            timestamp: snap.timestamp, // Already in milliseconds from API
            upPrice: snap.up_price,
            downPrice: snap.down_price,
          }));
          setPriceHistory(historical);
        }
      } catch (err) {
        console.error('Failed to load price history:', err);
      }
    };
    
    loadPriceHistory();
  }, [status?.currentMarket?.slug, timeFilter, customDate]);

  // Track live orderbook prices over time (append to historical)
  useEffect(() => {
    if (liveUpBid > 0 && liveUpAsk > 0 && liveDownBid > 0 && liveDownAsk > 0) {
      const upMid = (liveUpBid + liveUpAsk) / 2;
      const downMid = (liveDownBid + liveDownAsk) / 2;
      const now = Date.now();
      
      setPriceHistory(prev => {
        const newPoint: PricePoint = {
          timestamp: now,
          upPrice: upMid,
          downPrice: downMid,
        };
        
        // Keep last 24 hours of data
        const cutoff = now - (24 * 60 * 60 * 1000);
        const filtered = prev.filter(p => p.timestamp > cutoff);
        
        // Only add if 5 seconds have passed since last point (reduce noise)
        if (filtered.length === 0 || now - filtered[filtered.length - 1].timestamp >= 5000) {
          return [...filtered, newPoint];
        }
        return filtered;
      });
    }
  }, [liveUpBid, liveUpAsk, liveDownBid, liveDownAsk]);

  // Filter data based on time selection or custom date
  const filteredTrades = useMemo(() => {
    if (customDate) {
      const cutoff = new Date(customDate).getTime();
      return trades.filter(t => {
        const dateStr = t.timestamp || t.createdAt;
        if (!dateStr) return false;
        return new Date(dateStr).getTime() >= cutoff;
      });
    }
    return getFilteredData(trades, timeFilter);
  }, [trades, timeFilter, customDate]);
  
  const filteredCycles = useMemo(() => {
    if (customDate) {
      const cutoff = new Date(customDate).getTime();
      return cycles.filter(c => {
        const dateStr = c.timestamp || c.createdAt;
        if (!dateStr) return false;
        return new Date(dateStr).getTime() >= cutoff;
      });
    }
    return getFilteredData(cycles, timeFilter);
  }, [cycles, timeFilter, customDate]);

  // Memoized chart data for price history
  const priceChartData = useMemo(() => {
    // Calculate cutoff inline to avoid closure issues
    let cutoff = 0;
    if (customDate) {
      cutoff = new Date(customDate).getTime();
    } else {
      const now = Date.now();
      switch (timeFilter) {
        case '15m': cutoff = now - (15 * 60 * 1000); break;
        case '1h': cutoff = now - (60 * 60 * 1000); break;
        case '6h': cutoff = now - (6 * 60 * 60 * 1000); break;
        case '24h': cutoff = now - (24 * 60 * 60 * 1000); break;
        case '7d': cutoff = now - (7 * 24 * 60 * 60 * 1000); break;
        case '30d': cutoff = now - (30 * 24 * 60 * 60 * 1000); break;
        default: cutoff = 0;
      }
    }
    
    let filtered = cutoff > 0 
      ? priceHistory.filter(p => p.timestamp > cutoff)
      : priceHistory;
    
    if (filtered.length === 0) return [];
    
    // Remove exact duplicates first (same timestamp)
    const uniqueByTimestamp = new Map<number, PricePoint>();
    filtered.forEach(p => uniqueByTimestamp.set(p.timestamp, p));
    filtered = Array.from(uniqueByTimestamp.values());
    
    // Sort by timestamp
    filtered.sort((a, b) => a.timestamp - b.timestamp);
    
    // Smart time formatting based on filter range
    const formatTime = (timestamp: number) => {
      const date = new Date(timestamp);
      const currentFilter = customDate ? 'custom' : timeFilter;
      
      if (currentFilter === '15m' || currentFilter === '1h') {
        return date.toLocaleTimeString('en-US', { 
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false 
        });
      }
      
      if (currentFilter === '6h' || currentFilter === '24h') {
        return date.toLocaleTimeString('en-US', { 
          hour: '2-digit', minute: '2-digit', hour12: false 
        });
      }
      
      return date.toLocaleDateString('en-US', { 
        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false 
      });
    };
    
    // Group by formatted time and keep only ONE point per label
    const timeGroups = new Map<string, PricePoint>();
    filtered.forEach(p => {
      const timeLabel = formatTime(p.timestamp);
      const existing = timeGroups.get(timeLabel);
      if (!existing || p.timestamp > existing.timestamp) {
        timeGroups.set(timeLabel, p);
      }
    });
    
    // Convert to final format and sort
    const sortedData = Array.from(timeGroups.entries())
      .map(([timeLabel, point]) => ({
        time: timeLabel,
        timestamp: point.timestamp,
        UP: point.upPrice,
        DOWN: point.downPrice,
      }))
      .sort((a, b) => a.timestamp - b.timestamp);
    
    // Limit to max 12 labels
    const maxLabels = 12;
    if (sortedData.length <= maxLabels) return sortedData;
    
    const step = Math.ceil(sortedData.length / maxLabels);
    const sampled = sortedData.filter((_, idx) => idx % step === 0);
    
    if (sampled[sampled.length - 1]?.timestamp !== sortedData[sortedData.length - 1]?.timestamp) {
      sampled.push(sortedData[sortedData.length - 1]);
    }
    
    return sampled;
  }, [priceHistory, timeFilter, customDate]);

  // Sync trading mode from WebSocket status
  useEffect(() => {
    if (status?.bot?.tradingMode) {
      setTradingMode(status.bot.tradingMode);
    }
  }, [status?.bot?.tradingMode]);

  // Auto-scroll chat
  useEffect(() => {
    if (chatContainerRef.current) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [chatMessages]);

  const handleTradingModeChange = async (mode: 'PAPER' | 'LIVE') => {
    try {
      await apiSetTradingMode(mode);
      setTradingMode(mode);
    } catch (err) {
      console.error('Failed to change trading mode:', err);
    }
  };

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [tradesRes, cyclesRes] = await Promise.all([
          getTrades(1000),
          getCycles(500),
        ]);
        setTrades(tradesRes.data || []);
        setCycles(cyclesRes.data || []);
      } catch (err) {
        console.error('Failed to fetch data:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchData();
  }, []);

  // ============================================================================
  // ANALYTICS CALCULATIONS (using filtered data)
  // ============================================================================

  const sortedTrades = [...filteredTrades].filter(t => t.timestamp).sort((a, b) => 
    new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  // Cycle metrics
  const completedCycles = filteredCycles.filter(c => c.status === 'complete');
  const incompleteCycles = filteredCycles.filter(c => c.status === 'incomplete');
  const cycleCompletionRate = filteredCycles.length > 0 ? (completedCycles.length / filteredCycles.length) * 100 : 0;
  
  const leg1DoneCycles = filteredCycles.filter(c => c.status === 'leg1_done');
  const hedgeCompletionRate = leg1DoneCycles.length > 0 
    ? ((completedCycles.length / (completedCycles.length + leg1DoneCycles.length)) * 100) 
    : 0;

  // Timing analysis
  const tradeTimes = sortedTrades.map((t, i) => {
    if (i === 0) return 0;
    return (new Date(t.timestamp).getTime() - new Date(sortedTrades[i-1].timestamp).getTime()) / 1000 / 60;
  }).filter(t => t > 0);
  
  const avgTimeBetweenTrades = tradeTimes.length > 0 
    ? tradeTimes.reduce((sum, t) => sum + t, 0) / tradeTimes.length 
    : 0;
  
  const medianTimeBetweenTrades = tradeTimes.length > 0
    ? tradeTimes.sort((a, b) => a - b)[Math.floor(tradeTimes.length / 2)]
    : 0;

  // Leg analysis
  const leg1Trades = filteredTrades.filter(t => t.leg === 1);
  const leg2Trades = filteredTrades.filter(t => t.leg === 2);
  const legBalanceRatio = leg1Trades.length > 0 ? leg2Trades.length / leg1Trades.length : 0;
  
  const cycleCompletionTimes = completedCycles.map(c => {
    const cycleTrades = filteredTrades.filter(t => t.cycleId === c.id);
    if (cycleTrades.length < 2) return 0;
    const sorted = cycleTrades.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    return (new Date(sorted[sorted.length - 1].timestamp).getTime() - new Date(sorted[0].timestamp).getTime()) / 1000 / 60;
  }).filter(t => t > 0);
  
  const avgCycleCompletionTime = cycleCompletionTimes.length > 0
    ? cycleCompletionTimes.reduce((sum, t) => sum + t, 0) / cycleCompletionTimes.length
    : 0;

  // Market stats
  const marketStats = filteredTrades.reduce((acc: any, t) => {
    if (!acc[t.marketSlug]) {
      acc[t.marketSlug] = { count: 0, pnl: 0 };
    }
    acc[t.marketSlug].count++;
    acc[t.marketSlug].pnl += (t.pnl || 0);
    return acc;
  }, {});
  
  const marketPerformance = Object.entries(marketStats).map(([slug, stats]: [string, any]) => ({
    market: slug,
    trades: stats.count,
    pnl: stats.pnl,
    avgPnl: stats.pnl / stats.count,
  })).sort((a, b) => b.avgPnl - a.avgPnl);

  const bestMarket = marketPerformance[0];
  const worstMarket = marketPerformance[marketPerformance.length - 1];

  // Size analysis
  const avgTradeSize = filteredTrades.length > 0 
    ? filteredTrades.reduce((sum, t) => sum + (t.cost || 0), 0) / filteredTrades.length 
    : 0;
  
  const tradeSizeStability = filteredTrades.length > 1 
    ? Math.sqrt(filteredTrades.reduce((sum, t) => sum + Math.pow((t.cost || 0) - avgTradeSize, 2), 0) / (filteredTrades.length - 1))
    : 0;
  
  const sizeConsistencyScore = avgTradeSize > 0 ? 100 - Math.min((tradeSizeStability / avgTradeSize) * 100, 100) : 0;

  // Side analysis
  const upTrades = filteredTrades.filter(t => t.side === 'UP');
  const downTrades = filteredTrades.filter(t => t.side === 'DOWN');
  const upPnl = upTrades.reduce((sum, t) => sum + (t.pnl || 0), 0);
  const downPnl = downTrades.reduce((sum, t) => sum + (t.pnl || 0), 0);
  const upAvgPnl = upTrades.length > 0 ? upPnl / upTrades.length : 0;
  const downAvgPnl = downTrades.length > 0 ? downPnl / downTrades.length : 0;
  const sideEfficiency = upAvgPnl > downAvgPnl ? 'UP' : downAvgPnl > upAvgPnl ? 'DOWN' : 'BALANCED';

  // Activity
  const totalTradingHours = sortedTrades.length > 1 
    ? (new Date(sortedTrades[sortedTrades.length - 1].timestamp).getTime() - 
       new Date(sortedTrades[0].timestamp).getTime()) / 1000 / 60 / 60
    : 0;
  
  const tradesPerHour = totalTradingHours > 0 ? sortedTrades.length / totalTradingHours : 0;

  // Recent performance
  const recentTrades = sortedTrades.slice(-20);
  const recentWinRate = recentTrades.length > 0
    ? (recentTrades.filter(t => (t.pnl || 0) > 0).length / recentTrades.length) * 100
    : 0;
  
  const recentAvgPnl = recentTrades.length > 0
    ? recentTrades.reduce((sum, t) => sum + (t.pnl || 0), 0) / recentTrades.length
    : 0;

  const momentumScore = (recentWinRate / 100) * (recentAvgPnl > 0 ? 100 : 0);

  // Hedge success
  const winningHedges = completedCycles.filter(c => (c.lockedInProfit || 0) > 0).length;
  const losingHedges = completedCycles.filter(c => (c.lockedInProfit || 0) <= 0).length;
  const successfulHedges = winningHedges;
  const hedgeSuccessRate = completedCycles.length > 0 ? (successfulHedges / completedCycles.length) * 100 : 0;
  
  const avgLockedProfit = completedCycles.length > 0
    ? completedCycles.reduce((sum, c) => sum + (c.lockedInProfit || 0), 0) / completedCycles.length
    : 0;
  
  // Hedge metrics
  const cyclesStarted = leg1Trades.length;
  const pendingHedges = Math.max(0, cyclesStarted - completedCycles.length);
  const totalWinningProfit = completedCycles
    .filter(c => (c.lockedInProfit || 0) > 0)
    .reduce((sum, c) => sum + (c.lockedInProfit || 0), 0);
  const totalLosingProfit = completedCycles
    .filter(c => (c.lockedInProfit || 0) <= 0)
    .reduce((sum, c) => sum + (c.lockedInProfit || 0), 0);
  const avgWinningHedge = winningHedges > 0 ? totalWinningProfit / winningHedges : 0;
  const avgLosingHedge = losingHedges > 0 ? totalLosingProfit / losingHedges : 0;

  // Hourly activity
  const hourlyActivity = Array.from({ length: 24 }, (_, hour) => {
    const hourTrades = filteredTrades.filter(t => {
      if (!t.timestamp) return false;
      return new Date(t.timestamp).getHours() === hour;
    });
    return {
      hour,
      count: hourTrades.length,
      pnl: hourTrades.reduce((sum, t) => sum + (t.pnl || 0), 0),
      efficiency: hourTrades.length > 0 ? hourTrades.reduce((sum, t) => sum + (t.pnl || 0), 0) / hourTrades.length : 0,
    };
  });

  const peakProfitHours = hourlyActivity
    .filter(h => h.count > 0)
    .sort((a, b) => b.pnl - a.pnl)
    .slice(0, 3);

  // Volume analysis by hour
  const hourlyVolume = Array.from({ length: 24 }, (_, hour) => {
    const hourTrades = filteredTrades.filter(t => {
      if (!t.timestamp) return false;
      return new Date(t.timestamp).getHours() === hour;
    });
    const volume = hourTrades.reduce((sum, t) => sum + ((t.price || 0) * (t.size || 0)), 0);
    return {
      hour,
      volume,
      trades: hourTrades.length,
    };
  });

  // Total volume
  const totalVolume = filteredTrades.reduce((sum, t) => sum + ((t.price || 0) * (t.size || 0)), 0);
  
  // Volume over time (grouped by time windows)
  const volumeTimeSeries = filteredTrades
    .sort((a, b) => new Date(a.timestamp || 0).getTime() - new Date(b.timestamp || 0).getTime())
    .reduce((acc, trade, index) => {
      const windowIndex = Math.floor(index / Math.max(1, Math.floor(filteredTrades.length / 20)));
      if (!acc[windowIndex]) {
        acc[windowIndex] = {
          index: windowIndex + 1,
          volume: 0,
          trades: 0,
          timestamp: trade.timestamp,
        };
      }
      acc[windowIndex].volume += (trade.price || 0) * (trade.size || 0);
      acc[windowIndex].trades += 1;
      return acc;
    }, [] as { index: number; volume: number; trades: number; timestamp: string }[]);

  // Volatility windows
  const volatilityWindows = hourlyActivity.map(h => {
    const hourTrades = filteredTrades.filter(t => t.timestamp && new Date(t.timestamp).getHours() === h.hour);
    if (hourTrades.length < 2) return { hour: h.hour, volatility: 0 };
    
    const avgPnl = hourTrades.reduce((sum, t) => sum + (t.pnl || 0), 0) / hourTrades.length;
    const variance = hourTrades.reduce((sum, t) => sum + Math.pow((t.pnl || 0) - avgPnl, 2), 0) / (hourTrades.length - 1);
    
    return { hour: h.hour, volatility: Math.sqrt(variance) };
  });

  // Strategy confidence
  const confidenceFactors = [
    cycleCompletionRate / 100,
    hedgeCompletionRate / 100,
    Math.min(recentWinRate / 50, 1),
    Math.min(sizeConsistencyScore / 100, 1),
    Math.min(hedgeSuccessRate / 100, 1),
  ];
  const strategyConfidence = (confidenceFactors.reduce((sum, f) => sum + f, 0) / confidenceFactors.length) * 100;

  // Total PnL
  const totalPnl = filteredTrades.reduce((sum, t) => sum + (t.pnl || 0), 0);

  // Radar data
  const radarData = [
    { metric: 'Cycle Efficiency', value: cycleCompletionRate, fullMark: 100 },
    { metric: 'Hedge Completion', value: hedgeCompletionRate, fullMark: 100 },
    { metric: 'Size Consistency', value: sizeConsistencyScore, fullMark: 100 },
    { metric: 'Hedge Success', value: hedgeSuccessRate, fullMark: 100 },
    { metric: 'Recent Momentum', value: Math.min(momentumScore, 100), fullMark: 100 },
  ];

  // Cumulative performance
  let runningPnl = 0;
  const performanceData = sortedTrades.map((t, i) => {
    runningPnl += (t.pnl || 0);
    return {
      index: i + 1,
      pnl: runningPnl,
      timestamp: new Date(t.timestamp).getTime(),
    };
  });

  // Build context for AI
  const buildAnalyticsContext = () => {
    // Get recent price data (last 5 minutes)
    const now = Date.now();
    const fiveMinAgo = now - (5 * 60 * 1000);
    const recentPrices = priceHistory.filter(p => p.timestamp > fiveMinAgo);
    
    // Calculate price movements
    const upPriceChange = recentPrices.length > 1 
      ? ((recentPrices[recentPrices.length - 1].upPrice - recentPrices[0].upPrice) / recentPrices[0].upPrice * 100)
      : 0;
    const downPriceChange = recentPrices.length > 1 
      ? ((recentPrices[recentPrices.length - 1].downPrice - recentPrices[0].downPrice) / recentPrices[0].downPrice * 100)
      : 0;
    
    // Recent trades (last 5 minutes)
    const recentTrades5min = filteredTrades.filter(t => 
      t.timestamp && new Date(t.timestamp).getTime() > fiveMinAgo
    );
    
    // Build timestamped price history for the last 5 minutes
    const priceHistoryText = recentPrices.map(p => {
      const time = new Date(p.timestamp).toLocaleTimeString('en-US', { 
        hour: '2-digit', 
        minute: '2-digit',
        second: '2-digit',
        hour12: false 
      });
      return `  ${time} - UP: $${p.upPrice.toFixed(3)}, DOWN: $${p.downPrice.toFixed(3)}`;
    }).join('\n');
    
    return `
=== LIVE BOT STATUS ===
TRADING MODE: ${status?.bot?.tradingMode || tradingMode}
BOT STATE: ${status?.bot?.enabled ? 'ENABLED' : 'DISABLED'}
CURRENT MARKET: ${status?.currentMarket?.slug || 'None'}
BALANCE: ${formatCurrency(status?.portfolio?.cash || 0)} USDC
EQUITY: ${formatCurrency(status?.portfolio?.equity || 0)} USDC
UPTIME: ${status?.bot?.uptime ? `${Math.floor(status.bot.uptime / 3600)}h ${Math.floor((status.bot.uptime % 3600) / 60)}m` : 'N/A'}

=== LIVE PRICES (NOW) ===
UP: $${liveUpAsk > 0 && liveUpBid > 0 ? ((liveUpBid + liveUpAsk) / 2).toFixed(3) : '--'} (Bid: $${liveUpBid.toFixed(3)}, Ask: $${liveUpAsk.toFixed(3)})
DOWN: $${liveDownAsk > 0 && liveDownBid > 0 ? ((liveDownBid + liveDownAsk) / 2).toFixed(3) : '--'} (Bid: $${liveDownBid.toFixed(3)}, Ask: $${liveDownAsk.toFixed(3)})

=== LAST 5 MINUTES ===
PRICE MOVEMENTS:
- UP: ${upPriceChange >= 0 ? '+' : ''}${upPriceChange.toFixed(2)}% (${recentPrices.length} data points)
- DOWN: ${downPriceChange >= 0 ? '+' : ''}${downPriceChange.toFixed(2)}% (${recentPrices.length} data points)

TIMESTAMPED PRICE HISTORY (Last 5 minutes):
${priceHistoryText || '  No data available'}

RECENT ACTIVITY:
- Trades Executed: ${recentTrades5min.length}
- Total P&L (5min): ${formatCurrency(recentTrades5min.reduce((sum, t) => sum + (t.pnl || 0), 0))}

=== OVERALL ANALYTICS (${timeFilter.toUpperCase()} TIMEFRAME) ===
TRADING BOT PERFORMANCE:
- Total Trades: ${filteredTrades.length}
- Total P&L: ${formatCurrency(totalPnl)}
- Strategy Confidence: ${strategyConfidence.toFixed(1)}%

CYCLE PERFORMANCE:
- Completed Cycles: ${completedCycles.length}
- Incomplete Cycles: ${incompleteCycles.length}
- Cycle Completion Rate: ${cycleCompletionRate.toFixed(1)}%
- Hedge Completion Rate: ${hedgeCompletionRate.toFixed(1)}%
- Hedge Success Rate: ${hedgeSuccessRate.toFixed(1)}%
- Avg Locked Profit: ${formatCurrency(avgLockedProfit)}

TRADING FREQUENCY:
- Trades Per Hour: ${tradesPerHour.toFixed(2)}
- Avg Time Between Trades: ${avgTimeBetweenTrades.toFixed(1)} minutes

POSITION SIZING:
- Avg Trade Size: ${formatCurrency(avgTradeSize)}
- Size Consistency: ${sizeConsistencyScore.toFixed(1)}%

SIDE ANALYSIS:
- UP Trades: ${upTrades.length} (Avg P&L: ${formatCurrency(upAvgPnl)}, Total: ${formatCurrency(upPnl)})
- DOWN Trades: ${downTrades.length} (Avg P&L: ${formatCurrency(downAvgPnl)}, Total: ${formatCurrency(downPnl)})
- Better Side: ${sideEfficiency}

RECENT PERFORMANCE (Last 20 trades):
- Win Rate: ${recentWinRate.toFixed(1)}%
- Avg P&L: ${formatCurrency(recentAvgPnl)}
- Momentum Score: ${momentumScore.toFixed(1)}/100

MARKET PERFORMANCE:
- Markets Traded: ${marketPerformance.length}
- Best Market: ${bestMarket?.market || 'N/A'} (${formatCurrency(bestMarket?.avgPnl || 0)} avg)
`;
  };

  // Handle chat with OpenAI
  const handleChatSubmit = async () => {
    if (!chatInput.trim() || chatLoading) return;
    
    const userMessage = chatInput;
    setChatInput('');
    setChatMessages(prev => [...prev, { role: 'user', content: userMessage }]);
    setChatLoading(true);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [
            ...chatMessages.map(m => ({
              role: m.role,
              content: m.content,
            })),
            { role: 'user', content: userMessage },
          ],
          context: buildAnalyticsContext(),
        }),
      });

      const data = await response.json();
      
      if (!response.ok) {
        const errorMsg = data.error?.includes('API key') 
          ? '⚠️ OpenAI API key not configured. Add OPENAI_API_KEY to your .env file to enable AI chat.'
          : data.error || 'Failed to get AI response';
        throw new Error(errorMsg);
      }

      setChatMessages(prev => [...prev, { role: 'assistant', content: data.message }]);
    } catch (error: any) {
      console.error('Chat error:', error);
      setChatMessages(prev => [...prev, { 
        role: 'assistant', 
        content: error.message || 'Sorry, I encountered an error. Please try again.'
      }]);
    } finally {
      setChatLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen flex flex-col bg-background">
        <Navigation isConnected={isConnected} botEnabled={status?.bot?.enabled} tradingMode={tradingMode} onTradingModeChange={handleTradingModeChange} />
        <main className="flex-1 flex items-center justify-center">
          <div className="flex items-center gap-2">
            <div className="animate-spin w-4 h-4 border-2 border-accent border-t-transparent rounded-full" />
            <span className="text-xs text-muted">Loading analytics...</span>
          </div>
        </main>
      </div>
    );
  }
  
  return (
    <>
      <RotateDeviceOverlay allowPortrait={chatOpen} />
      <div className="min-h-screen flex flex-col bg-background">
        <Navigation isConnected={isConnected} botEnabled={status?.bot?.enabled} tradingMode={tradingMode} onTradingModeChange={handleTradingModeChange} />

      <main className="flex-1 max-w-[1800px] mx-auto px-3 py-3 w-full">
        {/* Header */}
        <div className="mb-3 pb-2 border-b border-border">
          <h1 className="text-lg font-bold text-white">AI Platform Analytics</h1>
          <p className="text-[10px] text-muted">Bot behavior analysis, cycle efficiency, and AI-powered insights</p>
        </div>

        {/* Time Filter Bar */}
        <div className="mb-3 flex items-center justify-between bg-card border border-border rounded-lg p-2">
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1">
              {timeFilters.map((filter) => (
                <button
                  key={filter.value}
                  onClick={() => {
                    setTimeFilter(filter.value);
                    setCustomDate(''); // Clear custom date when selecting a preset
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded transition-all ${
                    timeFilter === filter.value && !customDate
                      ? 'bg-accent text-black'
                      : 'text-muted hover:text-white hover:bg-white/5'
                  }`}
                >
                  {filter.label}
                </button>
              ))}
            </div>
            <div className="h-4 w-px bg-border" />
            <div className="relative">
              <div className={`flex items-center gap-2 px-3 py-1.5 rounded border transition-all ${
                customDate 
                  ? 'bg-accent/10 border-accent/50' 
                  : 'bg-white/[0.03] border-white/10 hover:border-white/20'
              }`}>
                <svg className="w-3 h-3 text-muted" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
                </svg>
                <input
                  type="date"
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                  placeholder="Select date"
                  className="bg-transparent border-0 text-[11px] text-white focus:outline-none cursor-pointer w-[110px]"
                  max={new Date().toISOString().split('T')[0]}
                  style={{ colorScheme: 'dark' }}
                />
                {customDate && (
                  <button
                    onClick={() => setCustomDate('')}
                    className="ml-1 w-4 h-4 flex items-center justify-center rounded-full bg-danger/20 text-danger hover:bg-danger/40 transition-colors"
                  >
                    <span className="text-[10px]">✕</span>
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <div className="text-muted">
              <span className="text-white font-mono">{filteredTrades.length}</span> trades
            </div>
            <div className="text-muted">
              <span className="text-white font-mono">{filteredCycles.length}</span> cycles
            </div>
            {customDate ? (
              <div className="text-muted">
                From <span className="text-accent">{new Date(customDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
              </div>
            ) : timeFilter !== 'all' && (
              <div className="text-muted">
                Since <span className="text-accent">
                  {timeFilter === '15m' && '15 minutes ago'}
                  {timeFilter === '1h' && '1 hour ago'}
                  {timeFilter === '6h' && '6 hours ago'}
                  {timeFilter === '24h' && '24 hours ago'}
                  {timeFilter === '7d' && '7 days ago'}
                  {timeFilter === '30d' && '30 days ago'}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* AI-Powered Unique Metrics */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-2 mb-3">
          <MetricCard label="Strategy Confidence" value={`${strategyConfidence.toFixed(0)}%`} trend={strategyConfidence > 70 ? 'up' : strategyConfidence > 40 ? 'neutral' : 'down'} />
          <MetricCard label="Cycle Completion" value={`${cycleCompletionRate.toFixed(0)}%`} trend={cycleCompletionRate > 80 ? 'up' : 'neutral'} />
          <MetricCard label="Hedge Success" value={`${hedgeSuccessRate.toFixed(0)}%`} trend={hedgeSuccessRate > 70 ? 'up' : 'neutral'} />
          <MetricCard label="Avg Cycle Time" value={`${avgCycleCompletionTime.toFixed(0)}m`} />
          <MetricCard label="Trades/Hour" value={tradesPerHour.toFixed(2)} />
          <MetricCard label="Avg Trade Interval" value={`${avgTimeBetweenTrades.toFixed(0)}m`} />
          <MetricCard label="Size Consistency" value={`${sizeConsistencyScore.toFixed(0)}%`} trend={sizeConsistencyScore > 80 ? 'up' : 'neutral'} />
          <MetricCard label="Momentum Score" value={`${momentumScore.toFixed(0)}/100`} trend={momentumScore > 50 ? 'up' : 'down'} />
        </div>

        {/* Side & Market Intelligence */}
        <div className="grid grid-cols-2 md:grid-cols-7 gap-2 mb-3">
          <MetricCard label="Total Volume" value={formatCurrency(totalVolume)} trend="up" />
          <MetricCard label="Optimal Side" value={sideEfficiency} trend={sideEfficiency !== 'BALANCED' ? 'up' : 'neutral'} />
          <MetricCard label="UP Avg P&L" value={formatCurrency(upAvgPnl)} trend={upAvgPnl > 0 ? 'up' : 'down'} />
          <MetricCard label="DOWN Avg P&L" value={formatCurrency(downAvgPnl)} trend={downAvgPnl > 0 ? 'up' : 'down'} />
          <MetricCard label="Leg Balance" value={`${(legBalanceRatio * 100).toFixed(0)}%`} />
          <MetricCard label="Avg Locked Profit" value={formatCurrency(avgLockedProfit)} trend={avgLockedProfit > 0 ? 'up' : 'down'} />
          <MetricCard label="Markets Traded" value={marketPerformance.length.toString()} />
        </div>

        {/* Main Grid: Charts */}
        <div className="space-y-3 mb-3">
            {/* Strategy Health Radar */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <ChartCard title="Strategy Health Radar" height={240}>
                <ResponsiveContainer width="100%" height={240}>
                  <RadarChart data={radarData}>
                    <PolarGrid stroke="#2a3138" />
                    <PolarAngleAxis dataKey="metric" tick={{ fill: '#666', fontSize: 9 }} />
                    <PolarRadiusAxis angle={90} domain={[0, 100]} tick={{ fill: '#666', fontSize: 9 }} />
                    <Radar name="Score" dataKey="value" stroke="#0093fd" fill="#0093fd" fillOpacity={0.3} />
                    <Tooltip contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }} />
                  </RadarChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard title="Cumulative Performance" height={240}>
                <ResponsiveContainer width="100%" height={240}>
                  <AreaChart data={performanceData}>
                    <defs>
                      <linearGradient id="pnlGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0093fd" stopOpacity={0.2}/>
                        <stop offset="95%" stopColor="#0093fd" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1a1a1a" />
                    <XAxis dataKey="index" stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} />
                    <YAxis stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} tickFormatter={(v) => formatCurrency(v)} />
                    <Tooltip contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }} />
                    <Area type="monotone" dataKey="pnl" stroke="#0093fd" strokeWidth={1.5} fill="url(#pnlGrad)" />
                  </AreaChart>
                </ResponsiveContainer>
              </ChartCard>
            </div>

            {/* Volume Analysis */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <ChartCard title={`Volume by Hour (Total: ${formatCurrency(totalVolume)})`} height={200}>
                <ResponsiveContainer width="100%" height={200}>
                  <BarChart data={hourlyVolume}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1a1a1a" />
                    <XAxis dataKey="hour" stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} />
                    <YAxis stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} tickFormatter={(v) => `$${(v/1000).toFixed(1)}k`} />
                    <Tooltip 
                      contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }}
                      formatter={(value: number, name: string) => {
                        if (name === 'volume') return [formatCurrency(value), 'Volume'];
                        return [value, 'Trades'];
                      }}
                    />
                    <Bar dataKey="volume" radius={[2, 2, 0, 0]} fill="#3b82f6" />
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard title="Volume Over Time" height={200}>
                <ResponsiveContainer width="100%" height={200}>
                  <AreaChart data={volumeTimeSeries}>
                    <defs>
                      <linearGradient id="volumeGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.3}/>
                        <stop offset="95%" stopColor="#3b82f6" stopOpacity={0}/>
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1a1a1a" />
                    <XAxis dataKey="index" stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} label={{ value: 'Time Window', position: 'insideBottom', offset: -5, fill: '#666', fontSize: 10 }} />
                    <YAxis stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} tickFormatter={(v) => `$${(v/1000).toFixed(0)}k`} />
                    <Tooltip 
                      contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }}
                      formatter={(value: number, name: string) => {
                        if (name === 'volume') return [formatCurrency(value), 'Volume'];
                        return [value, 'Trades'];
                      }}
                    />
                    <Area type="monotone" dataKey="volume" stroke="#3b82f6" strokeWidth={2} fill="url(#volumeGrad)" />
                  </AreaChart>
                </ResponsiveContainer>
              </ChartCard>
            </div>

            {/* Live UP/DOWN Price Movement */}
            <div className="bg-card border border-border rounded-lg p-3 shadow-card">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-sm font-semibold">UP/DOWN Price Movement</h3>
                <div className="text-[10px] text-muted">
                  {customDate 
                    ? `From ${new Date(customDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
                    : timeFilter === 'all' ? 'All Time' : `Last ${timeFilter.toUpperCase()}`
                  }
                </div>
              </div>
              
              <div className="grid grid-cols-2 gap-2 mb-2">
                <div className="text-xs">
                  <span className="text-muted">UP: </span>
                  <span className="text-accent font-semibold">
                    ${liveUpAsk > 0 && liveUpBid > 0 ? ((liveUpBid + liveUpAsk) / 2).toFixed(2) : '--'}
                  </span>
                </div>
                <div className="text-xs">
                  <span className="text-muted">DOWN: </span>
                  <span className="text-[#f59e0b] font-semibold">
                    ${liveDownAsk > 0 && liveDownBid > 0 ? ((liveDownBid + liveDownAsk) / 2).toFixed(2) : '--'}
                  </span>
                </div>
              </div>

              <ResponsiveContainer width="100%" height={200}>
                <LineChart data={priceChartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1a1a1a" />
                  <XAxis 
                    dataKey="time" 
                    stroke="#404040" 
                    tick={{ fill: '#666', fontSize: 9 }} 
                    angle={-45}
                    textAnchor="end"
                    height={60}
                    interval={0}
                    minTickGap={10}
                  />
                  <YAxis 
                    stroke="#404040" 
                    tick={{ fill: '#666', fontSize: 9 }} 
                    domain={[0, 1]}
                    tickFormatter={(v) => `$${v.toFixed(2)}`}
                  />
                  <Tooltip 
                    contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }}
                    formatter={(value: number) => [`$${value.toFixed(3)}`, '']}
                    labelFormatter={(label) => `Time: ${label}`}
                  />
                  <Line 
                    type="monotone" 
                    dataKey="UP" 
                    stroke="#0093fd" 
                    strokeWidth={2} 
                    dot={false}
                    name="UP"
                  />
                  <Line 
                    type="monotone" 
                    dataKey="DOWN" 
                    stroke="#f59e0b" 
                    strokeWidth={2} 
                    dot={false}
                    name="DOWN"
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>

            {/* Hourly Efficiency & Volatility */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <ChartCard title="Hourly Trade Efficiency" height={180}>
                <ResponsiveContainer width="100%" height={180}>
                  <BarChart data={hourlyActivity}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1a1a1a" />
                    <XAxis dataKey="hour" stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} />
                    <YAxis stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} tickFormatter={(v) => formatCurrency(v)} />
                    <Tooltip contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }} />
                    <Bar dataKey="efficiency" radius={[2, 2, 0, 0]}>
                      {hourlyActivity.map((entry, index) => (
                        <Cell key={`cell-${index}`} fill={entry.efficiency >= 0 ? '#0093fd' : '#ef4444'} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </ChartCard>

              <ChartCard title="Risk by Time Window" height={180}>
                <ResponsiveContainer width="100%" height={180}>
                  <LineChart data={volatilityWindows}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1a1a1a" />
                    <XAxis dataKey="hour" stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} />
                    <YAxis stroke="#404040" tick={{ fill: '#666', fontSize: 9 }} />
                    <Tooltip contentStyle={{ backgroundColor: '#1e2428', border: '1px solid #2a3138', borderRadius: '4px', fontSize: '10px' }} />
                    <Line type="monotone" dataKey="volatility" stroke="#f59e0b" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </ChartCard>
            </div>
        </div>

        {/* BANDIT Agent Chat Widget */}
        {!chatOpen ? (
          <button
            onClick={() => setChatOpen(true)}
            className="fixed bottom-6 right-6 w-14 h-14 bg-accent hover:bg-accent/90 hover:scale-110 rounded-full shadow-lg hover:shadow-xl transition-all duration-300 flex items-center justify-center group z-50 animate-in fade-in slide-in-from-bottom-4"
            aria-label="Open BANDIT Agent"
          >
            <svg className="w-6 h-6 text-black transition-transform group-hover:scale-110" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
            </svg>
            <span className="absolute -top-1 -right-1 w-3 h-3 bg-accent rounded-full border-2 border-background animate-pulse" />
          </button>
        ) : (
          <div className="fixed md:bottom-6 md:right-6 md:w-96 md:h-[600px] inset-0 md:inset-auto md:rounded-lg bg-card border-0 md:border md:border-border shadow-2xl z-50 flex flex-col animate-in slide-in-from-bottom-8 fade-in duration-300">
            {/* Header */}
            <div className="p-3 border-b border-border shrink-0 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-accent/10 border border-accent/20 flex items-center justify-center">
                  <svg className="w-4 h-4 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
                  </svg>
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    <div className="w-1.5 h-1.5 bg-accent rounded-full animate-pulse" />
                    <h3 className="text-xs font-semibold text-white">BANDIT Agent</h3>
                  </div>
                  <p className="text-[9px] text-muted">AI Strategy Assistant</p>
                </div>
              </div>
              <button
                onClick={() => setChatOpen(false)}
                className="w-8 h-8 md:w-6 md:h-6 rounded-full hover:bg-white/10 md:hover:rotate-180 flex items-center justify-center transition-all duration-300 bg-white/5 md:bg-transparent"
                aria-label="Close chat"
              >
                {/* X icon for mobile, down arrow for desktop */}
                <svg className="w-4 h-4 md:w-3 md:h-3 text-white md:text-muted md:hover:text-white transition-colors block md:hidden" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
                <svg className="w-3 h-3 text-muted hover:text-white transition-colors hidden md:block" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>
            </div>

            {/* Messages */}
            <div 
              ref={chatContainerRef}
              className="flex-1 overflow-y-auto p-3 space-y-2 min-h-0"
            >
              {chatMessages.length === 0 && !chatLoading ? (
                <div className="h-full flex items-center justify-center">
                  <div className="text-center">
                    <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-accent/10 border border-accent/20 flex items-center justify-center">
                      <svg className="w-6 h-6 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
                      </svg>
                    </div>
                    <p className="text-xs text-white font-medium mb-1">BANDIT Agent</p>
                    <p className="text-[10px] text-muted">Ask about trades, cycles, or performance</p>
                  </div>
                </div>
              ) : (
                <>
                  {chatMessages.map((msg, idx) => (
                    <div key={idx} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[85%] rounded-lg px-2.5 py-1.5 text-xs ${
                        msg.role === 'user' 
                          ? 'bg-accent/20 border border-accent/30 text-white' 
                          : 'bg-white/[0.03] border border-white/10 text-gray-300'
                      }`}>
                        <div className="text-[8px] font-semibold mb-0.5 uppercase tracking-wider opacity-60">
                          {msg.role === 'user' ? 'You' : 'BANDIT'}
                        </div>
                        <div className="whitespace-pre-wrap prose prose-invert prose-sm max-w-none text-[11px]">
                          {(() => {
                            // Check if message contains a report - show only download card
                            if (msg.content.includes('[REPORT_START]') && msg.content.includes('[REPORT_END]')) {
                              const reportMatch = msg.content.match(/\[REPORT_START\]([\s\S]*?)\[REPORT_END\]/);
                              if (reportMatch) {
                                const reportContent = reportMatch[1].trim();
                                
                                // Extract date and stats from content
                                const dateMatch = reportContent.match(/\*\*Date:\*\*\s+(.+)/);
                                const reportDate = dateMatch ? dateMatch[1].trim() : new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
                                const tradesMatch = reportContent.match(/\*\*Total Trades:\*\*\s+(\d+)/);
                                const pnlMatch = reportContent.match(/\*\*Daily P&L:\*\*\s+\$?([-\d.]+)/);
                                
                                const downloadPDF = () => {
                                  const printWindow = window.open('', '_blank');
                                  if (!printWindow) {
                                    alert('Please allow popups to download the PDF');
                                    return;
                                  }
                                  
                                  // Parse report data
                                  const totalTrades = tradesMatch ? tradesMatch[1] : '0';
                                  const dailyPnL = pnlMatch ? pnlMatch[1] : '0.00';
                                  const volumeMatch = reportContent.match(/\*\*Total Volume:\*\*\s+\$?([\d.]+)/);
                                  const winRateMatch = reportContent.match(/\*\*Win Rate:\*\*\s+([\d.]+)%/);
                                  const upTradesMatch = reportContent.match(/\*\*UP Trades:\*\*\s+(\d+)/);
                                  const downTradesMatch = reportContent.match(/\*\*DOWN Trades:\*\*\s+(\d+)/);
                                  const profitTradesMatch = reportContent.match(/\*\*Profit Trades:\*\*\s+(\d+)/);
                                  const lossTradesMatch = reportContent.match(/\*\*Loss Trades:\*\*\s+(\d+)/);
                                  const startEquityMatch = reportContent.match(/\*\*Starting Equity:\*\*\s+\$?([\d.]+)/);
                                  const endEquityMatch = reportContent.match(/\*\*(?:Ending|Current) Equity:\*\*\s+\$?([\d.]+)/);
                                  const peakEquityMatch = reportContent.match(/\*\*Peak Equity:\*\*\s+\$?([\d.]+)/);
                                  const drawdownMatch = reportContent.match(/\*\*Max Drawdown:\*\*\s+([\d.]+)%/);
                                  
                                  // Extract top trades (with or without emoji)
                                  const topTradesSection = reportContent.match(/## (?:🏆 )?Top (?:5 )?Trades\n([\s\S]*?)(?=##|$)/);
                                  const topTrades = topTradesSection ? topTradesSection[1].trim().split('\n').filter((l: string) => l.trim()).slice(0, 5) : [];
                                  
                                  // Convert markdown to HTML
                                  const mdToHtml = (text: string) => {
                                    return text
                                      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                                      .replace(/\n(\d+)\.\s+/g, '<br/><strong>$1.</strong> ')
                                      .replace(/\n-\s+/g, '<br/>• ')
                                      .replace(/\n/g, '<br/>');
                                  };
                                  
                                  // Extract AI-generated sections
                                  const extractSection = (name: string) => {
                                    const regex = new RegExp(`## ${name}\\n([\\s\\S]*?)(?=##|\\[REPORT_END\\]|$)`);
                                    const match = reportContent.match(regex);
                                    return match ? mdToHtml(match[1].trim()) : '';
                                  };
                                  
                                  const executiveSummary = extractSection('Executive Summary');
                                  const sideAnalysis = extractSection('Side Analysis');
                                  const strategyPerformance = extractSection('Strategy Performance Analysis');
                                  const tradingActivity = extractSection('Trading Activity Analysis');
                                  const sidePerformance = extractSection('Side Performance Analysis');
                                  const priceMovement = extractSection('Price Movement Insights');
                                  const riskAssessment = extractSection('Risk Assessment');
                                  const aiRecommendations = extractSection('AI Recommendations');
                                  
                                  // Extract completed/incomplete cycles
                                  const completedCyclesMatch = reportContent.match(/\*\*Completed Cycles:\*\*\s+(\d+)/);
                                  const incompleteCyclesMatch = reportContent.match(/\*\*Incomplete Cycles:\*\*\s+(\d+)/);
                                  const lowestEquityMatch = reportContent.match(/\*\*Lowest Equity:\*\*\s+\$?([\d.]+)/);
                                  
                                  printWindow.document.write(`<!DOCTYPE html>
<html>
<head>
  <title>POLYCLAWD Report</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@300;400;500;600;700&display=swap');
    @page { margin: 0; size: A4; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, sans-serif;
      background: #09090b;
      color: #fafafa;
      min-height: 100vh;
    }
    .page {
      padding: 48px;
      min-height: 100vh;
      background: linear-gradient(180deg, #09090b 0%, #0c0c0f 50%, #09090b 100%);
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      margin-bottom: 48px;
      padding-bottom: 32px;
      border-bottom: 1px solid rgba(34, 197, 94, 0.2);
    }
    .logo {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .logo-icon {
      width: 48px;
      height: 48px;
      background: linear-gradient(135deg, #0093fd 0%, #33a8fd 100%);
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 24px;
      box-shadow: 0 8px 32px rgba(34, 197, 94, 0.3);
    }
    .logo-text h1 {
      font-size: 24px;
      font-weight: 700;
      letter-spacing: -0.5px;
      background: linear-gradient(135deg, #0093fd 0%, #66bfff 100%);
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .logo-text p {
      font-size: 13px;
      color: #71717a;
      margin-top: 2px;
    }
    .date-badge {
      background: rgba(34, 197, 94, 0.1);
      border: 1px solid rgba(34, 197, 94, 0.2);
      padding: 12px 20px;
      border-radius: 8px;
      text-align: right;
    }
    .date-badge .label { font-size: 11px; color: #71717a; text-transform: uppercase; letter-spacing: 1px; }
    .date-badge .value { font-size: 16px; font-weight: 600; color: #fafafa; margin-top: 4px; }
    
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
      margin-bottom: 40px;
    }
    .stat-card {
      background: linear-gradient(135deg, rgba(24, 24, 27, 0.8) 0%, rgba(24, 24, 27, 0.4) 100%);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 16px;
      padding: 24px;
      position: relative;
      overflow: hidden;
    }
    .stat-card::before {
      content: '';
      position: absolute;
      top: 0;
      left: 0;
      right: 0;
      height: 1px;
      background: linear-gradient(90deg, transparent, rgba(34, 197, 94, 0.5), transparent);
    }
    .stat-card .label { font-size: 11px; color: #71717a; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 8px; }
    .stat-card .value { font-size: 28px; font-weight: 700; color: #fafafa; }
    .stat-card .value.positive { color: #0093fd; }
    .stat-card .value.negative { color: #ef4444; }
    
    .section {
      background: rgba(24, 24, 27, 0.5);
      border: 1px solid rgba(255, 255, 255, 0.06);
      border-radius: 16px;
      padding: 28px;
      margin-bottom: 24px;
    }
    .section-title {
      font-size: 14px;
      font-weight: 600;
      color: #0093fd;
      text-transform: uppercase;
      letter-spacing: 1px;
      margin-bottom: 20px;
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .section-title::after {
      content: '';
      flex: 1;
      height: 1px;
      background: linear-gradient(90deg, rgba(34, 197, 94, 0.3), transparent);
    }
    
    .breakdown-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 16px;
    }
    .breakdown-item {
      display: flex;
      justify-content: space-between;
      padding: 16px;
      background: rgba(0, 0, 0, 0.3);
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.04);
    }
    .breakdown-item .label { color: #a1a1aa; font-size: 13px; }
    .breakdown-item .value { font-weight: 600; color: #fafafa; font-size: 14px; }
    
    .trades-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .trade-item {
      display: flex;
      align-items: center;
      padding: 14px 18px;
      background: rgba(0, 0, 0, 0.3);
      border-radius: 10px;
      border: 1px solid rgba(255, 255, 255, 0.04);
      font-size: 13px;
    }
    .trade-rank {
      width: 28px;
      height: 28px;
      background: rgba(34, 197, 94, 0.15);
      border-radius: 8px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 600;
      color: #0093fd;
      margin-right: 16px;
      font-size: 12px;
    }
    .trade-details { flex: 1; color: #a1a1aa; }
    
    .footer {
      margin-top: 48px;
      padding-top: 24px;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      display: flex;
      justify-content: space-between;
      align-items: center;
      color: #52525b;
      font-size: 11px;
    }
    
    @media print {
      body { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      .page { padding: 32px; }
    }
  </style>
</head>
<body>
  <div class="page">
    <div class="header">
      <div class="logo">
        <div class="logo-icon">⚡</div>
        <div class="logo-text">
          <h1>POLYCLAWD</h1>
          <p>Trading Performance Report</p>
        </div>
      </div>
      <div class="date-badge">
        <div class="label">Report Date</div>
        <div class="value">${reportDate}</div>
      </div>
    </div>
    
    ${executiveSummary ? `
    <div class="section" style="background: linear-gradient(135deg, rgba(34, 197, 94, 0.1) 0%, rgba(24, 24, 27, 0.5) 100%); border-color: rgba(34, 197, 94, 0.3);">
      <div class="section-title">Executive Summary</div>
      <p style="font-size: 14px; line-height: 1.8; color: #e4e4e7;">${executiveSummary}</p>
    </div>
    ` : ''}
    
    <div class="stats-grid">
      <div class="stat-card">
        <div class="label">Total Trades</div>
        <div class="value">${totalTrades}</div>
      </div>
      <div class="stat-card">
        <div class="label">Total Volume</div>
        <div class="value">$${volumeMatch ? volumeMatch[1] : '0.00'}</div>
      </div>
      <div class="stat-card">
        <div class="label">Daily P&L</div>
        <div class="value ${parseFloat(dailyPnL) >= 0 ? 'positive' : 'negative'}">${parseFloat(dailyPnL) >= 0 ? '+' : ''}$${dailyPnL}</div>
      </div>
      <div class="stat-card">
        <div class="label">Win Rate</div>
        <div class="value">${winRateMatch ? winRateMatch[1] : '0.0'}%</div>
      </div>
    </div>
    
    <div class="section">
      <div class="section-title">Performance Breakdown</div>
      <div class="breakdown-grid">
        <div class="breakdown-item">
          <span class="label">UP Trades</span>
          <span class="value">${upTradesMatch ? upTradesMatch[1] : '0'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">DOWN Trades</span>
          <span class="value">${downTradesMatch ? downTradesMatch[1] : '0'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Winning Trades</span>
          <span class="value" style="color: #0093fd">${profitTradesMatch ? profitTradesMatch[1] : '0'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Losing Trades</span>
          <span class="value" style="color: #ef4444">${lossTradesMatch ? lossTradesMatch[1] : '0'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Completed Cycles</span>
          <span class="value">${completedCyclesMatch ? completedCyclesMatch[1] : '0'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Incomplete Cycles</span>
          <span class="value" style="color: #f59e0b">${incompleteCyclesMatch ? incompleteCyclesMatch[1] : '0'}</span>
        </div>
      </div>
    </div>
    
    <div class="section">
      <div class="section-title">Equity Tracking</div>
      <div class="breakdown-grid">
        <div class="breakdown-item">
          <span class="label">Starting Equity</span>
          <span class="value">$${startEquityMatch ? startEquityMatch[1] : '0.00'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Current Equity</span>
          <span class="value" style="color: #0093fd">$${endEquityMatch ? endEquityMatch[1] : '0.00'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Peak Equity</span>
          <span class="value">$${peakEquityMatch ? peakEquityMatch[1] : '0.00'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Lowest Equity</span>
          <span class="value">$${lowestEquityMatch ? lowestEquityMatch[1] : '0.00'}</span>
        </div>
        <div class="breakdown-item">
          <span class="label">Max Drawdown</span>
          <span class="value" style="color: #f59e0b">${drawdownMatch ? drawdownMatch[1] : '0.00'}%</span>
        </div>
      </div>
    </div>
    
    ${topTrades.length > 0 ? `
    <div class="section">
      <div class="section-title">Top Trades</div>
      <div class="trades-list">
        ${topTrades.map((trade: string, i: number) => `
          <div class="trade-item">
            <div class="trade-rank">#${i + 1}</div>
            <div class="trade-details">${trade.replace(/^\d+\.\s*/, '').replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</div>
          </div>
        `).join('')}
      </div>
    </div>
    ` : ''}
    
    ${strategyPerformance ? `
    <div class="section">
      <div class="section-title">Strategy Performance Analysis</div>
      <p style="font-size: 14px; line-height: 1.8; color: #a1a1aa;">${strategyPerformance}</p>
    </div>
    ` : ''}
    
    ${tradingActivity ? `
    <div class="section">
      <div class="section-title">Trading Activity Analysis</div>
      <p style="font-size: 14px; line-height: 1.8; color: #a1a1aa;">${tradingActivity}</p>
    </div>
    ` : ''}
    
    ${sidePerformance || sideAnalysis ? `
    <div class="section">
      <div class="section-title">Side Performance Analysis</div>
      <p style="font-size: 14px; line-height: 1.8; color: #a1a1aa;">${sidePerformance || sideAnalysis}</p>
    </div>
    ` : ''}
    
    ${priceMovement ? `
    <div class="section" style="background: linear-gradient(135deg, rgba(234, 179, 8, 0.08) 0%, rgba(24, 24, 27, 0.5) 100%); border-color: rgba(234, 179, 8, 0.2);">
      <div class="section-title" style="color: #eab308;">Price Movement Insights</div>
      <p style="font-size: 14px; line-height: 1.8; color: #a1a1aa;">${priceMovement}</p>
    </div>
    ` : ''}
    
    ${riskAssessment ? `
    <div class="section">
      <div class="section-title">Risk Assessment</div>
      <p style="font-size: 14px; line-height: 1.8; color: #a1a1aa;">${riskAssessment}</p>
    </div>
    ` : ''}
    
    ${aiRecommendations ? `
    <div class="section" style="background: linear-gradient(135deg, rgba(59, 130, 246, 0.08) 0%, rgba(24, 24, 27, 0.5) 100%); border-color: rgba(59, 130, 246, 0.2);">
      <div class="section-title" style="color: #3b82f6;">AI Recommendations</div>
      <p style="font-size: 14px; line-height: 1.8; color: #a1a1aa;">${aiRecommendations}</p>
    </div>
    ` : ''}
    
    <div class="footer">
      <span>Generated by POLYCLAWD Trading Bot</span>
      <span>${new Date().toLocaleString()}</span>
    </div>
  </div>
  <script>setTimeout(() => window.print(), 300);</script>
</body>
</html>`);
                                  printWindow.document.close();
                                };
                                
                                // Just show a clean download card - NO text content
                                return (
                                  <div className="flex items-center gap-3 p-3 bg-gradient-to-r from-accent/10 to-accent/5 border border-accent/20 rounded-xl">
                                    <div className="w-10 h-10 rounded-lg bg-accent/20 flex items-center justify-center">
                                      <svg className="w-5 h-5 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                                      </svg>
                                    </div>
                                    <div className="flex-1">
                                      <div className="text-[11px] font-semibold text-white">Report Ready</div>
                                      <div className="text-[10px] text-muted">{reportDate} • {tradesMatch ? tradesMatch[1] : '0'} trades</div>
                                    </div>
                                    <button
                                      onClick={downloadPDF}
                                      className="px-4 py-2 bg-accent hover:bg-accent/90 text-black text-[11px] font-bold rounded-lg transition-all hover:scale-105 flex items-center gap-2 shadow-lg shadow-accent/20"
                                    >
                                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                                      </svg>
                                      Download PDF
                                    </button>
                                  </div>
                                );
                              }
                            }
                            
                            // Regular message rendering
                            return (
                              <ReactMarkdown
                                components={{
                                  p: ({node, ...props}) => <p className="mb-1 last:mb-0" {...props} />,
                                  strong: ({node, ...props}) => <strong className="font-bold text-white" {...props} />,
                                  ul: ({node, ...props}) => <ul className="list-disc pl-3 mb-1" {...props} />,
                                  ol: ({node, ...props}) => <ol className="list-decimal pl-3 mb-1" {...props} />,
                                  li: ({node, ...props}) => <li className="mb-0.5" {...props} />,
                                }}
                              >
                                {msg.content}
                              </ReactMarkdown>
                            );
                          })()}
                        </div>
                      </div>
                    </div>
                  ))}
                  {chatLoading && (
                    <div className="flex justify-start">
                      <div className="bg-white/[0.03] border border-white/10 rounded-lg px-2.5 py-1.5">
                        <div className="text-[8px] font-semibold mb-0.5 uppercase tracking-wider opacity-60">BANDIT</div>
                        <div className="flex items-center gap-1">
                          <div className="w-1.5 h-1.5 bg-accent rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                          <div className="w-1.5 h-1.5 bg-accent rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                          <div className="w-1.5 h-1.5 bg-accent rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Input */}
            <div className="p-2 border-t border-border mt-auto shrink-0">
              <div className="flex gap-1.5 mb-1.5">
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && handleChatSubmit()}
                  placeholder="Ask me anything..."
                  className="flex-1 bg-white/[0.03] border border-white/10 rounded px-2 py-1.5 text-xs text-white placeholder-muted focus:outline-none focus:border-accent/50 transition-colors"
                  disabled={chatLoading}
                />
                <button
                  onClick={handleChatSubmit}
                  disabled={chatLoading || !chatInput.trim()}
                  className="px-3 py-1.5 bg-accent/20 border border-accent/30 text-accent rounded text-xs font-medium hover:bg-accent/30 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                >
                  {chatLoading ? '...' : 'Ask'}
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {['Summary', 'Best trade?', 'Improve?'].map((q) => (
                  <button
                    key={q}
                    onClick={() => { setChatInput(q); }}
                    className="px-1.5 py-0.5 text-[9px] bg-white/5 border border-white/10 rounded text-muted hover:text-white hover:border-white/20 transition-colors"
                    disabled={chatLoading}
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>
      </div>
    </>
  );
}

function MetricCard({ label, value, trend }: { 
  label: string; 
  value: string; 
  trend?: 'up' | 'down' | 'neutral';
}) {
  const trendColor = trend === 'up' ? 'text-accent' : trend === 'down' ? 'text-danger' : 'text-white';
  
  return (
    <div className="bg-card border border-border rounded px-2 py-1.5 hover:border-accent/30 transition-all">
      <div className="text-[9px] text-muted uppercase tracking-wider mb-0.5">{label}</div>
      <div className={`text-sm font-bold font-mono ${trendColor}`}>{value}</div>
    </div>
  );
}

function ChartCard({ title, children, height }: { title: string; children: React.ReactNode; height?: number }) {
  return (
    <div className="bg-card border border-border rounded-lg p-2">
      <h3 className="text-xs font-semibold mb-2 text-white">{title}</h3>
      {children}
    </div>
  );
}

