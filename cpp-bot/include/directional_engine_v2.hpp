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

#include "fee_model.hpp"
#include "probability_model.hpp"

namespace poly {

// Forward declarations
class PolymarketClient;

// ════════════════════════════════════════════════════════════════════════════════════
//  HIGH-FREQUENCY DIRECTIONAL BTC TRADING ENGINE v2.0
//  ─────────────────────────────────────────────────────────────────────────────────
//  FIXES FROM v1:
//  1. ✅ Correct Polymarket fee model (output asset basis, per docs)
//  2. ✅ Dynamic edge threshold (not fixed MIN_EDGE_BPS=50)
//  3. ✅ Mark-to-model EV for scalps (not hold-to-settlement)
//  4. ✅ Per-second volatility (no annualization for 15-min bot)
//  5. ✅ Distance-to-open probability (not backwards time decay)
//  6. ✅ Proper order types (postOnly for maker, avoid FOK misconception)
//  7. ✅ Avoid taker near 0.50 (fees are 156+ bps per side there)
// ════════════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// DATA STRUCTURES
// ══════════════════════════════════════════════════════════════════════════════

struct BTCState {
    double price = 0.0;
    double bid = 0.0;
    double ask = 0.0;
    double open_price = 0.0;           // Price at window open (CRITICAL!)
    double delta = 0.0;                // price - open_price
    double delta_bps = 0.0;            // delta in basis points
    double sigma_1s_bps = 0.0;         // Per-second volatility in bps
    double sigma_remaining_bps = 0.0;  // σ * √t_left
    double mu_1s_bps = 0.0;            // Per-second drift estimate
    std::chrono::system_clock::time_point timestamp;
};

struct DirOrderbook {
    std::vector<std::pair<double, double>> bids;  // price, size
    std::vector<std::pair<double, double>> asks;  // price, size
    std::chrono::system_clock::time_point timestamp;
};

struct MarketState {
    // UP side
    double up_bid = 0.0;
    double up_ask = 0.0;
    double up_mid = 0.0;
    double up_spread = 0.0;
    
    // DOWN side
    double down_bid = 0.0;
    double down_ask = 0.0;
    double down_mid = 0.0;
    double down_spread = 0.0;
    
    // Sum (should be ~1.0)
    double sum = 0.0;
    
    // Fee rates (fetched dynamically!)
    int up_fee_bps = 200;   // Default 2% for 15-min markets
    int down_fee_bps = 200;
    
    std::chrono::system_clock::time_point timestamp;
};

struct ProbResult {
    double p_up = 0.5;
    double p_down = 0.5;
    double z_score = 0.0;              // Z-score from Φ model
    double confidence = 0.0;           // How confident (0-1)
    double fair_up_price = 0.5;
    double fair_down_price = 0.5;
    std::string model_info;
};

// ══════════════════════════════════════════════════════════════════════════════
// TRADE SIGNALS
// ══════════════════════════════════════════════════════════════════════════════

enum class Signal {
    NONE,
    LONG_UP,
    LONG_DOWN,
    EXIT_UP,
    EXIT_DOWN,
};

enum class OrderMode {
    MAKER_ONLY,     // postOnly=true, will reject if would cross
    TAKER,          // Immediate execution, pay fees
    MAKER_THEN_TAKER // Try maker first, fall back to taker
};

struct TradeOpportunity {
    Signal signal = Signal::NONE;
    std::string side;               // "UP" or "DOWN"
    
    double entry_price = 0.0;       // Best available price
    double fair_price = 0.0;        // Our model's fair value
    double market_price = 0.0;      // Current market price
    
    double edge_gross_bps = 0.0;    // (fair - market) in bps, before costs
    double edge_net_bps = 0.0;      // Edge after all costs
    double required_edge_bps = 0.0; // Minimum edge needed (dynamic!)
    
    bool is_positive_ev = false;
    bool should_avoid_taker = false; // True if near 0.50 high-fee zone
    
    // Costs breakdown (all in bps)
    double entry_cost_bps = 0.0;
    double exit_cost_bps = 0.0;
    double spread_cost_bps = 0.0;
    double uncertainty_buffer_bps = 0.0;
    double total_cost_bps = 0.0;
    
    // Sizing
    int shares = 0;
    double dollar_size = 0.0;
    double kelly_fraction = 0.0;
    
    // Order type recommendation
    OrderMode order_mode = OrderMode::MAKER_ONLY;
    
    // Exit levels
    double stop_loss_price = 0.0;
    double max_loss_per_share = 0.0;
    
    std::string reason;
};

struct DirPosition {
    std::string token_id;
    std::string side;
    int shares = 0;
    int original_shares = 0;  // Track original size for scale-out
    double avg_entry_price = 0.0;
    double total_cost = 0.0;
    double entry_fee_usdc = 0.0;
    
    std::chrono::system_clock::time_point entry_time;
    double entry_btc_price = 0.0;
    double entry_btc_open = 0.0;  // BTC open price when we entered
    double entry_p_up = 0.0;
    
    // Exit management
    double stop_loss = 0.0;
    double max_loss_usdc = 0.0;
    int max_hold_sec = 0;
    
    // Live tracking
    double current_price = 0.0;
    double unrealized_pnl = 0.0;
    double high_water_mark_pct = 0.0;  // Track highest profit % for breakeven stop
    
    // Scale-out tracking
    bool partial_taken = false;      // Have we taken partial profit?
    double partial_pnl = 0.0;        // P&L from partial exit
    
    // Hedge tracking
    bool is_hedged = false;          // Is this position hedged with the opposite side?
};

struct DirTradeRecord {
    std::string id;
    std::string side;
    
    double entry_price = 0.0;
    int shares = 0;
    double entry_cost = 0.0;
    double entry_fee = 0.0;
    std::chrono::system_clock::time_point entry_time;
    double entry_btc = 0.0;
    double entry_p_up = 0.0;
    
    double exit_price = 0.0;
    double exit_fee = 0.0;
    std::chrono::system_clock::time_point exit_time;
    double exit_btc = 0.0;
    std::string exit_reason;
    
    double gross_pnl = 0.0;
    double net_pnl = 0.0;
    double return_pct = 0.0;
    bool won = false;
};

// ══════════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ══════════════════════════════════════════════════════════════════════════════

struct DirectionalConfigV2 {
    // ═══ DYNAMIC THRESHOLD PARAMETERS ═══
    // We NO LONGER use fixed min_edge_bps = 50!
    // Instead: required_edge = costs + uncertainty_buffer
    double base_uncertainty_buffer_bps = 30.0;    // Base buffer above costs
    double confidence_buffer_scale = 2.0;          // Scale buffer by (1 - confidence)
    double volatility_buffer_scale = 0.5;          // Scale buffer by volatility
    
    // ═══ TAKER AVOIDANCE NEAR 0.50 ═══
    double high_fee_zone_threshold = 0.10;  // Avoid taker if |price - 0.50| < this
    double taker_override_edge_bps = 300.0; // Only taker in high-fee zone if edge > this
    
    // ═══ POSITION SIZING ═══
    double max_loss_per_trade_usdc = 120.0;  // Size by this, NOT by fixed dollars
    double kelly_fraction = 0.15;            // Fractional Kelly
    double max_position_usdc = 100.0;        // Cap position size at $100 for LIVE
    int max_shares_per_side = 100;           // 🔒 HARDCAP at 100 shares for LIVE
    
    // ═══ RISK LIMITS ═══
    double max_daily_loss_usdc = 100.0;
    double max_drawdown_pct = 5.0;
    int max_consecutive_losses = 3;
    int cooldown_after_loss_sec = 0;      // No cooldown after stop loss
    
    // ═══ EXECUTION ═══
    int order_cooldown_ms = 100;
    int stale_quote_ms = 500;
    double stale_quote_move_bps = 15.0;
    int maker_timeout_ms = 2000;
    int max_orders_per_window = 4;
    
    // ═══ EXIT RULES ═══
    double stop_loss_pct = 8.0;           // SCALPING: 8% tight stop (profits at 4-6%)
    int max_hold_sec = 60;                // SCALPING: 60s max hold - quick in/out!
    int min_time_before_expiry_sec = 30;  // Exit 30s before window end
    bool force_exit_before_expiry = true;
    
    // ═══ VOLATILITY CIRCUIT BREAKER ═══
    double vol_spike_multiplier = 2.5;
    int pause_on_spike_sec = 30;
    
    // ═══ PAPER MODE ═══
    bool paper_mode = true;  // Default to paper mode for safety
};

// ══════════════════════════════════════════════════════════════════════════════
// SESSION STATS
// ══════════════════════════════════════════════════════════════════════════════

struct SessionStatsV2 {
    int total_trades = 0;
    int winning_trades = 0;
    int losing_trades = 0;
    
    double win_rate = 0.0;
    double avg_win = 0.0;
    double avg_loss = 0.0;
    double profit_factor = 0.0;
    double expectancy = 0.0;
    
    double total_pnl = 0.0;
    double gross_pnl = 0.0;
    double total_fees = 0.0;
    
    double max_drawdown = 0.0;
    double current_drawdown = 0.0;
    double peak_equity = 0.0;
    
    int consecutive_losses = 0;
    int max_consecutive_losses = 0;
    
    int maker_entries = 0;
    int taker_entries = 0;
    
    std::chrono::system_clock::time_point session_start;
};

// ══════════════════════════════════════════════════════════════════════════════
// LOGGING
// ══════════════════════════════════════════════════════════════════════════════

enum class LogLevel {
    TRADE,
    SIGNAL,
    RISK,
    MODEL,
    MARKET,
    SYSTEM,
    ERROR
};

struct LogEntry {
    std::chrono::system_clock::time_point timestamp;
    LogLevel level;
    std::string category;
    std::string message;
    std::optional<double> btc_price;
    std::optional<double> p_up;
    std::optional<double> pnl;
};

using LogCallback = std::function<void(const LogEntry&)>;

// ══════════════════════════════════════════════════════════════════════════════
// MAIN ENGINE CLASS
// ══════════════════════════════════════════════════════════════════════════════

class DirectionalEngineV2 {
public:
    explicit DirectionalEngineV2(DirectionalConfigV2 config);
    ~DirectionalEngineV2();

    DirectionalEngineV2(const DirectionalEngineV2&) = delete;
    DirectionalEngineV2& operator=(const DirectionalEngineV2&) = delete;

    // ═══ LIFECYCLE ═══
    void start();
    void stop();
    bool is_running() const { return running_.load(); }

    // ═══ DATA FEEDS ═══
    void on_btc_price(double price, int64_t exchange_time_ms);
    void on_orderbook(const std::string& token_id, const DirOrderbook& book);
    
    // ═══ MARKET SETUP ═══
    void set_market(const std::string& slug, const std::string& up_token, const std::string& down_token);
    void set_polymarket_client(std::shared_ptr<PolymarketClient> client);
    void set_fee_rate_bps(int up_fee_bps, int down_fee_bps);
    void set_window_start(int64_t timestamp_sec);
    
    // ═══ GETTERS ═══
    DirectionalConfigV2 get_config() const;
    SessionStatsV2 get_stats() const;
    DirPosition get_position(const std::string& side) const;
    ProbResult get_probability() const;
    BTCState get_btc_state() const;
    MarketState get_market_state() const;
    std::vector<DirTradeRecord> get_recent_trades(int count = 200) const;  // Show all recent trades
    std::vector<LogEntry> get_recent_logs(int count = 100) const;
    std::vector<std::pair<DirPosition, DirPosition>> get_hedged_pairs() const;  // Background hedges
    
    // ═══ CONTROLS ═══
    void update_config(const DirectionalConfigV2& config);
    void pause_trading(int seconds);
    void force_exit_all(const std::string& reason);
    
    // ═══ LOGGING ═══
    void set_log_callback(LogCallback callback);

    // Optional: persist each closed trade to DB (record, market_slug, token_id)
    using PersistTradeCallback = std::function<void(const DirTradeRecord&, const std::string&, const std::string&)>;
    void set_persist_trade_callback(PersistTradeCallback cb);

private:
    DirectionalConfigV2 config_;
    std::atomic<bool> running_{false};
    mutable std::recursive_mutex mutex_;
    
    // ═══ MARKET STATE ═══
    std::string market_slug_;
    std::string up_token_id_;
    std::string down_token_id_;
    int64_t window_start_ts_ = 0;
    
    // ═══ POSITIONS ═══
    std::optional<DirPosition> up_position_;
    std::optional<DirPosition> down_position_;
    
    // ═══ HEDGED POSITIONS (multiple hedges per window) ═══
    static const int MAX_HEDGES_PER_WINDOW = 3;
    std::vector<std::pair<DirPosition, DirPosition>> hedged_pairs_;  // {UP, DOWN} pairs waiting for resolution
    
    // ═══ BTC DATA ═══
    ProbabilityModel prob_model_;  // Uses corrected distance-to-open model
    BTCState btc_state_;
    
    // ═══ MARKET DATA ═══
    MarketState market_state_;
    DirOrderbook up_orderbook_;
    DirOrderbook down_orderbook_;
    FeeModel up_fee_model_;
    FeeModel down_fee_model_;
    
    // ═══ STATISTICS ═══
    SessionStatsV2 stats_;
    std::deque<DirTradeRecord> trade_history_;
    static const size_t MAX_TRADE_HISTORY = 500;
    PersistTradeCallback persist_trade_callback_;
    
    // ═══ RISK STATE ═══
    double daily_pnl_ = 0.0;
    double session_high_water_ = 0.0;
    bool paused_ = false;
    std::chrono::system_clock::time_point pause_until_;
    std::chrono::steady_clock::time_point last_order_time_;
    int orders_this_window_ = 0;
    
    // ═══ BALANCE & REJECTION TRACKING ═══
    double known_balance_usdc_ = 0.0;       // Last known balance
    bool balance_sufficient_ = true;         // Can we trade?
    int consecutive_rejections_ = 0;         // Track rejections for backoff
    std::chrono::steady_clock::time_point last_rejection_time_;
    int rejection_backoff_ms_ = 1000;        // Start with 1 second
    static constexpr int MAX_REJECTION_BACKOFF_MS = 60000; // Max 1 minute
    
    // ═══ PENDING ORDER TRACKING ═══
    // Prevent duplicate orders while one is pending on the orderbook
    bool pending_up_order_ = false;
    bool pending_down_order_ = false;
    std::chrono::steady_clock::time_point pending_up_time_;
    std::chrono::steady_clock::time_point pending_down_time_;
    static constexpr int PENDING_ORDER_TIMEOUT_SEC = 30;  // Expire pending flag after 30s
    
    // ═══ PROBABILITY HISTORY (for trend filter) ═══
    struct ProbEntry {
        std::chrono::steady_clock::time_point time;
        double p_up;
    };
    std::deque<ProbEntry> prob_history_;
    static constexpr int PROB_HISTORY_WINDOW_SEC = 60;  // Track last 60 seconds
    static constexpr double STRONG_TREND_THRESHOLD = 0.80;  // 80% = strong trend
    
    // ═══ LOGGING ═══
    std::deque<LogEntry> log_buffer_;
    LogCallback log_callback_;
    
    // ═══ POLYMARKET CLIENT ═══
    std::shared_ptr<PolymarketClient> polymarket_client_;
    
    // ═══ CORE LOGIC ═══
    void process_tick();
    void sync_with_polymarket_positions();  // Sync internal state with actual Polymarket
    void cleanup_stale_positions();          // Sell old positions from previous markets
    
    // Probability (uses ProbabilityModel with corrected formula)
    ProbResult calculate_probability();
    
    // Trend filter (prevents trading against strong recent trends)
    bool has_strong_opposite_trend(const std::string& side);
    
    // Trade evaluation
    TradeOpportunity evaluate_up_opportunity();
    TradeOpportunity evaluate_down_opportunity();
    TradeOpportunity evaluate_opportunity(const std::string& side);
    
    // Dynamic threshold calculation (THE FIX!)
    double calculate_required_edge(
        const std::string& side,
        double price,
        double spread,
        double model_confidence,
        double sigma_1s_bps,
        bool will_taker
    );
    
    // EV calculation (mark-to-model, not settlement!)
    double calculate_scalp_ev(
        const std::string& side,
        double entry_price,
        double fair_price,
        double expected_exit_price,
        const FeeModel& fee_model,
        bool taker_entry,
        bool taker_exit
    );
    
    // Position sizing by max loss (THE FIX!)
    int calculate_size_by_stop(
        double entry_price,
        double stop_loss_price,
        double max_loss_usdc
    );
    
    // Execution
    bool execute_entry(const TradeOpportunity& opp);
    bool execute_exit(const std::string& side, const std::string& reason);
    /** Sell only a fraction of the position; rest keeps running. Returns true if partial sell succeeded. */
    bool execute_partial_exit(const std::string& side, const std::string& reason, double fraction_to_sell);
    OrderMode choose_order_mode(const TradeOpportunity& opp);
    
    // Position management
    void check_exits();
    void update_position_pnl(DirPosition& pos);
    
    // Risk
    bool check_risk_limits(const TradeOpportunity& opp);
    void update_stats(const DirTradeRecord& trade);
    void check_circuit_breakers();
    
    // Helpers
    double get_best_bid(const DirOrderbook& book) const;
    double get_best_ask(const DirOrderbook& book) const;
    double calculate_bid_depth(const DirOrderbook& book) const;  // Sum of top N bid levels in USDC
    int get_time_left_seconds() const;
    bool is_in_trading_window() const;
    
    // Logging
    void log(LogLevel level, const std::string& category, const std::string& message);
    void log_opportunity(const TradeOpportunity& opp);
    void log_trade(const DirTradeRecord& trade);
};

} // namespace poly

