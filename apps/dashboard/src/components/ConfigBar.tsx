'use client';

import { cn } from '@/lib/utils';

interface ConfigBarProps {
  config?: {
    entryThreshold?: number;
    shares?: number;
    sumTarget?: number;
    dcaEnabled?: boolean;
    tradingWindowSec?: number;
    maxCycles?: number;
  };
  server?: string;
  uptime?: number;
  isConnected?: boolean;
  botEnabled?: boolean;
  className?: string;
}

export function ConfigBar({ config, server, uptime, isConnected, botEnabled, className }: ConfigBarProps) {
  const settings = {
    entryThreshold: config?.entryThreshold ?? 0.36,
    shares: config?.shares ?? 10,
    sumTarget: config?.sumTarget ?? 0.99,
    dcaEnabled: config?.dcaEnabled ?? true,
    tradingWindowSec: config?.tradingWindowSec ?? 120,
    maxCycles: config?.maxCycles ?? 1,
  };

  const formatUptime = (seconds?: number) => {
    if (!seconds) return '--';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    
    if (hours > 0) {
      return `${hours}h ${minutes}m`;
    } else if (minutes > 0) {
      return `${minutes}m ${secs}s`;
    }
    return `${secs}s`;
  };

  const items = [
    { label: 'Entry', value: `$${settings.entryThreshold.toFixed(2)}`, color: 'text-yellow-400' },
    { label: 'Shares', value: settings.shares.toString(), color: 'text-white' },
    { label: 'Sum', value: `$${settings.sumTarget.toFixed(2)}`, color: 'text-accent' },
    { label: 'DCA', value: settings.dcaEnabled ? 'ON' : 'OFF', color: settings.dcaEnabled ? 'text-accent' : 'text-danger' },
    { label: 'Window', value: `${settings.tradingWindowSec}s`, color: 'text-blue-400' },
    { label: 'Cycles', value: settings.maxCycles.toString(), color: 'text-orange-400' },
    { label: 'Strategy', value: 'NO-1', color: 'text-purple-400' },
    { label: 'Server', value: server || 'London', color: 'text-cyan-400' },
    { label: 'Uptime', value: formatUptime(uptime), color: 'text-emerald-400' },
  ];

  return (
    <div className={cn(
      'bg-gradient-to-r from-black/60 via-black/40 to-black/60 border-b border-border/30 backdrop-blur-md sticky top-16 z-40',
      className
    )}>
      <div className="w-full px-3 py-1.5">
        <div className="flex items-center justify-center gap-3">
          {/* Connection Status */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className={cn(
                'w-2 h-2 rounded-full',
                isConnected ? 'bg-accent' : 'bg-danger'
              )}
            />
            <span className={cn("text-[10px] font-semibold uppercase", isConnected ? 'text-accent' : 'text-danger')}>
              {isConnected ? 'Connected' : 'Disconnected'}
            </span>
          </div>
          
          <span className="w-px h-3 bg-border/50" />
          
          {/* Bot Status */}
          <div className="flex items-center gap-1.5 shrink-0">
            <div
              className={cn(
                'w-2 h-2 rounded-full',
                botEnabled ? 'bg-accent animate-pulse' : 'bg-muted'
              )}
            />
            <span className={cn("text-[10px] font-semibold uppercase", botEnabled ? 'text-accent' : 'text-muted')}>
              {botEnabled ? 'BOT ON' : 'BOT OFF'}
            </span>
          </div>
          
          <span className="w-px h-3 bg-border/50" />
          <span className="text-[10px] font-bold text-white/80">⚙️</span>
          <span className="w-px h-3 bg-border/50" />
          
          {items.map((item) => (
            <div key={item.label} className="flex items-center gap-1 shrink-0">
              <span className="text-muted text-[10px] uppercase tracking-tight">{item.label}</span>
              <span className={cn("font-mono text-xs font-semibold", item.color)}>
                {item.value}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
