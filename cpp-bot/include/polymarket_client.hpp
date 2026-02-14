#pragma once

#include <string>
#include <vector>
#include <memory>
#include <mutex>
#include <nlohmann/json.hpp>

namespace poly {

using json = nlohmann::json;

struct Market {
    std::string slug;
    std::string condition_id;
    std::string question;
    std::vector<std::string> outcomes;
    std::vector<std::string> token_ids;
    bool active;
};

struct OrderbookLevel {
    double price;
    double size;
};

struct Orderbook {
    std::string asset_id;
    std::vector<OrderbookLevel> bids;
    std::vector<OrderbookLevel> asks;
    uint64_t timestamp;
};

// ============ LIVE TRADING RESULT TYPES ============

struct OrderResult {
    bool success = false;
    std::string order_id;
    std::string status;
    double filled_amount = 0.0;
    double price = 0.0;
    std::string error;
};

struct BalanceResult {
    bool success = false;
    double balance = 0.0;
    std::string currency = "USDC";
    std::string error;
};

struct Position {
    std::string token_id;
    double size = 0.0;
    double avg_price = 0.0;
};

struct PositionsResult {
    bool success = false;
    std::vector<Position> positions;
    std::string error;
};

// ============ TRADE HISTORY & ANALYTICS ============

struct TradeHistoryEntry {
    std::string id;
    std::string market;
    std::string side;  // "BUY" or "SELL"
    std::string outcome;  // Token outcome (e.g., "YES", "NO", "UP", "DOWN")
    double size;
    double price;
    double fee;
    std::string status;  // "MATCHED", "PENDING", etc.
    int64_t timestamp;
    std::string transaction_hash;
};

struct TradeHistoryResult {
    bool success = false;
    std::vector<TradeHistoryEntry> trades;
    int total_trades = 0;
    double total_volume = 0.0;
    int winning_trades = 0;
    int losing_trades = 0;
    double total_pnl = 0.0;
    double win_rate = 0.0;
    double avg_trade_size = 0.0;
    std::string error;
};

struct TradeSideStats {
    int count = 0;
    double volume = 0.0;
};

struct TradeAnalytics {
    bool success = false;
    
    // Overall stats
    int total_trades = 0;
    double total_volume = 0.0;
    double total_pnl = 0.0;
    double win_rate = 0.0;
    
    // Win/Loss breakdown
    int winning_trades = 0;
    int losing_trades = 0;
    double avg_win = 0.0;
    double avg_loss = 0.0;
    double best_trade = 0.0;
    double worst_trade = 0.0;
    double profit_factor = 0.0;
    double avg_trade = 0.0;
    
    // Leg breakdown
    TradeSideStats leg1;
    TradeSideStats leg2;
    
    // Side breakdown
    TradeSideStats up_side;
    TradeSideStats down_side;
    
    std::string error;
};

class PolymarketClient {
public:
    explicit PolymarketClient(
        const std::string& api_url = "https://clob.polymarket.com",
        const std::string& gamma_url = "https://gamma-api.polymarket.com"
    );
    
    // Destructor - cleanup persistent CURL handle
    ~PolymarketClient();
    
    // Set path to Python order executor script
    void set_executor_path(const std::string& path);
    
    // ============ MARKET DATA (Read-Only) ============
    
    // Market discovery
    std::vector<Market> get_markets(const std::string& query = "");
    Market get_market(const std::string& slug);
    
    // Orderbook data
    Orderbook get_orderbook(const std::string& token_id);
    
    // ============ LIVE TRADING (Requires Authentication) ============
    
    // Place a limit order (GTC - Good Till Cancelled)
    OrderResult place_order(
        const std::string& token_id,
        const std::string& side,  // "BUY" or "SELL"
        double size,
        double price
    );
    
    // Place a market order (FOK - Fill or Kill)
    OrderResult place_market_order(
        const std::string& token_id,
        const std::string& side,  // "BUY" or "SELL"
        double size
    );
    
    // Cancel an order
    bool cancel_order(const std::string& order_id);
    
    // Cancel all open orders
    bool cancel_all_orders();
    
    // ============ ACCOUNT DATA ============
    
    // Get USDC balance
    BalanceResult get_balance();
    
    // Get current positions
    PositionsResult get_positions();
    
    // Check if live trading is available (private key configured)
    bool is_live_trading_available() const;
    
    // ============ TRADE HISTORY & ANALYTICS ============
    
    // Get trade history from Polymarket API
    TradeHistoryResult get_trade_history(int limit = 100);
    
    // Get comprehensive trade analytics
    TradeAnalytics get_trade_analytics();
    
    // ============ NATIVE C++ ORDER EXECUTION (FAST!) ============
    
    // Native order placement (no Python - 3-7x faster!)
    // order_type: "FOK" (Fill-or-Kill) or "GTC" (Good-Til-Cancelled)
    OrderResult place_order_native(
        const std::string& token_id,
        const std::string& side,
        double size,
        double price,
        const std::string& order_type = "FOK"  // Default to FOK for fast execution
    );
    
    // Enable/disable native execution
    void set_use_native_execution(bool use_native) { use_native_execution_ = use_native; }
    bool is_using_native_execution() const { return use_native_execution_; }

private:
    std::string api_url_;
    std::string gamma_url_;
    std::string executor_path_ = "";  // Not used - native C++ only!
    bool use_native_execution_ = true;  // NATIVE C++ ONLY - maximum speed!
    
    // Persistent CURL handle for connection reuse (saves ~200-400ms per order)
    void* order_curl_handle_ = nullptr;  // CURL* stored as void* to avoid header include
    void* dns_resolve_list_ = nullptr;   // curl_slist* for pre-resolved DNS
    mutable std::mutex order_curl_mutex_;  // Thread safety for CURL reuse
    
    // Cached environment variables (avoid getenv() on every order)
    std::string cached_private_key_;
    std::vector<uint8_t> cached_pk_bytes_;
    std::string cached_signer_address_;
    std::string cached_maker_address_;
    std::string cached_api_key_;
    std::string cached_api_secret_;
    std::string cached_passphrase_;
    bool credentials_valid_ = false;
    
    // Pre-warm connection to establish TCP+TLS before first order
    void warmup_connection();
    
    // HTTP request helpers
    json http_get(const std::string& url);
    json http_post(const std::string& url, const json& body);
    
    // Execute Python script for live trading
    json execute_python(const std::string& args);
    
    // Native order signing helpers
    std::string sign_order_hash(const std::string& order_hash, const std::vector<uint8_t>& private_key);
    std::string get_ethereum_address(const std::vector<uint8_t>& private_key);
};

} // namespace poly
