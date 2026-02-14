#include "directional_engine.hpp"
#include "polymarket_client.hpp"
#include <iostream>
#include <iomanip>
#include <sstream>
#include <cmath>
#include <algorithm>
#include <numeric>

namespace poly {

// ════════════════════════════════════════════════════════════════════════════════════
//  DIRECTIONAL HFT ENGINE - IMPLEMENTATION
//  ─────────────────────────────────────────────────────────────────────────────────
//  Core Philosophy:
//  1. PROBABILITY FIRST: Estimate P(UP) from BTC price dynamics
//  2. TRADE ONLY WITH EDGE: Expected value > all costs + risk buffer
//  3. MINIMIZE LOSSES: Tight stops, small sizes, fast exits
//  4. COMPOUND SMALL EDGES: Many small wins > few big bets
// ════════════════════════════════════════════════════════════════════════════════════

// ══════════════════════════════════════════════════════════════════════════════
// CONSTRUCTOR / DESTRUCTOR
// ══════════════════════════════════════════════════════════════════════════════

DirectionalEngine::DirectionalEngine(DirectionalConfig config)
    : config_(std::move(config))
    , last_order_time_(std::chrono::steady_clock::now() - std::chrono::seconds(10)) {
    
    stats_.session_start = std::chrono::system_clock::now();
    
    std::cout << "\n";
    std::cout << "╔══════════════════════════════════════════════════════════════════════╗\n";
    std::cout << "║   🔥 DIRECTIONAL HFT ENGINE v1.0 - BTC 15-MIN MARKETS                ║\n";
    std::cout << "╠══════════════════════════════════════════════════════════════════════╣\n";
    std::cout << "║   Strategy: Directional trading based on BTC price momentum          ║\n";
    std::cout << "║   Edge: P(UP) model + fee-aware execution + tight risk controls      ║\n";
    std::cout << "╠══════════════════════════════════════════════════════════════════════╣\n";
    std::cout << "║   Min Edge:       " << std::setw(5) << config_.min_edge_bps << " bps                                       ║\n";
    std::cout << "║   Base Size:      $" << std::setw(5) << config_.base_position_dollars << "                                         ║\n";
    std::cout << "║   Max Position:   $" << std::setw(5) << config_.max_position_dollars << "                                         ║\n";
    std::cout << "║   Kelly Fraction: " << std::setw(5) << (config_.kelly_fraction * 100) << "%                                         ║\n";
    std::cout << "║   Max Daily Loss: $" << std::setw(5) << config_.max_daily_loss << "                                         ║\n";
    std::cout << "╚══════════════════════════════════════════════════════════════════════╝\n\n";
    
    log(LogLevel::SYSTEM, "ENGINE", "Directional HFT Engine initialized");
}

DirectionalEngine::~DirectionalEngine() {
    stop();
}

void DirectionalEngine::start() {
    if (running_.exchange(true)) return;
    log(LogLevel::SYSTEM, "ENGINE", "🚀 Engine STARTED - Looking for directional opportunities");
}

void DirectionalEngine::stop() {
    if (!running_.exchange(false)) return;
    
    // Force exit all positions
    force_exit_all("Engine shutdown");
    
    log(LogLevel::SYSTEM, "ENGINE", "Engine STOPPED");
}

// ══════════════════════════════════════════════════════════════════════════════
// MARKET SETUP
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::set_market(const std::string& slug, const std::string& up_token, const std::string& down_token) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    bool new_window = (market_slug_ != slug);
    
    if (new_window && !market_slug_.empty()) {
        // Log previous window stats
        std::ostringstream ss;
        ss << "📊 Window ended | Trades: " << orders_this_window_ 
           << " | PnL: $" << std::fixed << std::setprecision(2) << daily_pnl_;
        log(LogLevel::MARKET, "WINDOW", ss.str());
        
        // Force exit any remaining positions
        force_exit_all("Market window ended");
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
    btc_history_.clear();
    ewma_initialized_ = false;
    
    if (new_window) {
        std::ostringstream ss;
        ss << "🔄 NEW WINDOW: " << slug;
        log(LogLevel::MARKET, "WINDOW", ss.str());
    }
}

void DirectionalEngine::set_polymarket_client(std::shared_ptr<PolymarketClient> client) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    polymarket_client_ = client;
}

void DirectionalEngine::set_fee_rate_bps(int up_fee_bps, int down_fee_bps) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    up_fee_bps_ = up_fee_bps;
    down_fee_bps_ = down_fee_bps;
}

// ══════════════════════════════════════════════════════════════════════════════
// DATA FEEDS
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::on_btc_tick(const BTCTick& tick) {
    if (!running_) return;
    
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    // Store tick
    latest_btc_ = tick;
    btc_history_.push_back(tick);
    
    // Keep rolling window (5 minutes = 300 seconds of data)
    while (btc_history_.size() > 3000) {
        btc_history_.pop_front();
    }
    
    // Process
    process_tick();
}

void DirectionalEngine::on_polymarket_orderbook(const std::string& token_id, const DirOrderbook& book) {
    if (!running_) return;
    
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    
    if (token_id == up_token_id_) {
        up_orderbook_ = book;
        poly_prices_.up_bid = get_best_bid(book);
        poly_prices_.up_ask = get_best_ask(book);
        poly_prices_.up_mid = (poly_prices_.up_bid + poly_prices_.up_ask) / 2.0;
        poly_prices_.spread_up = poly_prices_.up_ask - poly_prices_.up_bid;
    } else if (token_id == down_token_id_) {
        down_orderbook_ = book;
        poly_prices_.down_bid = get_best_bid(book);
        poly_prices_.down_ask = get_best_ask(book);
        poly_prices_.down_mid = (poly_prices_.down_bid + poly_prices_.down_ask) / 2.0;
        poly_prices_.spread_down = poly_prices_.down_ask - poly_prices_.down_bid;
    }
    
    poly_prices_.sum = poly_prices_.up_ask + poly_prices_.down_ask;
    poly_prices_.timestamp = std::chrono::system_clock::now();
}

// ══════════════════════════════════════════════════════════════════════════════
// CORE PROCESSING LOOP
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::process_tick() {
    // 1. Check if we're in a valid trading window
    if (!is_in_trading_window()) return;
    
    // 2. Check if paused
    if (paused_) {
        auto now = std::chrono::system_clock::now();
        if (now < pause_until_) return;
        paused_ = false;
        log(LogLevel::SYSTEM, "RISK", "Trading resumed after cooldown");
    }
    
    // 3. Update features from BTC price history
    update_features();
    
    // 4. Update probability estimate
    update_probability();
    
    // 5. Update existing position P&L
    if (up_position_) update_position_pnl(*up_position_);
    if (down_position_) update_position_pnl(*down_position_);
    
    // 6. Check exits for existing positions
    check_exits();
    
    // 7. Check circuit breakers
    check_circuit_breakers();
    if (paused_) return;
    
    // 8. Evaluate new trade opportunity
    TradeDecision decision = evaluate_trade();
    
    // 9. Execute if we have a valid signal
    if (decision.signal != Signal::NONE && decision.edge_after_costs > 0) {
        if (check_risk_limits(decision)) {
            execute_trade(decision);
        }
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// FEATURE EXTRACTION
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::update_features() {
    if (btc_history_.size() < 10) {
        features_.feature_confidence = 0.0;
        return;
    }
    
    double current_price = latest_btc_.price;
    auto now = latest_btc_.timestamp;
    
    // ═══ MULTI-SCALE RETURNS (in bps) ═══
    auto find_price_at = [this](int seconds_ago) -> double {
        auto target_time = latest_btc_.timestamp - std::chrono::seconds(seconds_ago);
        for (auto it = btc_history_.rbegin(); it != btc_history_.rend(); ++it) {
            if (it->timestamp <= target_time) {
                return it->price;
            }
        }
        return btc_history_.front().price;
    };
    
    double price_1s = find_price_at(1);
    double price_5s = find_price_at(5);
    double price_15s = find_price_at(15);
    double price_60s = find_price_at(60);
    double price_300s = find_price_at(300);
    
    // Calculate returns in basis points
    features_.ret_1s = (price_1s > 0) ? ((current_price - price_1s) / price_1s) * 10000.0 : 0.0;
    features_.ret_5s = (price_5s > 0) ? ((current_price - price_5s) / price_5s) * 10000.0 : 0.0;
    features_.ret_15s = (price_15s > 0) ? ((current_price - price_15s) / price_15s) * 10000.0 : 0.0;
    features_.ret_60s = (price_60s > 0) ? ((current_price - price_60s) / price_60s) * 10000.0 : 0.0;
    features_.ret_300s = (price_300s > 0) ? ((current_price - price_300s) / price_300s) * 10000.0 : 0.0;
    
    // ═══ VOLATILITY (EWMA) ═══
    double ret_sq = features_.ret_1s * features_.ret_1s;
    
    if (!ewma_initialized_) {
        ewma_vol_fast_ = ret_sq;
        ewma_vol_slow_ = ret_sq;
        ewma_price_ = current_price;
        ewma_initialized_ = true;
    } else {
        ewma_vol_fast_ = config_.vol_ewma_fast * ewma_vol_fast_ + (1 - config_.vol_ewma_fast) * ret_sq;
        ewma_vol_slow_ = config_.vol_ewma_slow * ewma_vol_slow_ + (1 - config_.vol_ewma_slow) * ret_sq;
        ewma_price_ = 0.99 * ewma_price_ + 0.01 * current_price;
    }
    
    features_.vol_fast = std::sqrt(ewma_vol_fast_) * std::sqrt(252.0 * 24.0 * 60.0);  // Annualized
    features_.vol_slow = std::sqrt(ewma_vol_slow_) * std::sqrt(252.0 * 24.0 * 60.0);
    features_.vol_ratio = (features_.vol_slow > 0) ? features_.vol_fast / features_.vol_slow : 1.0;
    
    // ═══ MOMENTUM (weighted average of returns) ═══
    features_.momentum = 
        config_.momentum_weights[0] * features_.ret_1s +
        config_.momentum_weights[1] * features_.ret_5s +
        config_.momentum_weights[2] * features_.ret_15s +
        config_.momentum_weights[3] * features_.ret_60s +
        config_.momentum_weights[4] * features_.ret_300s;
    
    // ═══ MICRO-TREND (short-term direction, -1 to +1) ═══
    int up_ticks = 0, down_ticks = 0;
    int lookback = std::min(10, (int)btc_history_.size() - 1);
    for (int i = 0; i < lookback; i++) {
        double prev = btc_history_[btc_history_.size() - 2 - i].price;
        double curr = btc_history_[btc_history_.size() - 1 - i].price;
        if (curr > prev) up_ticks++;
        else if (curr < prev) down_ticks++;
    }
    features_.micro_trend = (lookback > 0) ? (double)(up_ticks - down_ticks) / lookback : 0.0;
    
    // ═══ Z-SCORE (mean reversion signal) ═══
    features_.z_score = (ewma_price_ > 0) ? (current_price - ewma_price_) / (features_.vol_slow / 100.0 + 0.01) : 0.0;
    
    // ═══ JUMP DETECTION ═══
    features_.jump_detected = std::abs(features_.ret_1s) > config_.jump_threshold_bps;
    features_.jump_size = features_.jump_detected ? features_.ret_1s : 0.0;
    
    // ═══ TIME FEATURES ═══
    features_.time_left_sec = get_time_left_seconds();
    features_.time_decay = std::max(0.0, features_.time_left_sec / 900.0);
    
    // ═══ FEATURE CONFIDENCE ═══
    // Higher confidence when we have more data and stable conditions
    double data_confidence = std::min(1.0, btc_history_.size() / 100.0);
    double vol_confidence = (features_.vol_ratio < 2.0) ? 1.0 : 0.5;  // Lower confidence in vol spikes
    double time_confidence = (features_.time_left_sec > 60) ? 1.0 : (features_.time_left_sec / 60.0);
    
    features_.feature_confidence = data_confidence * vol_confidence * time_confidence;
}

// ══════════════════════════════════════════════════════════════════════════════
// PROBABILITY MODEL
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::update_probability() {
    // Get estimates from multiple models
    double p_kalman = estimate_p_up_kalman();
    double p_logistic = estimate_p_up_logistic();
    
    // Blend models based on confidence
    probability_.p_up = blend_models(p_kalman, p_logistic, features_.feature_confidence);
    probability_.p_down = 1.0 - probability_.p_up;
    
    // Calculate confidence (how far from 50/50)
    probability_.confidence = std::abs(probability_.p_up - 0.5) * 2.0;
    
    // Fair prices (theoretical price if market is efficient)
    probability_.fair_up_price = probability_.p_up;
    probability_.fair_down_price = probability_.p_down;
    
    // Edge in basis points (fair vs market)
    double up_misprice = (probability_.fair_up_price - poly_prices_.up_ask) * 10000.0;
    double down_misprice = (probability_.fair_down_price - poly_prices_.down_ask) * 10000.0;
    probability_.edge_bps = std::max(up_misprice, down_misprice);
    
    probability_.model_used = "ensemble";
}

double DirectionalEngine::estimate_p_up_kalman() {
    // Kalman filter approach:
    // State = BTC drift rate
    // Observation = recent returns
    // P(UP) = Φ(drift * sqrt(time_left) / vol)
    
    if (btc_history_.size() < 20 || features_.feature_confidence < 0.3) {
        return 0.5;
    }
    
    // Estimate drift from momentum features
    double drift_bps_per_sec = features_.momentum / 60.0;  // Per-second drift
    
    // Time remaining (in seconds)
    double time_left = features_.time_left_sec;
    if (time_left <= 0) return 0.5;
    
    // Expected move over remaining time
    double expected_move_bps = drift_bps_per_sec * time_left;
    
    // Volatility of move (scales with sqrt(time))
    double vol_per_sec = features_.vol_fast / std::sqrt(252.0 * 24.0 * 60.0 * 60.0);
    double vol_remaining = vol_per_sec * std::sqrt(time_left) * 100.0;  // Convert to bps
    
    if (vol_remaining < 1.0) vol_remaining = 1.0;  // Prevent division by zero
    
    // Z-score for probability
    double z = expected_move_bps / vol_remaining;
    
    // Normal CDF approximation (Φ function)
    // Using standard approximation: Φ(z) ≈ 0.5 * (1 + erf(z / sqrt(2)))
    double p_up = 0.5 * (1.0 + std::erf(z / std::sqrt(2.0)));
    
    // Clamp to reasonable range
    return std::clamp(p_up, 0.3, 0.7);
}

double DirectionalEngine::estimate_p_up_logistic() {
    // Logistic regression approach:
    // Use multiple features to predict P(UP)
    
    if (features_.feature_confidence < 0.3) {
        return 0.5;
    }
    
    // Feature weights (pre-calibrated, would be learned in production)
    // Positive = bullish, negative = bearish
    double logit = 0.0;
    
    // Momentum features (strongest predictors)
    logit += 0.05 * features_.ret_5s;    // Recent return
    logit += 0.03 * features_.ret_15s;   // Short-term trend
    logit += 0.02 * features_.ret_60s;   // Medium-term trend
    
    // Micro-trend (direction consistency)
    logit += 0.5 * features_.micro_trend;
    
    // Mean reversion (weak contrarian signal when extreme)
    if (std::abs(features_.z_score) > 2.0) {
        logit -= 0.1 * features_.z_score;  // Fade extremes
    }
    
    // Jump momentum (if big move, follow it short-term)
    if (features_.jump_detected) {
        logit += 0.3 * (features_.jump_size > 0 ? 1.0 : -1.0);
    }
    
    // Time decay (predictions less confident near end)
    logit *= features_.time_decay;
    
    // Sigmoid transformation
    double p_up = 1.0 / (1.0 + std::exp(-logit));
    
    return std::clamp(p_up, 0.35, 0.65);
}

double DirectionalEngine::blend_models(double p_kalman, double p_logistic, double confidence) {
    // Blend based on confidence
    // High confidence: weight Kalman more (better at trend following)
    // Low confidence: weight Logistic more (more conservative)
    
    double kalman_weight = 0.4 + 0.2 * confidence;
    double logistic_weight = 1.0 - kalman_weight;
    
    double blended = kalman_weight * p_kalman + logistic_weight * p_logistic;
    
    // Shrink towards 0.5 based on uncertainty
    double shrinkage = 0.3 * (1.0 - confidence);
    blended = blended * (1.0 - shrinkage) + 0.5 * shrinkage;
    
    return blended;
}

// ══════════════════════════════════════════════════════════════════════════════
// FEE CALCULATION
// ══════════════════════════════════════════════════════════════════════════════

FeeEstimate DirectionalEngine::calculate_fees(const std::string& side, double price, int shares) {
    FeeEstimate fees;
    
    int fee_bps = (side == "UP") ? up_fee_bps_ : down_fee_bps_;
    fees.fee_rate_bps = fee_bps;
    
    // Entry fee
    fees.entry_fee = calculate_fee_for_price(price, fee_bps) * shares;
    
    // Expected exit fee (assume exit at similar price)
    // For winning trade: exit at ~(1.0 - entry_price) for binary market
    // For losing trade: exit near 0
    // Use conservative estimate
    double expected_exit_price = (side == "UP") ? probability_.p_up : probability_.p_down;
    fees.exit_fee = calculate_fee_for_price(expected_exit_price, fee_bps) * shares;
    
    fees.total_fees = fees.entry_fee + fees.exit_fee;
    
    // Slippage estimate based on spread
    double spread = (side == "UP") ? poly_prices_.spread_up : poly_prices_.spread_down;
    fees.slippage_est = spread * shares * 0.5;  // Assume half-spread slippage
    
    // All-in cost with buffer
    fees.all_in_cost = fees.total_fees + fees.slippage_est + 0.01;  // +$0.01 rounding buffer
    
    return fees;
}

double DirectionalEngine::calculate_fee_for_price(double price, int fee_bps) {
    // Polymarket fee formula:
    // fee = price * (1 - price) * fee_rate_bps / 10000
    // Max fee at price = 0.50, zero at extremes
    // Minimum fee is 0.0001, rounds to 4 decimals
    
    double fee_rate = fee_bps / 10000.0;
    double raw_fee = price * (1.0 - price) * fee_rate;
    
    // Round to 4 decimals
    raw_fee = std::round(raw_fee * 10000.0) / 10000.0;
    
    // Minimum fee
    if (raw_fee > 0 && raw_fee < 0.0001) {
        raw_fee = 0.0001;
    }
    
    return raw_fee;
}

// ══════════════════════════════════════════════════════════════════════════════
// SIGNAL GENERATION
// ══════════════════════════════════════════════════════════════════════════════

TradeDecision DirectionalEngine::evaluate_trade() {
    TradeDecision decision;
    decision.signal = Signal::NONE;
    
    // Basic checks
    if (!is_in_trading_window()) return decision;
    if (features_.feature_confidence < config_.min_confidence * 0.5) return decision;
    if (poly_prices_.up_ask <= 0 || poly_prices_.down_ask <= 0) return decision;
    
    // Already have a position?
    bool has_up = up_position_.has_value() && up_position_->shares > 0;
    bool has_down = down_position_.has_value() && down_position_->shares > 0;
    
    if (has_up || has_down) {
        // Don't add to positions for now (could implement scaling in future)
        return decision;
    }
    
    // Evaluate both sides
    double up_entry_price = poly_prices_.up_ask;
    double down_entry_price = poly_prices_.down_ask;
    
    FeeEstimate up_fees = calculate_fees("UP", up_entry_price, 100);
    FeeEstimate down_fees = calculate_fees("DOWN", down_entry_price, 100);
    
    // Calculate expected value for each side
    double ev_up = calculate_expected_value("UP", up_entry_price, probability_, up_fees);
    double ev_down = calculate_expected_value("DOWN", down_entry_price, probability_, down_fees);
    
    // Convert to per-dollar EV (bps)
    double ev_up_bps = (up_entry_price > 0) ? (ev_up / (100 * up_entry_price)) * 10000.0 : 0.0;
    double ev_down_bps = (down_entry_price > 0) ? (ev_down / (100 * down_entry_price)) * 10000.0 : 0.0;
    
    // Choose best opportunity
    std::string best_side;
    double best_ev_bps = 0.0;
    double best_price = 0.0;
    FeeEstimate best_fees;
    double best_p = 0.5;
    
    if (ev_up_bps > ev_down_bps && ev_up_bps > 0) {
        best_side = "UP";
        best_ev_bps = ev_up_bps;
        best_price = up_entry_price;
        best_fees = up_fees;
        best_p = probability_.p_up;
    } else if (ev_down_bps > 0) {
        best_side = "DOWN";
        best_ev_bps = ev_down_bps;
        best_price = down_entry_price;
        best_fees = down_fees;
        best_p = probability_.p_down;
    } else {
        // No positive EV opportunity
        return decision;
    }
    
    // Edge after costs
    double edge_after_costs = best_ev_bps - (best_fees.all_in_cost / (100 * best_price)) * 10000.0;
    
    // Determine signal strength
    bool has_strong_edge = edge_after_costs >= config_.min_edge_bps;
    bool has_probe_edge = edge_after_costs >= config_.probe_edge_bps && edge_after_costs < config_.min_edge_bps;
    bool high_confidence = probability_.confidence >= config_.min_confidence;
    
    // Generate signal
    if (has_strong_edge && high_confidence) {
        decision.signal = (best_side == "UP") ? Signal::LONG_UP : Signal::LONG_DOWN;
    } else if (has_probe_edge && probability_.confidence >= config_.min_confidence * 0.7) {
        decision.signal = (best_side == "UP") ? Signal::PROBE_UP : Signal::PROBE_DOWN;
    } else {
        return decision;
    }
    
    decision.side = best_side;
    decision.target_price = best_price;
    decision.expected_ev = best_ev_bps;
    decision.edge_after_costs = edge_after_costs;
    
    // Position sizing
    decision.kelly_fraction = calculate_kelly_size(edge_after_costs / 10000.0, best_p, 1.0);
    
    double base_size = (decision.signal == Signal::PROBE_UP || decision.signal == Signal::PROBE_DOWN)
        ? config_.probe_position_dollars
        : config_.base_position_dollars;
    
    // Scale by Kelly (but cap at config max)
    decision.dollar_size = std::min(
        base_size * (1.0 + decision.kelly_fraction),
        config_.max_position_dollars
    );
    
    decision.shares = static_cast<int>(decision.dollar_size / best_price);
    decision.shares = std::min(decision.shares, config_.max_shares_per_side);
    
    // Calculate actual dollar size
    decision.dollar_size = decision.shares * best_price;
    
    // Order type (maker vs taker)
    decision.order_type = choose_order_type(decision);
    
    // Exit levels
    decision.stop_loss_price = best_price * (1.0 - config_.stop_loss_pct / 100.0);
    decision.take_profit_price = best_price * (1.0 + config_.take_profit_pct / 100.0);
    decision.max_hold_seconds = config_.max_hold_seconds;
    
    // Signal strength (0-1)
    decision.signal_strength = std::min(1.0, edge_after_costs / config_.min_edge_bps);
    
    // Reason
    std::ostringstream ss;
    ss << "P(" << best_side << ")=" << std::fixed << std::setprecision(1) << (best_p * 100) << "% "
       << "Edge=" << std::setprecision(0) << edge_after_costs << "bps "
       << "Mom=" << std::setprecision(1) << features_.momentum;
    decision.reason = ss.str();
    
    log_signal(decision);
    
    return decision;
}

double DirectionalEngine::calculate_expected_value(
    const std::string& side,
    double entry_price,
    const ProbabilityEstimate& prob,
    const FeeEstimate& fees
) {
    // Binary outcome:
    // WIN: Get $1 per share (minus exit fee)
    // LOSE: Get $0 per share
    
    double p_win = (side == "UP") ? prob.p_up : prob.p_down;
    
    // Cost to enter
    double cost_per_share = entry_price + fees.entry_fee / 100.0;
    
    // Payout if win (1.0 - exit fee per share)
    double win_payout = 1.0 - fees.exit_fee / 100.0;
    
    // Expected value per share
    double ev_per_share = p_win * win_payout - cost_per_share;
    
    // Return for 100 shares
    return ev_per_share * 100.0;
}

double DirectionalEngine::calculate_kelly_size(double edge, double win_prob, double loss_ratio) {
    // Kelly Criterion: f* = (p * b - q) / b
    // where p = win probability, q = 1-p, b = win/loss ratio
    // We use fractional Kelly for safety
    
    if (edge <= 0 || win_prob <= 0.5) return 0.0;
    
    double q = 1.0 - win_prob;
    double b = loss_ratio;  // For binary: win pays ~same as risk
    
    double full_kelly = (win_prob * b - q) / b;
    full_kelly = std::max(0.0, full_kelly);
    
    return full_kelly * config_.kelly_fraction;
}

OrderType DirectionalEngine::choose_order_type(const TradeDecision& decision) {
    // Prefer maker orders (lower fees) unless:
    // 1. Edge is very large (want certainty)
    // 2. Time is running out
    // 3. Market is moving fast
    
    bool big_edge = decision.edge_after_costs > config_.min_edge_bps + config_.maker_edge_premium;
    bool time_pressure = features_.time_left_sec < 120;
    bool fast_market = features_.vol_ratio > 1.5;
    
    if (big_edge || time_pressure || fast_market) {
        return OrderType::TAKER;
    }
    
    return OrderType::MAKER;
}

// ══════════════════════════════════════════════════════════════════════════════
// EXECUTION
// ══════════════════════════════════════════════════════════════════════════════

bool DirectionalEngine::execute_trade(const TradeDecision& decision) {
    // Rate limiting
    auto now = std::chrono::steady_clock::now();
    auto ms_since_last = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_order_time_).count();
    if (ms_since_last < config_.order_cooldown_ms) {
        return false;
    }
    
    if (orders_this_window_ >= config_.max_orders_per_window) {
        log(LogLevel::RISK, "LIMIT", "Max orders per window reached");
        return false;
    }
    
    bool success = false;
    
    switch (decision.signal) {
        case Signal::LONG_UP:
        case Signal::PROBE_UP:
        case Signal::LONG_DOWN:
        case Signal::PROBE_DOWN:
            success = execute_entry(decision);
            break;
            
        case Signal::EXIT_UP:
            success = execute_exit("UP", decision.reason);
            break;
            
        case Signal::EXIT_DOWN:
            success = execute_exit("DOWN", decision.reason);
            break;
            
        default:
            break;
    }
    
    if (success) {
        last_order_time_ = now;
        orders_this_window_++;
    }
    
    return success;
}

bool DirectionalEngine::execute_entry(const TradeDecision& decision) {
    if (!polymarket_client_) {
        log(LogLevel::ERROR, "EXEC", "No Polymarket client configured");
        return false;
    }
    
    std::string token_id = (decision.side == "UP") ? up_token_id_ : down_token_id_;
    std::string order_type_str = (decision.order_type == OrderType::TAKER) ? "FOK" : "GTC";
    
    // Log entry attempt
    std::ostringstream ss;
    ss << "🎯 ENTRY " << decision.side << " | " << decision.shares << " @ $" 
       << std::fixed << std::setprecision(2) << decision.target_price
       << " | " << order_type_str << " | " << decision.reason;
    log(LogLevel::TRADE, "ENTRY", ss.str());
    
    // Execute order
    auto result = polymarket_client_->place_order_native(
        token_id,
        "BUY",
        decision.shares,
        decision.target_price,
        order_type_str
    );
    
    if (result.success) {
        // Create position
        DirPosition pos;
        pos.token_id = token_id;
        pos.side = decision.side;
        pos.shares = decision.shares;
        pos.avg_entry_price = decision.target_price;
        pos.total_cost = decision.shares * decision.target_price;
        pos.entry_fee_paid = calculate_fees(decision.side, decision.target_price, decision.shares).entry_fee;
        pos.entry_time = std::chrono::system_clock::now();
        pos.entry_btc_price = latest_btc_.price;
        pos.entry_p_estimate = (decision.side == "UP") ? probability_.p_up : probability_.p_down;
        pos.stop_loss = decision.stop_loss_price;
        pos.take_profit = decision.take_profit_price;
        pos.max_hold_sec = decision.max_hold_seconds;
        
        if (decision.side == "UP") {
            up_position_ = pos;
        } else {
            down_position_ = pos;
        }
        
        std::ostringstream success_ss;
        success_ss << "✅ FILLED " << decision.side << " | " << decision.shares << " shares"
                   << " | Cost: $" << std::fixed << std::setprecision(2) << pos.total_cost;
        log(LogLevel::TRADE, "FILL", success_ss.str());
        
        return true;
    } else {
        std::ostringstream fail_ss;
        fail_ss << "❌ REJECTED: " << result.error;
        log(LogLevel::ERROR, "EXEC", fail_ss.str());
        return false;
    }
}

bool DirectionalEngine::execute_exit(const std::string& side, const std::string& reason) {
    DirPosition* pos = nullptr;
    if (side == "UP" && up_position_) {
        pos = &(*up_position_);
    } else if (side == "DOWN" && down_position_) {
        pos = &(*down_position_);
    }
    
    if (!pos || pos->shares <= 0) return false;
    if (!polymarket_client_) return false;
    
    // Get current bid (selling)
    double exit_price = (side == "UP") ? poly_prices_.up_bid : poly_prices_.down_bid;
    if (exit_price <= 0) exit_price = pos->current_price;
    
    // Log exit attempt
    std::ostringstream ss;
    ss << "🚪 EXIT " << side << " | " << pos->shares << " @ $" 
       << std::fixed << std::setprecision(2) << exit_price
       << " | Reason: " << reason;
    log(LogLevel::TRADE, "EXIT", ss.str());
    
    // Execute sell
    auto result = polymarket_client_->place_order_native(
        pos->token_id,
        "SELL",
        pos->shares,
        exit_price,
        "FOK"  // Always FOK for exits (want certainty)
    );
    
    if (result.success) {
        // Calculate P&L
        double gross_pnl = (exit_price - pos->avg_entry_price) * pos->shares;
        double exit_fee = calculate_fees(side, exit_price, pos->shares).entry_fee;  // Entry fee formula same as exit
        double net_pnl = gross_pnl - pos->entry_fee_paid - exit_fee;
        
        // Create trade record
        DirTradeRecord record;
        record.id = result.order_id;
        record.side = side;
        record.signal = (side == "UP") ? Signal::LONG_UP : Signal::LONG_DOWN;
        record.entry_price = pos->avg_entry_price;
        record.shares = pos->shares;
        record.entry_cost = pos->total_cost;
        record.entry_fee = pos->entry_fee_paid;
        record.entry_time = pos->entry_time;
        record.entry_btc = pos->entry_btc_price;
        record.entry_p_up = pos->entry_p_estimate;
        record.exit_price = exit_price;
        record.exit_fee = exit_fee;
        record.exit_time = std::chrono::system_clock::now();
        record.exit_btc = latest_btc_.price;
        record.exit_reason = reason;
        record.gross_pnl = gross_pnl;
        record.net_pnl = net_pnl;
        record.return_pct = (pos->total_cost > 0) ? (net_pnl / pos->total_cost) * 100.0 : 0.0;
        record.won = net_pnl > 0;
        
        // Update stats
        update_stats(record);
        log_trade(record);
        
        // Store in history
        trade_history_.push_back(record);
        if (trade_history_.size() > 100) {
            trade_history_.pop_front();
        }
        
        // Clear position
        if (side == "UP") {
            up_position_.reset();
        } else {
            down_position_.reset();
        }
        
        return true;
    } else {
        log(LogLevel::ERROR, "EXIT", "Exit failed: " + result.error);
        return false;
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// POSITION MANAGEMENT
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::check_exits() {
    if (up_position_) {
        check_stop_loss(*up_position_);
        check_take_profit(*up_position_);
        check_time_exit(*up_position_);
    }
    
    if (down_position_) {
        check_stop_loss(*down_position_);
        check_take_profit(*down_position_);
        check_time_exit(*down_position_);
    }
}

void DirectionalEngine::check_stop_loss(DirPosition& pos) {
    double current_price = (pos.side == "UP") ? poly_prices_.up_bid : poly_prices_.down_bid;
    pos.current_price = current_price;
    
    if (current_price <= pos.stop_loss && pos.stop_loss > 0) {
        execute_exit(pos.side, "STOP_LOSS triggered @ $" + std::to_string(current_price));
    }
}

void DirectionalEngine::check_take_profit(DirPosition& pos) {
    double current_price = (pos.side == "UP") ? poly_prices_.up_bid : poly_prices_.down_bid;
    
    if (current_price >= pos.take_profit && pos.take_profit > 0) {
        execute_exit(pos.side, "TAKE_PROFIT triggered @ $" + std::to_string(current_price));
    }
}

void DirectionalEngine::check_time_exit(DirPosition& pos) {
    // Exit before window expires
    if (config_.exit_before_expiry && features_.time_left_sec < config_.min_time_before_expiry) {
        execute_exit(pos.side, "TIME_EXIT: Window ending");
        return;
    }
    
    // Max hold time
    auto now = std::chrono::system_clock::now();
    auto hold_time = std::chrono::duration_cast<std::chrono::seconds>(now - pos.entry_time).count();
    
    if (hold_time >= pos.max_hold_sec && pos.max_hold_sec > 0) {
        execute_exit(pos.side, "MAX_HOLD time reached (" + std::to_string(hold_time) + "s)");
    }
}

void DirectionalEngine::update_position_pnl(DirPosition& pos) {
    double current_price = (pos.side == "UP") ? poly_prices_.up_bid : poly_prices_.down_bid;
    if (current_price <= 0) return;
    
    pos.current_price = current_price;
    pos.unrealized_pnl = (current_price - pos.avg_entry_price) * pos.shares;
    
    // Update markouts
    auto now = std::chrono::system_clock::now();
    auto hold_time = std::chrono::duration_cast<std::chrono::seconds>(now - pos.entry_time).count();
    
    if (hold_time >= 5 && pos.markout_5s == 0) {
        pos.markout_5s = pos.unrealized_pnl;
    }
    if (hold_time >= 30 && pos.markout_30s == 0) {
        pos.markout_30s = pos.unrealized_pnl;
    }
}

void DirectionalEngine::force_exit_all(const std::string& reason) {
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

bool DirectionalEngine::check_risk_limits(const TradeDecision& decision) {
    // Check daily loss limit
    if (daily_pnl_ <= -config_.max_daily_loss) {
        log(LogLevel::RISK, "LIMIT", "Daily loss limit reached: $" + std::to_string(daily_pnl_));
        return false;
    }
    
    // Check max position
    if (decision.dollar_size > config_.max_position_dollars) {
        return false;
    }
    
    // Check consecutive losses
    if (stats_.consecutive_losses >= config_.max_consecutive_losses) {
        pause_trading(config_.cooldown_after_loss_ms / 1000);
        return false;
    }
    
    // Check max loss per trade
    double max_loss = decision.dollar_size;  // Worst case: lose entire position
    if (max_loss > config_.max_loss_per_trade) {
        return false;
    }
    
    return true;
}

void DirectionalEngine::update_stats(const DirTradeRecord& trade) {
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
    
    if (trade.side == "UP") {
        stats_.up_trades++;
        stats_.up_pnl += trade.net_pnl;
    } else {
        stats_.down_trades++;
        stats_.down_pnl += trade.net_pnl;
    }
    
    stats_.total_pnl += trade.net_pnl;
    stats_.gross_pnl += trade.gross_pnl;
    stats_.total_fees += trade.entry_fee + trade.exit_fee;
    
    daily_pnl_ += trade.net_pnl;
    
    // Win rate
    stats_.win_rate = (stats_.total_trades > 0) 
        ? (double)stats_.winning_trades / stats_.total_trades * 100.0 
        : 0.0;
    
    // Profit factor
    double total_wins = stats_.avg_win * stats_.winning_trades;
    double total_losses = stats_.avg_loss * stats_.losing_trades;
    stats_.profit_factor = (total_losses > 0) ? total_wins / total_losses : 999.0;
    
    // Expectancy
    stats_.expectancy = (stats_.total_trades > 0) 
        ? stats_.total_pnl / stats_.total_trades 
        : 0.0;
    
    // Drawdown
    if (stats_.total_pnl > session_high_water_) {
        session_high_water_ = stats_.total_pnl;
    }
    stats_.current_drawdown = session_high_water_ - stats_.total_pnl;
    stats_.max_drawdown = std::max(stats_.max_drawdown, stats_.current_drawdown);
    
    // Check drawdown limit
    double drawdown_pct = (session_high_water_ > 0) 
        ? (stats_.current_drawdown / session_high_water_) * 100.0 
        : 0.0;
    if (drawdown_pct > config_.max_drawdown_pct) {
        pause_trading(60);  // Pause for 1 minute
        log(LogLevel::RISK, "DRAWDOWN", "Max drawdown exceeded: " + std::to_string(drawdown_pct) + "%");
    }
}

void DirectionalEngine::check_circuit_breakers() {
    // Volatility circuit breaker
    if (features_.vol_ratio > config_.vol_spike_multiplier) {
        pause_trading(static_cast<int>(config_.pause_duration_sec));
        log(LogLevel::RISK, "CIRCUIT", "Volatility spike detected (ratio=" + std::to_string(features_.vol_ratio) + ")");
    }
}

void DirectionalEngine::pause_trading(int seconds) {
    paused_ = true;
    pause_until_ = std::chrono::system_clock::now() + std::chrono::seconds(seconds);
    log(LogLevel::RISK, "PAUSE", "Trading paused for " + std::to_string(seconds) + " seconds");
}

// ══════════════════════════════════════════════════════════════════════════════
// LOGGING
// ══════════════════════════════════════════════════════════════════════════════

void DirectionalEngine::log(LogLevel level, const std::string& category, const std::string& message) {
    LogEntry entry;
    entry.timestamp = std::chrono::system_clock::now();
    entry.level = level;
    entry.category = category;
    entry.message = message;
    entry.btc_price = latest_btc_.price;
    entry.p_up = probability_.p_up;
    
    // Console output with pretty formatting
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
    
    // Buffer for API
    log_buffer_.push_back(entry);
    if (log_buffer_.size() > 500) {
        log_buffer_.pop_front();
    }
    
    // Callback
    if (log_callback_) {
        log_callback_(entry);
    }
}

void DirectionalEngine::log_trade(const DirTradeRecord& trade) {
    std::ostringstream ss;
    
    if (trade.won) {
        ss << "💰 WIN  ";
    } else {
        ss << "💸 LOSS ";
    }
    
    ss << trade.side << " | "
       << "Entry: $" << std::fixed << std::setprecision(2) << trade.entry_price
       << " → Exit: $" << trade.exit_price
       << " | PnL: " << (trade.net_pnl >= 0 ? "+" : "") << "$" << trade.net_pnl
       << " (" << (trade.return_pct >= 0 ? "+" : "") << std::setprecision(1) << trade.return_pct << "%)"
       << " | " << trade.exit_reason;
    
    log(LogLevel::TRADE, "RESULT", ss.str());
    
    // Log running stats
    std::ostringstream stats_ss;
    stats_ss << "📊 Session: " << stats_.total_trades << " trades | "
             << "WR: " << std::setprecision(0) << stats_.win_rate << "% | "
             << "PnL: " << (stats_.total_pnl >= 0 ? "+" : "") << "$" << std::setprecision(2) << stats_.total_pnl
             << " | PF: " << std::setprecision(2) << stats_.profit_factor;
    log(LogLevel::MODEL, "STATS", stats_ss.str());
}

void DirectionalEngine::log_signal(const TradeDecision& decision) {
    std::ostringstream ss;
    ss << "Signal: " << decision.side
       << " | Edge: " << std::fixed << std::setprecision(0) << decision.edge_after_costs << " bps"
       << " | Size: $" << std::setprecision(2) << decision.dollar_size
       << " | " << decision.reason;
    log(LogLevel::SIGNAL, "EVAL", ss.str());
}

void DirectionalEngine::set_log_callback(LogCallback callback) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    log_callback_ = callback;
}

// ══════════════════════════════════════════════════════════════════════════════
// HELPERS
// ══════════════════════════════════════════════════════════════════════════════

double DirectionalEngine::get_best_bid(const DirOrderbook& book) const {
    if (book.bids.empty()) return 0.0;
    return book.bids[0].first;
}

double DirectionalEngine::get_best_ask(const DirOrderbook& book) const {
    if (book.asks.empty()) return 1.0;
    return book.asks[0].first;
}

double DirectionalEngine::get_mid_price(const DirOrderbook& book) const {
    return (get_best_bid(book) + get_best_ask(book)) / 2.0;
}

int DirectionalEngine::get_time_left_seconds() const {
    if (window_start_ts_ <= 0) return 0;
    
    auto now = std::chrono::system_clock::now();
    auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
    int secs_into_window = static_cast<int>(now_sec - window_start_ts_);
    return std::max(0, 900 - secs_into_window);
}

bool DirectionalEngine::is_in_trading_window() const {
    int time_left = get_time_left_seconds();
    return time_left > config_.min_time_before_expiry && time_left <= 900;
}

// ══════════════════════════════════════════════════════════════════════════════
// GETTERS
// ══════════════════════════════════════════════════════════════════════════════

DirectionalConfig DirectionalEngine::get_config() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return config_;
}

void DirectionalEngine::update_config(const DirectionalConfig& config) {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    config_ = config;
    log(LogLevel::SYSTEM, "CONFIG", "Configuration updated");
}

SessionStats DirectionalEngine::get_stats() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    auto stats = stats_;
    stats.uptime_seconds = std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now() - stats_.session_start
    ).count();
    return stats;
}

DirPosition DirectionalEngine::get_position(const std::string& side) const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    if (side == "UP" && up_position_) return *up_position_;
    if (side == "DOWN" && down_position_) return *down_position_;
    return DirPosition{};
}

ProbabilityEstimate DirectionalEngine::get_probability() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return probability_;
}

PriceFeatures DirectionalEngine::get_features() const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    return features_;
}

std::vector<DirTradeRecord> DirectionalEngine::get_recent_trades(int count) const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    std::vector<DirTradeRecord> trades;
    int n = std::min(count, (int)trade_history_.size());
    for (int i = 0; i < n; i++) {
        trades.push_back(trade_history_[trade_history_.size() - 1 - i]);
    }
    return trades;
}

std::vector<LogEntry> DirectionalEngine::get_recent_logs(int count) const {
    std::lock_guard<std::recursive_mutex> lock(mutex_);
    std::vector<LogEntry> logs;
    int n = std::min(count, (int)log_buffer_.size());
    for (int i = 0; i < n; i++) {
        logs.push_back(log_buffer_[log_buffer_.size() - 1 - i]);
    }
    return logs;
}

} // namespace poly

