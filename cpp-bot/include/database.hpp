#pragma once

#include <string>
#include <vector>
#include <memory>
#include <optional>
#include <mutex>
#include <libpq-fe.h>

namespace poly {

struct TradeRecord {
    std::string id;
    std::string market_slug;
    int leg;
    std::string side;
    std::string token_id;
    double shares;
    double price;
    double cost;
    double fee;
    int64_t timestamp;
    std::optional<std::string> cycle_id;
    std::optional<double> pnl;
};

struct CycleRecord {
    std::string id;
    std::string market_slug;
    int64_t started_at;
    std::optional<int64_t> ended_at;
    std::optional<std::string> leg1_side;
    std::optional<double> leg1_price;
    std::optional<int64_t> leg1_time;
    std::optional<double> leg1_shares;
    std::optional<std::string> leg2_side;
    std::optional<double> leg2_price;
    std::optional<int64_t> leg2_time;
    std::optional<double> leg2_shares;
    std::optional<double> total_cost;
    std::optional<double> locked_in_profit;
    std::optional<double> locked_in_pct;
    std::string status;
};

struct PriceSnapshot {
    std::string market_slug;
    int64_t timestamp;
    double up_price;
    double down_price;
};

struct HedgeMetrics {
    // Cycle counts
    int cycles_started = 0;      // leg1_done or complete
    int total_hedges = 0;        // complete
    int winning_hedges = 0;      // complete with profit > 0
    int losing_hedges = 0;       // complete with profit <= 0
    int pending_hedges = 0;      // leg1_done but not complete
    
    // Success rate
    double success_rate = 0.0;   // total_hedges / cycles_started * 100
    
    // PnL
    double total_profit = 0.0;   // sum of all completed cycle profits
    double avg_winning_hedge = 0.0;
    double avg_losing_hedge = 0.0;
    double best_hedge = 0.0;
    double worst_hedge = 0.0;
    
    // Timing
    double avg_hedge_time_seconds = 0.0;  // Average time from leg1 to leg2
};

class Database {
public:
    explicit Database(const std::string& connection_string);
    ~Database();
    
    // Disable copy, enable move
    Database(const Database&) = delete;
    Database& operator=(const Database&) = delete;
    Database(Database&&) noexcept;
    Database& operator=(Database&&) noexcept;
    
    bool connect();
    void disconnect();
    
    // Market operations (for foreign key)
    bool ensure_market_exists(const std::string& slug, const std::string& title = "");
    
    // Trade operations
    bool insert_trade(const TradeRecord& trade);
    std::vector<TradeRecord> get_trades(const std::string& market_slug);
    std::vector<TradeRecord> get_all_trades(int limit = 1000, const std::string& market_prefix = "");
    
    // Cycle operations
    bool insert_cycle(const CycleRecord& cycle);
    bool update_cycle(const CycleRecord& cycle);
    std::optional<CycleRecord> get_active_cycle();
    std::vector<CycleRecord> get_all_cycles(int limit = 100, const std::string& market_prefix = "");
    
    // Position restoration
    std::optional<TradeRecord> get_last_incomplete_position();
    
    // Price snapshot operations
    bool insert_price_snapshot(const PriceSnapshot& snapshot);
    std::vector<PriceSnapshot> get_price_snapshots(const std::string& market_slug, int64_t since_timestamp = 0, int limit = 1000);
    
    // Analytics operations
    HedgeMetrics get_hedge_metrics();
    
    // Execute raw query
    bool execute(const std::string& query);

private:
    std::string connection_string_;
    PGconn* conn_{nullptr};
    mutable std::mutex db_mutex_;  // Protect PostgreSQL connection from concurrent access
    
    bool check_connection();
};

} // namespace poly

