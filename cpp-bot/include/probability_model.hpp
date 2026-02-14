#pragma once

#include <cmath>
#include <deque>
#include <chrono>
#include <algorithm>

namespace poly {

// ════════════════════════════════════════════════════════════════════════════════════
//  PROBABILITY MODEL - CORRECTED IMPLEMENTATION
//  ─────────────────────────────────────────────────────────────────────────────────
//  Key insight: For 15-min UP/DOWN markets, the outcome depends on:
//    - Current BTC price vs. price at window OPEN (Δ = S_t - S_open)
//    - Expected drift (μ) over remaining time
//    - Volatility (σ) over remaining time
//
//  Correct model:
//    P(UP) ≈ Φ((Δ + μ*t_left) / (σ*√t_left))
//
//  As t_left → 0:
//    - If Δ > 0: P(UP) → 1 (already above open, likely stays)
//    - If Δ < 0: P(UP) → 0 (already below open, likely stays)
//    - σ*√t_left → 0, so even small Δ becomes decisive
//
//  This is OPPOSITE of the broken model that shrinks confidence near expiry!
// ════════════════════════════════════════════════════════════════════════════════════

struct PriceTick {
    double price = 0.0;
    std::chrono::system_clock::time_point timestamp;
    int64_t exchange_time_ms = 0;
};

struct ModelFeatures {
    // Core state
    double btc_current = 0.0;
    double btc_open = 0.0;           // Price at window start (CRITICAL!)
    double delta = 0.0;              // Current - Open (in absolute terms)
    double delta_bps = 0.0;          // Delta in basis points
    
    // Volatility (per-second, in BPS)
    double sigma_1s_bps = 0.0;       // 1-second volatility
    double sigma_remaining_bps = 0.0;// σ * √t_left (total expected move)
    
    // Drift (per-second, in BPS)
    double mu_1s_bps = 0.0;          // Estimated drift per second
    double mu_remaining_bps = 0.0;   // μ * t_left (expected total drift)
    
    // Time
    int time_left_sec = 0;
    double time_left_frac = 0.0;     // Fraction of window remaining (0-1)
    
    // Confidence metrics
    double data_quality = 0.0;       // 0-1, how much data we have
    double regime_stability = 0.0;   // 0-1, is volatility stable?
};

struct ProbabilityResult {
    double p_up = 0.5;
    double p_down = 0.5;
    double confidence = 0.0;         // How confident we are in this estimate
    
    double fair_up_price = 0.5;
    double fair_down_price = 0.5;
    
    double z_score = 0.0;            // The z-score used in Φ calculation
    
    // Diagnostic
    std::string model_info;
};

class ProbabilityModel {
public:
    ProbabilityModel() = default;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // WINDOW MANAGEMENT
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Call this when a new 15-min window starts
    void new_window(int64_t window_start_timestamp) {
        window_start_ts_ = window_start_timestamp;
        btc_open_ = 0.0;
        open_captured_ = false;
        
        // Reset EWMA on new window (optional, could keep for regime detection)
        // ewma_var_ = 0.0;
        // ewma_initialized_ = false;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // PRICE UPDATES
    // ═══════════════════════════════════════════════════════════════════════════
    
    void on_price(double price, std::chrono::system_clock::time_point timestamp) {
        if (price <= 0) return;
        
        // Capture open price on first tick of window
        if (!open_captured_) {
            btc_open_ = price;
            open_captured_ = true;
        }
        
        // Store tick
        PriceTick tick{price, timestamp, 0};
        price_history_.push_back(tick);
        
        // Keep last 5 minutes of data (300 ticks if 1/sec)
        while (price_history_.size() > 3000) {
            price_history_.pop_front();
        }
        
        // Update volatility EWMA
        if (price_history_.size() >= 2) {
            update_volatility_ewma();
        }
        
        latest_price_ = price;
        latest_timestamp_ = timestamp;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // FEATURE EXTRACTION
    // ═══════════════════════════════════════════════════════════════════════════
    
    ModelFeatures extract_features() const {
        ModelFeatures f;
        
        f.btc_current = latest_price_;
        f.btc_open = btc_open_;
        
        // Delta: how far are we from open?
        f.delta = f.btc_current - f.btc_open;
        f.delta_bps = (f.btc_open > 0) ? (f.delta / f.btc_open) * 10000.0 : 0.0;
        
        // Time remaining
        f.time_left_sec = get_time_left_sec();
        f.time_left_frac = f.time_left_sec / 900.0;
        
        // Volatility per second (in BPS)
        // IMPORTANT: Add minimum floor to prevent wild z-score swings!
        // BTC typical 1-second vol is 0.5-2 bps, floor at 0.3 bps minimum
        constexpr double MIN_SIGMA_1S_BPS = 0.3;  // Minimum vol per second
        f.sigma_1s_bps = std::max(MIN_SIGMA_1S_BPS, std::sqrt(ewma_var_) * 10000.0);
        
        // Expected move over remaining time: σ * √t
        // Keep units consistent: bps * √seconds
        double t_left = std::max(1.0, (double)f.time_left_sec);
        f.sigma_remaining_bps = f.sigma_1s_bps * std::sqrt(t_left);
        
        // Also add floor to remaining vol (at least 10 bps over any timeframe)
        constexpr double MIN_SIGMA_REMAINING_BPS = 10.0;
        f.sigma_remaining_bps = std::max(MIN_SIGMA_REMAINING_BPS, f.sigma_remaining_bps);
        
        // Drift estimate - DISABLED (was causing inverted predictions)
        // The 10-second momentum estimate multiplied by 700+ seconds was
        // overwhelming the actual delta, causing completely wrong predictions
        f.mu_1s_bps = 0.0;  // Disabled
        f.mu_remaining_bps = 0.0;  // Just use delta, no drift prediction
        
        // Data quality
        f.data_quality = std::min(1.0, price_history_.size() / 100.0);
        
        // Regime stability (vol ratio)
        f.regime_stability = (ewma_var_slow_ > 0) 
            ? std::min(1.0, ewma_var_slow_ / (ewma_var_ + 1e-10))
            : 0.5;
        
        return f;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // PROBABILITY CALCULATION - THE CORRECT WAY
    // ═══════════════════════════════════════════════════════════════════════════
    
    ProbabilityResult calculate_probability() const {
        ProbabilityResult result;
        
        auto f = extract_features();
        
        // Edge cases
        if (!open_captured_ || f.btc_open <= 0 || f.btc_current <= 0) {
            result.p_up = 0.5;
            result.p_down = 0.5;
            result.confidence = 0.0;
            result.model_info = "No data";
            return result;
        }
        
        if (f.time_left_sec <= 0) {
            // Window expired - outcome is determined
            result.p_up = (f.delta > 0) ? 1.0 : 0.0;
            result.p_down = 1.0 - result.p_up;
            result.confidence = 1.0;
            result.model_info = "Expired";
            return result;
        }
        
        // ═══════════════════════════════════════════════════════════════════════
        // CORE MODEL: P(UP) = Φ((Δ + μ*t) / (σ*√t))
        // ═══════════════════════════════════════════════════════════════════════
        
        // Numerator: current advantage + expected drift
        double numerator = f.delta_bps + f.mu_remaining_bps;
        
        // Denominator: expected volatility over remaining time
        // Add floor to avoid division by zero
        double denominator = std::max(1.0, f.sigma_remaining_bps);
        
        // Z-score
        double z = numerator / denominator;
        result.z_score = z;
        
        // Standard normal CDF: Φ(z) = 0.5 * (1 + erf(z / √2))
        result.p_up = 0.5 * (1.0 + std::erf(z / std::sqrt(2.0)));
        
        // Clamp to reasonable range (never 0 or 1 until expiry)
        result.p_up = std::clamp(result.p_up, 0.01, 0.99);
        result.p_down = 1.0 - result.p_up;
        
        // Fair prices
        result.fair_up_price = result.p_up;
        result.fair_down_price = result.p_down;
        
        // Confidence: how extreme is our estimate?
        // Higher |z| = more confident, but cap at reasonable levels
        double raw_confidence = std::abs(result.p_up - 0.5) * 2.0;
        
        // Reduce confidence if:
        // - Low data quality
        // - High volatility regime (unstable)
        // - Very little time left but close to 0.50 (could go either way)
        result.confidence = raw_confidence * f.data_quality * f.regime_stability;
        
        // If very close to 0.50 with little time, confidence is actually LOW
        // because a single move could flip the outcome
        if (f.time_left_sec < 60 && std::abs(f.delta_bps) < f.sigma_1s_bps * 2) {
            result.confidence *= 0.5; // Reduce confidence in close finishes
        }
        
        result.model_info = "z=" + std::to_string(z).substr(0, 5) + 
                           " delta=" + std::to_string(f.delta_bps).substr(0, 6) + "bps" +
                           " sigma=" + std::to_string(f.sigma_remaining_bps).substr(0, 6) + "bps";
        
        return result;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // MARK-TO-MODEL VALUE
    // For scalping: value is fair probability, not settlement payout
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Calculate expected value of buying at given price
    // Returns EV in dollars per share
    double calculate_buy_ev(const std::string& side, double market_price) const {
        auto prob = calculate_probability();
        
        double fair_price = (side == "UP") ? prob.fair_up_price : prob.fair_down_price;
        
        // For scalping: EV = fair_price - market_price
        // This is the "edge" before fees
        // If fair = 0.55 and market = 0.50, edge = $0.05 per share
        return fair_price - market_price;
    }
    
    // Calculate expected exit price (for P&L estimation)
    double calculate_expected_exit_price(const std::string& side) const {
        auto prob = calculate_probability();
        return (side == "UP") ? prob.fair_up_price : prob.fair_down_price;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // GETTERS
    // ═══════════════════════════════════════════════════════════════════════════
    
    double get_open_price() const { return btc_open_; }
    double get_current_price() const { return latest_price_; }
    double get_delta_bps() const { 
        return (btc_open_ > 0) ? ((latest_price_ - btc_open_) / btc_open_) * 10000.0 : 0.0; 
    }
    double get_sigma_1s_bps() const { 
        // Apply minimum floor to prevent z-score instability
        constexpr double MIN_SIGMA_1S_BPS = 0.3;  // Minimum vol per second
        return std::max(MIN_SIGMA_1S_BPS, std::sqrt(ewma_var_) * 10000.0); 
    }
    
    // Get recent momentum over last 30-60 seconds (in bps)
    // Positive = BTC moving UP, Negative = BTC moving DOWN
    double get_recent_momentum_bps() const {
        if (price_history_.size() < 30) return 0.0;
        
        // Look back 30-60 ticks (assuming ~1 tick/sec)
        int lookback = std::min(60, (int)price_history_.size() - 1);
        
        // Compare current price to price N seconds ago
        double p_now = price_history_.back().price;
        double p_past = price_history_[price_history_.size() - 1 - lookback].price;
        
        if (p_past <= 0) return 0.0;
        
        // Return in basis points
        return ((p_now - p_past) / p_past) * 10000.0;
    }
    
    int get_time_left_sec() const {
        if (window_start_ts_ <= 0) return 0;
        auto now = std::chrono::system_clock::now();
        auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
        int elapsed = static_cast<int>(now_sec - window_start_ts_);
        return std::max(0, 900 - elapsed);
    }

private:
    // Window state
    int64_t window_start_ts_ = 0;
    double btc_open_ = 0.0;
    bool open_captured_ = false;
    
    // Price history
    std::deque<PriceTick> price_history_;
    double latest_price_ = 0.0;
    std::chrono::system_clock::time_point latest_timestamp_;
    
    // Volatility EWMA (variance of per-tick returns)
    double ewma_var_ = 0.0;          // Fast EWMA (λ = 0.94)
    double ewma_var_slow_ = 0.0;     // Slow EWMA (λ = 0.99) for regime detection
    bool ewma_initialized_ = false;
    
    static constexpr double EWMA_LAMBDA_FAST = 0.94;
    static constexpr double EWMA_LAMBDA_SLOW = 0.99;
    
    void update_volatility_ewma() {
        if (price_history_.size() < 2) return;
        
        // Get last two prices
        double p_now = price_history_.back().price;
        double p_prev = price_history_[price_history_.size() - 2].price;
        
        if (p_prev <= 0) return;
        
        // Log return (approximately = (p_now - p_prev) / p_prev for small changes)
        double ret = (p_now - p_prev) / p_prev;
        double ret_sq = ret * ret;
        
        // EWMA update: var = λ * var_prev + (1 - λ) * ret²
        if (!ewma_initialized_) {
            ewma_var_ = ret_sq;
            ewma_var_slow_ = ret_sq;
            ewma_initialized_ = true;
        } else {
            ewma_var_ = EWMA_LAMBDA_FAST * ewma_var_ + (1 - EWMA_LAMBDA_FAST) * ret_sq;
            ewma_var_slow_ = EWMA_LAMBDA_SLOW * ewma_var_slow_ + (1 - EWMA_LAMBDA_SLOW) * ret_sq;
        }
    }
    
    double estimate_drift_per_second() const {
        if (price_history_.size() < 10) return 0.0;
        
        // Use recent price changes to estimate drift
        // Look at last 10 seconds of data
        int lookback = std::min(10, (int)price_history_.size() - 1);
        
        double total_return = 0.0;
        for (int i = 0; i < lookback; i++) {
            size_t idx = price_history_.size() - 1 - i;
            if (idx == 0) break;
            
            double p_now = price_history_[idx].price;
            double p_prev = price_history_[idx - 1].price;
            if (p_prev > 0) {
                total_return += (p_now - p_prev) / p_prev;
            }
        }
        
        // Average return per tick (assume 1 tick per second)
        double avg_return = total_return / lookback;
        
        // Convert to bps per second
        return avg_return * 10000.0;
    }
};

} // namespace poly

