#!/usr/bin/env python3
"""
PROBABILITY MODEL BACKTESTER
============================
Tests the P(UP) = Φ((Δ + μ*t) / (σ*√t)) model against historical BTC data.

This replicates the C++ probability_model.hpp logic in Python for backtesting.
"""

import numpy as np
from scipy.stats import norm
from datetime import datetime, timedelta
import requests
import pandas as pd
from dataclasses import dataclass
from typing import List, Tuple, Optional
import json
import time


# ═══════════════════════════════════════════════════════════════════════════════
# CONSTANTS (matching C++ code)
# ═══════════════════════════════════════════════════════════════════════════════

WINDOW_DURATION_SEC = 900  # 15 minutes
EWMA_LAMBDA_FAST = 0.94
EWMA_LAMBDA_SLOW = 0.99
MIN_SIGMA_1S_BPS = 0.3  # Minimum vol per second
MIN_SIGMA_REMAINING_BPS = 10.0  # Minimum remaining vol


@dataclass
class ProbabilityResult:
    """Result of probability calculation"""
    p_up: float
    p_down: float
    z_score: float
    confidence: float
    delta_bps: float
    sigma_remaining_bps: float
    

@dataclass 
class WindowResult:
    """Result of one 15-minute window"""
    window_start: datetime
    btc_open: float
    btc_close: float
    actual_outcome: str  # "UP" or "DOWN"
    
    # Model predictions at various times
    pred_at_5min: Optional[ProbabilityResult]
    pred_at_10min: Optional[ProbabilityResult]
    pred_at_14min: Optional[ProbabilityResult]
    
    # Final accuracy
    pred_correct_5min: bool = False
    pred_correct_10min: bool = False
    pred_correct_14min: bool = False


# ═══════════════════════════════════════════════════════════════════════════════
# PROBABILITY MODEL (Python implementation matching C++)
# ═══════════════════════════════════════════════════════════════════════════════

class ProbabilityModel:
    """
    Python implementation of the C++ probability model.
    P(UP) = Φ((Δ + μ*t) / (σ*√t))
    """
    
    def __init__(self):
        self.btc_open = 0.0
        self.prices: List[float] = []
        self.ewma_var = 0.0
        self.ewma_var_slow = 0.0
        self.ewma_initialized = False
        
    def new_window(self, open_price: float):
        """Start a new 15-minute window"""
        self.btc_open = open_price
        self.prices = [open_price]
        # Don't reset EWMA - keep vol estimate running
        
    def on_price(self, price: float):
        """Process a new price tick"""
        if price <= 0:
            return
            
        self.prices.append(price)
        
        # Update volatility EWMA
        if len(self.prices) >= 2:
            self._update_volatility_ewma()
            
    def _update_volatility_ewma(self):
        """Update EWMA variance estimate"""
        if len(self.prices) < 2:
            return
            
        p_now = self.prices[-1]
        p_prev = self.prices[-2]
        
        if p_prev <= 0:
            return
            
        ret = (p_now - p_prev) / p_prev
        ret_sq = ret * ret
        
        if not self.ewma_initialized:
            self.ewma_var = ret_sq
            self.ewma_var_slow = ret_sq
            self.ewma_initialized = True
        else:
            self.ewma_var = EWMA_LAMBDA_FAST * self.ewma_var + (1 - EWMA_LAMBDA_FAST) * ret_sq
            self.ewma_var_slow = EWMA_LAMBDA_SLOW * self.ewma_var_slow + (1 - EWMA_LAMBDA_SLOW) * ret_sq
            
    def _estimate_drift_per_second(self) -> float:
        """Estimate drift from recent momentum"""
        if len(self.prices) < 10:
            return 0.0
            
        lookback = min(10, len(self.prices) - 1)
        total_return = 0.0
        
        for i in range(lookback):
            idx = len(self.prices) - 1 - i
            if idx == 0:
                break
            p_now = self.prices[idx]
            p_prev = self.prices[idx - 1]
            if p_prev > 0:
                total_return += (p_now - p_prev) / p_prev
                
        avg_return = total_return / lookback
        return avg_return * 10000.0  # Convert to bps
        
    def calculate_probability(self, time_left_sec: int) -> ProbabilityResult:
        """
        Calculate P(UP) using the model:
        P(UP) = Φ((Δ + μ*t) / (σ*√t))
        """
        result = ProbabilityResult(
            p_up=0.5, p_down=0.5, z_score=0.0, 
            confidence=0.0, delta_bps=0.0, sigma_remaining_bps=0.0
        )
        
        if self.btc_open <= 0 or len(self.prices) == 0:
            return result
            
        btc_current = self.prices[-1]
        
        # Delta: current vs open (in bps)
        delta = btc_current - self.btc_open
        delta_bps = (delta / self.btc_open) * 10000.0
        result.delta_bps = delta_bps
        
        if time_left_sec <= 0:
            # Window expired
            result.p_up = 1.0 if delta > 0 else 0.0
            result.p_down = 1.0 - result.p_up
            result.confidence = 1.0
            return result
            
        # Volatility per second (in bps)
        sigma_1s_bps = max(MIN_SIGMA_1S_BPS, np.sqrt(self.ewma_var) * 10000.0)
        
        # Expected move over remaining time
        t_left = max(1.0, float(time_left_sec))
        sigma_remaining_bps = sigma_1s_bps * np.sqrt(t_left)
        sigma_remaining_bps = max(MIN_SIGMA_REMAINING_BPS, sigma_remaining_bps)
        result.sigma_remaining_bps = sigma_remaining_bps
        
        # Drift estimate
        mu_1s_bps = self._estimate_drift_per_second()
        mu_remaining_bps = mu_1s_bps * t_left
        
        # Z-score: (Δ + μ*t) / (σ*√t)
        numerator = delta_bps + mu_remaining_bps
        denominator = max(1.0, sigma_remaining_bps)
        z = numerator / denominator
        result.z_score = z
        
        # P(UP) = Φ(z)
        p_up = norm.cdf(z)
        p_up = np.clip(p_up, 0.01, 0.99)
        
        result.p_up = p_up
        result.p_down = 1.0 - p_up
        
        # Confidence
        data_quality = min(1.0, len(self.prices) / 100.0)
        regime_stability = min(1.0, self.ewma_var_slow / (self.ewma_var + 1e-10)) if self.ewma_var_slow > 0 else 0.5
        raw_confidence = abs(p_up - 0.5) * 2.0
        result.confidence = raw_confidence * data_quality * regime_stability
        
        return result


# ═══════════════════════════════════════════════════════════════════════════════
# DATA FETCHING
# ═══════════════════════════════════════════════════════════════════════════════

def fetch_binance_klines(symbol: str = "BTCUSDT", interval: str = "1m", 
                          start_time: int = None, end_time: int = None,
                          limit: int = 1000) -> pd.DataFrame:
    """
    Fetch historical klines (candlestick) data from Binance.
    Returns DataFrame with columns: timestamp, open, high, low, close, volume
    """
    url = "https://api.binance.com/api/v3/klines"
    
    params = {
        "symbol": symbol,
        "interval": interval,
        "limit": limit
    }
    
    if start_time:
        params["startTime"] = start_time
    if end_time:
        params["endTime"] = end_time
        
    response = requests.get(url, params=params)
    data = response.json()
    
    if not data:
        return pd.DataFrame()
        
    df = pd.DataFrame(data, columns=[
        'timestamp', 'open', 'high', 'low', 'close', 'volume',
        'close_time', 'quote_volume', 'trades', 'taker_buy_base',
        'taker_buy_quote', 'ignore'
    ])
    
    df['timestamp'] = pd.to_datetime(df['timestamp'], unit='ms')
    df['open'] = df['open'].astype(float)
    df['high'] = df['high'].astype(float)
    df['low'] = df['low'].astype(float)
    df['close'] = df['close'].astype(float)
    df['volume'] = df['volume'].astype(float)
    
    return df[['timestamp', 'open', 'high', 'low', 'close', 'volume']]


def fetch_historical_data(days: int = 14) -> pd.DataFrame:
    """Fetch multiple days of 1-minute BTC data"""
    print(f"Fetching {days} days of BTC 1-minute data from Binance...")
    
    all_data = []
    end_time = int(datetime.now().timestamp() * 1000)
    
    # Binance returns max 1000 candles per request (1000 minutes = ~16 hours)
    # So we need multiple requests for multiple days
    minutes_per_request = 1000
    total_minutes = days * 24 * 60
    num_requests = (total_minutes // minutes_per_request) + 1
    
    for i in range(num_requests):
        start_time = end_time - (minutes_per_request * 60 * 1000)
        
        df = fetch_binance_klines(
            start_time=start_time,
            end_time=end_time,
            limit=1000
        )
        
        if df.empty:
            break
            
        all_data.append(df)
        end_time = start_time
        
        print(f"  Fetched batch {i+1}/{num_requests} ({len(df)} candles)")
        time.sleep(0.1)  # Rate limiting
        
    if not all_data:
        raise ValueError("Failed to fetch any data from Binance")
        
    full_df = pd.concat(all_data, ignore_index=True)
    full_df = full_df.sort_values('timestamp').reset_index(drop=True)
    full_df = full_df.drop_duplicates(subset='timestamp')
    
    print(f"Total: {len(full_df)} candles from {full_df['timestamp'].min()} to {full_df['timestamp'].max()}")
    
    return full_df


# ═══════════════════════════════════════════════════════════════════════════════
# BACKTESTING ENGINE
# ═══════════════════════════════════════════════════════════════════════════════

def run_backtest(df: pd.DataFrame) -> List[WindowResult]:
    """
    Run the probability model backtest across all 15-minute windows.
    """
    results = []
    model = ProbabilityModel()
    
    # Find all 15-minute window boundaries
    # Windows start at 00:00, 00:15, 00:30, 00:45, etc.
    df['window_start'] = df['timestamp'].dt.floor('15min')
    
    windows = df.groupby('window_start')
    num_windows = len(windows)
    
    print(f"\nRunning backtest on {num_windows} windows...")
    
    for i, (window_start, window_df) in enumerate(windows):
        if len(window_df) < 10:  # Skip incomplete windows
            continue
            
        # Get prices for this window
        prices = window_df['close'].tolist()
        btc_open = prices[0]
        btc_close = prices[-1]
        
        # Actual outcome
        actual_outcome = "UP" if btc_close > btc_open else "DOWN"
        
        # Initialize model for this window
        model.new_window(btc_open)
        
        # Track predictions at different times
        pred_5min = None
        pred_10min = None
        pred_14min = None
        
        # Simulate the window tick by tick
        for j, price in enumerate(prices):
            model.on_price(price)
            
            # Time elapsed in this window (minutes)
            minutes_elapsed = j  # Assuming 1 candle per minute
            time_left_sec = max(0, WINDOW_DURATION_SEC - (minutes_elapsed * 60))
            
            # Capture predictions at key times
            if minutes_elapsed == 5:
                pred_5min = model.calculate_probability(time_left_sec)
            elif minutes_elapsed == 10:
                pred_10min = model.calculate_probability(time_left_sec)
            elif minutes_elapsed == 14:
                pred_14min = model.calculate_probability(time_left_sec)
                
        # Create result
        result = WindowResult(
            window_start=window_start,
            btc_open=btc_open,
            btc_close=btc_close,
            actual_outcome=actual_outcome,
            pred_at_5min=pred_5min,
            pred_at_10min=pred_10min,
            pred_at_14min=pred_14min
        )
        
        # Check if predictions were correct
        if pred_5min:
            pred_side = "UP" if pred_5min.p_up > 0.5 else "DOWN"
            result.pred_correct_5min = (pred_side == actual_outcome)
            
        if pred_10min:
            pred_side = "UP" if pred_10min.p_up > 0.5 else "DOWN"
            result.pred_correct_10min = (pred_side == actual_outcome)
            
        if pred_14min:
            pred_side = "UP" if pred_14min.p_up > 0.5 else "DOWN"
            result.pred_correct_14min = (pred_side == actual_outcome)
            
        results.append(result)
        
        if (i + 1) % 100 == 0:
            print(f"  Processed {i+1}/{num_windows} windows...")
            
    return results


# ═══════════════════════════════════════════════════════════════════════════════
# METRICS CALCULATION
# ═══════════════════════════════════════════════════════════════════════════════

def calculate_metrics(results: List[WindowResult]) -> dict:
    """Calculate comprehensive backtest metrics"""
    
    n = len(results)
    if n == 0:
        return {}
        
    # Basic accuracy
    acc_5min = sum(1 for r in results if r.pred_correct_5min) / n
    acc_10min = sum(1 for r in results if r.pred_correct_10min) / n
    acc_14min = sum(1 for r in results if r.pred_correct_14min) / n
    
    # Outcome distribution
    up_count = sum(1 for r in results if r.actual_outcome == "UP")
    down_count = n - up_count
    
    # Brier Score (lower is better, 0 = perfect)
    # Brier = mean((p_up - actual_up)^2)
    brier_5min = []
    brier_10min = []
    brier_14min = []
    
    # Calibration buckets (group by predicted probability)
    calibration_5min = {i/10: {'predicted': [], 'actual': []} for i in range(11)}
    calibration_10min = {i/10: {'predicted': [], 'actual': []} for i in range(11)}
    
    # High confidence accuracy
    high_conf_correct_5min = []
    high_conf_correct_10min = []
    
    for r in results:
        actual = 1.0 if r.actual_outcome == "UP" else 0.0
        
        if r.pred_at_5min:
            p = r.pred_at_5min.p_up
            brier_5min.append((p - actual) ** 2)
            bucket = round(p, 1)
            if bucket in calibration_5min:
                calibration_5min[bucket]['predicted'].append(p)
                calibration_5min[bucket]['actual'].append(actual)
            # High confidence (>60% or <40%)
            if abs(p - 0.5) > 0.1:
                high_conf_correct_5min.append(r.pred_correct_5min)
                
        if r.pred_at_10min:
            p = r.pred_at_10min.p_up
            brier_10min.append((p - actual) ** 2)
            bucket = round(p, 1)
            if bucket in calibration_10min:
                calibration_10min[bucket]['predicted'].append(p)
                calibration_10min[bucket]['actual'].append(actual)
            if abs(p - 0.5) > 0.1:
                high_conf_correct_10min.append(r.pred_correct_10min)
                
        if r.pred_at_14min:
            p = r.pred_at_14min.p_up
            brier_14min.append((p - actual) ** 2)
            
    # Calculate Brier scores
    brier_score_5min = np.mean(brier_5min) if brier_5min else 0
    brier_score_10min = np.mean(brier_10min) if brier_10min else 0
    brier_score_14min = np.mean(brier_14min) if brier_14min else 0
    
    # High confidence accuracy
    high_conf_acc_5min = np.mean(high_conf_correct_5min) if high_conf_correct_5min else 0
    high_conf_acc_10min = np.mean(high_conf_correct_10min) if high_conf_correct_10min else 0
    
    # Calibration analysis
    calibration_error_5min = []
    for bucket, data in calibration_5min.items():
        if data['actual']:
            expected = bucket
            actual_rate = np.mean(data['actual'])
            calibration_error_5min.append(abs(expected - actual_rate))
            
    avg_calibration_error_5min = np.mean(calibration_error_5min) if calibration_error_5min else 0
    
    return {
        'total_windows': n,
        'up_windows': up_count,
        'down_windows': down_count,
        'up_rate': up_count / n,
        
        'accuracy_5min': acc_5min,
        'accuracy_10min': acc_10min,
        'accuracy_14min': acc_14min,
        
        'brier_score_5min': brier_score_5min,
        'brier_score_10min': brier_score_10min,
        'brier_score_14min': brier_score_14min,
        
        'high_conf_accuracy_5min': high_conf_acc_5min,
        'high_conf_accuracy_10min': high_conf_acc_10min,
        'high_conf_samples_5min': len(high_conf_correct_5min),
        'high_conf_samples_10min': len(high_conf_correct_10min),
        
        'calibration_error_5min': avg_calibration_error_5min,
        'calibration_5min': calibration_5min,
        'calibration_10min': calibration_10min,
    }


def print_report(metrics: dict, results: List[WindowResult]):
    """Print a comprehensive backtest report"""
    
    print("\n" + "=" * 80)
    print("  PROBABILITY MODEL BACKTEST REPORT")
    print("=" * 80)
    
    print(f"\n📊 DATA SUMMARY")
    print(f"   Total Windows Tested: {metrics['total_windows']}")
    print(f"   UP Windows:  {metrics['up_windows']} ({metrics['up_rate']*100:.1f}%)")
    print(f"   DOWN Windows: {metrics['down_windows']} ({(1-metrics['up_rate'])*100:.1f}%)")
    
    print(f"\n🎯 ACCURACY (% of correct predictions)")
    print(f"   At 5 min into window:  {metrics['accuracy_5min']*100:.1f}%")
    print(f"   At 10 min into window: {metrics['accuracy_10min']*100:.1f}%")
    print(f"   At 14 min into window: {metrics['accuracy_14min']*100:.1f}%")
    
    print(f"\n📈 HIGH CONFIDENCE ACCURACY (predictions >60% or <40%)")
    print(f"   At 5 min:  {metrics['high_conf_accuracy_5min']*100:.1f}% ({metrics['high_conf_samples_5min']} samples)")
    print(f"   At 10 min: {metrics['high_conf_accuracy_10min']*100:.1f}% ({metrics['high_conf_samples_10min']} samples)")
    
    print(f"\n📉 BRIER SCORE (lower = better, 0.25 = random, 0 = perfect)")
    print(f"   At 5 min:  {metrics['brier_score_5min']:.4f}")
    print(f"   At 10 min: {metrics['brier_score_10min']:.4f}")
    print(f"   At 14 min: {metrics['brier_score_14min']:.4f}")
    
    print(f"\n🎚️ CALIBRATION (how well probabilities match actual rates)")
    print(f"   Avg calibration error at 5 min: {metrics['calibration_error_5min']*100:.1f}%")
    
    print(f"\n📊 CALIBRATION BREAKDOWN (5 min predictions)")
    print(f"   {'Predicted':>10} | {'Actual':>10} | {'Samples':>8}")
    print(f"   {'-'*10} | {'-'*10} | {'-'*8}")
    
    for bucket in [0.3, 0.4, 0.5, 0.6, 0.7]:
        data = metrics['calibration_5min'].get(bucket, {'actual': []})
        if data['actual']:
            actual_rate = np.mean(data['actual']) * 100
            n = len(data['actual'])
            print(f"   {bucket*100:>9.0f}% | {actual_rate:>9.1f}% | {n:>8}")
            
    print("\n" + "=" * 80)
    
    # Verdict
    print("\n🏆 VERDICT:")
    
    if metrics['accuracy_10min'] > 0.55 and metrics['high_conf_accuracy_10min'] > 0.60:
        print("   ✅ Model shows PREDICTIVE POWER - accuracy significantly above random")
    elif metrics['accuracy_10min'] > 0.52:
        print("   ⚠️  Model shows MARGINAL EDGE - slight improvement over random")
    else:
        print("   ❌ Model shows NO EDGE - not better than random guessing")
        
    if metrics['calibration_error_5min'] < 0.05:
        print("   ✅ Model is WELL CALIBRATED - probabilities match actual rates")
    elif metrics['calibration_error_5min'] < 0.10:
        print("   ⚠️  Model is SOMEWHAT CALIBRATED - needs tuning")
    else:
        print("   ❌ Model is POORLY CALIBRATED - probabilities don't match reality")
        
    print("\n" + "=" * 80)


# ═══════════════════════════════════════════════════════════════════════════════
# MAIN
# ═══════════════════════════════════════════════════════════════════════════════

def main():
    print("╔══════════════════════════════════════════════════════════════════════╗")
    print("║  PROBABILITY MODEL BACKTESTER                                        ║")
    print("║  Testing P(UP) = Φ((Δ + μ*t) / (σ*√t)) against historical data       ║")
    print("╚══════════════════════════════════════════════════════════════════════╝")
    
    # Fetch data (14 days = ~1300 windows)
    try:
        df = fetch_historical_data(days=14)
    except Exception as e:
        print(f"❌ Failed to fetch data: {e}")
        return
        
    # Run backtest
    results = run_backtest(df)
    
    print(f"\n✅ Backtest complete: {len(results)} windows analyzed")
    
    # Calculate metrics
    metrics = calculate_metrics(results)
    
    # Print report
    print_report(metrics, results)
    
    # Save results
    output = {
        'metrics': {k: v for k, v in metrics.items() if not k.startswith('calibration')},
        'calibration_5min': {str(k): {'count': len(v['actual']), 'actual_rate': np.mean(v['actual']) if v['actual'] else None} 
                            for k, v in metrics.get('calibration_5min', {}).items()},
        'timestamp': datetime.now().isoformat(),
        'windows_tested': len(results)
    }
    
    with open('backtest_results.json', 'w') as f:
        json.dump(output, f, indent=2)
    print(f"\n📁 Results saved to backtest_results.json")


if __name__ == "__main__":
    main()

