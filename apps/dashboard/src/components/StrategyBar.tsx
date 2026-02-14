'use client';

import { useState } from 'react';

interface StrategyBarProps {
  selectedDate: Date;
  onDateChange: (date: Date) => void;
  // Strategy parameters from bot
  shares?: number;
  profitTarget?: number;  // in cents (e.g., 0.03 = 3 cents)
  stopLoss?: number;      // in cents
  timeout?: number;       // in seconds
  priceMin?: number;      // safe zone min
  priceMax?: number;      // safe zone max
}

export function StrategyBar({
  selectedDate,
  onDateChange,
  // Default to $400/day strategy params
  shares = 500,
  profitTarget = 0.03,
  stopLoss = 0.03,
  timeout = 30,
  priceMin = 0.40,
  priceMax = 0.60,
}: StrategyBarProps) {
  const [showCalendar, setShowCalendar] = useState(false);

  // Format date for display
  const formatDate = (date: Date) => {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    
    if (date.toDateString() === today.toDateString()) {
      return 'Today';
    } else if (date.toDateString() === yesterday.toDateString()) {
      return 'Yesterday';
    } else {
      return date.toLocaleDateString('en-US', { 
        weekday: 'short', 
        month: 'short', 
        day: 'numeric' 
      });
    }
  };

  // Generate last 7 days for quick selection
  const getRecentDates = () => {
    const dates = [];
    for (let i = 0; i < 7; i++) {
      const date = new Date();
      date.setDate(date.getDate() - i);
      dates.push(date);
    }
    return dates;
  };

  const goToPreviousDay = () => {
    const newDate = new Date(selectedDate);
    newDate.setDate(newDate.getDate() - 1);
    onDateChange(newDate);
  };

  const goToNextDay = () => {
    const newDate = new Date(selectedDate);
    newDate.setDate(newDate.getDate() + 1);
    const today = new Date();
    if (newDate <= today) {
      onDateChange(newDate);
    }
  };

  const isToday = selectedDate.toDateString() === new Date().toDateString();

  return (
    <div className="border-b border-border bg-card">
      <div className="max-w-7xl mx-auto px-3 sm:px-4">
        <div className="flex items-center justify-between h-12 sm:h-14 gap-4">
          
          {/* Left: Strategy Parameters */}
          <div className="flex items-center gap-3 sm:gap-6 overflow-x-auto">
            {/* Strategy Name */}
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs sm:text-sm font-bold text-white hidden sm:inline">Directional</span>
            </div>
            
            {/* Divider */}
            <div className="h-6 w-px bg-white/10 hidden sm:block" />
            
            {/* Parameters */}
            <div className="flex items-center gap-2 sm:gap-4 text-xs">
              <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-accent/10 border border-accent/20">
                <span className="text-muted">Max bet</span>
                <span className="font-bold text-accent">$50</span>
              </div>
              
              <div className="flex items-center gap-1.5 px-2 py-1 rounded bg-blue-500/10 border border-blue-500/20">
                <span className="text-muted">Hold</span>
                <span className="font-bold text-blue-400">To resolution</span>
              </div>
            </div>
          </div>

          {/* Right: Date Picker */}
          <div className="flex items-center gap-2 shrink-0 relative">
            {/* Previous Day Button */}
            <button
              onClick={goToPreviousDay}
              className="p-1.5 rounded hover:bg-white/10 text-muted hover:text-white transition-colors"
              aria-label="Previous day"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>

            {/* Date Display / Dropdown Trigger */}
            <button
              onClick={() => setShowCalendar(!showCalendar)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 transition-colors"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4 text-muted" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <span className="text-sm font-medium text-white">{formatDate(selectedDate)}</span>
              <svg xmlns="http://www.w3.org/2000/svg" className={`h-3 w-3 text-muted transition-transform ${showCalendar ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {/* Next Day Button */}
            <button
              onClick={goToNextDay}
              disabled={isToday}
              className={`p-1.5 rounded transition-colors ${
                isToday 
                  ? 'text-white/20 cursor-not-allowed' 
                  : 'hover:bg-white/10 text-muted hover:text-white'
              }`}
              aria-label="Next day"
            >
              <svg xmlns="http://www.w3.org/2000/svg" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
              </svg>
            </button>

            {/* Dropdown Calendar */}
            {showCalendar && (
              <div className="absolute top-full right-0 mt-2 z-50 bg-card border border-white/10 rounded-xl shadow-2xl overflow-hidden min-w-[200px]">
                <div className="p-2">
                  <div className="text-xs text-muted uppercase tracking-wide px-2 py-1">Quick Select</div>
                  {getRecentDates().map((date, idx) => (
                    <button
                      key={idx}
                      onClick={() => {
                        onDateChange(date);
                        setShowCalendar(false);
                      }}
                      className={`w-full text-left px-3 py-2 rounded-lg text-sm transition-colors ${
                        date.toDateString() === selectedDate.toDateString()
                          ? 'bg-accent/20 text-accent'
                          : 'text-white hover:bg-white/10'
                      }`}
                    >
                      {formatDate(date)}
                      <span className="text-muted ml-2 text-xs">
                        {date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                      </span>
                    </button>
                  ))}
                </div>
                
                {/* Custom Date Input */}
                <div className="border-t border-white/10 p-3">
                  <label className="text-xs text-muted block mb-2">Custom Date</label>
                  <input
                    type="date"
                    value={selectedDate.toISOString().split('T')[0]}
                    max={new Date().toISOString().split('T')[0]}
                    onChange={(e) => {
                      const newDate = new Date(e.target.value);
                      onDateChange(newDate);
                      setShowCalendar(false);
                    }}
                    className="w-full px-3 py-2 rounded-lg bg-black/50 border border-white/10 text-white text-sm focus:outline-none focus:border-accent"
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
