#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <vector>
#include <optional>
#include <chrono>
#include <deque>
#include <cmath>
#include <functional>

namespace poly {

// Forward declarations
class PolymarketClient;

// ════════════════════════════════════════════════════════════════════════════════════
//  HIGH-FREQUENCY DIRECTIONAL BTC TRADING ENGINE
//  ─────────────────────────────────────────────────────────────────────────────────
//  STRATEGY: Trade directional moves in BTC on Polymarket 15-min markets
//  EDGE: Fast Binance feed → Probability Model → Trade only when EV > fees + buffer
//  GOAL: High win rate via small edges, minimize losses aggressively
// ════════════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 1: DATA STRUCTURES
// ══════════════════════════════════════════════════════════════════════════════

struct BTCTick {
    double price = 0.0;
    double bid = 0.0;
    double ask = 0.0;
    std::chrono::system_clock::time_point timestamp;
    int64_t exchange_time_ms = 0;  // Exchange timestamp
};

struct PriceFeatures {
    // Multi-scale returns (in bps)
    double ret_1s = 0.0;      // 1-second return
    double ret_5s = 0.0;      // 5-second return
    double ret_15s = 0.0;     // 15-second return
    double ret_60s = 0.0;     // 60-second return
    double ret_300s = 0.0;    // 5-minute return (since window start)
    
    // Volatility estimates (annualized, via EWMA)
    double vol_fast = 0.0;    // Fast EWMA vol (λ=0.94)
    double vol_slow = 0.0;    // Slow EWMA vol (λ=0.99)
    double vol_ratio = 0.0;   // Fast/Slow ratio (spike detector)
    
    // Momentum/trend
    double momentum = 0.0;    // Weighted avg of returns (trend strength)
    double micro_trend = 0.0; // Very short-term direction (-1 to +1)
    
    // Mean reversion signal
    double z_score = 0.0;     // Current price vs rolling mean
    
    // Jump detection
    bool jump_detected = false;
    double jump_size = 0.0;   // Size in bps if jump detected
    
    // Time features
    int time_left_sec = 0;    // Seconds remaining in 15-min window
    double time_decay = 0.0;  // 1 at start → 0 at end (time value)
    
    // Confidence
    double feature_confidence = 0.0;  // 0-1, how reliable are features
};

struct ProbabilityEstimate {
    double p_up = 0.5;        // P(BTC goes UP in this window)
    double p_down = 0.5;      // P(BTC goes DOWN)
    double confidence = 0.0;  // Model confidence (0-1)
    double edge_bps = 0.0;    // Estimated edge in basis points
    
    // Fair prices for shares
    double fair_up_price = 0.5;
    double fair_down_price = 0.5;
    
    // Model diagnostics
    std::string model_used;   // "kalman", "logistic", "ensemble"
    double model_score = 0.0; // Brier score or similar
};

struct PolymarketPrices {
    double up_bid = 0.0;
    double up_ask = 0.0;
    double up_mid = 0.0;
    double down_bid = 0.0;
    double down_ask = 0.0;
    double down_mid = 0.0;
    double spread_up = 0.0;   // Ask - Bid
    double spread_down = 0.0;
    double sum = 0.0;         // Up + Down (should be ~1.0)
    std::chrono::system_clock::time_point timestamp;
};

struct FeeEstimate {
    double entry_fee = 0.0;      // Fee to enter position
    double exit_fee = 0.0;       // Expected fee to exit
    double total_fees = 0.0;     // Entry + Exit
    double slippage_est = 0.0;   // Estimated slippage
    double all_in_cost = 0.0;    // Fees + slippage + rounding buffer
    int fee_rate_bps = 0;        // Dynamic fee rate from token
};

struct DirOrderbook {
    std::vector<std::pair<double, double>> bids;  // price, size
    std::vector<std::pair<double, double>> asks;  // price, size
    std::chrono::system_clock::time_point timestamp;
};

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 2: TRADING SIGNALS & EXECUTION
// ══════════════════════════════════════════════════════════════════════════════

enum class Signal {
    NONE,           // No trade
    LONG_UP,        // Buy UP shares (bullish BTC)
    LONG_DOWN,      // Buy DOWN shares (bearish BTC)
    EXIT_UP,        // Sell UP position
    EXIT_DOWN,      // Sell DOWN position
    PROBE_UP,       // Small probe position (uncertain but slight edge)
    PROBE_DOWN
};

enum class OrderType {
    MAKER,          // Passive limit order (lower fees)
    TAKER,          // Aggressive market order (guaranteed fill)
    MAKER_OR_CANCEL // Try maker, cancel if not filled
};

struct TradeDecision {
    Signal signal = Signal::NONE;
    OrderType order_type = OrderType::MAKER;
    
    std::string side;         // "UP" or "DOWN"
    double target_price = 0.0;
    int shares = 0;
    double dollar_size = 0.0;
    
    // Edge analysis
    double expected_ev = 0.0;      // Expected value of trade
    double edge_after_costs = 0.0; // Edge minus all costs
    double kelly_fraction = 0.0;   // Optimal bet fraction
    double risk_adjusted_size = 0.0;
    
    // Confidence
    double signal_strength = 0.0;  // 0-1
    std::string reason;            // Human-readable reason
    
    // Risk parameters
    double stop_loss_price = 0.0;
    double take_profit_price = 0.0;
    int max_hold_seconds = 0;
};

struct DirPosition {
    std::string token_id;
    std::string side;         // "UP" or "DOWN"
    int shares = 0;
    double avg_entry_price = 0.0;
    double total_cost = 0.0;
    double entry_fee_paid = 0.0;
    
    std::chrono::system_clock::time_point entry_time;
    double entry_btc_price = 0.0;
    double entry_p_estimate = 0.0;  // P(UP) at entry
    
    // Exit tracking
    double stop_loss = 0.0;
    double take_profit = 0.0;
    int max_hold_sec = 0;
    
    // Unrealized P&L
    double current_price = 0.0;
    double unrealized_pnl = 0.0;
    double markout_5s = 0.0;  // Markout at 5 seconds
    double markout_30s = 0.0; // Markout at 30 seconds
};

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 3: CONFIGURATION
// ══════════════════════════════════════════════════════════════════════════════

struct DirectionalConfig {
    // ═══ PROBABILITY MODEL ═══
    double vol_ewma_fast = 0.94;       // Fast EWMA decay
    double vol_ewma_slow = 0.99;       // Slow EWMA decay
    double momentum_weights[5] = {0.4, 0.25, 0.15, 0.1, 0.1};  // Weights for multi-scale returns
    double jump_threshold_bps = 20.0;  // Jump detection threshold
    
    // ═══ TRADE TRIGGERS ═══
    double min_edge_bps = 50.0;        // Minimum edge (50 bps = 0.5%)
    double min_confidence = 0.55;      // Minimum model confidence
    double maker_edge_premium = 20.0;  // Extra edge required for taker vs maker
    double probe_edge_bps = 25.0;      // Edge threshold for probe trades
    
    // ═══ POSITION SIZING (Kelly) ═══
    double kelly_fraction = 0.15;      // Fractional Kelly (15% of full Kelly)
    double max_position_dollars = 200.0;
    double base_position_dollars = 50.0;
    double probe_position_dollars = 15.0;
    int max_shares_per_side = 500;
    
    // ═══ RISK LIMITS ═══
    double max_loss_per_trade = 25.0;  // Max $ loss per trade
    double max_daily_loss = 100.0;     // Daily loss limit
    double max_drawdown_pct = 5.0;     // Max drawdown % before pause
    int max_consecutive_losses = 3;    // Pause after N losses
    int cooldown_after_loss_ms = 5000; // Cooldown after loss
    
    // ═══ EXECUTION ═══
    int order_cooldown_ms = 100;       // Min time between orders
    int stale_quote_threshold_ms = 500;// Cancel if BTC moves and quote is stale
    double stale_quote_move_bps = 15.0;// BTC move that triggers stale quote
    int maker_timeout_ms = 2000;       // Time to wait for maker fill
    int max_orders_per_window = 20;    // Rate limit per 15-min window
    
    // ═══ EXIT RULES ═══
    double stop_loss_pct = 20.0;       // Stop loss at 20% of position
    double take_profit_pct = 30.0;     // Take profit at 30%
    int max_hold_seconds = 300;        // Max hold time (5 min default)
    int min_time_before_expiry = 30;   // Don't trade within 30s of expiry
    bool exit_before_expiry = true;    // Exit positions before window ends
    
    // ═══ VOLATILITY CIRCUIT BREAKERS ═══
    double vol_spike_multiplier = 2.5; // Pause if vol > 2.5x normal
    double pause_duration_sec = 30.0;  // How long to pause
    
    // ═══ HEDGE (optional) ═══
    bool enable_hedge = false;
    double hedge_ratio = 0.5;          // Hedge 50% of exposure
};

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 4: STATISTICS & LOGGING
// ══════════════════════════════════════════════════════════════════════════════

struct DirTradeRecord {
    std::string id;
    std::string side;
    Signal signal;
    
    // Entry
    double entry_price = 0.0;
    int shares = 0;
    double entry_cost = 0.0;
    double entry_fee = 0.0;
    std::chrono::system_clock::time_point entry_time;
    double entry_btc = 0.0;
    double entry_p_up = 0.0;
    
    // Exit
    double exit_price = 0.0;
    double exit_fee = 0.0;
    std::chrono::system_clock::time_point exit_time;
    double exit_btc = 0.0;
    std::string exit_reason;
    
    // Result
    double gross_pnl = 0.0;
    double net_pnl = 0.0;  // After fees
    double return_pct = 0.0;
    bool won = false;
    
    // Markouts
    double markout_5s = 0.0;
    double markout_30s = 0.0;
    double markout_exit = 0.0;
};

struct SessionStats {
    int total_trades = 0;
    int winning_trades = 0;
    int losing_trades = 0;
    
    double win_rate = 0.0;
    double avg_win = 0.0;
    double avg_loss = 0.0;
    double profit_factor = 0.0;
    double expectancy = 0.0;   // E[PnL] per trade
    
    double total_pnl = 0.0;
    double gross_pnl = 0.0;
    double total_fees = 0.0;
    
    double max_drawdown = 0.0;
    double current_drawdown = 0.0;
    double peak_equity = 0.0;
    
    int consecutive_losses = 0;
    int max_consecutive_losses = 0;
    
    // By signal type
    int up_trades = 0;
    int down_trades = 0;
    double up_pnl = 0.0;
    double down_pnl = 0.0;
    
    // Timing
    std::chrono::system_clock::time_point session_start;
    int64_t uptime_seconds = 0;
};

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 5: LOGGING STRUCTURES
// ══════════════════════════════════════════════════════════════════════════════

enum class LogLevel {
    TRADE,      // 🔥 Trade execution
    SIGNAL,     // 📊 Signal generated
    RISK,       // ⚠️ Risk event
    MODEL,      // 🧮 Model update
    MARKET,     // 📈 Market data
    SYSTEM,     // ⚙️ System status
    ERROR       // ❌ Error
};

struct LogEntry {
    std::chrono::system_clock::time_point timestamp;
    LogLevel level;
    std::string category;
    std::string message;
    
    // Optional structured data
    std::optional<double> btc_price;
    std::optional<double> p_up;
    std::optional<double> pnl;
    std::optional<Signal> signal;
};

using LogCallback = std::function<void(const LogEntry&)>;

// ══════════════════════════════════════════════════════════════════════════════
// SECTION 6: MAIN ENGINE CLASS
// ══════════════════════════════════════════════════════════════════════════════

class DirectionalEngine {
public:
    explicit DirectionalEngine(DirectionalConfig config);
    ~DirectionalEngine();

    // Disable copy/move
    DirectionalEngine(const DirectionalEngine&) = delete;
    DirectionalEngine& operator=(const DirectionalEngine&) = delete;

    // ═══ LIFECYCLE ═══
    void start();
    void stop();
    bool is_running() const { return running_.load(); }

    // ═══ DATA FEEDS ═══
    void on_btc_tick(const BTCTick& tick);
    void on_polymarket_orderbook(const std::string& token_id, const DirOrderbook& book);
    
    // ═══ MARKET SETUP ═══
    void set_market(const std::string& slug, const std::string& up_token, const std::string& down_token);
    void set_polymarket_client(std::shared_ptr<PolymarketClient> client);
    void set_fee_rate_bps(int up_fee_bps, int down_fee_bps);
    
    // ═══ GETTERS ═══
    DirectionalConfig get_config() const;
    SessionStats get_stats() const;
    DirPosition get_position(const std::string& side) const;
    ProbabilityEstimate get_probability() const;
    PriceFeatures get_features() const;
    std::vector<DirTradeRecord> get_recent_trades(int count = 20) const;
    std::vector<LogEntry> get_recent_logs(int count = 100) const;
    
    // ═══ CONTROLS ═══
    void update_config(const DirectionalConfig& config);
    void pause_trading(int seconds);
    void force_exit_all(const std::string& reason);
    
    // ═══ LOGGING ═══
    void set_log_callback(LogCallback callback);

private:
    DirectionalConfig config_;
    std::atomic<bool> running_{false};
    mutable std::recursive_mutex mutex_;
    
    // ═══ STATE ═══
    std::string market_slug_;
    std::string up_token_id_;
    std::string down_token_id_;
    int64_t window_start_ts_ = 0;
    
    // ═══ POSITIONS ═══
    std::optional<DirPosition> up_position_;
    std::optional<DirPosition> down_position_;
    
    // ═══ PRICE DATA ═══
    std::deque<BTCTick> btc_history_;        // Rolling window of BTC prices
    BTCTick latest_btc_;
    PolymarketPrices poly_prices_;
    DirOrderbook up_orderbook_;
    DirOrderbook down_orderbook_;
    int up_fee_bps_ = 100;
    int down_fee_bps_ = 100;
    
    // ═══ MODEL STATE ═══
    PriceFeatures features_;
    ProbabilityEstimate probability_;
    
    // ═══ EWMA STATE ═══
    double ewma_vol_fast_ = 0.0;
    double ewma_vol_slow_ = 0.0;
    double ewma_price_ = 0.0;
    bool ewma_initialized_ = false;
    
    // ═══ STATISTICS ═══
    SessionStats stats_;
    std::deque<DirTradeRecord> trade_history_;
    
    // ═══ RISK STATE ═══
    double daily_pnl_ = 0.0;
    double session_high_water_ = 0.0;
    bool paused_ = false;
    std::chrono::system_clock::time_point pause_until_;
    std::chrono::steady_clock::time_point last_order_time_;
    int orders_this_window_ = 0;
    
    // ═══ LOGGING ═══
    std::deque<LogEntry> log_buffer_;
    LogCallback log_callback_;
    
    // ═══ POLYMARKET CLIENT ═══
    std::shared_ptr<PolymarketClient> polymarket_client_;
    
    // ═══ CORE LOGIC ═══
    void process_tick();
    
    // Probability model
    void update_features();
    void update_probability();
    double estimate_p_up_kalman();
    double estimate_p_up_logistic();
    double blend_models(double p_kalman, double p_logistic, double confidence);
    
    // Fee calculation
    FeeEstimate calculate_fees(const std::string& side, double price, int shares);
    double calculate_fee_for_price(double price, int fee_bps);
    
    // Signal generation
    TradeDecision evaluate_trade();
    double calculate_expected_value(const std::string& side, double entry_price, const ProbabilityEstimate& prob, const FeeEstimate& fees);
    double calculate_kelly_size(double edge, double win_prob, double loss_ratio);
    
    // Execution
    bool execute_trade(const TradeDecision& decision);
    bool execute_entry(const TradeDecision& decision);
    bool execute_exit(const std::string& side, const std::string& reason);
    OrderType choose_order_type(const TradeDecision& decision);
    
    // Position management
    void check_exits();
    void check_stop_loss(DirPosition& pos);
    void check_take_profit(DirPosition& pos);
    void check_time_exit(DirPosition& pos);
    void update_position_pnl(DirPosition& pos);
    
    // Risk management
    bool check_risk_limits(const TradeDecision& decision);
    void update_stats(const DirTradeRecord& trade);
    void check_circuit_breakers();
    
    // Logging
    void log(LogLevel level, const std::string& category, const std::string& message);
    void log_trade(const DirTradeRecord& trade);
    void log_signal(const TradeDecision& decision);
    
    // Helpers
    double get_best_bid(const DirOrderbook& book) const;
    double get_best_ask(const DirOrderbook& book) const;
    double get_mid_price(const DirOrderbook& book) const;
    int get_time_left_seconds() const;
    bool is_in_trading_window() const;
};

} // namespace poly

