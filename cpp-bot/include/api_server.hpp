#pragma once

#include "trading_engine.hpp"
#include "database.hpp"
#include <thread>
#include <atomic>
#include <string>
#include <functional>
#include <nlohmann/json.hpp>

namespace poly {

class APIServer {
public:
    APIServer(TradingEngine& engine, Database& db, int port);
    ~APIServer();
    
    void start();
    void stop();
    
private:
    void run();
    void handle_client(int client, const std::string& client_ip);
    
    TradingEngine& engine_;
    Database& db_;
    int port_;
    std::atomic<bool> running_;
    std::thread server_thread_;
    int server_socket_;
};

// Global functions for cross-module communication
void add_log(const std::string& level, const std::string& name, const std::string& message);
void set_live_prices(double up_price, double down_price);
void set_market_info(const std::string& slug, const std::string& question);
void set_market_token_ids(const std::string& up_token, const std::string& down_token);
void set_orderbook_data(const std::string& side, 
                        const std::vector<std::pair<double, double>>& asks,
                        const std::vector<std::pair<double, double>>& bids);
void set_engine_ptr(TradingEngine* engine);
TradingEngine* get_engine_ptr();
// Optional: directional bot can set this so "exit" command closes position
void set_force_exit_callback(std::function<void(const std::string&)> f);
// Optional: directional bot can set this so /api/status and /status return data.directional.recentTrades
void set_directional_trades_callback(std::function<nlohmann::json()> f);

std::string get_status_json();
nlohmann::json get_orderbooks_json();

// Claimable positions / auto-redemption
nlohmann::json check_claimable_positions();
void trigger_auto_redeem();
void update_claimable_cache();
nlohmann::json get_claimable_info();

// Wallet balance caching (non-blocking)
void init_wallet_address();
void do_balance_fetch_if_needed();

} // namespace poly
