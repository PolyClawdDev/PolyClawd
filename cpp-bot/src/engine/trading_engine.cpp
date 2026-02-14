#include "../../include/trading_engine.hpp"
#include "polymarket_client.hpp"
#include "api_server.hpp"
#include <iostream>
#include <iomanip>
#include <sstream>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <future>
#include <curl/curl.h>
#include <nlohmann/json.hpp>

using json = nlohmann::json;

namespace {
    size_t write_callback(void* contents, size_t size, size_t nmemb, std::string* userp) {
        userp->append((char*)contents, size * nmemb);
        return size * nmemb;
    }
    
    // Fetch Binance BTC price (fast, non-blocking)
    double fetch_binance_price() {
        static CURL* curl = nullptr;
        static bool curl_initialized = false;
        
        if (!curl_initialized) {
            curl_global_init(CURL_GLOBAL_DEFAULT);
            curl = curl_easy_init();
            if (curl) {
                curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
                curl_easy_setopt(curl, CURLOPT_TIMEOUT, 1L);
                curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 1L);
            }
            curl_initialized = true;
        }
        
        if (!curl) return 0.0;
        
        try {
            std::string response;
            curl_easy_setopt(curl, CURLOPT_URL, "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT");
            curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
            
            CURLcode res = curl_easy_perform(curl);
            if (res != CURLE_OK) return 0.0;
            
            auto j = json::parse(response);
            return std::stod(j["price"].get<std::string>());
        } catch (...) {
            return 0.0;
        }
    }
}

namespace poly {
using ::poly::add_log;

// ════════════════════════════════════════════════════════════════════════════
// CONSTRUCTOR / DESTRUCTOR
// ════════════════════════════════════════════════════════════════════════════

TradingEngine::TradingEngine(Config config)
    : config_(std::move(config))
    , start_time_(std::chrono::system_clock::now())
    , last_trade_time_(std::chrono::steady_clock::now() - std::chrono::seconds(10)) {
    
    // Check for private key to determine trading mode
    const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
    if (pk && std::strlen(pk) > 0) {
        trading_mode_ = TradingMode::LIVE;
        std::cout << "[ENGINE] 🔴 LIVE mode (private key configured)" << std::endl;
    } else {
        trading_mode_ = TradingMode::PAPER;
        std::cout << "[ENGINE] 📝 PAPER mode (no private key)" << std::endl;
    }
    
    std::cout << "\n";
    std::cout << "╔══════════════════════════════════════════════════════════════╗\n";
    std::cout << "║     HEDGE (asymmetric both sides) │ 15‑min markets            ║\n";
    std::cout << "║     Breakeven: 35% win rate | Expected: 50% = PROFIT         ║\n";
    std::cout << "╠══════════════════════════════════════════════════════════════╣\n";
    std::cout << "║  Base Order:      $" << std::setw(6) << std::fixed << std::setprecision(2) << config_.dollars_per_trade << "                                ║\n";
    std::cout << "║  Cheap Multi:     " << std::setprecision(1) << config_.cheap_side_multiplier << "x (bet MORE on cheap side)           ║\n";
    std::cout << "║  Sum Target:      <$" << std::setprecision(2) << config_.sum_target << " (entry threshold)               ║\n";
    std::cout << "║  Max Position:    $" << std::setprecision(0) << config_.max_position_dollars << "/side                              ║\n";
    std::cout << "║  Max Imbalance:   " << std::setprecision(1) << config_.max_imbalance_ratio << "x (asymmetric R/R)                  ║\n";
    std::cout << "║  Order Cooldown:  " << config_.hedge_cooldown_ms << "ms (fast like pro trader)          ║\n";
    std::cout << "╚══════════════════════════════════════════════════════════════╝\n\n";
    
    add_log("info", "ENGINE", "Hedge (asymmetric) strategy started");
}

TradingEngine::~TradingEngine() {
    stop();
}

void TradingEngine::start() {
    if (running_.exchange(true)) return;
    start_time_ = std::chrono::system_clock::now();
    std::cout << "[ENGINE] Started - Looking for hedge opportunities (sum < $" 
              << std::fixed << std::setprecision(4) << config_.sum_target << ")...\n" << std::endl;
}

void TradingEngine::stop() {
    if (!running_.exchange(false)) return;
    std::cout << "[ENGINE] Stopped" << std::endl;
}

// ════════════════════════════════════════════════════════════════════════════
// MARKET MANAGEMENT
// ════════════════════════════════════════════════════════════════════════════

void TradingEngine::set_market(const std::string& slug, const std::string& up_token, const std::string& down_token) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (active_market_slug_ != slug) {
        // NEW MARKET WINDOW - Log previous window summary and reset
        if (!active_market_slug_.empty()) {
            auto it = markets_.find(active_market_slug_);
            if (it != markets_.end()) {
                log_position_summary(it->second);
            }
        }
        
        orders_this_window_ = 0;
        hedge_trades_this_window_ = 0;
        markets_.clear();
        
        std::cout << "\n";
        std::cout << "╔══════════════════════════════════════════════════════════════╗\n";
        std::cout << "║  🔄 NEW MARKET WINDOW                                        ║\n";
        std::cout << "╠══════════════════════════════════════════════════════════════╣\n";
        std::cout << "║  " << std::left << std::setw(58) << slug.substr(0, 58) << "  ║\n";
        std::cout << "╚══════════════════════════════════════════════════════════════╝\n\n";
        
        add_log("info", "MARKET", "New window: " + slug);
    }
    
    active_market_slug_ = slug;
    
    MarketState new_market;
    new_market.slug = slug;
    new_market.up_token_id = up_token;
    new_market.down_token_id = down_token;
    new_market.up_position.token_id = up_token;
    new_market.down_position.token_id = down_token;
    new_market.last_update = std::chrono::system_clock::now();
    
    markets_[slug] = std::move(new_market);
}

void TradingEngine::on_orderbook_update(const std::string& token_id, OrderbookSnapshot snapshot) {
    if (!running_) return;
    
    std::string market_slug;
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        
        for (auto& [slug, market] : markets_) {
            if (market.up_token_id == token_id) {
                market.up_orderbook = std::move(snapshot);
                market.last_update = std::chrono::system_clock::now();
                market_slug = slug;
                break;
            } else if (market.down_token_id == token_id) {
                market.down_orderbook = std::move(snapshot);
                market.last_update = std::chrono::system_clock::now();
                market_slug = slug;
                break;
            }
        }
    }
    
    if (!market_slug.empty()) {
        process_market(market_slug);
    }
}

// ════════════════════════════════════════════════════════════════════════════
// CORE ASYMMETRIC HEDGE LOGIC - v4.0 "Profitable Trader" Strategy
// Key insight: Buy MORE of the CHEAP side, LESS of expensive side
// Creates asymmetric risk/reward with positive expected value!
// ════════════════════════════════════════════════════════════════════════════

void TradingEngine::process_market(const std::string& market_slug) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    auto it = markets_.find(market_slug);
    if (it == markets_.end()) {
        std::cout << "[DEBUG] Market not found: " << market_slug << std::endl;
        return;
    }
    
    auto& market = it->second;
    
    // Time check - don't trade too close to resolution
    int64_t market_start_time = 0;
    size_t last_dash = market_slug.rfind('-');
    if (last_dash != std::string::npos) {
        try { market_start_time = std::stoll(market_slug.substr(last_dash + 1)); } catch (...) {}
    }
    auto now_sys = std::chrono::system_clock::now();
    auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now_sys.time_since_epoch()).count();
    int secs_into_window = static_cast<int>(now_sec - market_start_time);
    int time_left = 900 - secs_into_window;
    
    std::cout << "[DEBUG] time_left=" << time_left << "s, secs_into=" << secs_into_window << "s" << std::endl;
    
    if (time_left < config_.min_time_before_resolution) {
        return;  // Too close to resolution
    }
    
    if (secs_into_window > config_.trading_window_sec || secs_into_window < 0) {
        return;  // Outside trading window
    }
    
    // Check max trades per window
    if (orders_this_window_ >= config_.max_trades_per_window) {
        std::cout << "[DEBUG] Max trades hit: " << orders_this_window_ << std::endl;
        return;  // Hit trade limit
    }
    
    // Get current prices
    double up_ask = get_best_ask(market.up_orderbook);
    double down_ask = get_best_ask(market.down_orderbook);
    
    std::cout << "[DEBUG] prices: UP=" << up_ask << " DOWN=" << down_ask << std::endl;
    
    double current_sum = up_ask + down_ask;
    
    // ═══════════════════════════════════════════════════════════════════
    // LATENCY DETECTION: Compare Binance vs Polymarket price updates
    // ═══════════════════════════════════════════════════════════════════
    static auto last_log = std::chrono::steady_clock::now();
    static auto last_binance_fetch = std::chrono::steady_clock::now();
    auto now_log = std::chrono::steady_clock::now();
    auto seconds_since_log = std::chrono::duration_cast<std::chrono::seconds>(now_log - last_log).count();
    auto seconds_since_binance = std::chrono::duration_cast<std::chrono::seconds>(now_log - last_binance_fetch).count();
    
    // Fetch Binance price every 2 seconds
    static double binance_btc = 0.0;
    static double last_binance_btc = 0.0;
    static std::chrono::system_clock::time_point binance_timestamp;
    
    if (seconds_since_binance >= 2) {
        double new_binance = fetch_binance_price();
        if (new_binance > 0) {
            last_binance_btc = binance_btc;
            binance_btc = new_binance;
            binance_timestamp = std::chrono::system_clock::now();
        }
        last_binance_fetch = now_log;
    }
    
    // Log comparison every 5 seconds
    if (seconds_since_log >= 5 && binance_btc > 0) {
        // Calculate Binance % change
        double binance_change = 0.0;
        if (last_binance_btc > 0) {
            binance_change = ((binance_btc - last_binance_btc) / last_binance_btc) * 100.0;
        }
        
        // Detect price movements
        std::string movement_indicator = "";
        if (std::abs(binance_change) >= 0.05) {  // 0.05% or more movement
            if (binance_change > 0) {
                movement_indicator = " 📈 BTC RISING";
            } else {
                movement_indicator = " 📉 BTC FALLING";
            }
        }
        
        // Calculate latency (approximate)
        auto poly_update_time = std::chrono::system_clock::now();
        auto latency_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
            poly_update_time - binance_timestamp).count();
        
        std::cout << "\n╔══════════════════════════════════════════════════════════════╗" << std::endl;
        std::cout << "║ 🔥 BINANCE vs POLYMARKET - LATENCY CHECK                    ║" << std::endl;
        std::cout << "╠══════════════════════════════════════════════════════════════╣" << std::endl;
        std::cout << "║ 📊 BINANCE:     $" << std::fixed << std::setprecision(2) 
                  << binance_btc << " (";
        if (binance_change > 0) std::cout << "+";
        std::cout << std::setprecision(3) << binance_change << "%)" << movement_indicator 
                  << std::setw(20 - movement_indicator.length()) << " ║" << std::endl;
        std::cout << "║ 🎲 POLYMARKET:  UP=$" << std::setprecision(4) << up_ask 
                  << " | DOWN=$" << down_ask << " | SUM=$" << current_sum 
                  << std::setw(8) << " ║" << std::endl;
        std::cout << "║ ⚡ Latency:      ~" << latency_ms << "ms" 
                  << std::setw(48 - std::to_string(latency_ms).length()) << " ║" << std::endl;
        std::cout << "╚══════════════════════════════════════════════════════════════╝" << std::endl;
        
        // Alert if sum is favorable
        if (current_sum < 0.99) {
            std::cout << "🚨 ARBITRAGE OPPORTUNITY! Sum < $0.99" << std::endl;
        } else if (current_sum < 1.01) {
            std::cout << "⚠️  Near arbitrage: Sum < $1.01" << std::endl;
        }
        
        std::cout << std::endl;
        last_log = now_log;
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // PRICE VALIDATION & FILTERS
    // ═══════════════════════════════════════════════════════════════════
    
    // Validate prices
    if (up_ask <= 0 || up_ask > 1.0 || down_ask <= 0 || down_ask > 1.0) {
        return;  // Invalid prices
    }
    
    // Price filters
    if (up_ask > config_.max_price && down_ask > config_.max_price) {
        return;  // Both sides too expensive
    }
    if (up_ask < config_.min_price || down_ask < config_.min_price) {
        return;  // Price too low (suspicious)
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // SUM CHECK: Trade when sum < target (positive expected value!)
    // ═══════════════════════════════════════════════════════════════════
    
    if (current_sum >= config_.sum_target) {
        return;  // Sum too high - no edge
    }
    
    std::cout << "[TRADE] 🎯 Sum below target! Proceeding with trade..." << std::endl;
    
    if (current_sum < config_.min_sum_target) {
        return;  // Sum suspiciously low - possible data error
    }
    
    // Check cooldown between trades
    auto now = std::chrono::steady_clock::now();
    auto ms_since_last = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_trade_time_).count();
    if (ms_since_last < config_.hedge_cooldown_ms) {
        return;
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // ASYMMETRIC STRATEGY: Identify CHEAP and EXPENSIVE sides
    // ═══════════════════════════════════════════════════════════════════
    
    bool up_is_cheap = up_ask < down_ask;
    double cheap_price = up_is_cheap ? up_ask : down_ask;
    double expensive_price = up_is_cheap ? down_ask : up_ask;
    std::string cheap_side = up_is_cheap ? "UP" : "DOWN";
    std::string expensive_side = up_is_cheap ? "DOWN" : "UP";
    
    // Check current positions
    double up_invested = market.up_position.total_cost;
    double down_invested = market.down_position.total_cost;
    double cheap_invested = up_is_cheap ? up_invested : down_invested;
    double expensive_invested = up_is_cheap ? down_invested : up_invested;
    
    // Check if we've hit max position on either side
    if (cheap_invested >= config_.max_position_dollars || 
        expensive_invested >= config_.max_position_dollars) {
        return;  // Max position reached
    }
    
    // Check imbalance ratio
    int up_shares_held = market.up_position.total_shares;
    int down_shares_held = market.down_position.total_shares;
    if (up_shares_held > 0 && down_shares_held > 0) {
        double ratio = std::max((double)up_shares_held / down_shares_held, 
                                (double)down_shares_held / up_shares_held);
        if (ratio > config_.max_imbalance_ratio) {
            return;  // Already too imbalanced
        }
    }
    
    // ═══════════════════════════════════════════════════════════════════
    // ASYMMETRIC SIZING: More on CHEAP side, less on EXPENSIVE side
    // ═══════════════════════════════════════════════════════════════════
    
    double expensive_dollars = config_.dollars_per_trade;
    double cheap_dollars = config_.dollars_per_trade * config_.cheap_side_multiplier;
    
    // Adjust for remaining capacity
    double cheap_remaining = config_.max_position_dollars - cheap_invested;
    double expensive_remaining = config_.max_position_dollars - expensive_invested;
    
    cheap_dollars = std::min(cheap_dollars, cheap_remaining);
    expensive_dollars = std::min(expensive_dollars, expensive_remaining);
    
    if (cheap_dollars < 5.0 || expensive_dollars < 5.0) {
        return;  // Not enough room for meaningful trade
    }
    
    // Calculate shares
    int cheap_shares = static_cast<int>(cheap_dollars / cheap_price);
    int expensive_shares = static_cast<int>(expensive_dollars / expensive_price);
    
    if (cheap_shares < 5 || expensive_shares < 5) {
        return;  // Too few shares
    }
    
    // Actual costs
    double cheap_cost = cheap_shares * cheap_price;
    double expensive_cost = expensive_shares * expensive_price;
    double total_cost = cheap_cost + expensive_cost;
    
    // Calculate potential outcomes
    double profit_if_cheap_wins = cheap_shares - total_cost;
    double profit_if_expensive_wins = expensive_shares - total_cost;
    
    // Log the opportunity
    std::ostringstream ss;
    ss << "🎯 ASYMMETRIC TRADE: " << cheap_side << "=$" << std::fixed << std::setprecision(2) << cheap_price
       << " (CHEAP) + " << expensive_side << "=$" << expensive_price << " (HEDGE)"
       << " | Sum=$" << std::setprecision(4) << current_sum;
    add_log("warn", "TRADE", ss.str());
    
    std::ostringstream odds_ss;
    odds_ss << "📊 If " << cheap_side << " wins: +$" << std::fixed << std::setprecision(2) << profit_if_cheap_wins
            << " | If " << expensive_side << " wins: $" << profit_if_expensive_wins;
    add_log("info", "TRADE", odds_ss.str());
    
    // ═══════════════════════════════════════════════════════════════════
    // EXECUTE: Buy CHEAP side first (priority), then EXPENSIVE as hedge
    // Sequential execution to avoid race condition in signing code
    // ═══════════════════════════════════════════════════════════════════
    
    bool cheap_success = false;
    bool expensive_success = false;
    
    // Execute cheap side first (the main bet)
    cheap_success = execute_order(market, cheap_side, cheap_shares, cheap_price);
    
    // Then execute expensive side (the hedge)
    expensive_success = execute_order(market, expensive_side, expensive_shares, expensive_price);
    
    // Update last trade time
    last_trade_time_ = std::chrono::steady_clock::now();
    hedge_trades_this_window_++;
    
    // Log result
    if (cheap_success && expensive_success) {
        std::ostringstream result_ss;
        result_ss << "✅ ASYMMETRIC HEDGE COMPLETE"
                  << " | " << cheap_side << ": " << cheap_shares << " @ $" << std::fixed << std::setprecision(2) << cheap_price
                  << " | " << expensive_side << ": " << expensive_shares << " @ $" << expensive_price
                  << " | Total: $" << total_cost;
        add_log("info", "TRADE", result_ss.str());
        
        // Log position summary
        log_position_summary(market);
    } else if (cheap_success) {
        add_log("warn", "TRADE", "⚠️ Cheap side filled, hedge failed - EXPOSED!");
    } else if (expensive_success) {
        add_log("warn", "TRADE", "⚠️ Hedge filled, cheap side failed - reversed exposure");
    } else {
        add_log("error", "TRADE", "❌ Both legs failed");
    }
}

bool TradingEngine::execute_order(MarketState& market, const std::string& side, int shares, double price) {
    SidePosition& position = (side == "UP") ? market.up_position : market.down_position;
    const std::string& token_id = (side == "UP") ? market.up_token_id : market.down_token_id;
    
    double cost = shares * price;
    
    // Paper mode simulation
    if (trading_mode_ != TradingMode::LIVE || !polymarket_client_) {
        position.total_shares += shares;
        position.total_cost += cost;
        position.avg_price = position.total_cost / position.total_shares;
        position.last_price = price;
        position.last_order_time = std::chrono::steady_clock::now();
        position.order_count++;
        orders_this_window_++;
        total_orders_++;
        
        log_order(side, shares, price, true, "PAPER");
        return true;
    }
    
    // LIVE MODE - Execute order
    auto start = std::chrono::high_resolution_clock::now();
    
    // Use FOK (Fill or Kill) for guaranteed execution
    auto result = polymarket_client_->place_order_native(
        token_id, "BUY", shares, price, "FOK"
    );
    
    auto end = std::chrono::high_resolution_clock::now();
    auto exec_ms = std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count();
    
    if (result.success) {
        position.total_shares += shares;
        position.total_cost += cost;
        position.avg_price = position.total_cost / position.total_shares;
        position.last_price = price;
        position.last_order_time = std::chrono::steady_clock::now();
        position.order_count++;
        orders_this_window_++;
        total_orders_++;
        cash_ -= cost;
        
        OrderRecord record{
            .id = result.order_id,
            .side = side,
            .price = price,
            .shares = shares,
            .cost = cost,
            .timestamp = std::chrono::system_clock::now(),
            .filled = true
        };
        position.orders.push_back(record);
        
        log_order(side, shares, price, true, std::to_string(exec_ms) + "ms");
        return true;
    } else {
        log_order(side, shares, price, false, result.error);
        return false;
    }
}

// ════════════════════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════════════════════

double TradingEngine::get_best_ask(const OrderbookSnapshot& book) const {
    if (book.asks.empty()) return 1.0;
    return book.asks[0].first;  // .first is price, .second is size
}

double TradingEngine::get_best_bid(const OrderbookSnapshot& book) const {
    if (book.bids.empty()) return 0.0;
    return book.bids[0].first;
}

void TradingEngine::log_order(const std::string& side, int shares, double price, bool success, const std::string& details) {
    auto now = std::chrono::system_clock::now();
    auto time_t_now = std::chrono::system_clock::to_time_t(now);
    std::tm* tm_now = std::localtime(&time_t_now);
    
    char time_buf[16];
    std::strftime(time_buf, sizeof(time_buf), "%H:%M:%S", tm_now);
    
    double cost = shares * price;
    
    std::ostringstream ss;
    ss << "[" << time_buf << "] "
       << (success ? "✅" : "❌") << " "
       << (success ? "BUY" : "FAIL") << " " << std::setw(4) << side << " | "
       << std::setw(4) << shares << " shares @ $" << std::fixed << std::setprecision(2) << price
       << " = $" << std::setw(6) << cost << "  | " << details;
    
    std::cout << ss.str() << std::endl;
}

void TradingEngine::log_position_summary(const MarketState& market) {
    double up_cost = market.up_position.total_cost;
    double down_cost = market.down_position.total_cost;
    double total_cost = up_cost + down_cost;
    
    int up_shares = market.up_position.total_shares;
    int down_shares = market.down_position.total_shares;
    
    // Calculate outcome-specific profits
    double profit_if_up = up_shares - total_cost;
    double profit_if_down = down_shares - total_cost;
    
    // Determine which side we're betting on (more shares)
    bool betting_up = up_shares > down_shares;
    double potential_win = betting_up ? profit_if_up : profit_if_down;
    double potential_loss = betting_up ? profit_if_down : profit_if_up;
    
    // Calculate entry sum
    double entry_sum = 0.0;
    if (up_shares > 0 && down_shares > 0) {
        entry_sum = market.up_position.avg_price + market.down_position.avg_price;
    }
    
    // Risk/reward ratio
    double rr_ratio = (potential_loss < 0) ? (potential_win / std::abs(potential_loss)) : 999.0;
    
    std::cout << "\n";
    std::cout << "┌──────────────────────────────────────────────────────────────┐\n";
    std::cout << "│  📊 ASYMMETRIC POSITION SUMMARY                              │\n";
    std::cout << "├──────────────────────────────────────────────────────────────┤\n";
    std::cout << "│  UP:   " << std::setw(4) << up_shares << " shares | avg $" 
              << std::fixed << std::setprecision(2) << market.up_position.avg_price 
              << " | cost $" << std::setw(7) << up_cost 
              << " | " << std::setw(2) << market.up_position.order_count << " orders  │\n";
    std::cout << "│  DOWN: " << std::setw(4) << down_shares << " shares | avg $" 
              << std::fixed << std::setprecision(2) << market.down_position.avg_price 
              << " | cost $" << std::setw(7) << down_cost 
              << " | " << std::setw(2) << market.down_position.order_count << " orders  │\n";
    std::cout << "├──────────────────────────────────────────────────────────────┤\n";
    std::cout << "│  TOTAL COST:   $" << std::setw(8) << std::fixed << std::setprecision(2) << total_cost << "                                    │\n";
    
    if (entry_sum > 0) {
        std::cout << "│  ENTRY SUM:    $" << std::setprecision(4) << entry_sum 
                  << (entry_sum < 1.0 ? " ✓ EDGE" : " ✗ No edge") << "                           │\n";
    }
    
    std::cout << "├──────────────────────────────────────────────────────────────┤\n";
    
    // Show bet direction and outcomes (with safe division)
    double share_ratio = 0.0;
    if (up_shares > 0 && down_shares > 0) {
        share_ratio = betting_up ? (double)up_shares/down_shares : (double)down_shares/up_shares;
    }
    std::cout << "│  🎲 BETTING: " << (betting_up ? "UP  " : "DOWN") << " (" 
              << std::setprecision(1) << share_ratio << "x more shares)                      │\n";
    std::cout << "├──────────────────────────────────────────────────────────────┤\n";
    
    // Outcome analysis
    std::cout << "│  If BTC UP:   " << (profit_if_up >= 0 ? "+" : "") << "$" 
              << std::setw(8) << std::setprecision(2) << profit_if_up 
              << (betting_up ? " 🎯 TARGET" : " hedge") << "                     │\n";
    std::cout << "│  If BTC DOWN: " << (profit_if_down >= 0 ? "+" : "") << "$" 
              << std::setw(8) << std::setprecision(2) << profit_if_down 
              << (!betting_up ? " 🎯 TARGET" : " hedge") << "                     │\n";
    
    std::cout << "├──────────────────────────────────────────────────────────────┤\n";
    std::cout << "│  RISK/REWARD: " << std::setprecision(1) << rr_ratio << "x"
              << " (need " << std::setprecision(0) << (100.0 / (1.0 + rr_ratio)) << "% win rate)                     │\n";
    std::cout << "│  TRADES: " << std::setw(3) << hedge_trades_this_window_ << " this window                                │\n";
    std::cout << "└──────────────────────────────────────────────────────────────┘\n\n";
}

// ════════════════════════════════════════════════════════════════════════════
// STATUS & GETTERS
// ════════════════════════════════════════════════════════════════════════════

EngineStatus TradingEngine::get_status() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    EngineStatus status;
    status.running = running_.load();
    status.trading_mode = (trading_mode_ == TradingMode::LIVE) ? "LIVE" : "PAPER";
    status.mode = status.trading_mode;  // Backward compat alias
    status.cash = cash_;
    status.equity = cash_;  // Default equity = cash (no positions)
    status.realized_pnl = realized_pnl_;
    status.total_orders = total_orders_;
    status.orders_this_window = orders_this_window_;
    status.hedge_trades = hedge_trades_this_window_;
    status.config = config_;
    status.live_trading_available = (polymarket_client_ != nullptr);
    
    // Calculate uptime
    auto now = std::chrono::system_clock::now();
    status.uptime_seconds = std::chrono::duration_cast<std::chrono::seconds>(now - start_time_).count();
    
    // Get current market data
    if (!active_market_slug_.empty()) {
        auto it = markets_.find(active_market_slug_);
        if (it != markets_.end()) {
            const auto& market = it->second;
            status.market_slug = market.slug;
            status.up_token_id = market.up_token_id;
            status.down_token_id = market.down_token_id;
            
            status.up_shares = market.up_position.total_shares;
            status.up_avg_price = market.up_position.avg_price;
            status.up_cost = market.up_position.total_cost;
            status.down_shares = market.down_position.total_shares;
            status.down_avg_price = market.down_position.avg_price;
            status.down_cost = market.down_position.total_cost;
            
            status.current_up_ask = get_best_ask(market.up_orderbook);
            status.current_down_ask = get_best_ask(market.down_orderbook);
            status.current_sum = status.current_up_ask + status.current_down_ask;
            
            // Populate orderbook data for API
            status.up_orderbook.bids = market.up_orderbook.bids;
            status.up_orderbook.asks = market.up_orderbook.asks;
            status.down_orderbook.bids = market.down_orderbook.bids;
            status.down_orderbook.asks = market.down_orderbook.asks;
            
            // Calculate profits
            double total_cost = status.up_cost + status.down_cost;
            status.profit_if_up = status.up_shares - total_cost;
            status.profit_if_down = status.down_shares - total_cost;
            
            int min_shares = std::min(status.up_shares, status.down_shares);
            status.guaranteed_profit = min_shares - total_cost;
            status.is_hedged = (status.profit_if_up >= 0 && status.profit_if_down >= 0);
            
            status.equity = cash_ + status.up_cost + status.down_cost;
        }
    }
    
    return status;
}

Config TradingEngine::get_config() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return config_;
}

void TradingEngine::update_config(const Config& new_config) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_ = new_config;
    add_log("info", "CONFIG", "Configuration updated");
}

void TradingEngine::set_sum_target(double value) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.sum_target = value;
    add_log("info", "CONFIG", "Sum target set to " + std::to_string(value));
}

void TradingEngine::set_shares(int value) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.dollars_per_trade = value;  // Interpret as dollars now
    add_log("info", "CONFIG", "Dollars per trade set to " + std::to_string(value));
}

void TradingEngine::set_trading_window(int seconds) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.trading_window_sec = seconds;
    add_log("info", "CONFIG", "Trading window set to " + std::to_string(seconds) + "s");
}

bool TradingEngine::set_trading_mode(TradingMode mode) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    trading_mode_ = mode;
    add_log("info", "MODE", "Trading mode set to " + std::string(mode == TradingMode::LIVE ? "LIVE" : "PAPER"));
    return true;
}

std::string TradingEngine::get_trading_mode_string() const {
    return (trading_mode_ == TradingMode::LIVE) ? "LIVE" : "PAPER";
}

bool TradingEngine::is_live_trading_available() const {
    return polymarket_client_ != nullptr;
}

std::string TradingEngine::get_active_market() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return active_market_slug_;
}

void TradingEngine::set_polymarket_client(std::shared_ptr<PolymarketClient> client) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    polymarket_client_ = client;
}

} // namespace poly
