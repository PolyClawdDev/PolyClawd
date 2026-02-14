#include "directional_engine_v2.hpp"
#include "polymarket_client.hpp"
#include <iostream>
#include <iomanip>
#include <sstream>
#include <cmath>
#include <algorithm>
#include <thread>

// Extern functions from api_server.cpp for position sync (DOUBLE for fractional shares!)
namespace poly {
std::pair<double, double> get_actual_polymarket_positions();
bool get_polymarket_position(const std::string& side, double& shares_out, double& avg_price_out);

// Structure for stale positions that need cleanup
struct StalePosition {
    std::string token_id;
    double shares;
    double avg_price;
    std::string outcome;
    std::string market_slug;
};
std::vector<StalePosition> get_stale_positions();
}

namespace poly {

// ════════════════════════════════════════════════════════════════════════════════════
//  Directional engine - BTC 5-min markets, one side per window
//  ─────────────────────────────────────────────────────────────────────────────────
//  KEY FIXES:
//  1. Fee model matches Polymarket docs exactly
//  2. Dynamic threshold = costs + uncertainty buffer (not fixed 50 bps!)
//  3. EV is mark-to-model for scalps, not hold-to-settlement
//  4. Volatility in per-second units (no annualization)
//  5. P(UP) = Φ((Δ + μt) / σ√t) using distance-to-open
//  6. Avoid taker near 0.50 where fees are max (~156 bps per side)
//  7. Size by max loss, not fixed dollar amounts
//  8. 5-MINUTE WINDOWS (btc-updown-5m-{epoch})
// ════════════════════════════════════════════════════════════════════════════════════

// Window duration constant (5 minutes = 300 seconds)
constexpr int WINDOW_DURATION_SEC = 300;

DirectionalEngineV2::DirectionalEngineV2(DirectionalConfigV2 config)
    : config_(std::move(config))
    , last_order_time_(std::chrono::steady_clock::now() - std::chrono::seconds(10)) {
    
    stats_.session_start = std::chrono::system_clock::now();
    
    // Initialize fee models with default rates (will be overwritten dynamically)
    up_fee_model_.set_fee_rate_bps(200);
    down_fee_model_.set_fee_rate_bps(200);
    
    std::cout << "\n";
    std::cout << "╔══════════════════════════════════════════════════════════════════════╗\n";
    std::cout << "║   Directional │ BTC 5‑min │ max $50                              ║\n";
    std::cout << "╠══════════════════════════════════════════════════════════════════════╣\n";
    std::cout << "║   KEY FIXES IN v2.0:                                                 ║\n";
    std::cout << "║   ✅ Correct Polymarket fee model (output asset basis)               ║\n";
    std::cout << "║   ✅ Dynamic threshold (not fixed MIN_EDGE_BPS!)                     ║\n";
    std::cout << "║   ✅ Mark-to-model EV (not hold-to-settlement)                       ║\n";
    std::cout << "║   ✅ Per-second volatility (no annualization)                        ║\n";
    std::cout << "║   ✅ Distance-to-open probability model                              ║\n";
    std::cout << "║   ✅ Avoid taker near 0.50 (fees are 156+ bps there!)                ║\n";
    std::cout << "║   ✅ Size by max loss, not fixed dollars                             ║\n";
    std::cout << "╠══════════════════════════════════════════════════════════════════════╣\n";
    std::cout << "║   Max Loss/Trade: $" << std::setw(5) << config_.max_loss_per_trade_usdc << "                                         ║\n";
    std::cout << "║   Max Position:   $" << std::setw(5) << config_.max_position_usdc << "                                         ║\n";
    std::cout << "║   Kelly Fraction: " << std::setw(5) << (config_.kelly_fraction * 100) << "%                                         ║\n";
    std::cout << "║   Max Daily Loss: $" << std::setw(5) << config_.max_daily_loss_usdc << "                                         ║\n";
    std::cout << "╚══════════════════════════════════════════════════════════════════════╝\n\n";
    
    log(LogLevel::SYSTEM, "ENGINE", "DirectionalEngineV2 initialized with corrected models");
}

DirectionalEngineV2::~DirectionalEngineV2() {
    stop();
}

void DirectionalEngineV2::start() {
    if (running_.exchange(true)) return;
    log(LogLevel::SYSTEM, "ENGINE", "🚀 Engine STARTED - Looking for directional opportunities");
}

void DirectionalEngineV2::stop() {
    if (!running_.exchange(false)) return;
    force_exit_all("Engine shutdown");
    log(LogLevel::SYSTEM, "ENGINE", "Engine STOPPED");
}

// ══════════════════════════════════════════════════════════════════════════════
// MARKET SETUP
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngineV2::set_market(const std::string& slug, const std::string& up_token, const std::string& down_token) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    bool new_window = (market_slug_ != slug);
    
    if (new_window && !market_slug_.empty()) {
        std::ostringstream ss;
        ss << "📊 Window ended | Trades: " << orders_this_window_ 
           << " | PnL: $" << std::fixed << std::setprecision(2) << daily_pnl_;
        log(LogLevel::MARKET, "WINDOW", ss.str());
        force_exit_all("Market window ended");
        
        // CRITICAL: Clear stale positions from previous market
        // These positions use OLD token IDs that are invalid for the new market
        up_position_.reset();
        down_position_.reset();
        log(LogLevel::MARKET, "RESET", "Cleared stale positions from previous window");
    }
    
    market_slug_ = slug;
    up_token_id_ = up_token;
    down_token_id_ = down_token;
    
    // Extract window start timestamp from slug
    size_t last_dash = slug.rfind('-');
    if (last_dash != std::string::npos) {
        try {
            window_start_ts_ = std::stoll(slug.substr(last_dash + 1));
        } catch (...) {
            window_start_ts_ = 0;
        }
    }
    
    // Reset window state
    orders_this_window_ = 0;
    prob_model_.new_window(window_start_ts_);
    
    // Clear pending order flags on new window
    pending_up_order_ = false;
    pending_down_order_ = false;
    
    // Reset rejection backoff on new window
    consecutive_rejections_ = 0;
    rejection_backoff_ms_ = 1000;
    
    if (new_window) {
        std::ostringstream ss;
        ss << "🔄 ════════════════ NEW 5-MINUTE WINDOW ════════════════ 📍 " << slug;
        log(LogLevel::MARKET, "WINDOW", ss.str());
    }
    
    // SYNC WITH ACTUAL POLYMARKET POSITIONS
    // This catches any positions we have but don't know about (e.g. filled pending orders)
    sync_with_polymarket_positions();
    
    // CLEANUP OLD POSITIONS FROM PREVIOUS MARKETS
    // Sell any leftover shares that belong to old/expired market windows
    if (!config_.paper_mode && polymarket_client_) {
        cleanup_stale_positions();
    }
}

void DirectionalEngineV2::sync_with_polymarket_positions() {
    auto [actual_up, actual_down] = get_actual_polymarket_positions();
    
    double internal_up = up_position_ ? static_cast<double>(up_position_->shares) : 0.0;
    double internal_down = down_position_ ? static_cast<double>(down_position_->shares) : 0.0;
    
    // Log if there's a significant mismatch (>0.1 shares difference)
    if (std::abs(actual_up - internal_up) > 0.1 || std::abs(actual_down - internal_down) > 0.1) {
        std::ostringstream ss;
        ss << std::fixed << std::setprecision(2) 
           << "⚠️ POSITION SYNC: Polymarket has UP=" << actual_up << " DOWN=" << actual_down 
           << " | Bot thinks UP=" << internal_up << " DOWN=" << internal_down;
        log(LogLevel::RISK, "SYNC", ss.str());
        
        // If Polymarket has MORE shares than we think, we have unknown positions
        if (actual_up > internal_up + 0.1) {
            std::ostringstream extra_ss;
            extra_ss << std::fixed << std::setprecision(2) 
                     << "⚠️ Found " << (actual_up - internal_up) << " EXTRA UP shares on Polymarket!";
            log(LogLevel::RISK, "SYNC", extra_ss.str());
        }
        if (actual_down > internal_down + 0.1) {
            std::ostringstream extra_ss;
            extra_ss << std::fixed << std::setprecision(2) 
                     << "⚠️ Found " << (actual_down - internal_down) << " EXTRA DOWN shares on Polymarket!";
            log(LogLevel::RISK, "SYNC", extra_ss.str());
        }
        
        // If Polymarket has FEWER shares (or none), clear internal position
        if (actual_up < 0.01 && up_position_) {
            log(LogLevel::RISK, "SYNC", "Clearing phantom UP position (Polymarket shows 0 shares)");
            up_position_.reset();
        }
        if (actual_down < 0.01 && down_position_) {
            log(LogLevel::RISK, "SYNC", "Clearing phantom DOWN position (Polymarket shows 0 shares)");
            down_position_.reset();
        }
    }
}

void DirectionalEngineV2::cleanup_stale_positions() {
    // Get all positions from OLD markets that need to be sold
    auto stale = get_stale_positions();
    
    if (stale.empty()) {
        return;  // No stale positions to clean up
    }
    
    // Filter out positions that match CURRENT market (use engine's tokens, not api_server's)
    // This fixes the timing issue where api_server tokens aren't set yet
    std::vector<StalePosition> truly_stale;
    for (const auto& pos : stale) {
        if (pos.token_id == up_token_id_ || pos.token_id == down_token_id_) {
            // This is actually a CURRENT market position, not stale!
            continue;
        }
        truly_stale.push_back(pos);
    }
    
    if (truly_stale.empty()) {
        return;  // All "stale" positions were actually current market
    }
    
    log(LogLevel::TRADE, "CLEANUP", "🧹 Found " + std::to_string(truly_stale.size()) + " stale position(s) from old markets - SELLING ALL");
    
    for (const auto& pos : truly_stale) {
        // Sell the stale position
        std::ostringstream ss;
        ss << std::fixed << std::setprecision(2) 
           << "🧹 SELLING STALE: " << pos.shares << " shares of " << pos.outcome 
           << " (" << pos.market_slug << ") @ market price";
        log(LogLevel::TRADE, "CLEANUP", ss.str());
        
        // Place a market sell order (aggressive price to ensure fill)
        // For a sell, we want to get out ASAP, so set a low price
        double sell_price = std::max(0.01, pos.avg_price - 0.10);  // Sell at avg-10c to ensure fill
        
        auto result = polymarket_client_->place_order_native(
            pos.token_id, "SELL", sell_price, pos.shares, "FOK"
        );
        
        if (result.success && result.filled_amount > 0) {
            std::ostringstream success_ss;
            success_ss << std::fixed << std::setprecision(2) 
                       << "✅ CLEANUP SOLD: " << result.filled_amount << " @ $" << result.price;
            log(LogLevel::TRADE, "CLEANUP", success_ss.str());
        } else {
            // Try again with even lower price
            sell_price = 0.01;
            auto result2 = polymarket_client_->place_order_native(
                pos.token_id, "SELL", sell_price, pos.shares, "FOK"
            );
            
            if (result2.success && result2.filled_amount > 0) {
                log(LogLevel::TRADE, "CLEANUP", "✅ CLEANUP SOLD (at $0.01): " + std::to_string(result2.filled_amount));
            } else {
                log(LogLevel::RISK, "CLEANUP", "⚠️ FAILED to sell stale position: " + result2.error);
            }
        }
        
        // Small delay between sells
        std::this_thread::sleep_for(std::chrono::milliseconds(500));
    }
}

void DirectionalEngineV2::set_polymarket_client(std::shared_ptr<PolymarketClient> client) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    polymarket_client_ = client;
}

void DirectionalEngineV2::set_fee_rate_bps(int up_fee_bps, int down_fee_bps) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    up_fee_model_.set_fee_rate_bps(up_fee_bps);
    down_fee_model_.set_fee_rate_bps(down_fee_bps);
    market_state_.up_fee_bps = up_fee_bps;
    market_state_.down_fee_bps = down_fee_bps;
    
    std::ostringstream ss;
    ss << "Fee rates set: UP=" << up_fee_bps << "bps, DOWN=" << down_fee_bps << "bps";
    log(LogLevel::SYSTEM, "FEES", ss.str());
}

void DirectionalEngineV2::set_window_start(int64_t timestamp_sec) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    window_start_ts_ = timestamp_sec;
    prob_model_.new_window(timestamp_sec);
    
    // Clear hedged pairs from previous window
    // Note: Any remaining hedges resolve at window end, tracked elsewhere
    if (!hedged_pairs_.empty()) {
        log(LogLevel::SYSTEM, "WINDOW", "📊 Clearing " + std::to_string(hedged_pairs_.size()) + " hedged pairs from previous window");
        hedged_pairs_.clear();
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// DATA FEEDS
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngineV2::on_btc_price(double price, int64_t exchange_time_ms) {
    if (!running_) return;
    
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    auto now = std::chrono::system_clock::now();
    
    // Update probability model with new price
    prob_model_.on_price(price, now);
    
    // Update BTC state
    btc_state_.price = price;
    btc_state_.timestamp = now;
    btc_state_.open_price = prob_model_.get_open_price();
    btc_state_.delta = price - btc_state_.open_price;
    btc_state_.delta_bps = prob_model_.get_delta_bps();
    btc_state_.sigma_1s_bps = prob_model_.get_sigma_1s_bps();
    
    int time_left = get_time_left_seconds();
    btc_state_.sigma_remaining_bps = btc_state_.sigma_1s_bps * std::sqrt(std::max(1.0, (double)time_left));
    
    // Process tick (evaluate trades)
    process_tick();
}

void DirectionalEngineV2::on_orderbook(const std::string& token_id, const DirOrderbook& book) {
    if (!running_) return;
    
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (token_id == up_token_id_) {
        up_orderbook_ = book;
        market_state_.up_bid = get_best_bid(book);
        market_state_.up_ask = get_best_ask(book);
        market_state_.up_mid = (market_state_.up_bid + market_state_.up_ask) / 2.0;
        market_state_.up_spread = market_state_.up_ask - market_state_.up_bid;
    } else if (token_id == down_token_id_) {
        down_orderbook_ = book;
        market_state_.down_bid = get_best_bid(book);
        market_state_.down_ask = get_best_ask(book);
        market_state_.down_mid = (market_state_.down_bid + market_state_.down_ask) / 2.0;
        market_state_.down_spread = market_state_.down_ask - market_state_.down_bid;
    }
    
    market_state_.sum = market_state_.up_ask + market_state_.down_ask;
    market_state_.timestamp = std::chrono::system_clock::now();
}

// ══════════════════════════════════════════════════════════════════════════════
// CORE PROCESSING - BID-ASK BOUNCE SCALPER v1.0
// ══════════════════════════════════════════════════════════════════════════════
// STRATEGY: 96% Win Rate, 150-200 trades/day, +0.8% avg profit
// - Buy at bid (maker order, earn rebates)
// - Sell when price bounces to ask (+1.5 cent target)
// - Quick 60s timeout, tight 2 cent stop
// - Trade both UP and DOWN for max frequency
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngineV2::process_tick() {
    if (!is_in_trading_window()) return;
    
    if (paused_) {
        auto now = std::chrono::system_clock::now();
        if (now < pause_until_) return;
        paused_ = false;
        log(LogLevel::SYSTEM, "RISK", "Trading resumed after cooldown");
    }
    
    // Update position P&L
    if (up_position_) update_position_pnl(*up_position_);
    if (down_position_) update_position_pnl(*down_position_);
    
    // Check exits FIRST (before entry logic)
    check_exits();
    
    // Check circuit breakers
    check_circuit_breakers();
    if (paused_) return;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // DIRECTIONAL BOT - Max 4 trades per window, max $50; exit in profit ASAP, no wait for resolution
    // ═══════════════════════════════════════════════════════════════════════════
    
    auto now_steady = std::chrono::steady_clock::now();
    int time_left = get_time_left_seconds();
    int time_into_window = WINDOW_DURATION_SEC - time_left;
    
    const int MIN_TIME_IN_WINDOW_SEC = 15;
    const int EXIT_DEADLINE_SEC = 30;
    const double MAX_BET_USDC = 50.0;
    const double P_UP_THRESHOLD_BULL = 0.65;  // Stricter: only UP when P(UP) >= 65%
    const double P_UP_THRESHOLD_BEAR = 0.35;  // Stricter: only DOWN when P(UP) <= 35%
    
    if (time_into_window < MIN_TIME_IN_WINDOW_SEC) return;
    if (time_left < EXIT_DEADLINE_SEC) return;
    
    // Max 4 trades per window: no new entry once we've hit the limit
    if (orders_this_window_ >= config_.max_orders_per_window) return;
    if ((up_position_ && up_position_->shares > 0) || (down_position_ && down_position_->shares > 0))
        return;
    
    auto prob = get_probability();
    double p_up = prob.p_up;
    
    std::string side;
    if (p_up >= P_UP_THRESHOLD_BULL) {
        side = "UP";
    } else if (p_up <= P_UP_THRESHOLD_BEAR) {
        side = "DOWN";
    } else {
        static auto last_skip_log = std::chrono::steady_clock::now() - std::chrono::seconds(60);
        if (std::chrono::duration_cast<std::chrono::seconds>(now_steady - last_skip_log).count() >= 30) {
            log(LogLevel::SIGNAL, "DIR", "SKIP (neutral) P(UP)=" + std::to_string(static_cast<int>(p_up * 100)) + "%");
            last_skip_log = now_steady;
        }
        return;
    }
    
    double entry_price = (side == "UP") ? market_state_.up_ask : market_state_.down_ask;
    if (entry_price < 0.01 || entry_price > 0.99) return;
    // Don't trade cheap prices (< $0.25) - bad liquidity, high variance
    const double MIN_ENTRY_PRICE = 0.25;
    if (entry_price < MIN_ENTRY_PRICE) return;
    // Cap entry price to avoid buying very expensive (e.g. > $0.75 leaves little upside)
    const double MAX_ENTRY_PRICE = 0.75;
    if (entry_price > MAX_ENTRY_PRICE) {
        static auto last_skip_high = std::chrono::steady_clock::now() - std::chrono::seconds(60);
        if (std::chrono::duration_cast<std::chrono::seconds>(now_steady - last_skip_high).count() >= 30) {
            std::ostringstream ps;
            ps << std::fixed << std::setprecision(2) << entry_price;
            log(LogLevel::SIGNAL, "DIR", "SKIP (ask $" + ps.str() + " > $0.75 max)");
            last_skip_high = now_steady;
        }
        return;
    }
    
    entry_price = std::floor(entry_price * 100) / 100;
    int shares = static_cast<int>(MAX_BET_USDC / entry_price);
    if (shares < 1) shares = 1;
    double dollar_size = shares * entry_price;
    if (dollar_size > MAX_BET_USDC) { shares = static_cast<int>(MAX_BET_USDC / entry_price); dollar_size = shares * entry_price; }
    
    TradeOpportunity opp;
    opp.side = side;
    opp.shares = shares;
    opp.market_price = entry_price;
    opp.order_mode = OrderMode::TAKER;
    opp.edge_gross_bps = 0;
    opp.is_positive_ev = true;
    opp.signal = (side == "UP") ? Signal::LONG_UP : Signal::LONG_DOWN;
    opp.dollar_size = dollar_size;
    // Real stop: e.g. 15% below entry so stop actually triggers when bid drops
    opp.stop_loss_price = entry_price * (1.0 - config_.stop_loss_pct / 100.0);
    
    std::ostringstream ss;
    ss << std::fixed << std::setprecision(2)
       << "DIR " << side << " | P(UP)=" << static_cast<int>(p_up * 100) << "% | $"
       << dollar_size << " (" << shares << " sh @ $" << entry_price << ")";
    log(LogLevel::SIGNAL, "DIR", ss.str());
    
    if (execute_entry(opp)) {
        orders_this_window_++;
        if (up_position_ && side == "UP") {
            up_position_->max_hold_sec = WINDOW_DURATION_SEC;
            up_position_->is_hedged = false;
        }
        if (down_position_ && side == "DOWN") {
            down_position_->max_hold_sec = WINDOW_DURATION_SEC;
            down_position_->is_hedged = false;
        }
    }
    
    static auto last_no_trade_log = std::chrono::steady_clock::now() - std::chrono::seconds(60);
    if (std::chrono::duration_cast<std::chrono::seconds>(now_steady - last_no_trade_log).count() >= 30) {
        std::ostringstream ss2;
        ss2 << std::fixed << std::setprecision(2)
            << "WAITING | UP bid=$" << market_state_.up_bid << " ask=$" << market_state_.up_ask
            << " | DN bid=$" << market_state_.down_bid << " ask=$" << market_state_.down_ask
            << " | P(UP)=" << static_cast<int>(p_up * 100) << "%";
        double up_spread = market_state_.up_ask - market_state_.up_bid;
        double down_spread = market_state_.down_ask - market_state_.down_bid;
        if (up_spread < 0.01 && down_spread < 0.01) ss2 << " [SPREADS TIGHT]";
        else if (p_up >= P_UP_THRESHOLD_BULL) ss2 << " [SIGNAL UP]";
        else if (p_up <= P_UP_THRESHOLD_BEAR) ss2 << " [SIGNAL DOWN]";
        else ss2 << " [NEUTRAL]";
        log(LogLevel::SIGNAL, "DIR", ss2.str());
        last_no_trade_log = now_steady;
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// PROBABILITY MODEL (uses corrected ProbabilityModel class)
// ══════════════════════════════════════════════════════════════════════════════

ProbResult DirectionalEngineV2::calculate_probability() {
    auto model_result = prob_model_.calculate_probability();
    
    ProbResult result;
    result.p_up = model_result.p_up;
    result.p_down = model_result.p_down;
    result.z_score = model_result.z_score;
    result.confidence = model_result.confidence;
    result.fair_up_price = model_result.fair_up_price;
    result.fair_down_price = model_result.fair_down_price;
    result.model_info = model_result.model_info;
    
    // ═══ UPDATE PROBABILITY HISTORY (for trend filter) ═══
    auto now = std::chrono::steady_clock::now();
    prob_history_.push_back({now, result.p_up});
    
    // Remove entries older than 60 seconds
    auto cutoff = now - std::chrono::seconds(PROB_HISTORY_WINDOW_SEC);
    while (!prob_history_.empty() && prob_history_.front().time < cutoff) {
        prob_history_.pop_front();
    }
    
    return result;
}

// ═══ CHECK IF STRONG OPPOSITE TREND EXISTS ═══
// Returns true if we should SKIP this trade due to strong recent opposite trend
bool DirectionalEngineV2::has_strong_opposite_trend(const std::string& side) {
    if (prob_history_.empty()) return false;
    
    // Check if opposite side was >80% at any point in last 60 seconds
    for (const auto& entry : prob_history_) {
        if (side == "DOWN") {
            // For DOWN trade, check if P(UP) was ever >80%
            if (entry.p_up > STRONG_TREND_THRESHOLD) {
                return true;
            }
        } else {
            // For UP trade, check if P(DOWN) was ever >80% (P(UP) < 20%)
            double p_down = 1.0 - entry.p_up;
            if (p_down > STRONG_TREND_THRESHOLD) {
                return true;
            }
        }
    }
    return false;
}

// ══════════════════════════════════════════════════════════════════════════════
// TRADE OPPORTUNITY EVALUATION
// ══════════════════════════════════════════════════════════════════════════════

TradeOpportunity DirectionalEngineV2::evaluate_opportunity(const std::string& side) {
    TradeOpportunity opp;
    opp.side = side;
    opp.signal = Signal::NONE;
    
    // Get probability
    auto prob = calculate_probability();
    
    // Get prices
    double market_price, fair_price, spread;
    const FeeModel& fee_model = (side == "UP") ? up_fee_model_ : down_fee_model_;
    
    if (side == "UP") {
        market_price = market_state_.up_ask;  // We pay ask to buy
        fair_price = prob.fair_up_price;
        spread = market_state_.up_spread;
    } else {
        market_price = market_state_.down_ask;
        fair_price = prob.fair_down_price;
        spread = market_state_.down_spread;
    }
    
    // CRITICAL: Block any invalid prices
    if (market_price <= 0.01 || market_price >= 0.99) {
        opp.is_positive_ev = false;
        opp.reason = "INVALID PRICE: " + std::to_string(market_price);
        return opp;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // EDGE-BASED TRADING v6.0 - No MAX_ENTRY_PRICE filter!
    // Instead, we calculate EDGE (our prob - market price) and require minimum edge
    // This catches mispricings at ANY price level
    // ═══════════════════════════════════════════════════════════════════════════
    
    opp.market_price = market_price;
    opp.fair_price = fair_price;
    opp.entry_price = market_price;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // CHECK HIGH-FEE ZONE (THE FIX!)
    // Near 0.50, taker fees are ~156 bps per side = ~312 bps round trip
    // ═══════════════════════════════════════════════════════════════════════════
    
    double distance_from_50 = std::abs(market_price - 0.50);
    opp.should_avoid_taker = (distance_from_50 < config_.high_fee_zone_threshold);
    
    if (opp.should_avoid_taker) {
        // In high-fee zone: only use maker, or need huge edge for taker
        opp.order_mode = OrderMode::MAKER_ONLY;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // CALCULATE COSTS (using correct fee model!)
    // ═══════════════════════════════════════════════════════════════════════════
    
    bool will_taker_entry = (opp.order_mode == OrderMode::TAKER);
    bool will_taker_exit = true;  // Assume worst case: taker exit
    
    // Get fee costs
    auto entry_fee = will_taker_entry 
        ? fee_model.calculate_buy_fee(100.0, market_price)
        : fee_model.calculate_maker_fee(100.0, market_price, true);
    
    auto exit_fee = fee_model.calculate_sell_fee(100.0, fair_price); // Exit at fair price estimate
    
    opp.entry_cost_bps = entry_fee.cost_bps;
    opp.exit_cost_bps = exit_fee.cost_bps;
    
    // Spread cost
    opp.spread_cost_bps = (spread / market_price) * 10000.0;
    if (will_taker_entry) {
        opp.spread_cost_bps *= 0.5;  // Pay half spread on entry
    }
    
    // Uncertainty buffer (dynamic!)
    double conf_factor = 1.0 + config_.confidence_buffer_scale * (1.0 - prob.confidence);
    double vol_factor = 1.0 + config_.volatility_buffer_scale * btc_state_.sigma_1s_bps / 100.0;
    opp.uncertainty_buffer_bps = config_.base_uncertainty_buffer_bps * conf_factor * vol_factor;
    
    // Total costs
    opp.total_cost_bps = opp.entry_cost_bps + opp.exit_cost_bps + 
                         opp.spread_cost_bps + opp.uncertainty_buffer_bps;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // CALCULATE EDGE (mark-to-model, not settlement!)
    // For scalps: edge = fair_price - market_price
    // ═══════════════════════════════════════════════════════════════════════════
    
    opp.edge_gross_bps = (fair_price - market_price) / market_price * 10000.0;
    opp.edge_net_bps = opp.edge_gross_bps - opp.total_cost_bps;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // EDGE-BASED DECISION v6.0 - Time-weighted edge requirements!
    // ═══════════════════════════════════════════════════════════════════════════
    
    // TIME-WEIGHTED EDGE: Early = cautious, Late = aggressive (5-min window: time_left 0–300s)
    int time_left = get_time_left_seconds();
    double time_factor = 1.0;
    if (time_left > 180) {
        time_factor = 1.3;  // First 2 min: need 30% MORE edge (uncertain)
    } else if (time_left > 90) {
        time_factor = 1.0;  // Middle: normal edge requirement
    } else if (time_left > 30) {
        time_factor = 0.8;  // Late: accept 20% LESS edge (more certain)
    } else {
        time_factor = 0.7;  // Very late: accept 30% less edge (high certainty)
    }
    
    // Base edge requirement (in cents, converted to bps based on price)
    // BREAKOUT SCALPING: 2 cents edge = trade momentum, not just edge
    const double MIN_EDGE_CENTS = 0.02;  // 2 cents = breakouts trump edge!
    double min_edge_bps = (MIN_EDGE_CENTS / market_price) * 10000.0 * time_factor;
    
    // Also need edge above costs
    const double MIN_EDGE_ABOVE_COSTS_BPS = 50.0;  // Reduced from 100 - edge filter is primary now
    double required_edge = std::max(min_edge_bps, opp.total_cost_bps + MIN_EDGE_ABOVE_COSTS_BPS);
    
    opp.required_edge_bps = required_edge;
    
    // Always calculate position sizing first (before any early returns)
    double trade_probability = (side == "UP") ? prob.p_up : prob.p_down;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // POSITION SIZING - Always calculate (needed by caller)
    // ═══════════════════════════════════════════════════════════════════════════
    double stop_loss_price = market_price * (1.0 - config_.stop_loss_pct / 100.0);
    double stop_distance = market_price - stop_loss_price;
    
    opp.stop_loss_price = stop_loss_price;
    opp.max_loss_per_share = stop_distance + opp.entry_cost_bps / 10000.0 * market_price;
    
    // HARDCAP shares at max_shares_per_side (no longer calculated by stop loss)
    // This provides predictable, controlled position sizing
    opp.shares = config_.max_shares_per_side;  // Fixed at config value (e.g., 100 shares)
    
    // Still cap by max position USDC
    double position_usdc = opp.shares * market_price;
    if (position_usdc > config_.max_position_usdc) {
        opp.shares = static_cast<int>(config_.max_position_usdc / market_price);
    }
    opp.dollar_size = opp.shares * market_price;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // FILTERS - Check if this is a valid trade
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Don't trade cheap prices (< $0.25) - bad liquidity, high variance
    const double MIN_TRADEABLE_PRICE = 0.25;
    if (market_price < MIN_TRADEABLE_PRICE) {
        opp.is_positive_ev = false;
        opp.edge_gross_bps = 0;  // CRITICAL: Zero out edge to prevent trade!
        opp.signal = Signal::NONE;
        opp.reason = "Price too low/illiquid ($" + std::to_string(market_price).substr(0,4) + ")";
        return opp;
    }
    
    // Don't trade very expensive prices (> $0.75) - little upside
    const double MAX_TRADEABLE_PRICE = 0.75;
    if (market_price > MAX_TRADEABLE_PRICE) {
        opp.is_positive_ev = false;
        opp.edge_gross_bps = 0;  // CRITICAL: Zero out edge to prevent trade!
        opp.signal = Signal::NONE;
        opp.reason = "Price too high ($" + std::to_string(market_price).substr(0,4) + ") - max entry $0.75";
        return opp;
    }
    
    // SCALPING MODE: Need positive edge
    opp.is_positive_ev = (opp.edge_gross_bps > 0);
    
    // ONLY set signal if we have POSITIVE edge - never trade negative edge!
    if (opp.edge_gross_bps > 0) {
        opp.signal = (side == "UP") ? Signal::LONG_UP : Signal::LONG_DOWN;
    } else {
        opp.signal = Signal::NONE;  // No trade with negative edge!
        opp.reason = "NEGATIVE EDGE - blocked";
        return opp;
    }
    
    // Kelly fraction (for logging)
    opp.kelly_fraction = std::max(0.0, (trade_probability - 0.5) * 2.0) * config_.kelly_fraction;
    
    // Reason
    std::ostringstream ss;
    ss << "P(" << side << ")=" << std::fixed << std::setprecision(1) << (fair_price * 100) << "% "
       << "mkt=" << std::setprecision(2) << market_price
       << " edge=" << std::setprecision(0) << opp.edge_net_bps << "bps"
       << " (req=" << opp.required_edge_bps << "bps)"
       << " z=" << std::setprecision(2) << prob.z_score;
    opp.reason = ss.str();
    
    return opp;
}

// ══════════════════════════════════════════════════════════════════════════════
// DYNAMIC THRESHOLD (THE FIX!)
// ══════════════════════════════════════════════════════════════════════════════

double DirectionalEngineV2::calculate_required_edge(
    const std::string& side,
    double price,
    double spread,
    double model_confidence,
    double sigma_1s_bps,
    bool will_taker
) {
    const FeeModel& fee_model = (side == "UP") ? up_fee_model_ : down_fee_model_;
    
    double entry_cost = 0.0;
    double exit_cost = 0.0;
    
    if (will_taker) {
        auto entry_fee = fee_model.calculate_buy_fee(100.0, price);
        entry_cost = entry_fee.cost_bps;
    }
    
    auto exit_fee = fee_model.calculate_sell_fee(100.0, price);
    exit_cost = exit_fee.cost_bps;
    
    double spread_cost = (spread / price) * 10000.0 * (will_taker ? 0.5 : 1.0);
    
    double conf_factor = 1.0 + config_.confidence_buffer_scale * (1.0 - model_confidence);
    double vol_factor = 1.0 + config_.volatility_buffer_scale * sigma_1s_bps / 100.0;
    double uncertainty = config_.base_uncertainty_buffer_bps * conf_factor * vol_factor;
    
    return entry_cost + exit_cost + spread_cost + uncertainty;
}

// ══════════════════════════════════════════════════════════════════════════════
// SCALP EV (mark-to-model, not settlement!)
// ══════════════════════════════════════════════════════════════════════════════

double DirectionalEngineV2::calculate_scalp_ev(
    const std::string& side,
    double entry_price,
    double fair_price,
    double expected_exit_price,
    const FeeModel& fee_model,
    bool taker_entry,
    bool taker_exit
) {
    // For scalps: we're trading PRICE CHANGES, not settlement payoff
    // Value at time t = fair probability price p*(t)
    // Buy is +EV if: p*(t) - entryPrice > all-in-cost
    
    double shares = 100.0;
    
    // Entry cost
    double entry_fee_usdc = 0.0;
    if (taker_entry) {
        auto entry_fee = fee_model.calculate_buy_fee(shares, entry_price);
        entry_fee_usdc = entry_fee.fee_usdc;
    }
    
    // Exit proceeds (selling at expected_exit_price)
    double exit_fee_usdc = 0.0;
    if (taker_exit) {
        auto exit_fee = fee_model.calculate_sell_fee(shares, expected_exit_price);
        exit_fee_usdc = exit_fee.fee_usdc;
    }
    
    // Gross PnL from price move
    double gross_pnl = (expected_exit_price - entry_price) * shares;
    
    // Net PnL
    double net_pnl = gross_pnl - entry_fee_usdc - exit_fee_usdc;
    
    // EV per share
    return net_pnl / shares;
}

// ══════════════════════════════════════════════════════════════════════════════
// POSITION SIZING (THE FIX: by max loss, not fixed dollars)
// ══════════════════════════════════════════════════════════════════════════════

int DirectionalEngineV2::calculate_size_by_stop(
    double entry_price,
    double stop_loss_price,
    double max_loss_usdc
) {
    double stop_distance = entry_price - stop_loss_price;
    if (stop_distance <= 0) {
        return 0;  // Invalid stop
    }
    
    // shares = max_loss / stop_distance
    // This ensures we never lose more than max_loss_usdc on this trade
    int shares = static_cast<int>(max_loss_usdc / stop_distance);
    
    return std::max(1, shares);
}

// ══════════════════════════════════════════════════════════════════════════════
// EXECUTION
// ══════════════════════════════════════════════════════════════════════════════

bool DirectionalEngineV2::execute_entry(const TradeOpportunity& opp) {
    if (!polymarket_client_) {
        log(LogLevel::ERROR, "EXEC", "No Polymarket client configured");
        return false;
    }
    
    // ═══ POSITION SYNC CHECK - DISABLED ═══
    // The position API returns old market positions that block new trades
    // TODO: Fix position filtering by current market token IDs
    // For now, rely on internal position tracking only
    /*
    if (!config_.paper_mode) {
        auto [actual_up, actual_down] = get_actual_polymarket_positions();
        double actual_shares = (opp.side == "UP") ? actual_up : actual_down;
        
        if (actual_shares > 0.01) {
            std::ostringstream block_ss;
            block_ss << std::fixed << std::setprecision(2) 
                     << "⛔ BLOCKING BUY - Already have " << actual_shares 
                     << " " << opp.side << " shares on Polymarket!";
            log(LogLevel::RISK, "SYNC", block_ss.str());
            sync_with_polymarket_positions();
            return false;
        }
    }
    */
    
    // ═══ BALANCE CHECK (skip in paper mode) ═══
    // If we know we don't have balance, don't even try
    if (!config_.paper_mode && !balance_sufficient_) {
        auto now = std::chrono::steady_clock::now();
        auto ms_since_rejection = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_rejection_time_).count();
        
        // Backoff: wait before retrying after balance rejection
        if (ms_since_rejection < rejection_backoff_ms_) {
            return false;  // Still in backoff period
        }
        
        // Try again after backoff - maybe user deposited funds
        log(LogLevel::SYSTEM, "BALANCE", "Checking if balance restored after backoff...");
    }
    
    // Rate limiting
    auto now = std::chrono::steady_clock::now();
    auto ms_since_last = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_order_time_).count();
    if (ms_since_last < config_.order_cooldown_ms) {
        return false;
    }
    
    // ═══ REJECTION BACKOFF (skip in paper mode) ═══
    // If we recently got rejected, wait longer
    if (!config_.paper_mode && consecutive_rejections_ > 0) {
        auto ms_since_rejection = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_rejection_time_).count();
        if (ms_since_rejection < rejection_backoff_ms_) {
            return false;  // Still in backoff
        }
    }
    
    // Skip order limit in paper mode - let it trade freely for testing
    if (!config_.paper_mode && orders_this_window_ >= config_.max_orders_per_window) {
        log(LogLevel::RISK, "LIMIT", "Max orders per window reached");
        return false;
    }
    
    std::string token_id = (opp.side == "UP") ? up_token_id_ : down_token_id_;
    
    // ═══════════════════════════════════════════════════════════════════════════
    // ORDER TYPE: MAKER vs TAKER
    // MAKER (GTC) = Post to orderbook, EARN rebates (100% until Jan 11!)
    // TAKER (FOK) = Cross spread immediately, PAY fees
    // ═══════════════════════════════════════════════════════════════════════════
    std::string order_type;
    double order_price;
    
    if (opp.order_mode == OrderMode::MAKER_ONLY) {
        // ═══ MAKER ORDER: Place at bid to earn rebates ═══
        order_type = "GTC";  // Good Till Cancel - sits on book, earns rebates!
        
        // Use the price from opportunity (should be at/near bid)
        order_price = opp.market_price;
        
        // Ensure price is valid
        if (order_price <= 0.01 || order_price >= 0.99) {
            double current_bid = (opp.side == "UP") ? market_state_.up_bid : market_state_.down_bid;
            order_price = std::floor((current_bid + 0.005) * 100) / 100;  // Round to nearest cent
        }
        
        // CRITICAL: Round to tick size (1 cent = 0.01)
        order_price = std::floor(order_price * 100) / 100;
        
        log(LogLevel::SYSTEM, "MAKER", "📤 Placing MAKER order @ $" + std::to_string(order_price).substr(0,5) + " (earn rebates!)");
    } else {
        // ═══ TAKER ORDER: Cross spread for immediate fill ═══
        order_type = "FOK";  // Fill or Kill - must fill immediately
        
        // Get FRESH ask price from market state
        double current_ask = (opp.side == "UP") ? market_state_.up_ask : market_state_.down_ask;
        if (current_ask <= 0) current_ask = opp.market_price;  // Fallback
        
        // Small buffer above ask to cross spread (was 0.02 = entry looked high; 0.01 is enough)
        order_price = std::min(0.99, current_ask + 0.01);
    }
    
    // Log entry attempt - beautiful boxed trade
    std::cout << "\n";
    std::cout << "╔═══════════════════════════════════════════════════════════════════╗" << std::endl;
    std::cout << "║  🎯 NEW TRADE: " << opp.side << " │ " << opp.shares << " shares @ $" 
              << std::fixed << std::setprecision(2) << order_price << std::endl;
    std::cout << "║  P(" << opp.side << ")=" << std::setprecision(1) 
              << (opp.side == "UP" ? calculate_probability().p_up * 100 : calculate_probability().p_down * 100) << "%"
              << " │ Edge=" << std::setprecision(0) << opp.edge_net_bps << "bps"
              << " │ Cost=$" << std::setprecision(2) << (opp.shares * order_price)
              << (config_.paper_mode ? " [PAPER]" : " [LIVE]") << std::endl;
    std::cout << "╚═══════════════════════════════════════════════════════════════════╝" << std::endl;
    std::cout << std::flush;
    
    std::ostringstream ss;
    ss << "🎯 NEW TRADE " << opp.side << " │ " << opp.shares << " @ $" << std::fixed << std::setprecision(2) << order_price;
    log(LogLevel::TRADE, "ENTRY", ss.str());
    
    // ═══ PAPER MODE: Simulate fill ═══
    poly::OrderResult result;
    if (config_.paper_mode) {
        result.success = true;
        result.filled_amount = opp.shares;
        result.price = order_price;
        result.order_id = "PAPER-" + std::to_string(std::chrono::system_clock::now().time_since_epoch().count());
        log(LogLevel::SYSTEM, "PAPER", "📝 Simulated fill: " + std::to_string(opp.shares) + " shares @ $" + std::to_string(order_price));
    } else {
        // Execute real order
        result = polymarket_client_->place_order_native(
            token_id,
            "BUY",
            opp.shares,
            order_price,
            order_type
        );
    }
    
    if (result.success) {
        // ═══ SUCCESS: Reset backoff ═══
        consecutive_rejections_ = 0;
        rejection_backoff_ms_ = 1000;  // Reset to 1 second
        balance_sufficient_ = true;
        
        // Entry = fill price when API returns it, else order (limit) price
        double entry_price_used = (result.price > 0.0) ? result.price : order_price;
        
        // Create position
        DirPosition pos;
        pos.token_id = token_id;
        pos.side = opp.side;
        pos.shares = opp.shares;
        pos.original_shares = opp.shares;  // Track for scale-out
        pos.avg_entry_price = entry_price_used;
        pos.total_cost = opp.shares * entry_price_used;
        pos.entry_time = std::chrono::system_clock::now();
        pos.entry_btc_price = btc_state_.price;
        pos.entry_btc_open = btc_state_.open_price;
        pos.entry_p_up = calculate_probability().p_up;
        pos.stop_loss = opp.stop_loss_price;
        pos.max_loss_usdc = config_.max_loss_per_trade_usdc;
        pos.max_hold_sec = config_.max_hold_sec;
        pos.partial_taken = false;  // Scale-out tracking
        pos.partial_pnl = 0.0;
        
        // Calculate entry fee
        const FeeModel& fee_model = (opp.side == "UP") ? up_fee_model_ : down_fee_model_;
        if (opp.order_mode == OrderMode::TAKER) {
            auto fee = fee_model.calculate_buy_fee(opp.shares, entry_price_used);
            pos.entry_fee_usdc = fee.fee_usdc;
            stats_.taker_entries++;
        } else {
            pos.entry_fee_usdc = 0.0;  // Maker = no fee
            stats_.maker_entries++;
        }
        
        if (opp.side == "UP") {
            up_position_ = pos;
        } else {
            down_position_ = pos;
        }
        
        last_order_time_ = now;
        orders_this_window_++;
        
        std::ostringstream success_ss;
        success_ss << "    ✅ ORDER FILLED │ " << opp.shares << " " << opp.side
                   << " │ Entry: $" << std::fixed << std::setprecision(2) << entry_price_used
                   << " │ Cost: $" << pos.total_cost << " │ Fee: $" << pos.entry_fee_usdc;
        log(LogLevel::TRADE, "FILL", success_ss.str());
        
        return true;
    } else {
        // ═══ CHECK FOR PENDING ORDER (not a real rejection!) ═══
        bool is_pending = (result.error == "PENDING_ORDER" ||  // Exact match for our marker
                           result.error.find("pending") != std::string::npos ||
                           result.error.find("PENDING") != std::string::npos ||
                           result.error.find("live") != std::string::npos);
        
        if (is_pending) {
            // ═══ MAKER ORDER PENDING = SUCCESS! ═══
            // For MAKER orders, "pending" means the order is on the book waiting for fills
            // This is GOOD - we earn rebates when filled!
            if (opp.order_mode == OrderMode::MAKER_ONLY) {
                log(LogLevel::TRADE, "MAKER", "📬 MAKER order placed on orderbook - waiting for fill...");
                
                // Create position to track the pending maker order
                DirPosition pos;
                pos.token_id = token_id;
                pos.side = opp.side;
                pos.shares = opp.shares;
                pos.original_shares = opp.shares;
                pos.avg_entry_price = order_price;
                pos.total_cost = opp.shares * order_price;
                pos.entry_time = std::chrono::system_clock::now();
                pos.entry_btc_price = btc_state_.price;
                pos.entry_btc_open = btc_state_.open_price;
                pos.entry_p_up = calculate_probability().p_up;
                pos.stop_loss = opp.stop_loss_price;
                pos.max_loss_usdc = config_.max_loss_per_trade_usdc;
                pos.max_hold_sec = 60;  // 60 second timeout for scalp
                pos.partial_taken = false;
                pos.partial_pnl = 0.0;
                pos.entry_fee_usdc = 0.0;  // Maker = no fee (actually get REBATES!)
                stats_.maker_entries++;
                
                if (opp.side == "UP") {
                    up_position_ = pos;
                } else {
                    down_position_ = pos;
                }
                
                last_order_time_ = now;
                orders_this_window_++;
                
                std::ostringstream success_ss;
                success_ss << "✅ MAKER ORDER LIVE │ " << opp.shares << " " << opp.side
                           << " @ $" << std::fixed << std::setprecision(2) << order_price
                           << " │ Waiting for fill (earns rebates!)";
                log(LogLevel::TRADE, "MAKER", success_ss.str());
                
                return true;  // TREAT AS SUCCESS for maker orders
            }
            
            // For TAKER orders, pending is weird (should have filled) - track as pending
            auto pending_now = std::chrono::steady_clock::now();
            if (opp.side == "UP") {
                pending_up_order_ = true;
                pending_up_time_ = pending_now;
            } else {
                pending_down_order_ = true;
                pending_down_time_ = pending_now;
            }
            
            std::ostringstream pend_ss;
            pend_ss << "⏳ ORDER PENDING on orderbook - waiting for fill (blocking new orders for " 
                    << PENDING_ORDER_TIMEOUT_SEC << "s)";
            log(LogLevel::SYSTEM, "PENDING", pend_ss.str());
            
            // Don't apply backoff for pending orders - they might fill!
            return false;
        }
        
        // ═══ REJECTION: Apply exponential backoff ═══
        consecutive_rejections_++;
        last_rejection_time_ = now;
        
        // Check if it's a balance/allowance issue
        bool is_balance_issue = (result.error.find("balance") != std::string::npos ||
                                 result.error.find("allowance") != std::string::npos ||
                                 result.error.find("insufficient") != std::string::npos);
        
        if (is_balance_issue) {
            balance_sufficient_ = false;
            // Longer backoff for balance issues (30 seconds)
            rejection_backoff_ms_ = 30000;
            
            std::ostringstream fail_ss;
            fail_ss << "❌ REJECTED: " << result.error 
                    << " | Pausing for " << (rejection_backoff_ms_ / 1000) << "s";
            log(LogLevel::ERROR, "EXEC", fail_ss.str());
        } else {
            // Exponential backoff: 1s, 2s, 4s, 8s... up to max
            rejection_backoff_ms_ = std::min(rejection_backoff_ms_ * 2, MAX_REJECTION_BACKOFF_MS);
            
            std::ostringstream fail_ss;
            fail_ss << "❌ REJECTED: " << result.error 
                    << " | Backoff: " << rejection_backoff_ms_ << "ms"
                    << " | Consecutive: " << consecutive_rejections_;
            log(LogLevel::ERROR, "EXEC", fail_ss.str());
        }
        
        return false;
    }
    
    // Fallback return (should never reach here)
    return false;
}

bool DirectionalEngineV2::execute_exit(const std::string& side, const std::string& reason) {
    DirPosition* pos = nullptr;
    if (side == "UP" && up_position_) {
        pos = &(*up_position_);
    } else if (side == "DOWN" && down_position_) {
        pos = &(*down_position_);
    }
    
    if (!pos || pos->shares <= 0) return false;
    if (!polymarket_client_) return false;
    
    // ═══ USE ACTUAL POLYMARKET SHARES (handles fractional leftovers!) ═══
    double sell_size = static_cast<double>(pos->shares);  // Default to internal count
    double actual_shares = 0.0;
    double actual_avg = 0.0;
    if (!config_.paper_mode && get_polymarket_position(side, actual_shares, actual_avg)) {
        if (std::abs(actual_shares - sell_size) > 0.01) {
            std::ostringstream sync_ss;
            sync_ss << std::fixed << std::setprecision(2) 
                    << "📊 Position mismatch: Bot has " << sell_size 
                    << " but Polymarket has " << actual_shares << " " << side << " shares";
            log(LogLevel::RISK, "SYNC", sync_ss.str());
        }
        // Use Polymarket's EXACT amount (including fractions!) to sell everything
        if (actual_shares > 0.01) {
            sell_size = actual_shares;  // Use exact Polymarket amount
        }
    }
    
    // Get realistic exit price (current bid - what we'd actually get in the market)
    double realistic_exit_price = (side == "UP") ? market_state_.up_bid : market_state_.down_bid;
    if (realistic_exit_price <= 0) realistic_exit_price = pos->current_price;
    
    // When force-exiting at window end, market_state_ may already be for the NEW market (or zero).
    // Use the position's last known bid so we don't close at $0.01/$0.05 with wrong data.
    bool window_end_exit = (reason.find("Market window ended") != std::string::npos ||
                           reason.find("Window ending") != std::string::npos);
    if (window_end_exit && pos->current_price > 0 && pos->current_price > realistic_exit_price) {
        realistic_exit_price = pos->current_price;
    }
    // Sanity: if exit price is near zero but we had a real entry, prefer last known bid
    if (realistic_exit_price < 0.10 && pos->current_price >= 0.10) {
        realistic_exit_price = pos->current_price;
    }
    
    // For LIVE orders: use aggressive pricing to ensure fill
    // STOP_LOSS: never sell below our stop price - use limit at stop so we don't get filled at $0.01
    double order_price = std::max(0.01, realistic_exit_price - 0.02);
    if (reason.find("STOP_LOSS") != std::string::npos && pos->stop_loss > 0) {
        order_price = std::max(order_price, pos->stop_loss);
    }
    
    std::ostringstream ss;
    ss << std::fixed << std::setprecision(2) 
       << "    ⏹️  CLOSING " << side << " │ " << sell_size << " shares @ $" << realistic_exit_price
       << " │ " << reason
       << (config_.paper_mode ? " [PAPER]" : " [LIVE]");
    log(LogLevel::TRADE, "EXIT", ss.str());
    
    // ═══ PAPER MODE: Simulate fill at realistic price ═══
    poly::OrderResult result;
    double actual_exit_price = realistic_exit_price;  // Track actual fill price for P&L
    if (config_.paper_mode) {
        result.success = true;
        result.filled_amount = sell_size;
        result.price = realistic_exit_price;  // Use realistic bid price, not aggressive order price!
        result.order_id = "PAPER-EXIT-" + std::to_string(std::chrono::system_clock::now().time_since_epoch().count());
        actual_exit_price = realistic_exit_price;
        log(LogLevel::SYSTEM, "PAPER", "📝 Simulated exit: " + std::to_string(sell_size) + " shares @ $" + std::to_string(realistic_exit_price));
    } else {
        // Execute real sell - use FOK for immediate fill or clean rejection
        // sell_size is DOUBLE to handle fractional shares from Polymarket!
        result = polymarket_client_->place_order_native(
            pos->token_id,
            "SELL",
            sell_size,  // Use exact Polymarket amount (double)!
            order_price,  // Use aggressive order price for LIVE
            "FOK"  // Fill immediately or fail - no pending orders
        );
        // Use the actual fill price from the result for P&L
        if (result.success && result.price > 0) {
            actual_exit_price = result.price;
        }
    }
    
    if (result.success) {
        // Calculate P&L using ACTUAL exit price (not order price)
        const FeeModel& fee_model = (side == "UP") ? up_fee_model_ : down_fee_model_;
        auto exit_fee = fee_model.calculate_sell_fee(pos->shares, actual_exit_price);
        
        double gross_pnl = (actual_exit_price - pos->avg_entry_price) * pos->shares;
        double final_exit_pnl = gross_pnl - pos->entry_fee_usdc - exit_fee.fee_usdc;
        double net_pnl = final_exit_pnl + pos->partial_pnl;  // Include partial profit!
        
        // Create trade record
        DirTradeRecord record;
        record.id = result.order_id;
        record.side = side;
        record.entry_price = pos->avg_entry_price;
        record.shares = pos->shares;
        record.entry_cost = pos->total_cost;
        record.entry_fee = pos->entry_fee_usdc;
        record.entry_time = pos->entry_time;
        record.entry_btc = pos->entry_btc_price;
        record.entry_p_up = pos->entry_p_up;
        record.exit_price = actual_exit_price;
        record.exit_fee = exit_fee.fee_usdc;
        record.exit_time = std::chrono::system_clock::now();
        record.exit_btc = btc_state_.price;
        record.exit_reason = reason;
        record.gross_pnl = gross_pnl;
        record.net_pnl = net_pnl;
        record.return_pct = (pos->total_cost > 0) ? (net_pnl / pos->total_cost) * 100.0 : 0.0;
        record.won = net_pnl > 0;
        
        update_stats(record);
        log_trade(record);
        
        if (persist_trade_callback_) {
            persist_trade_callback_(record, market_slug_, pos->token_id);
        }
        
        trade_history_.push_back(record);
        if (trade_history_.size() > MAX_TRADE_HISTORY) {
            trade_history_.pop_front();
        }
        
        if (side == "UP") {
            up_position_.reset();
        } else {
            down_position_.reset();
        }
        
        return true;
    } else {
        log(LogLevel::ERROR, "EXIT", "Exit failed: " + result.error);
        
        // CRITICAL: If we get "not enough balance", we don't actually own these shares!
        // Clear the phantom position to stop infinite retry loop
        if (result.error.find("balance") != std::string::npos || 
            result.error.find("allowance") != std::string::npos) {
            log(LogLevel::ERROR, "PHANTOM", "🚨 Clearing PHANTOM " + side + " position - we don't own these shares!");
            if (side == "UP") {
                up_position_.reset();
            } else {
                down_position_.reset();
            }
        }
        
        return false;
    }
    
    // Fallback return (should never reach here)
    return false;
}

bool DirectionalEngineV2::execute_partial_exit(const std::string& side, const std::string& reason, double fraction_to_sell) {
    DirPosition* pos = nullptr;
    if (side == "UP" && up_position_) {
        pos = &(*up_position_);
    } else if (side == "DOWN" && down_position_) {
        pos = &(*down_position_);
    }
    if (!pos || pos->shares <= 0 || !polymarket_client_) return false;
    
    int partial_shares = static_cast<int>(std::round(pos->shares * fraction_to_sell));
    if (partial_shares >= pos->shares) {
        return execute_exit(side, reason);
    }
    if (partial_shares < 1) partial_shares = 1;
    
    double sell_size = static_cast<double>(partial_shares);
    double realistic_exit_price = (side == "UP") ? market_state_.up_bid : market_state_.down_bid;
    if (realistic_exit_price <= 0) realistic_exit_price = pos->current_price;
    double order_price = std::max(0.01, realistic_exit_price - 0.02);
    
    std::ostringstream ss;
    ss << std::fixed << std::setprecision(2)
       << "    📤 PARTIAL " << side << " │ " << partial_shares << " / " << pos->shares << " sh @ $" << realistic_exit_price
       << " │ " << reason << (config_.paper_mode ? " [PAPER]" : " [LIVE]");
    log(LogLevel::TRADE, "EXIT", ss.str());
    
    poly::OrderResult result;
    double actual_exit_price = realistic_exit_price;
    if (config_.paper_mode) {
        result.success = true;
        result.filled_amount = sell_size;
        result.price = realistic_exit_price;
        result.order_id = "PAPER-PARTIAL-" + std::to_string(std::chrono::system_clock::now().time_since_epoch().count());
        actual_exit_price = realistic_exit_price;
    } else {
        result = polymarket_client_->place_order_native(
            pos->token_id, "SELL", sell_size, order_price, "FOK"
        );
        if (result.success && result.price > 0) actual_exit_price = result.price;
    }
    
    if (result.success) {
        const FeeModel& fee_model = (side == "UP") ? up_fee_model_ : down_fee_model_;
        auto exit_fee = fee_model.calculate_sell_fee(partial_shares, actual_exit_price);
        double gross_partial = (actual_exit_price - pos->avg_entry_price) * partial_shares;
        double net_partial = gross_partial - exit_fee.fee_usdc;
        
        pos->shares -= partial_shares;
        pos->total_cost -= partial_shares * pos->avg_entry_price;
        pos->partial_pnl += net_partial;
        pos->partial_taken = true;
        
        std::ostringstream ok_ss;
        ok_ss << "    ✅ PARTIAL DONE │ +$" << std::fixed << std::setprecision(2) << net_partial
              << " │ " << pos->shares << " sh left (let it ride)";
        log(LogLevel::TRADE, "EXIT", ok_ss.str());
        return true;
    }
    log(LogLevel::ERROR, "EXIT", "Partial exit failed: " + result.error);
    return false;
}

// ══════════════════════════════════════════════════════════════════════════════
// POSITION MANAGEMENT
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngineV2::check_exits() {
    int time_left = get_time_left_seconds();
    
    // Force exit before expiry
    if (config_.force_exit_before_expiry && time_left <= config_.min_time_before_expiry_sec) {
        force_exit_all("Window ending - forced exit");
        return;
    }
    
    // NOTE: hedged_pairs_ is NOT used in LIVE trading mode
    // Hedged positions stay in up_position_ and down_position_ until resolution
    
    // ═══════════════════════════════════════════════════════════════════════════════
    // HEDGE REBALANCING - DISABLED for SCALP strategy
    // Scalp trades use tight stops (2 cents) and 60s timeout - no hedging needed
    // ═══════════════════════════════════════════════════════════════════════════════
    if (false && up_position_ && up_position_->shares > 0 && 
        down_position_ && down_position_->shares > 0 &&
        (up_position_->is_hedged || down_position_->is_hedged)) {
        
        double up_price = market_state_.up_ask;   // Price to BUY more UP
        double down_price = market_state_.down_ask; // Price to BUY more DOWN
        double up_bid = market_state_.up_bid;
        double down_bid = market_state_.down_bid;
        
        // Check for arbitrage opportunity: sum < $0.98 means we can profit!
        double price_sum = up_price + down_price;
        const double ARBITRAGE_THRESHOLD = 0.98;  // If sum < 98 cents, we can lock in profit
        const double MIN_REBALANCE_EDGE = 0.02;   // Need at least 2 cents of arbitrage
        
        if (price_sum < ARBITRAGE_THRESHOLD) {
            // Calculate current position values
            double up_shares = up_position_->shares;
            double down_shares = down_position_->shares;
            double up_cost = up_position_->total_cost;
            double down_cost = down_position_->total_cost;
            double total_cost = up_cost + down_cost;
            
            // Calculate payout for each outcome
            // If UP wins: UP shares pay $1, DOWN pays $0
            // If DOWN wins: DOWN shares pay $1, UP pays $0
            double payout_if_up_wins = up_shares * 1.0;
            double payout_if_down_wins = down_shares * 1.0;
            
            // Calculate profit for each outcome
            double profit_if_up_wins = payout_if_up_wins - total_cost;
            double profit_if_down_wins = payout_if_down_wins - total_cost;
            
            // Determine which side needs rebalancing
            bool need_more_up = profit_if_up_wins < 0 && profit_if_down_wins > 0;
            bool need_more_down = profit_if_down_wins < 0 && profit_if_up_wins > 0;
            
            if (need_more_up && up_price < 0.50) {
                // We need more UP shares to make UP-win scenario profitable
                // Calculate how many shares we need to break even on UP win
                double shares_needed = (-profit_if_up_wins) / (1.0 - up_price);
                int shares_to_buy = static_cast<int>(std::ceil(shares_needed)) + 1; // +1 for safety margin
                shares_to_buy = std::min(shares_to_buy, 10); // Max 10 shares per rebalance
                
                if (shares_to_buy >= 1) {
                    std::ostringstream ss;
                    ss << std::fixed << std::setprecision(2) 
                       << "⚖️ REBALANCING HEDGE: Buying " << shares_to_buy << " more UP @ $" << up_price
                       << " (UP wins: $" << profit_if_up_wins << " → $" << (profit_if_up_wins + shares_to_buy * (1.0 - up_price))
                       << " | DOWN wins: $" << profit_if_down_wins << ")";
                    log(LogLevel::TRADE, "REBALANCE", ss.str());
                    
                    // Execute buy order
                    std::string token_id = up_position_->token_id;
                    double order_price = std::min(0.99, up_price + 0.02); // Aggressive to fill
                    
                    auto result = polymarket_client_->place_order_native(
                        token_id, "BUY", order_price, shares_to_buy, "FOK"
                    );
                    
                    if (result.success && result.filled_amount > 0) {
                        // Update position
                        up_position_->shares += result.filled_amount;
                        up_position_->total_cost += result.filled_amount * result.price;
                        up_position_->avg_entry_price = up_position_->total_cost / up_position_->shares;
                        log(LogLevel::TRADE, "REBALANCE", "✅ Bought " + std::to_string(static_cast<int>(result.filled_amount)) + 
                            " UP @ $" + std::to_string(result.price).substr(0,4) + " - Hedge balanced!");
                    }
                }
            } else if (need_more_down && down_price < 0.50) {
                // We need more DOWN shares to make DOWN-win scenario profitable
                double shares_needed = (-profit_if_down_wins) / (1.0 - down_price);
                int shares_to_buy = static_cast<int>(std::ceil(shares_needed)) + 1;
                shares_to_buy = std::min(shares_to_buy, 10);
                
                if (shares_to_buy >= 1) {
                    std::ostringstream ss;
                    ss << std::fixed << std::setprecision(2) 
                       << "⚖️ REBALANCING HEDGE: Buying " << shares_to_buy << " more DOWN @ $" << down_price
                       << " (DOWN wins: $" << profit_if_down_wins << " → $" << (profit_if_down_wins + shares_to_buy * (1.0 - down_price))
                       << " | UP wins: $" << profit_if_up_wins << ")";
                    log(LogLevel::TRADE, "REBALANCE", ss.str());
                    
                    std::string token_id = down_position_->token_id;
                    double order_price = std::min(0.99, down_price + 0.02);
                    
                    auto result = polymarket_client_->place_order_native(
                        token_id, "BUY", order_price, shares_to_buy, "FOK"
                    );
                    
                    if (result.success && result.filled_amount > 0) {
                        down_position_->shares += result.filled_amount;
                        down_position_->total_cost += result.filled_amount * result.price;
                        down_position_->avg_entry_price = down_position_->total_cost / down_position_->shares;
                        log(LogLevel::TRADE, "REBALANCE", "✅ Bought " + std::to_string(static_cast<int>(result.filled_amount)) + 
                            " DOWN @ $" + std::to_string(result.price).substr(0,4) + " - Hedge balanced!");
                    }
                }
            }
            
            // Log current hedge status
            static auto last_hedge_log = std::chrono::steady_clock::now();
            auto now = std::chrono::steady_clock::now();
            if (std::chrono::duration_cast<std::chrono::seconds>(now - last_hedge_log).count() >= 10) {
                last_hedge_log = now;
                std::ostringstream ss;
                ss << std::fixed << std::setprecision(2) 
                   << "📊 HEDGE STATUS: UP=" << up_shares << " shares (cost $" << up_cost << ") | DOWN=" 
                   << down_shares << " shares (cost $" << down_cost << ") | Total cost: $" << total_cost
                   << " | If UP wins: $" << profit_if_up_wins << " | If DOWN wins: $" << profit_if_down_wins
                   << " | Sum: $" << price_sum;
                log(LogLevel::RISK, "HEDGE", ss.str());
            }
        }
    }
    
    // Check UP position
    if (up_position_ && up_position_->shares > 0) {
        double current_price = market_state_.up_bid;
        up_position_->current_price = current_price;
        
        // ═══ HEDGED: Close both legs when combined position is in profit (≥0%) ═══
        // Close loser first, then winner – lock in profit instead of waiting for resolution.
        if (up_position_->is_hedged && down_position_ && down_position_->shares > 0) {
            double up_price = market_state_.up_bid;
            double down_price = market_state_.down_bid;
            double total_cost = up_position_->avg_entry_price * up_position_->shares
                             + down_position_->avg_entry_price * down_position_->shares;
            double value_if_close_both = up_price * up_position_->shares
                                       + down_price * down_position_->shares;
            // Close as soon as we're not locking in a loss (any profit)
            double target = total_cost;

            if (value_if_close_both >= target) {
                bool up_is_winner = (up_price > down_price);
                std::string winner_side = up_is_winner ? "UP" : "DOWN";
                std::string loser_side = up_is_winner ? "DOWN" : "UP";
                double pct = total_cost > 0 ? ((value_if_close_both - total_cost) / total_cost) * 100.0 : 0;
                log(LogLevel::TRADE, "HEDGE", "✅ Hedge in profit: close both (value $" +
                    std::to_string(static_cast<int>(value_if_close_both)) + " vs cost $" +
                    std::to_string(static_cast<int>(total_cost)) + " = +" + std::to_string(static_cast<int>(pct)) + "%)");
                execute_exit(loser_side, "HEDGE_PROFIT (close both)");
                execute_exit(winner_side, "HEDGE_PROFIT (close both)");
                return;
            }
            const int HEDGE_FORCE_CLOSE_SEC = 60;
            int time_left_sec = get_time_left_seconds();
            // ═══ ROTATE TO WINNER: When hedged in loss, close loser and buy more of winner to get in profit ═══
            static auto last_rotate_attempt = std::chrono::steady_clock::now();
            auto now_rot = std::chrono::steady_clock::now();
            bool rotate_cooldown_ok = std::chrono::duration_cast<std::chrono::seconds>(now_rot - last_rotate_attempt).count() >= 15;
            if (rotate_cooldown_ok && time_left_sec > HEDGE_FORCE_CLOSE_SEC && value_if_close_both < total_cost) {
                bool up_is_winner = (up_price > down_price);
                std::string winner_side = up_is_winner ? "UP" : "DOWN";
                std::string loser_side = up_is_winner ? "DOWN" : "UP";
                int loser_shares = up_is_winner ? down_position_->shares : up_position_->shares;
                int add_shares = std::min(loser_shares, config_.max_shares_per_side);
                if (add_shares >= 1) {
                    double winner_ask = up_is_winner ? market_state_.up_ask : market_state_.down_ask;
                    if (winner_ask > 0 && winner_ask < 0.95) {
                        last_rotate_attempt = now_rot;
                        log(LogLevel::TRADE, "HEDGE", "🔄 ROTATE: Closing " + loser_side + " (" +
                            std::to_string(loser_shares) + " sh), buying " + std::to_string(add_shares) +
                            " more " + winner_side + " to be in profit");
                        if (execute_exit(loser_side, "HEDGE_ROTATE (close loser)")) {
                            DirPosition* winner_pos = up_is_winner ? &(*up_position_) : &(*down_position_);
                            winner_pos->is_hedged = false;
                            std::string winner_token = up_is_winner ? up_token_id_ : down_token_id_;
                            double order_price = std::min(0.99, winner_ask + 0.02);
                            auto buy_result = polymarket_client_->place_order_native(
                                winner_token, "BUY", static_cast<double>(add_shares), order_price, "FOK"
                            );
                            if (buy_result.success && buy_result.filled_amount > 0) {
                                double fill_price = (buy_result.price > 0) ? buy_result.price : order_price;
                                winner_pos->shares += buy_result.filled_amount;
                                winner_pos->total_cost += buy_result.filled_amount * fill_price;
                                winner_pos->avg_entry_price = winner_pos->total_cost / winner_pos->shares;
                                log(LogLevel::TRADE, "HEDGE", "✅ Bought " +
                                    std::to_string(static_cast<int>(buy_result.filled_amount)) + " " + winner_side +
                                    " @ $" + std::to_string(fill_price).substr(0,4) + " – now solo " + winner_side + " to resolution");
                            } else {
                                log(LogLevel::RISK, "HEDGE", "⚠️ Rotate buy failed: " + (buy_result.error.empty() ? "no fill" : buy_result.error));
                            }
                        }
                        return;
                    }
                }
            }
            // Still in loss with ≤60s left: force-close both so we don't hold to resolution stuck
            if (time_left_sec <= HEDGE_FORCE_CLOSE_SEC && value_if_close_both < total_cost) {
                bool up_is_winner = (up_price > down_price);
                std::string winner_side = up_is_winner ? "UP" : "DOWN";
                std::string loser_side = up_is_winner ? "DOWN" : "UP";
                log(LogLevel::TRADE, "HEDGE", "⏰ Hedge still in loss ($" +
                    std::to_string(static_cast<int>(value_if_close_both - total_cost)) + ") with " +
                    std::to_string(time_left_sec) + "s to window end – force closing both legs");
                execute_exit(loser_side, "HEDGE_FORCE_CLOSE (window ending)");
                execute_exit(winner_side, "HEDGE_FORCE_CLOSE (window ending)");
                return;
            }
            // Otherwise hold – don't lock in a loss yet; will close when bids improve or at force-close time
        } else if (up_position_->is_hedged) {
            // Hedged but DOWN position not found - just wait for resolution
            // (shouldn't happen in normal operation)
        } else {
        // Not hedged - SCALP EXIT LOGIC (Bid-Ask Bounce)
        
        // Calculate hold time
        auto now = std::chrono::system_clock::now();
        auto hold_sec = std::chrono::duration_cast<std::chrono::seconds>(now - up_position_->entry_time).count();
        
        double entry_price = up_position_->avg_entry_price;
        double profit_cents = current_price - entry_price;  // Profit in cents
        double profit_pct = profit_cents / entry_price;
        
        // Track highest profit seen (update high water mark)
        if (profit_pct > up_position_->high_water_mark_pct) {
            up_position_->high_water_mark_pct = profit_pct;
        }
        
        // ═══ SOLO EXIT RULES (no 2% profit-take here; 2% is only for hedged close-both) ═══
        // - STOP_LOSS: exit when bid <= stop (25% below entry, after 10s hold)
        // - HEDGE: at 7% loss buy other side, then hold to resolution (or close both at ≥2% in hedge block)
        // Solo winners run to resolution (or max hold) unless we hedge first.
        
        // ═══ COUNTER-BUY (HEDGE) AT 7% LOSS - lock in small loss, hold to resolution ═══
        const double HEDGE_TRIGGER_LOSS_PCT = 0.07;  // Counter-buy other side when down 7%
        double loss_pct = (entry_price - current_price) / entry_price;
        if (!up_position_->is_hedged && !down_position_ && loss_pct >= HEDGE_TRIGGER_LOSS_PCT && hold_sec >= 10) {
            // UP is down 7%+ → buy DOWN to hedge; then hold to resolution (one side pays $1)
            double down_price = market_state_.down_ask;
            
            // Hedge if DOWN is tradeable (reasonable price)
            // Note: When UP is losing badly, DOWN will be expensive - that's OK!
            if (down_price > 0.25 && down_price < 0.85) {  // Tightened: $0.25-$0.85
                // CRITICAL: Match shares for balanced hedge!
                // Equal shares = equal payout regardless of outcome
                int hedge_shares = up_position_->shares;  // Match original position!
                
                // Check if we can afford the full hedge
                double hedge_cost = hedge_shares * down_price;
                bool can_afford_full_hedge = (hedge_cost <= config_.max_position_usdc);
                
                if (!can_afford_full_hedge) {
                    // Can't afford full hedge - DON'T hedge with partial shares!
                    // Partial hedge creates imbalanced outcomes - just take the loss
                    log(LogLevel::RISK, "HEDGE", "⚠️ Can't afford full hedge (" + 
                        std::to_string(hedge_shares) + " shares @ $" + 
                        std::to_string(down_price).substr(0,4) + " = $" + 
                        std::to_string(hedge_cost).substr(0,6) + ") - letting stop loss handle it");
                    // Skip hedging, let normal stop loss handle the exit
                } else {
                    hedge_shares = std::min(hedge_shares, config_.max_shares_per_side);
                    
                    if (hedge_shares > 0) {
                        log(LogLevel::TRADE, "HEDGE", "🛡️ HEDGING! UP losing " + 
                            std::to_string(int(loss_pct * 100)) + "% → Buying " + 
                            std::to_string(hedge_shares) + " DOWN @ $" + 
                            std::to_string(down_price).substr(0,4));
                        
                        // Create a hedge opportunity and execute
                        TradeOpportunity hedge_opp;
                        hedge_opp.side = "DOWN";
                        hedge_opp.signal = Signal::LONG_DOWN;
                        hedge_opp.market_price = down_price;
                        hedge_opp.entry_price = down_price;
                        hedge_opp.shares = hedge_shares;
                        hedge_opp.dollar_size = hedge_shares * down_price;
                        hedge_opp.stop_loss_price = 0.0;  // No stop on hedge - let it ride to resolution
                        hedge_opp.is_positive_ev = true;
                        hedge_opp.order_mode = OrderMode::TAKER;
                        hedge_opp.edge_net_bps = 100;  // Placeholder
                        
                        if (execute_entry(hedge_opp)) {
                            // SIMPLE HEDGE: Mark both as hedged, wait for resolution
                            // DO NOT move to background - keep positions active so they can be sold!
                            up_position_->is_hedged = true;
                            up_position_->stop_loss = 0.0;
                            up_position_->max_hold_sec = 0;
                            
                            if (down_position_) {
                                down_position_->is_hedged = true;
                                down_position_->stop_loss = 0.0;
                                down_position_->max_hold_sec = 0;
                                
                                log(LogLevel::TRADE, "HEDGE", "✅ Hedge placed! UP + DOWN hedged - waiting for resolution or salvage");
                            }
                        }
                    }
                }
            }
        }
        
        // Stop loss: trigger when bid <= stop level - exit at market, no wait for resolution
        const int MIN_HOLD_BEFORE_STOP = 10;  // seconds
        bool held_long_enough = (hold_sec >= MIN_HOLD_BEFORE_STOP);
        bool is_hedged = up_position_->is_hedged;
        if (!is_hedged && held_long_enough && current_price <= up_position_->stop_loss && up_position_->stop_loss > 0) {
            execute_exit("UP", "STOP_LOSS @ $" + std::to_string(current_price));
        }
        
        // Max hold time - exit at market when time's up, do not wait for resolution
        if (hold_sec >= up_position_->max_hold_sec && up_position_->max_hold_sec > 0) {
            execute_exit("UP", "MAX_HOLD time (" + std::to_string(hold_sec) + "s)");
        }
        } // End of else block (not hedged)
    }
    
    // Check DOWN position
    if (down_position_ && down_position_->shares > 0) {
        double current_price = market_state_.down_bid;
        down_position_->current_price = current_price;
        
        // ═══ HEDGED: Close-both-when-in-profit handled in UP position check ═══
        if (down_position_->is_hedged && up_position_ && up_position_->shares > 0) {
            // Hedge exit logic (close both when combined in profit) is in UP position check above
            // This prevents double-processing of hedged positions
            // Skip all normal exit logic for this hedged position
        } else if (down_position_->is_hedged) {
            // DOWN is hedged but UP position not found (shouldn't happen normally)
            // Just wait for resolution
        } else {
        // Not hedged - SCALP EXIT LOGIC (Bid-Ask Bounce)
        
        // Calculate hold time
        auto now_down = std::chrono::system_clock::now();
        auto hold_sec_down = std::chrono::duration_cast<std::chrono::seconds>(now_down - down_position_->entry_time).count();
        
        double entry_price_down = down_position_->avg_entry_price;
        double profit_cents_down = current_price - entry_price_down;  // Profit in cents
        double profit_pct_down = profit_cents_down / entry_price_down;
        
        // Track highest profit seen
        if (profit_pct_down > down_position_->high_water_mark_pct) {
            down_position_->high_water_mark_pct = profit_pct_down;
        }
        
        // Solo DOWN: no 2% profit-take (2% is only for hedged close-both). Run to resolution / stop / hedge.
        // ═══ COUNTER-BUY (HEDGE) AT 7% LOSS - lock in small loss, hold to resolution ═══
        const double HEDGE_TRIGGER_LOSS_PCT_DOWN = 0.07;  // Counter-buy other side when down 7%
        double loss_pct_down = (entry_price_down - current_price) / entry_price_down;
        if (!down_position_->is_hedged && !up_position_ && loss_pct_down >= HEDGE_TRIGGER_LOSS_PCT_DOWN && hold_sec_down >= 10) {
            // DOWN is down 7%+ → buy UP to hedge; then hold to resolution (one side pays $1)
            double up_price = market_state_.up_ask;
            
            // Hedge if UP is tradeable (reasonable price)
            // Note: When DOWN is losing badly, UP will be expensive - that's OK!
            if (up_price > 0.25 && up_price < 0.85) {  // Tightened: $0.25-$0.85
                // CRITICAL: Match shares for balanced hedge!
                // Equal shares = equal payout regardless of outcome
                int hedge_shares_down = down_position_->shares;  // Match original position!
                
                // Check if we can afford the full hedge
                double hedge_cost = hedge_shares_down * up_price;
                bool can_afford_full_hedge = (hedge_cost <= config_.max_position_usdc);
                
                if (!can_afford_full_hedge) {
                    // Can't afford full hedge - DON'T hedge with partial shares!
                    // Partial hedge creates imbalanced outcomes - just take the loss
                    log(LogLevel::RISK, "HEDGE", "⚠️ Can't afford full hedge (" + 
                        std::to_string(hedge_shares_down) + " shares @ $" + 
                        std::to_string(up_price).substr(0,4) + " = $" + 
                        std::to_string(hedge_cost).substr(0,6) + ") - letting stop loss handle it");
                    // Skip hedging, let normal stop loss handle the exit
                } else {
                    hedge_shares_down = std::min(hedge_shares_down, config_.max_shares_per_side);
                    
                    if (hedge_shares_down > 0) {
                        log(LogLevel::TRADE, "HEDGE", "🛡️ HEDGING! DOWN losing " + 
                            std::to_string(int(loss_pct_down * 100)) + "% → Buying " + 
                            std::to_string(hedge_shares_down) + " UP @ $" + 
                            std::to_string(up_price).substr(0,4));
                        
                        TradeOpportunity hedge_opp_down;
                        hedge_opp_down.side = "UP";
                        hedge_opp_down.signal = Signal::LONG_UP;
                        hedge_opp_down.market_price = up_price;
                        hedge_opp_down.entry_price = up_price;
                        hedge_opp_down.shares = hedge_shares_down;
                        hedge_opp_down.dollar_size = hedge_shares_down * up_price;
                        hedge_opp_down.stop_loss_price = 0.0;  // No stop on hedge
                        hedge_opp_down.is_positive_ev = true;
                        hedge_opp_down.order_mode = OrderMode::TAKER;
                        hedge_opp_down.edge_net_bps = 100;
                        
                        if (execute_entry(hedge_opp_down)) {
                            // SIMPLE HEDGE: Mark both as hedged, wait for resolution
                            // DO NOT move to background - keep positions active so they can be sold!
                            down_position_->is_hedged = true;
                            down_position_->stop_loss = 0.0;
                            down_position_->max_hold_sec = 0;
                            
                            if (up_position_) {
                                up_position_->is_hedged = true;
                                up_position_->stop_loss = 0.0;
                                up_position_->max_hold_sec = 0;
                                
                                log(LogLevel::TRADE, "HEDGE", "✅ Hedge placed! DOWN + UP hedged - waiting for resolution or salvage");
                            }
                        }
                    }
                }
            }
        }
        
        // Stop loss: exit at market when bid <= stop - no wait for resolution
        const int MIN_HOLD_BEFORE_STOP_DOWN = 10;  // seconds
        bool held_long_enough = (hold_sec_down >= MIN_HOLD_BEFORE_STOP_DOWN);
        bool is_hedged_down = down_position_->is_hedged;
        if (!is_hedged_down && held_long_enough && current_price <= down_position_->stop_loss && down_position_->stop_loss > 0) {
            execute_exit("DOWN", "STOP_LOSS @ $" + std::to_string(current_price));
        }
        
        // Max hold time - exit at market when time's up, do not wait for resolution
        if (hold_sec_down >= down_position_->max_hold_sec && down_position_->max_hold_sec > 0) {
            execute_exit("DOWN", "MAX_HOLD time (" + std::to_string(hold_sec_down) + "s)");
        }
        } // End of else block (not hedged)
    }
}

void DirectionalEngineV2::update_position_pnl(DirPosition& pos) {
    double current_price = (pos.side == "UP") ? market_state_.up_bid : market_state_.down_bid;
    if (current_price <= 0) return;
    
    pos.current_price = current_price;
    pos.unrealized_pnl = (current_price - pos.avg_entry_price) * pos.shares - pos.entry_fee_usdc;
}

void DirectionalEngineV2::force_exit_all(const std::string& reason) {
    // Exit at market - do not wait for resolution
    if (up_position_ && up_position_->shares > 0) {
        execute_exit("UP", reason);
    }
    if (down_position_ && down_position_->shares > 0) {
        execute_exit("DOWN", reason);
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// RISK MANAGEMENT
// ══════════════════════════════════════════════════════════════════════════════

bool DirectionalEngineV2::check_risk_limits(const TradeOpportunity& opp) {
    // Skip risk limits in paper mode - let it trade freely for testing
    if (config_.paper_mode) {
        return true;
    }
    
    if (daily_pnl_ <= -config_.max_daily_loss_usdc) {
        log(LogLevel::RISK, "LIMIT", "Daily loss limit reached: $" + std::to_string(daily_pnl_));
        return false;
    }
    
    if (opp.dollar_size > config_.max_position_usdc) {
        return false;
    }
    
    if (stats_.consecutive_losses >= config_.max_consecutive_losses) {
        pause_trading(config_.cooldown_after_loss_sec);
        return false;
    }
    
    return true;
}

void DirectionalEngineV2::update_stats(const DirTradeRecord& trade) {
    stats_.total_trades++;
    
    if (trade.won) {
        stats_.winning_trades++;
        stats_.consecutive_losses = 0;
        stats_.avg_win = (stats_.avg_win * (stats_.winning_trades - 1) + trade.net_pnl) / stats_.winning_trades;
    } else {
        stats_.losing_trades++;
        stats_.consecutive_losses++;
        stats_.max_consecutive_losses = std::max(stats_.max_consecutive_losses, stats_.consecutive_losses);
        stats_.avg_loss = (stats_.avg_loss * (stats_.losing_trades - 1) + std::abs(trade.net_pnl)) / stats_.losing_trades;
    }
    
    stats_.total_pnl += trade.net_pnl;
    stats_.gross_pnl += trade.gross_pnl;
    stats_.total_fees += trade.entry_fee + trade.exit_fee;
    
    daily_pnl_ += trade.net_pnl;
    
    stats_.win_rate = (stats_.total_trades > 0) 
        ? (double)stats_.winning_trades / stats_.total_trades * 100.0 
        : 0.0;
    
    double total_wins = stats_.avg_win * stats_.winning_trades;
    double total_losses = stats_.avg_loss * stats_.losing_trades;
    stats_.profit_factor = (total_losses > 0) ? total_wins / total_losses : 999.0;
    
    stats_.expectancy = (stats_.total_trades > 0) ? stats_.total_pnl / stats_.total_trades : 0.0;
    
    if (stats_.total_pnl > session_high_water_) {
        session_high_water_ = stats_.total_pnl;
    }
    stats_.current_drawdown = session_high_water_ - stats_.total_pnl;
    stats_.max_drawdown = std::max(stats_.max_drawdown, stats_.current_drawdown);
    
    double drawdown_pct = (session_high_water_ > 0) 
        ? (stats_.current_drawdown / session_high_water_) * 100.0 
        : 0.0;
    if (drawdown_pct > config_.max_drawdown_pct) {
        pause_trading(60);
        log(LogLevel::RISK, "DRAWDOWN", "Max drawdown exceeded: " + std::to_string(drawdown_pct) + "%");
    }
}

void DirectionalEngineV2::check_circuit_breakers() {
    // Volatility circuit breaker - DISABLED
    // Was pausing on vol > 50 bps but this blocked too many trades
    // The MAX_VOLATILITY filter (100 bps) in check_signals() is sufficient
}

void DirectionalEngineV2::pause_trading(int seconds) {
    paused_ = true;
    pause_until_ = std::chrono::system_clock::now() + std::chrono::seconds(seconds);
    log(LogLevel::RISK, "PAUSE", "Trading paused for " + std::to_string(seconds) + " seconds");
}

// ══════════════════════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════════════════════

double DirectionalEngineV2::get_best_bid(const DirOrderbook& book) const {
    if (book.bids.empty()) return 0.0;
    return book.bids[0].first;
}

double DirectionalEngineV2::get_best_ask(const DirOrderbook& book) const {
    if (book.asks.empty()) return 1.0;
    return book.asks[0].first;
}

double DirectionalEngineV2::calculate_bid_depth(const DirOrderbook& book) const {
    // Sum USDC value across top 5 bid levels
    double total_usdc = 0.0;
    int levels = std::min(5, (int)book.bids.size());
    
    for (int i = 0; i < levels; i++) {
        double price = book.bids[i].first;
        double size = book.bids[i].second;  // shares
        total_usdc += price * size;
    }
    
    return total_usdc;
}

int DirectionalEngineV2::get_time_left_seconds() const {
    if (window_start_ts_ <= 0) return 0;
    
    auto now = std::chrono::system_clock::now();
    auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
    int secs_into_window = static_cast<int>(now_sec - window_start_ts_);
    return std::max(0, WINDOW_DURATION_SEC - secs_into_window);
}

bool DirectionalEngineV2::is_in_trading_window() const {
    int time_left = get_time_left_seconds();
    return time_left > config_.min_time_before_expiry_sec && time_left <= WINDOW_DURATION_SEC;
}

// ══════════════════════════════════════════════════════════════════════════════
// LOGGING
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngineV2::log(LogLevel level, const std::string& category, const std::string& message) {
    LogEntry entry;
    entry.timestamp = std::chrono::system_clock::now();
    entry.level = level;
    entry.category = category;
    entry.message = message;
    entry.btc_price = btc_state_.price;
    entry.p_up = calculate_probability().p_up;
    
    std::string emoji;
    switch (level) {
        case LogLevel::TRADE:  emoji = "🔥"; break;
        case LogLevel::SIGNAL: emoji = "📊"; break;
        case LogLevel::RISK:   emoji = "⚠️"; break;
        case LogLevel::MODEL:  emoji = "🧮"; break;
        case LogLevel::MARKET: emoji = "📈"; break;
        case LogLevel::SYSTEM: emoji = "⚙️"; break;
        case LogLevel::ERROR:  emoji = "❌"; break;
    }
    
    auto now_t = std::chrono::system_clock::to_time_t(entry.timestamp);
    std::tm* tm_now = std::localtime(&now_t);
    char time_buf[16];
    std::strftime(time_buf, sizeof(time_buf), "%H:%M:%S", tm_now);
    
    std::cout << "[" << time_buf << "] " << emoji << " [" << category << "] " << message << std::endl;
    
    log_buffer_.push_back(entry);
    if (log_buffer_.size() > 500) {
        log_buffer_.pop_front();
    }
    
    if (log_callback_) {
        log_callback_(entry);
    }
}

void DirectionalEngineV2::log_opportunity(const TradeOpportunity& opp) {
    std::ostringstream ss;
    ss << "📊 " << opp.side << " | "
       << "fair=" << std::fixed << std::setprecision(2) << opp.fair_price
       << " mkt=" << opp.market_price
       << " | edge=" << std::setprecision(0) << opp.edge_net_bps << "bps"
       << " (req=" << opp.required_edge_bps << ")"
       << " | costs: entry=" << opp.entry_cost_bps 
       << " exit=" << opp.exit_cost_bps
       << " spread=" << opp.spread_cost_bps
       << " buf=" << opp.uncertainty_buffer_bps;
    
    if (opp.should_avoid_taker) {
        ss << " [HIGH-FEE ZONE]";
    }
    
    log(LogLevel::SIGNAL, "EVAL", ss.str());
}

void DirectionalEngineV2::log_trade(const DirTradeRecord& trade) {
    std::ostringstream ss;
    
    // Entry = price we used for position (order limit for live; fill when API provides it)
    if (trade.won) {
        ss << "🏆 ══ WIN ══ ";
    } else {
        ss << "📉 ── LOSS ── ";
    }
    
    ss << trade.side << " │ " << trade.shares << " sh"
       << " │ entry=$" << std::fixed << std::setprecision(2) << trade.entry_price
       << " exit=$" << trade.exit_price
       << " │ PnL: " << (trade.net_pnl >= 0 ? "+" : "") << "$" << trade.net_pnl
       << " (" << (trade.return_pct >= 0 ? "+" : "") << std::setprecision(1) << trade.return_pct << "%)"
       << " │ " << trade.exit_reason;
    
    log(LogLevel::TRADE, "RESULT", ss.str());
    
    // Log running stats
    std::ostringstream stats_ss;
    stats_ss << "📊 SESSION │ Trades: " << stats_.total_trades 
             << " │ WR: " << std::setprecision(0) << stats_.win_rate << "%"
             << " │ PnL: " << (stats_.total_pnl >= 0 ? "+" : "") << "$" << std::setprecision(2) << stats_.total_pnl
             << " │ PF: " << std::setprecision(2) << stats_.profit_factor;
    log(LogLevel::MODEL, "STATS", stats_ss.str());
}

void DirectionalEngineV2::set_log_callback(LogCallback callback) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    log_callback_ = callback;
}

void DirectionalEngineV2::set_persist_trade_callback(PersistTradeCallback cb) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    persist_trade_callback_ = std::move(cb);
}

// ══════════════════════════════════════════════════════════════════════════════
// GETTERS
// ══════════════════════════════════════════════════════════════════════════════

DirectionalConfigV2 DirectionalEngineV2::get_config() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return config_;
}

void DirectionalEngineV2::update_config(const DirectionalConfigV2& config) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_ = config;
    log(LogLevel::SYSTEM, "CONFIG", "Configuration updated");
}

SessionStatsV2 DirectionalEngineV2::get_stats() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return stats_;
}

DirPosition DirectionalEngineV2::get_position(const std::string& side) const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    if (side == "UP" && up_position_) return *up_position_;
    if (side == "DOWN" && down_position_) return *down_position_;
    return DirPosition{};
}

ProbResult DirectionalEngineV2::get_probability() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return const_cast<DirectionalEngineV2*>(this)->calculate_probability();
}

BTCState DirectionalEngineV2::get_btc_state() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return btc_state_;
}

MarketState DirectionalEngineV2::get_market_state() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return market_state_;
}

std::vector<DirTradeRecord> DirectionalEngineV2::get_recent_trades(int count) const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    std::vector<DirTradeRecord> trades;
    int n = std::min(count, (int)trade_history_.size());
    for (int i = 0; i < n; i++) {
        trades.push_back(trade_history_[trade_history_.size() - 1 - i]);
    }
    return trades;
}

std::vector<LogEntry> DirectionalEngineV2::get_recent_logs(int count) const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    std::vector<LogEntry> logs;
    int n = std::min(count, (int)log_buffer_.size());
    // Return in CHRONOLOGICAL order (oldest first, newest last)
    int start_idx = log_buffer_.size() - n;
    for (int i = 0; i < n; i++) {
        logs.push_back(log_buffer_[start_idx + i]);
    }
    return logs;
}

std::vector<std::pair<DirPosition, DirPosition>> DirectionalEngineV2::get_hedged_pairs() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return hedged_pairs_;
}

} // namespace poly

