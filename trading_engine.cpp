#include "trading_engine.hpp"
#include "polymarket_client.hpp"
#include "async_writer.hpp"
#include "api_server.hpp"
#include "database.hpp"
#include <iostream>
#include <iomanip>
#include <sstream>
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <thread>

namespace poly {
using ::poly::add_log;

// ═══════════════════════════════════════════════════════════════════
// HELPER: Print trade box with consistent formatting
// ═══════════════════════════════════════════════════════════════════
namespace {
    const std::string BOX_TOP = "┌──────────────────────────────────────────┐";
    const std::string BOX_MID = "├──────────────────────────────────────────┤";
    const std::string BOX_BOT = "└──────────────────────────────────────────┘";
    const int BOX_INNER = 40;
    
    // Calculate visual width accounting for multi-byte UTF-8
    int visual_len(const std::string& s) {
        int len = 0;
        for (size_t i = 0; i < s.size(); ) {
            unsigned char c = s[i];
            if ((c & 0xF0) == 0xF0) { i += 4; len += 2; }      // 4-byte emoji = 2 cols
            else if ((c & 0xE0) == 0xE0) { i += 3; len += 1; } // 3-byte
            else if ((c & 0xC0) == 0xC0) { i += 2; len += 1; } // 2-byte
            else { i += 1; len += 1; }                         // ASCII
        }
        return len;
    }
    
    std::string fmt_line(const std::string& content) {
        int pad = BOX_INNER - visual_len(content);
        if (pad < 0) pad = 0;
        return "│ " + content + std::string(pad, ' ') + " │";
    }
    
    void print_leg1_box(const std::string& side, double shares, double price, double cost) {
        std::cout << std::endl;
        std::cout << BOX_TOP << std::endl;
        std::cout << fmt_line("● LEG 1 ENTRY") << std::endl;
        std::cout << BOX_MID << std::endl;
        
        std::ostringstream side_ss; side_ss << "Side:      " << side;
        std::cout << fmt_line(side_ss.str()) << std::endl;
        
        std::ostringstream shares_ss; shares_ss << "Shares:    " << std::fixed << std::setprecision(2) << shares;
        std::cout << fmt_line(shares_ss.str()) << std::endl;
        
        std::ostringstream price_ss; price_ss << "Price:     $" << std::fixed << std::setprecision(4) << price;
        std::cout << fmt_line(price_ss.str()) << std::endl;
        
        std::ostringstream cost_ss; cost_ss << "Cost:      $" << std::fixed << std::setprecision(2) << cost;
        std::cout << fmt_line(cost_ss.str()) << std::endl;
        
        std::cout << BOX_BOT << std::endl << std::endl;
        std::cout.flush();
    }
    
    void print_leg2_box(const std::string& leg1_side, double leg1_price, 
                        const std::string& leg2_side, double leg2_price, double sum) {
        std::cout << std::endl;
        std::cout << BOX_TOP << std::endl;
        std::cout << fmt_line("● LEG 2 HEDGE - CYCLE COMPLETE") << std::endl;
        std::cout << BOX_MID << std::endl;
        
        std::ostringstream leg1_ss; 
        leg1_ss << "Leg 1:     " << leg1_side << " @ $" << std::fixed << std::setprecision(4) << leg1_price;
        std::cout << fmt_line(leg1_ss.str()) << std::endl;
        
        std::ostringstream leg2_ss; 
        leg2_ss << "Leg 2:     " << leg2_side << " @ $" << std::fixed << std::setprecision(4) << leg2_price;
        std::cout << fmt_line(leg2_ss.str()) << std::endl;
        
        std::ostringstream sum_ss; 
        sum_ss << "Sum:       $" << std::fixed << std::setprecision(4) << sum;
        std::cout << fmt_line(sum_ss.str()) << std::endl;
        
        std::cout << BOX_BOT << std::endl << std::endl;
        std::cout.flush();  // CRITICAL: Force immediate output
        
        // Also output to stderr for immediate visibility
        std::cerr << "\n🎉 CYCLE COMPLETE: " << leg1_side << " @ $" << leg1_price 
                  << " + " << leg2_side << " @ $" << leg2_price 
                  << " = $" << sum << std::endl;
    }
} // anonymous namespace

TradingEngine::TradingEngine(Config config)
    : config_(std::move(config))
    , start_time_(std::chrono::system_clock::now()) {
    
    // Default to LIVE mode if private key is available
    const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
    const char* default_mode = std::getenv("DEFAULT_TRADING_MODE");
    
    // Start in LIVE mode unless explicitly set to PAPER or no private key
    if (pk && std::strlen(pk) > 0) {
        if (default_mode && std::string(default_mode) == "PAPER") {
            trading_mode_ = TradingMode::PAPER;
            std::cout << "[ENGINE] 📝 Starting in PAPER mode (DEFAULT_TRADING_MODE=PAPER)" << std::endl;
        } else {
            trading_mode_ = TradingMode::LIVE;
            std::cout << "[ENGINE] 🔴 Starting in LIVE mode (private key configured)" << std::endl;
        }
    } else {
        trading_mode_ = TradingMode::PAPER;
        std::cout << "[ENGINE] ⚠️ No private key - starting in PAPER mode" << std::endl;
    }
}

TradingEngine::~TradingEngine() {
    stop();
}

void TradingEngine::start() {
    if (running_.exchange(true)) {
        return; // Already running
    }
    start_time_ = std::chrono::system_clock::now();
    std::cout << "[ENGINE] Trading engine started" << std::endl;
}

void TradingEngine::stop() {
    if (!running_.exchange(false)) {
        return; // Already stopped
    }
    
    std::cout << "[ENGINE] Trading engine stopped" << std::endl;
}

void TradingEngine::set_market(const std::string& slug, const std::string& up_token, const std::string& down_token) {
    bool should_place_prepositioned = false;
    
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        
        // Clear all old markets when switching to a new one
        if (active_market_slug_ != slug) {
            
            // Reset entry throttle for new market window
            entry_order_placed_ = false;
            
            // Cancel pre-positioned orders from old market
            if (!prepositioned_orders_.empty()) {
                std::cout << "[ENGINE] 🛑 Cancelling pre-positioned orders from old market..." << std::endl;
                prepositioned_orders_.clear();
                preposition_orders_placed_ = false;
                // Note: actual cancel happens outside lock below
            }
            should_place_prepositioned = config_.preposition_enabled;
            
            // Abandon unhedged position when market switches
            if (current_position_) {
                std::cout << "[ENGINE] ⚠️  Abandoning incomplete cycle (market switched)" << std::endl;
                add_log("warn", "ENGINE", "Abandoning incomplete cycle - market switched");
                
                last_completed_cycle_.active = false;
                last_completed_cycle_.status = "incomplete";
                last_completed_cycle_.leg1_side = current_position_->side;
                last_completed_cycle_.leg1_price = current_position_->avg_cost;
                last_completed_cycle_.leg1_shares = current_position_->shares;
                last_completed_cycle_.total_cost = current_position_->total_cost;
                last_completed_cycle_.pnl = -(current_position_->total_cost);
                realized_pnl_ -= current_position_->total_cost;
                current_position_.reset();
            }
            
            // NOW clear old markets (after we've extracted token IDs for pending exit)
            markets_.clear();
            dump_detector_.clear();  // Reset dump detection for new market
            
            // Clear active hedges from previous market - they're resolved now
            // Add back capital + profit to cash for completed hedges
            if (!active_hedges_.empty()) {
                double total_returned = 0.0;
                double total_profit = 0.0;
                for (const auto& hedge : active_hedges_) {
                    // Return capital (cost) + guaranteed profit
                    double returned = hedge.total_cost + hedge.guaranteed_profit;
                    cash_ += returned;
                    total_returned += returned;
                    total_profit += hedge.guaranteed_profit;
                    realized_pnl_ += hedge.guaranteed_profit;
                }
                std::cout << "[ENGINE] 🧹 Clearing " << active_hedges_.size() << " hedges from previous market (resolved)" << std::endl;
                std::cout << "[ENGINE] 💰 Returned $" << std::fixed << std::setprecision(2) << total_returned 
                          << " to cash (profit: $" << total_profit << ")" << std::endl;
                add_log("info", "RESOLVE", "Market resolved - returned $" + std::to_string(total_returned) + " (profit: $" + std::to_string(total_profit) + ")");
                active_hedges_.clear();
            }
            
            std::cout << "[ENGINE] Cleared old markets, switching to: " << slug << std::endl;
        }
        
        active_market_slug_ = slug;
        
        // Initialize market state
        markets_[slug] = MarketState{
            .slug = slug,
            .up_token_id = up_token,
            .down_token_id = down_token,
            .up_orderbook = {},
            .down_orderbook = {},
            .last_update = std::chrono::system_clock::now()
        };
        
        std::cout << "[ENGINE] Active market: " << slug << std::endl;
    }
    
    // Cancel old orders and place new pre-positioned orders (outside lock)
    if (should_place_prepositioned && polymarket_client_) {
        // Cancel any existing orders first
        polymarket_client_->cancel_all_orders();
        
        // Place new pre-positioned orders for this market
        place_prepositioned_orders();
    }
}

EngineStatus TradingEngine::get_status() const {
    // Try to get the lock without blocking - if engine is busy, return cached values
    std::unique_lock<std::recursive_mutex> lock(mutex_, std::defer_lock);
    
    if (!lock.try_lock()) {
        // Engine is busy (likely placing a trade), return basic cached values immediately
        EngineStatus status;
        status.running = running_;
        status.mode = (trading_mode_ == TradingMode::LIVE) ? "LIVE" : "PAPER";
        status.cash = cash_;  // May be slightly stale during trade
        status.realized_pnl = realized_pnl_;
        status.config = config_;
        status.market_slug = active_market_slug_;
        const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
        status.live_trading_available = (pk != nullptr && std::strlen(pk) > 0);
        auto now = std::chrono::system_clock::now();
        status.uptime_seconds = std::chrono::duration_cast<std::chrono::seconds>(now - start_time_).count();
        status.equity = status.cash;
        return status;  // Return quickly without orderbooks/positions
    }
    
    // We have the lock, proceed with full accurate data
    // (lock will auto-release at end of function)
    
    EngineStatus status;
    status.running = running_;
    status.mode = (trading_mode_ == TradingMode::LIVE) ? "LIVE" : "PAPER";
    status.cash = cash_;
    status.realized_pnl = realized_pnl_;
    status.config = config_;
    status.market_slug = active_market_slug_;
    
    // Check if live trading is available (private key configured)
    const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
    status.live_trading_available = (pk != nullptr && std::strlen(pk) > 0);
    
    // Calculate uptime
    auto now = std::chrono::system_clock::now();
    status.uptime_seconds = std::chrono::duration_cast<std::chrono::seconds>(now - start_time_).count();
    
    // Get positions from current position
    status.positions.UP = 0;
    status.positions.DOWN = 0;
    
    if (current_position_) {
        if (current_position_->side == "UP") {
            status.positions.UP = current_position_->shares;
        } else {
            status.positions.DOWN = current_position_->shares;
        }
    }
    
    // Calculate unrealized PnL and equity
    status.unrealized_pnl = 0.0;
    
    // Get orderbook data for active market
    auto it = markets_.find(active_market_slug_);
    if (it != markets_.end()) {
        const auto& market = it->second;
        
        // Copy token IDs for the current market
        status.up_token_id = market.up_token_id;
        status.down_token_id = market.down_token_id;
        
        // Copy UP orderbook
        for (const auto& [price, size] : market.up_orderbook.asks) {
            status.up_orderbook.asks.push_back({price, size});
        }
        for (const auto& [price, size] : market.up_orderbook.bids) {
            status.up_orderbook.bids.push_back({price, size});
        }
        
        // Copy DOWN orderbook
        for (const auto& [price, size] : market.down_orderbook.asks) {
            status.down_orderbook.asks.push_back({price, size});
        }
        for (const auto& [price, size] : market.down_orderbook.bids) {
            status.down_orderbook.bids.push_back({price, size});
        }
        
        // Calculate unrealized PnL if we have a position
        if (current_position_) {
            double current_bid = 0.0;
            if (current_position_->side == "UP" && !market.up_orderbook.bids.empty()) {
                current_bid = market.up_orderbook.bids[0].first;
            } else if (current_position_->side == "DOWN" && !market.down_orderbook.bids.empty()) {
                current_bid = market.down_orderbook.bids[0].first;
            }
            status.unrealized_pnl = (current_bid - current_position_->avg_cost) * current_position_->shares;
        }
    }
    
    // Calculate equity
    double position_value = 0.0;
    if (current_position_) {
        // Use current position value estimate
        position_value = current_position_->shares * current_position_->avg_cost;
    }
    status.equity = status.cash + position_value + status.unrealized_pnl;
    
    // Copy recent trades (last 100)
    size_t start_idx = trade_history_.size() > 100 ? trade_history_.size() - 100 : 0;
    for (size_t i = start_idx; i < trade_history_.size(); ++i) {
        status.recent_trades.push_back(trade_history_[i]);
    }
    
    
    // Populate current cycle
    if (current_position_) {
        status.current_cycle.active = true;
        status.current_cycle.status = "leg1_done";
        status.current_cycle.leg1_side = current_position_->side;
        status.current_cycle.leg1_price = current_position_->avg_cost;
        status.current_cycle.leg1_shares = current_position_->shares;
        status.current_cycle.total_cost = current_position_->total_cost;
    } else {
        status.current_cycle.active = false;
        status.current_cycle.status = "pending";
        // Show last completed cycle if available
        if (!last_completed_cycle_.leg1_side.empty()) {
            status.current_cycle = last_completed_cycle_;
        }
    }
    
    // Copy active hedges with updated P&L from current orderbook prices
    for (auto& hedge : active_hedges_) {
        HedgePair h = hedge;  // Copy
        
        // Update current prices from orderbook
        auto market_it = markets_.find(h.market_slug);
        if (market_it != markets_.end()) {
            const auto& market = market_it->second;
            
            // Get current bids for P&L calculation
            if (h.leg1_side == "UP") {
                h.leg1_current_bid = !market.up_orderbook.bids.empty() ? market.up_orderbook.bids[0].first : h.leg1_entry_price;
                h.leg2_current_bid = !market.down_orderbook.bids.empty() ? market.down_orderbook.bids[0].first : h.leg2_entry_price;
            } else {
                h.leg1_current_bid = !market.down_orderbook.bids.empty() ? market.down_orderbook.bids[0].first : h.leg1_entry_price;
                h.leg2_current_bid = !market.up_orderbook.bids.empty() ? market.up_orderbook.bids[0].first : h.leg2_entry_price;
            }
            
            // Calculate unrealized P&L for each leg
            h.leg1_unrealized_pnl = (h.leg1_current_bid - h.leg1_entry_price) * h.leg1_shares;
            h.leg2_unrealized_pnl = (h.leg2_current_bid - h.leg2_entry_price) * h.leg2_shares;
            
            // Current market value
            h.current_value = (h.leg1_current_bid + h.leg2_current_bid) * h.leg1_shares;
        }
        
        status.active_hedges.push_back(h);
    }
    
    // Populate cycle statistics
    status.cycle_stats.total = total_cycles_;
    status.cycle_stats.profitable = profitable_cycles_;
    status.cycle_stats.breakeven = breakeven_cycles_;
    status.cycle_stats.loss = loss_cycles_;

    return status;
}

void TradingEngine::on_orderbook_update(
    const std::string& token_id,
    OrderbookSnapshot snapshot
) {
    if (!running_) return;
    
    std::string market_to_process;
    bool found = false;
    std::string side = "";
    
    {
        std::lock_guard<std::recursive_mutex> lock(mutex_);
        
        // Find which market this token belongs to
        for (auto& [slug, market] : markets_) {
            if (market.up_token_id == token_id) {
                market.up_orderbook = std::move(snapshot);
                market.last_update = std::chrono::system_clock::now();
                market_to_process = slug;
                side = "UP";
                found = true;
                break;
            } else if (market.down_token_id == token_id) {
                market.down_orderbook = std::move(snapshot);
                market.last_update = std::chrono::system_clock::now();
                market_to_process = slug;
                side = "DOWN";
                found = true;
                break;
            }
        }
        
        // Debug: Log orderbook updates when we have an open position (throttled)
        if (found && current_position_) {
            static auto last_ob_log = std::chrono::steady_clock::now();
            auto now_ob = std::chrono::steady_clock::now();
            if (std::chrono::duration_cast<std::chrono::seconds>(now_ob - last_ob_log).count() >= 3) {
                std::cout << "[ORDERBOOK] " << side << " update received | Position: " << current_position_->side 
                          << " @ $" << std::fixed << std::setprecision(4) << current_position_->avg_cost << std::endl;
                last_ob_log = now_ob;
            }
        }
        
        // Debug: Log if token doesn't match any market (but only occasionally to avoid spam)
        // This is expected during market switch - old tokens may still arrive briefly
        if (!found && !markets_.empty()) {
            // Silently ignore - this is normal during market transitions
            // The clear_subscriptions() will stop these eventually
        }
    }
    
    // CRITICAL FIX: Process market in a separate thread to avoid blocking WebSocket
    // This allows orderbook updates to continue flowing during trade execution
    if (!market_to_process.empty()) {
        // Launch in detached thread so WebSocket can immediately return and receive more updates
        std::thread([this, market_to_process]() {
            process_market(market_to_process);
        }).detach();
    }
}

void TradingEngine::process_market(const std::string& market_slug) {
    // CRITICAL: Lock to prevent race conditions when multiple websocket messages
    // spawn parallel threads - only one thread should process trading logic at a time
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    auto it = markets_.find(market_slug);
    if (it == markets_.end()) return;
    
    const auto& market = it->second;
    
    // Track prices for dump detection
    double up_ask = get_best_ask(market.up_orderbook);
    double down_ask = get_best_ask(market.down_orderbook);
    if (up_ask > 0) dump_detector_.add_price("UP", up_ask);
    if (down_ask > 0) dump_detector_.add_price("DOWN", down_ask);
    
    // Extract START timestamp from market slug
    int64_t market_start_time = 0;
    size_t last_dash = market_slug.rfind('-');
    if (last_dash != std::string::npos) {
        try { market_start_time = std::stoll(market_slug.substr(last_dash + 1)); } catch (...) {}
    }
    auto now = std::chrono::system_clock::now();
    auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
    int secs_into_window = static_cast<int>(now_sec - market_start_time);
    int time_left = 900 - secs_into_window;
    
    // Determine if we're in the trading window for NEW entries
    bool in_entry_window = (secs_into_window >= 0 && secs_into_window <= config_.dump_window_sec);
    
    // Check if we should enter a position (ONLY during trading window)
    if (!current_position_) {
        // Skip new entries if outside trading window
        if (!in_entry_window) {
            return;  // Not in trading window for new entries
        }
        
        // THROTTLE: Only allow retries after successful entry
        if (entry_order_placed_) {
            return; // Already successfully placed an order this window
        }
        
        // RATE LIMIT: Max 1 order attempt per second to avoid spamming exchange
        static auto last_order_attempt = std::chrono::steady_clock::now();
        auto now_attempt = std::chrono::steady_clock::now();
        auto since_last_attempt = std::chrono::duration_cast<std::chrono::milliseconds>(now_attempt - last_order_attempt).count();
        if (since_last_attempt < 1000) {
            return; // Rate limit: wait at least 1 second between attempts
        }
        
        // Check cooldown - wait at least 5 seconds between cycles
        auto now_time = std::chrono::system_clock::now();
        auto since_last = std::chrono::duration_cast<std::chrono::seconds>(now_time - last_cycle_complete_time_).count();
        if (since_last < 5) {
            return; // Still in cooldown
        }
        
        // DUMP DETECTION: Don't enter if recent dump detected
        auto recent_dump = dump_detector_.detect_dump(0.15, 3); // 15% drop in 3 seconds
        if (recent_dump.detected) {
            // Only log once every 10 seconds to avoid spam
            static auto last_dump_log = std::chrono::steady_clock::now();
            auto now_dump = std::chrono::steady_clock::now();
            if (std::chrono::duration_cast<std::chrono::seconds>(now_dump - last_dump_log).count() >= 10) {
                std::cout << "[DUMP] ⚠️  Recent " << recent_dump.side 
                          << " dump detected (-" << std::fixed << std::setprecision(1) << (recent_dump.drop_pct * 100) 
                          << "% from $" << std::setprecision(2) << recent_dump.from_price 
                          << " to $" << recent_dump.to_price << "), skipping entry" << std::endl;
                last_dump_log = now_dump;
            }
            return;  // Don't catch a falling knife!
        }
        
        std::string side;
        double price;
        
        if (should_enter(market, side, price)) {
            // ════════════════════════════════════════════════════════════════
            // PRE-FLIGHT BALANCE CHECK: Ensure we can afford both legs
            // ════════════════════════════════════════════════════════════════
            // Calculate worst-case cost for both legs:
            // Leg 1: shares × entry_price
            // Leg 2: shares × (sum_target - entry_price) at worst
            // Total: shares × sum_target (e.g., 5 shares × $0.99 = $4.95)
            double max_total_cost = config_.shares * config_.sum_target;
            
            // Add small buffer for slippage/fees (2%)
            double required_balance = max_total_cost * 1.02;
            
            if (cash_ < required_balance) {
                static auto last_balance_log = std::chrono::steady_clock::now();
                auto now_log = std::chrono::steady_clock::now();
                if (std::chrono::duration_cast<std::chrono::seconds>(now_log - last_balance_log).count() >= 10) {
                    std::cout << "[ENGINE] ⚠️ INSUFFICIENT BALANCE: Need $" << std::fixed << std::setprecision(2) 
                              << required_balance << " for " << config_.shares << " shares, have $" << cash_ << std::endl;
                    add_log("warn", "ENGINE", "⚠️ Insufficient balance: need $" + std::to_string(required_balance) 
                            + " for " + std::to_string((int)config_.shares) + " shares, have $" + std::to_string(cash_));
                    last_balance_log = now_log;
                }
                return;  // Skip entry - can't afford both legs
            }
            
            // Update rate limit timestamp BEFORE attempting
            last_order_attempt = std::chrono::steady_clock::now();
            
            std::cout << "[ENGINE] 🎯 Entry condition met: " << side << " @ $" << price << std::endl;
            add_log("warn", "ENGINE", "🎯 Attempting LEG 1: " + side + " @ $" + std::to_string(price));
            
            // Execute entry trade FIRST - only throttle AFTER success!
            auto trade = execute_trade(
                market_slug,
                side,
                side == "UP" ? market.up_token_id : market.down_token_id,
                config_.shares,
                price
            );
            
            if (trade) {
                // SUCCESS! Now set throttle to prevent duplicate entries
                entry_order_placed_ = true;
                
                current_position_ = Position{
                    .market_slug = market_slug,
                    .side = side,
                    .shares = trade->shares,
                    .avg_cost = trade->price,
                    .total_cost = trade->cost,
                    .trades = {*trade}
                };
                
                // Print trade box and log
                std::ostringstream oss1;
                oss1 << std::fixed << std::setprecision(4);
                oss1 << "LEG 1 ENTRY: " << side << " x" << (int)trade->shares << " @ $" << trade->price;
                add_log("trade", "ENGINE", oss1.str());
                
                print_leg1_box(side, trade->shares, trade->price, trade->cost);
                
                // Also log to stderr for immediate visibility
                std::cerr << "[LEG1] ✅ POSITION OPENED: " << side << " x" << (int)trade->shares 
                          << " @ $" << std::fixed << std::setprecision(4) << trade->price << std::endl;
            } else {
                // FAILED - log why but DON'T set throttle, allow retry!
                std::cerr << "[ENGINE] ❌ LEG 1 FAILED - will retry on next tick" << std::endl;
                add_log("error", "ENGINE", "❌ LEG 1 FAILED: " + side + " @ $" + std::to_string(price) + " - retrying...");
            }
        }
    }
    // Check if we should hedge
    else if (current_position_->market_slug == market_slug) {
        
        // ════════════════════════════════════════════════════════════════
        // STOP-LOSS CHECK: Sell if price dropped too much (leg 2 not filled)
        // ════════════════════════════════════════════════════════════════
        if (config_.stop_loss_enabled) {
            // Get current bid for our position
            const auto& our_book = current_position_->side == "UP" ? market.up_orderbook : market.down_orderbook;
            double current_bid = get_best_bid(our_book);
            
            if (current_bid > 0) {
                double drop_pct = (current_position_->avg_cost - current_bid) / current_position_->avg_cost;
                
                if (drop_pct >= config_.stop_loss_pct) {
                    std::cout << "\n[STOP-LOSS] ═══════════════════════════════════════════════════" << std::endl;
                    std::cout << "[STOP-LOSS] 🛑 TRIGGERED! Price dropped " << std::fixed << std::setprecision(1) 
                              << (drop_pct * 100) << "% from entry" << std::endl;
                    std::cout << "[STOP-LOSS] Entry: $" << std::setprecision(2) << current_position_->avg_cost 
                              << " → Current: $" << current_bid << std::endl;
                    std::cout << "[STOP-LOSS] Selling to minimize loss (hedge unlikely at this price)..." << std::endl;
                    
                    add_log("warn", "STOP-LOSS", "Triggered at " + std::to_string((int)(drop_pct * 100)) + "% loss - selling");
                    
                    // Exit position (has its own lock)
                    exit_position();
                    return;  // Done processing this market update
                }
            }
        }
        
        // ════════════════════════════════════════════════════════════════
        // SELL-BEFORE-RESOLUTION: At T-30 seconds, if emergency hedge failed,
        // sell at market to preserve some funds (better than 50/50 gamble)
        // BUT: If we're WINNING (opposite at $1.00), let it ride!
        // ════════════════════════════════════════════════════════════════
        if (time_left <= 30 && time_left > 0) {
            // First check: Are we WINNING? (opposite side at $1.00)
            const auto& opposite_book = current_position_->side == "UP" ? market.down_orderbook : market.up_orderbook;
            double opposite_ask = get_best_ask(opposite_book);
            
            if (opposite_ask >= 0.99) {
                // We're WINNING! Don't sell - let it ride to settlement for $1.00 payout
                static std::chrono::steady_clock::time_point last_winning_ride_log;
                auto now_ride = std::chrono::steady_clock::now();
                if (std::chrono::duration_cast<std::chrono::seconds>(now_ride - last_winning_ride_log).count() >= 3) {
                    std::cout << "\n[WINNING] 🏆 " << time_left << "s left - " << current_position_->side 
                              << " is WINNING! Opposite @ $" << std::fixed << std::setprecision(2) << opposite_ask
                              << " - holding for $1.00 payout!" << std::endl;
                    add_log("success", "WINNING", "Position winning at T-" + std::to_string(time_left) + "s - holding for $1.00 payout");
                    last_winning_ride_log = now_ride;
                }
                return;  // Don't sell - we're winning!
            }
            
            // Get current bid for our position
            const auto& our_book = current_position_->side == "UP" ? market.up_orderbook : market.down_orderbook;
            double current_bid = get_best_bid(our_book);
            
            if (current_bid > 0) {
                std::cout << "\n[EMERGENCY SELL] ═══════════════════════════════════════════════════" << std::endl;
                std::cout << "[EMERGENCY SELL] ⏰ ONLY " << time_left << "s LEFT - Emergency hedge failed!" << std::endl;
                std::cout << "[EMERGENCY SELL] Selling at market to preserve funds (avoid 50/50 gamble)" << std::endl;
                std::cout << "[EMERGENCY SELL] Position: " << current_position_->side << " @ $" << std::fixed << std::setprecision(4) 
                          << current_position_->avg_cost << std::endl;
                std::cout << "[EMERGENCY SELL] Best bid: $" << current_bid << std::endl;
                
                double expected_loss = (current_position_->avg_cost - current_bid) * current_position_->shares;
                std::cout << "[EMERGENCY SELL] Expected loss: $" << std::setprecision(2) << expected_loss 
                          << " (vs potential total loss at resolution)" << std::endl;
                
                add_log("warn", "EMERGENCY", "Emergency hedge failed - selling at T-" + std::to_string(time_left) + "s");
                
                // Use exit_position() which handles the SELL logic
                double actual_proceeds = exit_position();
                
                if (actual_proceeds > 0) {
                    std::cout << "[EMERGENCY SELL] ✅ SOLD! Proceeds: $" << std::setprecision(2) << actual_proceeds << std::endl;
                }
                
                return;  // Done processing (exit_position clears the position)
            }
        }
        
        double hedge_price;
        std::string opposite_side = current_position_->side == "UP" ? "DOWN" : "UP";
        
        // Debug: Check hedge conditions every time
        const auto& opposite_book = current_position_->side == "UP" ? market.down_orderbook : market.up_orderbook;
        double opposite_ask = get_best_ask(opposite_book);
        double sum = current_position_->avg_cost + opposite_ask;
        
        // ═══════════════════════════════════════════════════════════════════════
        // PROFIT TAKING: If LEG 1 is in HUGE profit, sell it instead of hedging
        // ═══════════════════════════════════════════════════════════════════════
        const auto& our_book = current_position_->side == "UP" ? market.up_orderbook : market.down_orderbook;
        double our_bid = get_best_bid(our_book);
        double profit_per_share = our_bid - current_position_->avg_cost;
        double profit_pct = (profit_per_share / current_position_->avg_cost) * 100.0;
        
        // Take profit if position has gained 50%+ (e.g., bought at $0.30, now bid is $0.45+)
        const double PROFIT_TAKE_THRESHOLD = 50.0;  // 50% gain triggers sell
        
        if (profit_pct >= PROFIT_TAKE_THRESHOLD && our_bid > 0.10) {  // Also check bid > $0.10 to avoid dust
            static auto last_profit_log = std::chrono::steady_clock::now();
            auto now_profit = std::chrono::steady_clock::now();
            
            if (std::chrono::duration_cast<std::chrono::milliseconds>(now_profit - last_profit_log).count() >= 500) {
                std::cout << "\n[PROFIT] ══════════════════════════════════════════════════" << std::endl;
                std::cout << "[PROFIT] 🚀 HUGE PROFIT DETECTED - Taking profit instead of hedging!" << std::endl;
                std::cout << "[PROFIT] Entry: $" << std::fixed << std::setprecision(4) << current_position_->avg_cost 
                          << " → Bid: $" << our_bid << " (+" << std::setprecision(1) << profit_pct << "%)" << std::endl;
                
                double expected_profit = profit_per_share * current_position_->shares;
                std::cout << "[PROFIT] Expected profit: $" << std::setprecision(2) << expected_profit 
                          << " on " << current_position_->shares << " shares" << std::endl;
                
                add_log("warn", "PROFIT", "Taking " + std::to_string((int)profit_pct) + "% profit - selling " 
                        + current_position_->side + " @ $" + std::to_string(our_bid));
                
                // Store total cost before exit_position clears it
                double entry_cost = current_position_->total_cost;
                
                // Sell the position
                double actual_proceeds = exit_position();
                
                if (actual_proceeds > 0) {
                    double actual_profit = actual_proceeds - entry_cost;
                    std::cout << "[PROFIT] ✅ SOLD! Proceeds: $" << std::setprecision(2) << actual_proceeds 
                              << " | Profit: $" << actual_profit << std::endl;
                    std::cout << "[PROFIT] ══════════════════════════════════════════════════\n" << std::endl;
                    
                    add_log("info", "PROFIT", "Position closed with $" + std::to_string(actual_profit) + " profit");
                }
                
                last_profit_log = now_profit;
                return;  // Skip hedge - we took profit instead!
            }
        }
        
        // Log hedge checking (throttled to avoid spam)
        static auto last_hedge_log = std::chrono::steady_clock::now();
        auto now_hedge = std::chrono::steady_clock::now();
        if (std::chrono::duration_cast<std::chrono::seconds>(now_hedge - last_hedge_log).count() >= 2) {
            std::cout << "[HEDGE CHECK] Position: " << current_position_->side << " @ $" << std::fixed << std::setprecision(4) << current_position_->avg_cost
                      << " | " << opposite_side << " ask: $" << opposite_ask 
                      << " | Sum: $" << sum << (sum <= 1.00 ? " ✓ READY" : " ✗ WAITING") << std::endl;
            last_hedge_log = now_hedge;
        }
        
        if (should_hedge(*current_position_, market, hedge_price)) {
            // CRITICAL: Double-check we still have a position to hedge (race condition protection)
            // This should never trigger if mutex is working, but belt-and-suspenders safety
            if (!current_position_) {
                std::cout << "[HEDGE] ⚠️ Position already cleared - skipping duplicate hedge" << std::endl;
                return;
            }
            
            // CRITICAL: Use static flag to prevent duplicate hedges within 500ms
            // This catches any race conditions even if mutex fails
            static std::chrono::steady_clock::time_point last_hedge_execution;
            auto now_exec = std::chrono::steady_clock::now();
            auto since_last_hedge = std::chrono::duration_cast<std::chrono::milliseconds>(now_exec - last_hedge_execution).count();
            if (since_last_hedge < 500) {
                std::cout << "[HEDGE] ⚠️ Duplicate hedge blocked (" << since_last_hedge << "ms since last)" << std::endl;
                return;
            }
            last_hedge_execution = now_exec;
            
            std::cout << "\n[HEDGE] ═══════════════════════════════════════════════════" << std::endl;
            std::cout << "[HEDGE] 🎯 HEDGE CONDITIONS MET - Executing LEG 2!" << std::endl;
            add_log("warn", "HEDGE", "Executing LEG 2: " + opposite_side + " @ $" + std::to_string(hedge_price));
            
            // Clear position IMMEDIATELY before executing trade to prevent any race conditions
            // Store values we need before clearing
            std::string pos_side = current_position_->side;
            double pos_avg_cost = current_position_->avg_cost;
            double pos_shares = current_position_->shares;
            double pos_total_cost = current_position_->total_cost;
            
            // Clear position NOW - no other thread can hedge after this
            current_position_.reset();
            
            // Calculate P&L BEFORE executing trade (since position is cleared)
            double profit = (1.0 - pos_avg_cost - hedge_price) * pos_shares;
            double sum = pos_avg_cost + hedge_price;
            
            // Execute hedge trade - EXPLICITLY pass leg=2 since position is already cleared
            auto trade = execute_trade(
                market_slug,
                opposite_side,
                opposite_side == "UP" ? market.up_token_id : market.down_token_id,
                pos_shares,
                hedge_price,
                2,  // LEG 2 - position already cleared, must specify explicitly
                profit  // Pass pre-calculated P&L since position is cleared
            );
            
            if (trade) {
                
                // Print trade box and log
                std::ostringstream oss2;
                oss2 << std::fixed << std::setprecision(4);
                oss2 << "LEG 2 HEDGE: " << opposite_side << " @ $" << hedge_price << " | Sum: $" << sum;
                add_log("trade", "ENGINE", oss2.str());
                
                print_leg2_box(pos_side, pos_avg_cost, opposite_side, hedge_price, sum);
                
                // Create and store hedge pair for real-time P&L tracking
                HedgePair hedge;
                hedge.id = "hedge_" + std::to_string(std::chrono::system_clock::now().time_since_epoch().count());
                hedge.market_slug = market_slug;
                hedge.leg1_side = pos_side;
                hedge.leg1_token_id = pos_side == "UP" ? market.up_token_id : market.down_token_id;
                hedge.leg1_shares = pos_shares;
                hedge.leg1_entry_price = pos_avg_cost;
                hedge.leg2_side = opposite_side;
                hedge.leg2_token_id = opposite_side == "UP" ? market.up_token_id : market.down_token_id;
                hedge.leg2_shares = pos_shares;
                hedge.leg2_entry_price = hedge_price;
                hedge.total_cost = pos_total_cost + trade->cost;
                hedge.sum_at_entry = sum;
                hedge.guaranteed_profit = profit;
                hedge.created_at = std::chrono::system_clock::now();
                hedge.resolved = false;
                
                active_hedges_.push_back(hedge);
                
                // Track cycle statistics
                total_cycles_++;
                if (profit > 0.001) {  // Profitable (> $0.001)
                    profitable_cycles_++;
                } else if (profit < -0.001) {  // Loss (< -$0.001)
                    loss_cycles_++;
                } else {  // Breakeven (-$0.001 to +$0.001)
                    breakeven_cycles_++;
                }
                
                std::cout << "[HEDGE] 📊 Added to active hedges (total: " << active_hedges_.size() << ")" << std::endl;
                std::cout << "[STATS] 📈 Cycles: " << total_cycles_ << " total | " 
                          << profitable_cycles_ << " profitable | "
                          << breakeven_cycles_ << " breakeven | "
                          << loss_cycles_ << " loss" << std::endl;
                
                // Save completed cycle for display (position already cleared above)
                last_completed_cycle_.active = false;
                last_completed_cycle_.status = "complete";
                last_completed_cycle_.leg1_side = pos_side;
                last_completed_cycle_.leg1_price = pos_avg_cost;
                last_completed_cycle_.leg1_shares = pos_shares;
                last_completed_cycle_.leg2_side = opposite_side;
                last_completed_cycle_.leg2_price = hedge_price;
                last_completed_cycle_.leg2_shares = pos_shares;
                last_completed_cycle_.total_cost = pos_total_cost + trade->cost;
                last_completed_cycle_.pnl = profit;
                last_cycle_complete_time_ = std::chrono::system_clock::now();
            } else {
                // Trade failed - restore position so we can retry
                std::cout << "[HEDGE] ⚠️ Trade execution failed - restoring position for retry" << std::endl;
                current_position_ = Position{
                    .market_slug = market_slug,
                    .side = pos_side,
                    .shares = pos_shares,
                    .avg_cost = pos_avg_cost,
                    .total_cost = pos_total_cost,
                    .trades = {}
                };
            }
        }
    }
}

bool TradingEngine::should_enter(
    const MarketState& market,
    std::string& side_out,
    double& price_out
) {
    double up_ask = get_best_ask(market.up_orderbook);
    double down_ask = get_best_ask(market.down_orderbook);
    
    // Safety check: Ensure prices are valid (not NaN, not negative, not infinity)
    if (up_ask <= 0.0 || up_ask > 1.0 || std::isnan(up_ask) || std::isinf(up_ask)) {
        up_ask = 1.0;  // Invalid price, set to max
    }
    if (down_ask <= 0.0 || down_ask > 1.0 || std::isnan(down_ask) || std::isinf(down_ask)) {
        down_ask = 1.0;  // Invalid price, set to max
    }
    
    // Check if either side dropped below threshold (0.36)
    if (up_ask < config_.move) {
        side_out = "UP";
        price_out = up_ask;
        return true;
    }
    
    if (down_ask < config_.move) {
        side_out = "DOWN";
        price_out = down_ask;
        return true;
    }
    
    return false;
}

bool TradingEngine::should_hedge(
    const Position& pos,
    const MarketState& market,
    double& price_out
) {
    // Get opposite side ask
    const auto& opposite_book = pos.side == "UP" ? 
        market.down_orderbook : market.up_orderbook;
    
    double opposite_ask = get_best_ask(opposite_book);
    
    // CRITICAL: If opposite side is at $1.00 (or very close), DON'T HEDGE!
    // This means OUR side is WINNING and about to pay $1.00
    // Hedging at $1.00 would GUARANTEE a loss
    if (opposite_ask >= 0.99) {
        static std::chrono::steady_clock::time_point last_winning_log;
        auto now_win = std::chrono::steady_clock::now();
        if (std::chrono::duration_cast<std::chrono::seconds>(now_win - last_winning_log).count() >= 5) {
            std::cout << "[WINNING] 🏆 Position " << pos.side << " is WINNING! Opposite @ $" 
                      << std::fixed << std::setprecision(2) << opposite_ask 
                      << " - holding for $1.00 payout" << std::endl;
            last_winning_log = now_win;
        }
        return false;  // Don't hedge - let the winning position ride!
    }
    
    // Calculate total cost if we hedge now
    double sum = pos.avg_cost + opposite_ask;
    
    // Calculate time left in window
    auto now = std::chrono::system_clock::now();
    auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
    int secs_into_window = now_sec % 900;
    int time_left = 900 - secs_into_window;
    
    // TIERED EMERGENCY HEDGE SYSTEM
    // Gradually accept worse hedges as time runs out to avoid total loss
    double effective_target = config_.sum_target;
    std::string tier_name = "";
    
    if (time_left <= 600 && time_left > 540) {
        // TIER 1: 10 min - accept up to 10% loss
        effective_target = 1.10;
        tier_name = "TIER 1";
    } else if (time_left <= 540 && time_left > 480) {
        // TIER 2: 9 min - accept up to 20% loss
        effective_target = 1.20;
        tier_name = "TIER 2";
    } else if (time_left <= 480 && time_left > 0) {
        // TIER 3: 8 min - accept up to 25% loss (desperate mode)
        effective_target = 1.25;
        tier_name = "TIER 3 🚨";
    }
    
    if (!tier_name.empty()) {
        static auto last_emergency_log = std::chrono::steady_clock::now();
        auto now_log = std::chrono::steady_clock::now();
        if (std::chrono::duration_cast<std::chrono::seconds>(now_log - last_emergency_log).count() >= 5) {
            std::cout << "[EMERGENCY] ⚠️ " << tier_name << ": " << time_left << "s left - accepting sum <= $" 
                      << std::fixed << std::setprecision(2) << effective_target << std::endl;
            last_emergency_log = now_log;
        }
    }
    
    // Only hedge when sum <= effective target
    if (sum <= effective_target) {
        price_out = opposite_ask;
        if (effective_target > config_.sum_target) {
            add_log("warn", "EMERGENCY", "Emergency hedge at sum=$" + std::to_string(sum) + " (breakeven mode)");
        }
        return true;
    }
    
    return false;
}

// ============ SHARED TRADE STORAGE HELPER ============
// Handles cycle management, DB writes, cash updates, and PnL calculation
void TradingEngine::store_trade_and_update_state(Trade& trade, std::optional<double> pre_calculated_pnl) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    // If leg 1, start a new cycle
    if (trade.leg == 1) {
        current_cycle_id_ = generate_cycle_id();
        current_cycle_start_time_ = trade.timestamp;
        leg1_trade_id_ = trade.id;
    }
    
    trade_history_.push_back(trade);
    
    // Update cash balance
    cash_ -= trade.cost;
    
    // If this is leg 2 (hedge), update realized PnL
    double profit = 0.0;
    if (trade.leg == 2) {
        // Use pre-calculated P&L if provided (for hedges where position was already cleared)
        // Otherwise calculate from current_position_ if available
        if (pre_calculated_pnl.has_value()) {
            profit = pre_calculated_pnl.value();
        } else if (current_position_) {
            profit = (1.0 - current_position_->avg_cost - trade.price) * trade.shares;
        }
        
        realized_pnl_ += profit;
        trade.pnl = profit;
        cash_ += trade.shares; // Settlement payout
    }
    
    // Queue for async database write (ONLY save LIVE trades)
    if (async_writer_ && trade.is_live) {
        poly::TradeRecord record{
            .id = trade.id,
            .market_slug = trade.market_slug,
            .leg = trade.leg,
            .side = trade.side,
            .token_id = trade.token_id,
            .shares = trade.shares,
            .price = trade.price,
            .cost = trade.cost,
            .fee = 0.0,
            .timestamp = std::chrono::duration_cast<std::chrono::seconds>(trade.timestamp.time_since_epoch()).count(),
            .cycle_id = current_cycle_id_,
            .pnl = (trade.leg == 2) ? std::optional<double>(profit) : std::nullopt
        };
        async_writer_->queue_trade(record);
        
        // Save cycle to DB if leg 1
        if (trade.leg == 1) {
            save_cycle_to_db(false);
        }
        
        // Complete cycle in DB if leg 2
        if (trade.leg == 2) {
            save_cycle_to_db(true);
            current_cycle_id_ = "";
            leg1_trade_id_ = "";
        }
    }
}

std::optional<Trade> TradingEngine::execute_trade(
    const std::string& market_slug,
    const std::string& side,
    const std::string& token_id,
    double shares,
    double price,
    int leg_override,
    std::optional<double> pre_calculated_pnl
) {
    // Route to appropriate trade execution method
    if (trading_mode_ == TradingMode::LIVE && polymarket_client_) {
        return execute_live_trade(market_slug, side, token_id, shares, price, leg_override, pre_calculated_pnl);
    } else {
        return execute_paper_trade(market_slug, side, token_id, shares, price, leg_override, pre_calculated_pnl);
    }
}

std::optional<Trade> TradingEngine::execute_paper_trade(
    const std::string& market_slug,
    const std::string& side,
    const std::string& token_id,
    double shares,
    double price,
    int leg_override,
    std::optional<double> pre_calculated_pnl
) {
    // Use explicit leg if provided, otherwise auto-detect from position state
    int leg = (leg_override > 0) ? leg_override : (current_position_ ? 2 : 1);
    
    Trade trade{
        .id = "paper_" + std::to_string(
            std::chrono::system_clock::now().time_since_epoch().count()
        ),
        .market_slug = market_slug,
        .leg = leg,
        .side = side,
        .token_id = token_id,
        .shares = shares,
        .price = price,
        .cost = shares * price,
        .fee = 0.0,
        .pnl = pre_calculated_pnl.value_or(0.0),
        .is_live = false,
        .timestamp = std::chrono::system_clock::now()
    };
    
    // Use shared helper for trade storage
    store_trade_and_update_state(trade, pre_calculated_pnl);
    
    return trade;
}

std::optional<Trade> TradingEngine::execute_live_trade(
    const std::string& market_slug,
    const std::string& side,
    const std::string& token_id,
    double shares,
    double price,
    int leg_override,
    std::optional<double> pre_calculated_pnl
) {
    if (!polymarket_client_) {
        std::cerr << "[LIVE] ✗ No Polymarket client configured!" << std::endl;
        add_log("error", "LIVE", "No Polymarket client configured");
        return std::nullopt;
    }
    
    // Use explicit leg if provided, otherwise auto-detect from position state
    int leg = (leg_override > 0) ? leg_override : (current_position_ ? 2 : 1);
    std::string order_type = "GTC";  // ALWAYS use GTC - will fill when counterparty available
    
    std::cerr << "[LIVE-DEBUG] Starting order: LEG " << leg << " " << side << " x" << shares << " @ $" << price << std::endl;
    add_log("warn", "LIVE", side + " x" + std::to_string((int)shares) + " @ $" + std::to_string(price) + " [GTC]");
    
    // Use GTC for both legs - orders sit in orderbook until filled
    // This avoids constant rejections from FOK when liquidity is thin
    auto result = polymarket_client_->place_order_native(token_id, "BUY", shares, price, order_type);
    
    std::cerr << "[LIVE-DEBUG] Order result: success=" << result.success << " order_id=" << result.order_id << std::endl;
    
    if (!result.success) {
        std::cerr << "[LIVE] ✗ Order failed (" << order_type << "): " << result.error << std::endl;
        add_log("error", "LIVE", "Order failed (" + order_type + "): " + result.error);
        return std::nullopt;
    }
    
    // CRITICAL: Check for partial fills
    double actual_filled = result.filled_amount;
    if (actual_filled <= 0) {
        // If API didn't return filled amount, assume full fill but warn
        actual_filled = shares;
    }
    
    bool is_partial_fill = (actual_filled < shares * 0.99);  // Allow 1% tolerance
    if (is_partial_fill) {
        double fill_pct = (actual_filled / shares) * 100.0;
        std::cerr << "[LIVE] ⚠️ PARTIAL FILL DETECTED: " << std::fixed << std::setprecision(0) 
                  << actual_filled << "/" << shares << " shares (" << std::setprecision(1) << fill_pct << "%)" << std::endl;
        add_log("warn", "LIVE", "PARTIAL FILL: " + std::to_string((int)actual_filled) + "/" + 
                std::to_string((int)shares) + " shares filled");
        
        if (leg == 2) {
            std::cerr << "[LIVE] 🚨 HEDGE INCOMPLETE! Only " << actual_filled << " shares hedged, " 
                      << (shares - actual_filled) << " shares still in open order!" << std::endl;
            add_log("error", "LIVE", "HEDGE INCOMPLETE - position at risk!");
        }
    }
    
    // Use actual filled amount for the trade record
    double effective_shares = is_partial_fill ? actual_filled : shares;
    
    Trade trade{
        .id = result.order_id.empty() ? ("live_" + std::to_string(
            std::chrono::system_clock::now().time_since_epoch().count()
        )) : result.order_id,
        .market_slug = market_slug,
        .leg = leg,
        .side = side,
        .token_id = token_id,
        .shares = effective_shares,
        .price = result.price > 0 ? result.price : price,
        .cost = effective_shares * (result.price > 0 ? result.price : price),
        .fee = 0.0,
        .pnl = pre_calculated_pnl.value_or(0.0),
        .is_live = true,
        .timestamp = std::chrono::system_clock::now()
    };
    
    std::cerr << "[LIVE-DEBUG] Trade created, calling store_trade_and_update_state..." << std::endl;
    
    // Use shared helper for trade storage (wrap in try-catch to prevent exceptions from breaking return)
    try {
        store_trade_and_update_state(trade, pre_calculated_pnl);
        std::cerr << "[LIVE-DEBUG] store_trade_and_update_state completed successfully" << std::endl;
    } catch (const std::exception& e) {
        std::cerr << "[LIVE-DEBUG] EXCEPTION in store_trade_and_update_state: " << e.what() << std::endl;
        // Don't return nullopt - the trade WAS placed, just DB save failed
    }
    
    std::cout << "[LIVE] ✓ Order placed: " << trade.id << std::endl;
    add_log("info", "LIVE", "Order confirmed: " + trade.id);
    
    std::cerr << "[LIVE-DEBUG] Returning trade successfully" << std::endl;
    return trade;
}

double TradingEngine::get_best_bid(const OrderbookSnapshot& book) const {
    if (book.bids.empty()) return 0.0;
    // Best bid is the HIGHEST price in the bids (buyers want highest to fill first)
    double max_bid = book.bids[0].first;
    for (const auto& level : book.bids) {
        if (level.first > max_bid) max_bid = level.first;
    }
    return max_bid;
}

double TradingEngine::get_best_ask(const OrderbookSnapshot& book) const {
    if (book.asks.empty()) return 1.0;
    // Best ask is the LOWEST price in the asks (sellers want lowest to fill first)
    double min_ask = book.asks[0].first;
    for (const auto& level : book.asks) {
        if (level.first < min_ask) min_ask = level.first;
    }
    return min_ask;
}

// ============ POSITION EXIT ============

bool TradingEngine::has_open_position() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return current_position_.has_value();
}

double TradingEngine::exit_position() {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (!current_position_) {
        std::cout << "[EXIT] ⚠️  No open position to exit" << std::endl;
        add_log("warn", "EXIT", "No open position to exit");
        return 0.0;
    }
    
    if (!polymarket_client_) {
        std::cout << "[EXIT] ❌ No Polymarket client - cannot sell in paper mode" << std::endl;
        add_log("error", "EXIT", "Cannot sell - no Polymarket client");
        return 0.0;
    }
    
    // Get best bid for our position
    auto it = markets_.find(current_position_->market_slug);
    if (it == markets_.end()) {
        std::cout << "[EXIT] ❌ Market not found: " << current_position_->market_slug << std::endl;
        add_log("error", "EXIT", "Market not found for exit");
        return 0.0;
    }
    
    const auto& market = it->second;
    const auto& orderbook = current_position_->side == "UP" ? market.up_orderbook : market.down_orderbook;
    double best_bid = get_best_bid(orderbook);
    
    if (best_bid <= 0) {
        std::cout << "[EXIT] ❌ No bids available - cannot sell!" << std::endl;
        add_log("error", "EXIT", "No bids available");
        return 0.0;
    }
    
    std::cout << "\n[EXIT] ═══════════════════════════════════════════════════" << std::endl;
    std::cout << "[EXIT] 🔴 EXITING POSITION - Selling to minimize loss" << std::endl;
    std::cout << "[EXIT] Side: " << current_position_->side << std::endl;
    std::cout << "[EXIT] Shares: " << current_position_->shares << std::endl;
    std::cout << "[EXIT] Entry cost: $" << std::fixed << std::setprecision(2) << current_position_->avg_cost << std::endl;
    std::cout << "[EXIT] Selling at: $" << std::fixed << std::setprecision(2) << best_bid << std::endl;
    
    // Get the token ID for selling
    const std::string& token_id = current_position_->side == "UP" ? market.up_token_id : market.down_token_id;
    
    // Place SELL order at best bid (FOK for immediate execution)
    auto start = std::chrono::steady_clock::now();
    auto result = polymarket_client_->place_order_native(token_id, "SELL", current_position_->shares, best_bid, "FOK");
    auto end = std::chrono::steady_clock::now();
    auto duration_ms = std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count();
    
    if (!result.success) {
        std::cout << "[EXIT] ❌ SELL FAILED: " << result.error << " [" << duration_ms << "ms]" << std::endl;
        add_log("error", "EXIT", "SELL failed: " + result.error);
        
        // Try again with GTC at slightly lower price (more likely to fill)
        double lower_price = best_bid - 0.01;
        std::cout << "[EXIT] 🔄 Retrying at $" << std::fixed << std::setprecision(2) << lower_price << " (GTC)..." << std::endl;
        
        start = std::chrono::steady_clock::now();
        result = polymarket_client_->place_order_native(token_id, "SELL", current_position_->shares, lower_price, "GTC");
        end = std::chrono::steady_clock::now();
        duration_ms = std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count();
        
        if (!result.success) {
            std::cout << "[EXIT] ❌ SELL RETRY FAILED: " << result.error << " [" << duration_ms << "ms]" << std::endl;
            add_log("error", "EXIT", "SELL retry failed: " + result.error);
            std::cout << "[EXIT] ═══════════════════════════════════════════════════\n" << std::endl;
            return 0.0;
        }
    }
    
    // Calculate actual loss
    double sale_price = result.price > 0 ? result.price : best_bid;
    double sale_proceeds = current_position_->shares * sale_price;
    double loss = current_position_->total_cost - sale_proceeds;
    
    std::cout << "[EXIT] ✅ SOLD @ $" << std::fixed << std::setprecision(2) << sale_price << " [" << duration_ms << "ms]" << std::endl;
    std::cout << "[EXIT] Sale proceeds: $" << std::fixed << std::setprecision(2) << sale_proceeds << std::endl;
    std::cout << "[EXIT] Loss: -$" << std::fixed << std::setprecision(2) << loss << std::endl;
    std::cout << "[EXIT] (Saved $" << std::fixed << std::setprecision(2) << (current_position_->total_cost - loss) << " vs abandoning!)" << std::endl;
    
    add_log("warn", "EXIT", "SOLD " + std::to_string((int)current_position_->shares) + " @ $" + 
            std::to_string(sale_price) + " | Loss: -$" + std::to_string(loss));
    
    // Update cash and PnL
    cash_ += sale_proceeds;
    realized_pnl_ -= loss;
    
    // Record as exited cycle
    last_completed_cycle_.active = false;
    last_completed_cycle_.status = "exited";
    last_completed_cycle_.leg1_side = current_position_->side;
    last_completed_cycle_.leg1_price = current_position_->avg_cost;
    last_completed_cycle_.leg1_shares = current_position_->shares;
    last_completed_cycle_.leg2_side = "SELL";
    last_completed_cycle_.leg2_price = sale_price;
    last_completed_cycle_.leg2_shares = current_position_->shares;
    last_completed_cycle_.total_cost = current_position_->total_cost;
    last_completed_cycle_.pnl = -loss;
    
    // Clear position
    current_position_.reset();
    
    std::cout << "[EXIT] Cash: $" << std::fixed << std::setprecision(2) << cash_ << std::endl;
    std::cout << "[EXIT] Total P&L: $" << std::fixed << std::setprecision(2) << realized_pnl_ << std::endl;
    std::cout << "[EXIT] ═══════════════════════════════════════════════════\n" << std::endl;
    
    return sale_price;
}

// Config setters
void TradingEngine::set_entry_threshold(double value) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.move = value;
    config_.entry_threshold = value;
    std::cout << "[CONFIG] Entry threshold set to $" << std::fixed << std::setprecision(2) << value << std::endl;
}

void TradingEngine::set_shares(int value) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.shares = value;
    std::cout << "[CONFIG] Shares set to " << value << std::endl;
}

void TradingEngine::set_sum_target(double value) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.sum_target = value;
    std::cout << "[CONFIG] Sum target set to $" << std::fixed << std::setprecision(2) << value << std::endl;
}

void TradingEngine::set_dca_enabled(bool value) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.dca_enabled = value;
    std::cout << "[CONFIG] DCA " << (value ? "ENABLED" : "DISABLED") << std::endl;
}

void TradingEngine::set_trading_window(int seconds) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.dump_window_sec = seconds;
    std::cout << "[CONFIG] Trading window set to " << seconds << "s" << std::endl;
}

void TradingEngine::set_stop_loss(double pct) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.stop_loss_pct = pct;
    std::cout << "[CONFIG] Stop-loss set to " << std::fixed << std::setprecision(0) << (pct * 100) << "%" << std::endl;
}

void TradingEngine::set_stop_loss_enabled(bool val) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.stop_loss_enabled = val;
    std::cout << "[CONFIG] Stop-loss " << (val ? "ENABLED" : "DISABLED") << std::endl;
}

void TradingEngine::set_max_cycles(int cycles) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_.max_cycles_per_window = cycles;
    std::cout << "[CONFIG] Max cycles per window set to " << cycles << std::endl;
}

Config TradingEngine::get_config() const {
    // Non-blocking: return cached config if mutex is busy
    std::unique_lock<std::recursive_mutex> lock(mutex_, std::defer_lock);
    if (!lock.try_lock()) {
        // Return cached config (may be slightly stale but won't block API)
        return config_;  // Config struct is read atomically, safe to read without lock
    }
    return config_;
}


void TradingEngine::set_async_writer(AsyncTradeWriter* writer) {
    async_writer_ = writer;
}

bool TradingEngine::restore_position_from_db(Database& db) {
    // Check for incomplete position (leg 1 without leg 2)
    auto incomplete_trade = db.get_last_incomplete_position();
    
    if (!incomplete_trade) {
        std::cout << "[RESTORE] No incomplete positions found" << std::endl;
        return false;
    }
    
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    // Check if the incomplete position's market has already switched
    // If the market switched, the position is from an old window and should be abandoned
    if (active_market_slug_ != incomplete_trade->market_slug && !active_market_slug_.empty()) {
        std::cout << "[RESTORE] ⚠️  Incomplete position is from old market (" 
                  << incomplete_trade->market_slug << ") - current market is " 
                  << active_market_slug_ << " - abandoning" << std::endl;
        realized_pnl_ -= incomplete_trade->cost;  // Record the loss
        return false;
    }
    
    // Restore the position
    current_position_ = Position{
        .market_slug = incomplete_trade->market_slug,
        .side = incomplete_trade->side,
        .shares = incomplete_trade->shares,
        .avg_cost = incomplete_trade->price,
        .total_cost = incomplete_trade->cost,
        .trades = {}
    };
    
    std::cout << "\n[RESTORE] ════════════════════════════════════════" << std::endl;
    std::cout << "[RESTORE] ⚠️  RESTORED INCOMPLETE POSITION FROM DB!" << std::endl;
    std::cout << "[RESTORE] " << incomplete_trade->side << " x" << incomplete_trade->shares 
              << " @ $" << incomplete_trade->price << std::endl;
    std::cout << "[RESTORE] Market: " << incomplete_trade->market_slug << std::endl;
    std::cout << "[RESTORE] 🎯 Will try to hedge this position" << std::endl;
    std::cout << "[RESTORE] ════════════════════════════════════════\n" << std::endl;
    
    add_log("warn", "RESTORE", "⚠️ Restored incomplete position: " + incomplete_trade->side 
            + " x" + std::to_string((int)incomplete_trade->shares) 
            + " @ $" + std::to_string(incomplete_trade->price));
    
    // Set the active market slug to match the restored position
    active_market_slug_ = incomplete_trade->market_slug;
    
    return true;
}

// ============ TRADING MODE CONTROL ============

bool TradingEngine::set_trading_mode(TradingMode mode) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (mode == TradingMode::LIVE) {
        // Check if live trading is available
        const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
        if (!pk || std::strlen(pk) == 0) {
            std::cerr << "[MODE] Cannot enable LIVE trading: No private key configured" << std::endl;
            add_log("error", "MODE", "Cannot enable LIVE trading: No private key configured");
            return false;
        }
        
        trading_mode_ = TradingMode::LIVE;
        std::cout << "[MODE] 🔴 LIVE TRADING ENABLED - Real money trades!" << std::endl;
        add_log("warn", "MODE", "🔴 LIVE TRADING ENABLED - Real money trades!");
        
        // Refresh balance from Polymarket
        if (polymarket_client_) {
            auto balance = polymarket_client_->get_balance();
            if (balance.success) {
                cash_ = balance.balance;
                std::cout << "[MODE] Balance synced: $" << cash_ << " USDC" << std::endl;
                add_log("info", "MODE", "Balance synced: $" + std::to_string(cash_) + " USDC");
            }
        }
    } else {
        trading_mode_ = TradingMode::PAPER;
        std::cout << "[MODE] 📝 Paper trading mode enabled" << std::endl;
        add_log("info", "MODE", "📝 Paper trading mode enabled");
    }
    
    return true;
}

TradingMode TradingEngine::get_trading_mode() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return trading_mode_;
}

std::string TradingEngine::get_trading_mode_string() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return (trading_mode_ == TradingMode::LIVE) ? "LIVE" : "PAPER";
}

bool TradingEngine::is_live_trading_available() const {
    const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
    return (pk != nullptr && std::strlen(pk) > 0);
}

void TradingEngine::set_polymarket_client(std::shared_ptr<PolymarketClient> client) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    polymarket_client_ = client;
    std::cout << "[ENGINE] Polymarket client configured" << std::endl;
    
    // If starting in LIVE mode, sync the real wallet balance
    if (trading_mode_ == TradingMode::LIVE && client) {
        auto balance = client->get_balance();
        if (balance.success) {
            cash_ = balance.balance;
            std::cout << "[ENGINE] 💰 LIVE balance synced: $" << std::fixed << std::setprecision(2) << cash_ << " USDC" << std::endl;
            add_log("info", "ENGINE", "LIVE balance synced: $" + std::to_string(cash_) + " USDC");
        } else {
            std::cerr << "[ENGINE] ⚠️ Failed to sync balance: " << balance.error << std::endl;
        }
    }
}

std::pair<bool, std::string> TradingEngine::test_place_order() {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (!polymarket_client_) {
        return {false, "No Polymarket client configured"};
    }
    
    // Get active market token
    std::string token_id;
    for (const auto& [slug, market] : markets_) {
        if (!market.up_token_id.empty()) {
            token_id = market.up_token_id;
            break;
        }
    }
    
    if (token_id.empty()) {
        return {false, "No active market with tokens"};
    }
    
    std::cout << "[TEST] Placing test order: 5 shares at $0.01" << std::endl;
    auto result = polymarket_client_->place_order_native(token_id, "BUY", 5.0, 0.01);
    
    if (result.success) {
        return {true, "Order ID: " + result.order_id + " Status: " + result.status};
    } else {
        return {false, result.error};
    }
}

void TradingEngine::refresh_balance() {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (!polymarket_client_) {
        std::cerr << "[ENGINE] Cannot refresh balance: No Polymarket client" << std::endl;
        return;
    }
    
    auto balance = polymarket_client_->get_balance();
    if (balance.success) {
        cash_ = balance.balance;
        std::cout << "[ENGINE] Balance refreshed: $" << cash_ << " USDC" << std::endl;
        add_log("info", "WALLET", "Balance: $" + std::to_string(cash_) + " USDC");
    } else {
        std::cerr << "[ENGINE] Failed to refresh balance: " << balance.error << std::endl;
        add_log("error", "WALLET", "Failed to refresh balance: " + balance.error);
    }
}

void TradingEngine::set_cash(double amount) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    cash_ = amount;
    std::cout << "[ENGINE] Cash set to $" << amount << std::endl;
}

void TradingEngine::reset_paper_trading() {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    // Reset to paper mode
    trading_mode_ = TradingMode::PAPER;
    
    // Reset portfolio
    cash_ = 1000.0;
    realized_pnl_ = 0.0;
    current_position_.reset();
    trade_history_.clear();
    last_completed_cycle_ = CycleStatus{};
    
    std::cout << "[ENGINE] Paper trading reset - Cash: $1000" << std::endl;
    add_log("info", "ENGINE", "Paper trading reset - starting fresh with $1000");
}

// ============ PRE-POSITIONED ORDERS (0ms execution!) ============

void TradingEngine::place_prepositioned_orders() {
    if (!config_.preposition_enabled) {
        return;
    }
    
    if (trading_mode_ != TradingMode::LIVE || !polymarket_client_) {
        std::cout << "[PREPOSITION] Skipping - not in LIVE mode" << std::endl;
        return;
    }
    
    auto it = markets_.find(active_market_slug_);
    if (it == markets_.end()) {
        std::cerr << "[PREPOSITION] No active market found" << std::endl;
        return;
    }
    
    const auto& market = it->second;
    
    std::cout << "\n[PREPOSITION] ═══════════════════════════════════════════════════" << std::endl;
    std::cout << "[PREPOSITION] 🎯 Placing limit orders at key price levels..." << std::endl;
    
    // Place BUY orders for BOTH UP and DOWN tokens at each price level
    for (double price : config_.preposition_prices) {
        // UP side order
        auto up_result = polymarket_client_->place_order_native(
            market.up_token_id, "BUY", config_.shares, price, "GTC"
        );
        
        if (up_result.success) {
            prepositioned_orders_.push_back({
                .order_id = up_result.order_id,
                .token_id = market.up_token_id,
                .side = "UP",
                .price = price,
                .shares = static_cast<double>(config_.shares),
                .placed_at = std::chrono::system_clock::now(),
                .filled = false
            });
            std::cout << "[PREPOSITION] ✅ UP BUY @ $" << std::fixed << std::setprecision(2) 
                      << price << " - Order: " << up_result.order_id.substr(0, 10) << "..." << std::endl;
            add_log("info", "PREPOSITION", "UP BUY @ $" + std::to_string(price) + " placed");
        } else {
            std::cerr << "[PREPOSITION] ❌ UP BUY @ $" << price << " failed: " << up_result.error << std::endl;
        }
        
        // DOWN side order
        auto down_result = polymarket_client_->place_order_native(
            market.down_token_id, "BUY", config_.shares, price, "GTC"
        );
        
        if (down_result.success) {
            prepositioned_orders_.push_back({
                .order_id = down_result.order_id,
                .token_id = market.down_token_id,
                .side = "DOWN",
                .price = price,
                .shares = static_cast<double>(config_.shares),
                .placed_at = std::chrono::system_clock::now(),
                .filled = false
            });
            std::cout << "[PREPOSITION] ✅ DOWN BUY @ $" << std::fixed << std::setprecision(2) 
                      << price << " - Order: " << down_result.order_id.substr(0, 10) << "..." << std::endl;
            add_log("info", "PREPOSITION", "DOWN BUY @ $" + std::to_string(price) + " placed");
        } else {
            std::cerr << "[PREPOSITION] ❌ DOWN BUY @ $" << price << " failed: " << down_result.error << std::endl;
        }
    }
    
    preposition_orders_placed_ = true;
    std::cout << "[PREPOSITION] 📋 Total orders placed: " << prepositioned_orders_.size() << std::endl;
    std::cout << "[PREPOSITION] ⏳ Waiting for fills (0ms execution when price hits!)..." << std::endl;
    std::cout << "[PREPOSITION] ═══════════════════════════════════════════════════\n" << std::endl;
}

void TradingEngine::cancel_prepositioned_orders() {
    if (prepositioned_orders_.empty()) {
        return;
    }
    
    std::cout << "[PREPOSITION] 🛑 Cancelling " << prepositioned_orders_.size() << " unfilled orders..." << std::endl;
    
    if (polymarket_client_) {
        // Cancel all orders at once (more efficient)
        polymarket_client_->cancel_all_orders();
        add_log("info", "PREPOSITION", "Cancelled all pre-positioned orders");
    }
    
    prepositioned_orders_.clear();
    preposition_orders_placed_ = false;
    
    std::cout << "[PREPOSITION] ✅ All pre-positioned orders cancelled" << std::endl;
}

void TradingEngine::check_prepositioned_fills() {
    // This would ideally use WebSocket order status updates
    // For now, we detect fills by monitoring our position changes
    // The exchange handles the fill instantly - we just need to sync state
    
    // Note: In a production system, you'd subscribe to order status WebSocket
    // and get immediate fill notifications
}

std::vector<PrepositionedOrder> TradingEngine::get_prepositioned_orders() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return prepositioned_orders_;
}

// ============ CYCLE MANAGEMENT ============

std::string TradingEngine::generate_cycle_id() const {
    auto now = std::chrono::system_clock::now();
    auto timestamp = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()).count();
    return "cycle_" + std::to_string(timestamp);
}

void TradingEngine::save_cycle_to_db(bool is_complete) {
    if (!async_writer_ || current_cycle_id_.empty()) {
        return;
    }
    
    // NOTE: No mutex lock here - caller must already hold mutex_
    // This is called from store_trade_and_update_state which already has the lock
    
    // For incomplete cycles (leg 1 only), we need current_position_
    // For complete cycles, position is already cleared - use last_completed_cycle_ instead
    if (!is_complete && !current_position_) {
        return;
    }
    
    // Create cycle record
    poly::CycleRecord cycle;
    cycle.id = current_cycle_id_;
    cycle.market_slug = active_market_slug_;
    cycle.started_at = std::chrono::duration_cast<std::chrono::seconds>(current_cycle_start_time_.time_since_epoch()).count();
    
    if (is_complete) {
        // Use last_completed_cycle_ which was populated before position was cleared
        cycle.leg1_side = last_completed_cycle_.leg1_side;
        cycle.leg1_price = last_completed_cycle_.leg1_price;
        cycle.leg1_shares = last_completed_cycle_.leg1_shares;
        cycle.leg1_time = cycle.started_at;
        
        cycle.leg2_side = last_completed_cycle_.leg2_side;
        cycle.leg2_price = last_completed_cycle_.leg2_price;
        cycle.leg2_shares = last_completed_cycle_.leg2_shares;
        cycle.total_cost = last_completed_cycle_.total_cost;
        cycle.locked_in_profit = last_completed_cycle_.pnl;
        
        // Calculate percentage
        if (cycle.total_cost && *cycle.total_cost > 0) {
            cycle.locked_in_pct = last_completed_cycle_.pnl / *cycle.total_cost;
        }
        
        // Find leg 2 timestamp from trade history
        for (auto it = trade_history_.rbegin(); it != trade_history_.rend(); ++it) {
            if (it->leg == 2 && it->is_live) {
                cycle.ended_at = std::chrono::duration_cast<std::chrono::seconds>(it->timestamp.time_since_epoch()).count();
                cycle.leg2_time = cycle.ended_at;
                break;
            }
        }
        
        cycle.status = "complete";
        std::cout << "[CYCLE] ✓ Saving complete cycle: " << cycle.id 
                  << " | " << *cycle.leg1_side << " @ $" << *cycle.leg1_price
                  << " + " << *cycle.leg2_side << " @ $" << *cycle.leg2_price
                  << " | P&L: $" << last_completed_cycle_.pnl << std::endl;
    } else {
        // Leg 1 only - use current_position_
        cycle.leg1_side = current_position_->side;
        cycle.leg1_price = current_position_->avg_cost;
        cycle.leg1_shares = current_position_->shares;
        cycle.leg1_time = cycle.started_at;
        cycle.status = "leg1_done";
        cycle.total_cost = current_position_->total_cost;
    }
    
    // Queue cycle for async database write
    async_writer_->queue_cycle(cycle);
}

} // namespace poly
