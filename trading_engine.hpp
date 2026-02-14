#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <vector>
#include <set>
#include <optional>
#include <chrono>
#include <unordered_map>
#include "dump_detector.hpp"

namespace poly {

// Forward declaration
class PolymarketClient;

struct OrderbookSnapshot {
    std::vector<std::pair<double, double>> bids;  // price, size
    std::vector<std::pair<double, double>> asks;
    std::chrono::system_clock::time_point timestamp;
};

struct Trade {
    std::string id;
    std::string market_slug;
    int leg;
    std::string side;
    std::string token_id;
    double shares;
    double price;
    double cost;
    double fee;
    double pnl = 0.0;  // Profit/loss for this trade (if leg 2)
    bool is_live = false;  // true if this was a real trade, false if paper
    std::chrono::system_clock::time_point timestamp;
};

struct Config {
    double entry_threshold = 0.35;
    int shares = 10;
    bool dca_enabled = false;
    std::vector<double> dca_levels = {0.30, 0.25, 0.20, 0.15};
    double dca_multiplier = 1.5;
    double sum_target = 1.00;  // Allow break-even hedges (was 0.99 - too tight)
    bool breakeven_enabled = true;
    double move = 0.36;  // Entry threshold - buy when price drops below this
    int window_min = 15;
    int dump_window_sec = 120;  // Trade in the last 120 seconds (2 minutes) of each 15-min window
    int max_cycles_per_window = 1;  // Maximum number of complete cycles per trading window
    
    // Pre-positioned order settings (0ms execution!)
    bool preposition_enabled = false;  // Disabled - needs fill monitoring to work properly
    std::vector<double> preposition_prices = {0.34, 0.35, 0.36};  // Price levels to place orders
    
    // Stop-loss settings - DISABLED for hedge strategy (we hold both legs to resolution)
    // Stop-loss doesn't make sense for hedging - individual leg prices fluctuate but the hedge guarantees profit
    bool stop_loss_enabled = false;  // DISABLED - hedge strategy holds both legs
    double stop_loss_pct = 0.10;     // 10% threshold (only if enabled)
};

// Track pre-positioned orders for instant fills
struct PrepositionedOrder {
    std::string order_id;
    std::string token_id;
    std::string side;  // "UP" or "DOWN"
    double price;
    double shares;
    std::chrono::system_clock::time_point placed_at;
    bool filled = false;
};

enum class TradingMode {
    PAPER,
    LIVE
};

struct CycleStatus {
    bool active = false;
    std::string status = "pending";  // "pending", "leg1_done", "complete", "incomplete"
    std::string leg1_side;
    double leg1_price = 0.0;
    double leg1_shares = 0.0;
    std::string leg2_side;
    double leg2_price = 0.0;
    double leg2_shares = 0.0;
    double total_cost = 0.0;
    double pnl = 0.0;
};

// Track a completed hedge pair for P&L display
struct HedgePair {
    std::string id;
    std::string market_slug;
    
    // LEG 1 (entry)
    std::string leg1_side;  // "UP" or "DOWN"
    std::string leg1_token_id;
    double leg1_shares = 0;
    double leg1_entry_price = 0;  // What we paid
    double leg1_current_bid = 0;  // Current market bid (for P&L)
    double leg1_unrealized_pnl = 0;
    
    // LEG 2 (hedge)
    std::string leg2_side;  // "UP" or "DOWN" (opposite of leg1)
    std::string leg2_token_id;
    double leg2_shares = 0;
    double leg2_entry_price = 0;  // What we paid
    double leg2_current_bid = 0;  // Current market bid (for P&L)
    double leg2_unrealized_pnl = 0;
    
    // Combined
    double total_cost = 0;  // leg1 + leg2 entry cost
    double current_value = 0;  // Current market value
    double guaranteed_profit = 0;  // (1.0 - sum) * shares
    double sum_at_entry = 0;  // leg1_entry + leg2_entry (should be < 1.0)
    
    std::chrono::system_clock::time_point created_at;
    bool resolved = false;
    
    // Recovery mode - try to improve bad hedges (sum >= 1.0)
    bool recovery_active = false;      // Currently looking for recovery buy
    int recovery_buys = 0;             // Number of recovery buys made
    static constexpr int MAX_RECOVERY_BUYS = 2;  // Limit recovery attempts
    
    // Profit scaling - add to winning hedges when sum drops further
    bool scaling_active = false;       // Currently looking for scaling opportunity
    int scaling_buys = 0;              // Number of scaling buys made
    static constexpr int MAX_SCALING_BUYS = 2;   // Limit scaling to prevent over-exposure
    static constexpr double SCALING_THRESHOLD = 0.05;  // Sum must drop 5 cents to trigger
};

struct EngineStatus {
    bool running;
    std::string mode;  // "PAPER" or "LIVE"
    double cash;
    struct {
        double UP;
        double DOWN;
    } positions;
    double realized_pnl;
    double unrealized_pnl;
    double equity;
    struct OrderbookData {
        std::vector<std::pair<double, double>> bids;  // price, size
        std::vector<std::pair<double, double>> asks;
    };
    OrderbookData up_orderbook;
    OrderbookData down_orderbook;
    std::string market_slug;
    std::string up_token_id;
    std::string down_token_id;
    Config config;
    int64_t uptime_seconds;
    std::vector<Trade> recent_trades;
    bool live_trading_available = false;
    CycleStatus current_cycle;
    std::vector<HedgePair> active_hedges;  // Completed hedges waiting for resolution
    
    // Cycle statistics
    struct CycleStats {
        int total = 0;
        int profitable = 0;
        int breakeven = 0;
        int loss = 0;
    } cycle_stats;
};

class TradingEngine {
public:
    explicit TradingEngine(Config config);
    ~TradingEngine();

    // Disable copy and move (contains atomic)
    TradingEngine(const TradingEngine&) = delete;
    TradingEngine& operator=(const TradingEngine&) = delete;
    TradingEngine(TradingEngine&&) = delete;
    TradingEngine& operator=(TradingEngine&&) = delete;

    void start();
    void stop();
    
    // Get current status for API
    EngineStatus get_status() const;
    
    // Get current config
    Config get_config() const;
    
    // Configuration setters
    void set_entry_threshold(double value);
    void set_shares(int value);
    void set_sum_target(double value);
    void set_dca_enabled(bool value);
    void set_trading_window(int seconds);
    void set_stop_loss(double pct);       // Set stop-loss percentage (0.10 = 10%)
    void set_stop_loss_enabled(bool val); // Enable/disable stop-loss
    void set_max_cycles(int cycles);      // Set max cycles per window
    
    // Set active market to watch
    void set_market(const std::string& slug, const std::string& up_token, const std::string& down_token);
    
    // Set async trade writer for database persistence
    void set_async_writer(class AsyncTradeWriter* writer);
    
    // Restore position from database (called on startup)
    bool restore_position_from_db(class Database& db);
    
    // Called when orderbook updates arrive
    void on_orderbook_update(const std::string& token_id, OrderbookSnapshot snapshot);
    
    // Execute a trade
    // leg_override: if > 0, use this leg number instead of auto-detecting from current_position_
    // pre_calculated_pnl: optional pre-calculated P&L for Leg 2 hedges where position was already cleared
    std::optional<Trade> execute_trade(
        const std::string& market_slug,
        const std::string& side,
        const std::string& token_id,
        double shares,
        double price,
        int leg_override = 0,
        std::optional<double> pre_calculated_pnl = std::nullopt
    );
    
    // ============ TRADING MODE CONTROL ============
    
    // Set trading mode (PAPER or LIVE)
    bool set_trading_mode(TradingMode mode);
    TradingMode get_trading_mode() const;
    std::string get_trading_mode_string() const;
    
    // Check if live trading is available
    bool is_live_trading_available() const;
    
    // Set the Polymarket client for live trading
    void set_polymarket_client(std::shared_ptr<PolymarketClient> client);
    
    // Test order placement (places a $0.01 order that won't fill)
    std::pair<bool, std::string> test_place_order();
    
    // Refresh balance from Polymarket (for live trading)
    void refresh_balance();
    
    // Set cash manually (for paper trading)
    void set_cash(double amount);
    
    // Reset paper trading state
    void reset_paper_trading();
    
    // ============ POSITION EXIT (minimize losses!) ============
    
    // Exit current position by selling at best bid
    // Returns: actual sale price, or 0.0 if no position/failed
    double exit_position();
    
    // Check if we have an open position that can be exited
    bool has_open_position() const;
    
    // ============ PRE-POSITIONED ORDERS (0ms execution!) ============
    
    // Place limit orders at key price levels BEFORE opportunity arrives
    void place_prepositioned_orders();
    
    // Cancel all unfilled pre-positioned orders (on window end/market switch)
    void cancel_prepositioned_orders();
    
    // Check if any pre-positioned orders have filled
    void check_prepositioned_fills();
    
    // Get current pre-positioned order status
    std::vector<PrepositionedOrder> get_prepositioned_orders() const;

private:
    Config config_;
    std::atomic<bool> running_{false};
    std::chrono::system_clock::time_point start_time_;
    mutable std::recursive_mutex mutex_;  // For thread-safe access (recursive to allow nested locks)
    
    // Portfolio state
    double cash_ = 1000.0;
    double realized_pnl_ = 0.0;
    TradingMode trading_mode_ = TradingMode::LIVE;  // Default to LIVE mode
    
    // Polymarket client for live trading
    std::shared_ptr<PolymarketClient> polymarket_client_;
    
    // Market state
    struct MarketState {
        std::string slug;
        std::string up_token_id;
        std::string down_token_id;
        OrderbookSnapshot up_orderbook;
        OrderbookSnapshot down_orderbook;
        std::chrono::system_clock::time_point last_update;
    };
    
    std::unordered_map<std::string, MarketState> markets_;
    std::string active_market_slug_;
    
    // Position tracking
    struct Position {
        std::string market_slug;
        std::string side;
        double shares = 0.0;
        double avg_cost = 0.0;
        double total_cost = 0.0;
        std::vector<Trade> trades;
    };
    
    std::optional<Position> current_position_;
    
    // Pending exit from previous window (delayed auto-sell)
    struct PendingExit {
        std::string side;
        std::string token_id;
        double shares;
        double entry_price;
        std::chrono::system_clock::time_point scheduled_time;  // When to execute
    };
    std::optional<PendingExit> pending_exit_;
    
    // Trade history (in-memory)
    std::vector<Trade> trade_history_;
    
    // Cycle tracking
    CycleStatus last_completed_cycle_;
    std::chrono::system_clock::time_point last_cycle_complete_time_;
    std::string current_cycle_id_;  // ID of the current active cycle
    std::chrono::system_clock::time_point current_cycle_start_time_;  // When current cycle started
    std::string leg1_trade_id_;  // ID of the leg 1 trade for the current cycle
    
    // Active hedge pairs (completed hedges waiting for resolution)
    std::vector<HedgePair> active_hedges_;
    
    // Window tracking for trade limits
    std::string current_window_market_;  // Track which market window we're in
    int cycles_this_window_ = 0;  // Count cycles in current window
    bool entry_order_placed_ = false;  // Throttle: only 1 entry per market window
    
    // Cycle statistics (persisted across sessions)
    int total_cycles_ = 0;
    int profitable_cycles_ = 0;
    int breakeven_cycles_ = 0;
    int loss_cycles_ = 0;
    
    // Async trade writer
    class AsyncTradeWriter* async_writer_ = nullptr;
    
    // Dump detection
    DumpDetector dump_detector_;
    
    // Pre-positioned orders for 0ms execution
    std::vector<PrepositionedOrder> prepositioned_orders_;
    bool preposition_orders_placed_ = false;  // Track if we've placed orders for current market
    
    // Trading logic
    void process_market(const std::string& market_slug);
    bool should_enter(const MarketState& market, std::string& side_out, double& price_out);
    bool should_hedge(const Position& pos, const MarketState& market, double& price_out);
    
    // Helper functions
    double get_best_bid(const OrderbookSnapshot& book) const;
    double get_best_ask(const OrderbookSnapshot& book) const;
    
    // Cycle management helpers
    std::string generate_cycle_id() const;
    void save_cycle_to_db(bool is_complete = false);
    
    // Shared trade storage helper (handles cycle, DB, cash, PnL)
    // pre_calculated_pnl: optional P&L for Leg 2 when position was already cleared
    void store_trade_and_update_state(Trade& trade, std::optional<double> pre_calculated_pnl = std::nullopt);
    
    // Execute trade via Polymarket API (live mode)
    std::optional<Trade> execute_live_trade(
        const std::string& market_slug,
        const std::string& side,
        const std::string& token_id,
        double shares,
        double price,
        int leg_override = 0,
        std::optional<double> pre_calculated_pnl = std::nullopt
    );
    
    // Execute paper trade (simulation)
    std::optional<Trade> execute_paper_trade(
        const std::string& market_slug,
        const std::string& side,
        const std::string& token_id,
        double shares,
        double price,
        int leg_override = 0,
        std::optional<double> pre_calculated_pnl = std::nullopt
    );
};

} // namespace poly
