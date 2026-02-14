#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <string>
#include <vector>
#include <optional>
#include <chrono>
#include <unordered_map>
#include <future>

namespace poly {

// Forward declaration
class PolymarketClient;

struct OrderbookSnapshot {
    std::vector<std::pair<double, double>> bids;  // price, size - sorted best to worst
    std::vector<std::pair<double, double>> asks;  // price, size - sorted best to worst
    std::chrono::system_clock::time_point timestamp;
};

// Binance BTC price tracking
struct BinancePrice {
    double price = 0.0;
    double last_price = 0.0;
    std::chrono::system_clock::time_point timestamp;
    std::chrono::system_clock::time_point last_update;
    bool is_moving_up = false;
    bool is_moving_down = false;
    double price_change_pct = 0.0;
};

// ════════════════════════════════════════════════════════════════════════════
// ASYMMETRIC STRATEGY v5.0 - Matching Profitable Trader
// Analysis: He bets MORE on cheap side, risks less than he can win
// Breakeven: ~35% win rate | Expected: 50% = PROFIT
// ════════════════════════════════════════════════════════════════════════════
struct Config {
    // === ORDER SIZING (like profitable trader) ===
    double dollars_per_trade = 25.0;        // Base $ per order (he does $10-50)
    double cheap_side_multiplier = 3.0;     // 3x more on cheap side (asymmetric R/R)
    double max_position_dollars = 500.0;    // Max investment per side ($500)
    
    // === ENTRY THRESHOLD ===
    double sum_target = 0.98;               // Trade when sum < $0.98 (2% edge minimum)
    double min_sum_target = 0.85;           // Don't trade if sum < $0.85 (suspicious)
    
    // === PRICE FILTERS ===
    double cheap_threshold = 0.45;          // Side is "cheap" if price < $0.45
    double max_price = 0.80;                // Don't buy if price > $0.80 (too expensive)
    double min_price = 0.08;                // Don't buy if price < $0.08 (too cheap)
    
    // === TIMING ===
    int trading_window_sec = 900;           // 15 minute windows
    int min_time_before_resolution = 10;    // Stop 10 sec before resolution
    int hedge_cooldown_ms = 300;            // 300ms between orders (fast like him!)
    
    // === RISK LIMITS ===
    double max_imbalance_ratio = 4.0;       // Allow up to 4x imbalance (more asymmetric)
    int max_trades_per_window = 100;        // He does 50-100 orders per window
    
    // === LEGACY (for compatibility) ===
    int min_order_size = 10;
    int max_order_size = 100;
    int max_position_per_side = 500;
    double buy_threshold = 0.02;
    bool auto_rebalance = true;
    int order_cooldown_ms = 300;
};

enum class TradingMode {
    PAPER,
    LIVE
};

// Individual order record
struct OrderRecord {
    std::string id;
    std::string side;           // "UP" or "DOWN"
    double price;
    int shares;
    double cost;
    std::chrono::system_clock::time_point timestamp;
    bool filled = false;
};

// Position state for one side (UP or DOWN)
struct SidePosition {
    std::string token_id;
    int total_shares = 0;
    double total_cost = 0.0;
    double avg_price = 0.0;
    double last_price = 0.0;
    double best_price = 1.0;
    int order_count = 0;
    std::chrono::steady_clock::time_point last_order_time;
    std::vector<OrderRecord> orders;
};

// Trade summary for the market window
struct WindowTrade {
    std::string market_slug;
    int up_shares = 0;
    double up_cost = 0.0;
    double up_avg = 0.0;
    int down_shares = 0;
    double down_cost = 0.0;
    double down_avg = 0.0;
    double total_cost = 0.0;
    double expected_payout_if_up = 0.0;
    double expected_payout_if_down = 0.0;
    double profit_if_up = 0.0;
    double profit_if_down = 0.0;
    int total_orders = 0;
    std::chrono::system_clock::time_point start_time;
    std::chrono::system_clock::time_point last_order_time;
};

struct EngineStatus {
    bool running = false;
    std::string trading_mode;
    std::string mode;  // Alias for trading_mode (backward compat)
    double cash = 0.0;
    double realized_pnl = 0.0;
    double equity = 0.0;
    
    // Current market
    std::string market_slug;
    std::string up_token_id;
    std::string down_token_id;
    
    // Position info
    int up_shares = 0;
    double up_avg_price = 0.0;
    double up_cost = 0.0;
    int down_shares = 0;
    double down_avg_price = 0.0;
    double down_cost = 0.0;
    
    // Current prices
    double current_up_ask = 0.0;
    double current_down_ask = 0.0;
    double current_sum = 0.0;
    
    // Profit analysis
    double profit_if_up = 0.0;
    double profit_if_down = 0.0;
    double guaranteed_profit = 0.0;
    bool is_hedged = false;
    
    // Stats
    int total_orders = 0;
    int orders_this_window = 0;
    int hedge_trades = 0;
    
    // Config
    Config config;
    int64_t uptime_seconds = 0;
    bool live_trading_available = false;
    
    // Orderbook data (for API backward compatibility)
    struct OrderbookData {
        std::vector<std::pair<double, double>> bids;  // price, size
        std::vector<std::pair<double, double>> asks;
    };
    OrderbookData up_orderbook;
    OrderbookData down_orderbook;
    
    // Trade history (for API backward compatibility)
    std::vector<WindowTrade> recent_windows;
};

// ════════════════════════════════════════════════════════════════════════════
// BALANCED HEDGE TRADING ENGINE v3.0
// Strategy: Buy EQUAL $ on both sides when sum < target = GUARANTEED PROFIT
// ════════════════════════════════════════════════════════════════════════════
class TradingEngine {
public:
    explicit TradingEngine(Config config);
    ~TradingEngine();

    // Disable copy and move
    TradingEngine(const TradingEngine&) = delete;
    TradingEngine& operator=(const TradingEngine&) = delete;
    TradingEngine(TradingEngine&&) = delete;
    TradingEngine& operator=(TradingEngine&&) = delete;

    void start();
    void stop();
    
    // ============ STATUS & CONFIG ============
    EngineStatus get_status() const;
    Config get_config() const;
    void update_config(const Config& new_config);
    
    // Config setters (for API compatibility)
    void set_sum_target(double value);
    void set_shares(int value);
    void set_trading_window(int seconds);
    
    // ============ TRADING MODE ============
    bool set_trading_mode(TradingMode mode);
    TradingMode get_trading_mode() const { return trading_mode_; }
    std::string get_trading_mode_string() const;
    bool is_live_trading_available() const;
    
    // ============ MARKET ============
    void set_market(const std::string& slug, const std::string& up_token, const std::string& down_token);
    void on_orderbook_update(const std::string& token_id, OrderbookSnapshot snapshot);
    std::string get_active_market() const;
    
    // ============ POLYMARKET CLIENT ============
    void set_polymarket_client(std::shared_ptr<PolymarketClient> client);

private:
    Config config_;
    std::atomic<bool> running_{false};
    std::chrono::system_clock::time_point start_time_;
    mutable std::recursive_mutex mutex_;
    
    // Portfolio state
    double cash_ = 1000.0;
    double realized_pnl_ = 0.0;
    TradingMode trading_mode_ = TradingMode::LIVE;
    
    // Polymarket client for live trading
    std::shared_ptr<PolymarketClient> polymarket_client_;
    
    // Binance price monitoring for latency detection
    BinancePrice binance_price_;
    std::chrono::system_clock::time_point last_binance_log_;
    std::chrono::system_clock::time_point last_polymarket_price_change_;
    double last_logged_sum_ = 0.0;
    
    // Market state
    struct MarketState {
        std::string slug;
        std::string up_token_id;
        std::string down_token_id;
        OrderbookSnapshot up_orderbook;
        OrderbookSnapshot down_orderbook;
        std::chrono::system_clock::time_point last_update;
        
        // Positions
        SidePosition up_position;
        SidePosition down_position;
    };
    
    std::unordered_map<std::string, MarketState> markets_;
    std::string active_market_slug_;
    
    // Stats
    int total_orders_ = 0;
    int orders_this_window_ = 0;
    int hedge_trades_this_window_ = 0;
    
    // Rate limiting
    std::chrono::steady_clock::time_point last_trade_time_;
    
    // Core functions
    void process_market(const std::string& market_slug);
    bool execute_order(MarketState& market, const std::string& side, int shares, double price);
    
    // Helpers
    double get_best_ask(const OrderbookSnapshot& book) const;
    double get_best_bid(const OrderbookSnapshot& book) const;
    void log_position_summary(const MarketState& market);
    void log_order(const std::string& side, int shares, double price, bool success, const std::string& details = "");
};

} // namespace poly
