#include "directional_engine_v2.hpp"
#include "binance_ws.hpp"
#include "async_writer.hpp"
#include "database.hpp"
#include "api_server.hpp"
#include "polymarket_client.hpp"
#include "websocket_client.hpp"
#include "ws_server.hpp"

#include <iostream>
#include <csignal>
#include <memory>
#include <thread>
#include <atomic>
#include <ctime>
#include <iomanip>
#include <sstream>
#include <curl/curl.h>
#include <nlohmann/json.hpp>
#include <regex>

// ════════════════════════════════════════════════════════════════════════════════════
//  Directional bot - BTC 5-minute markets
//  One side per window (UP or DOWN), max $50; profit take / stop / trail
//  
//  v2.0 FIXES:
//  ✅ Correct Polymarket fee model (output asset basis)
//  ✅ Dynamic threshold (not fixed MIN_EDGE_BPS)
//  ✅ Mark-to-model EV for scalps
//  ✅ Per-second volatility (no annualization)
//  ✅ Distance-to-open probability model
//  ✅ Avoid taker near 0.50 (fees are max there)
//  ✅ Size by max loss
// ════════════════════════════════════════════════════════════════════════════════════

using poly::add_log;
using poly::set_live_prices;
using poly::set_market_info;

namespace {
    std::unique_ptr<poly::APIServer> g_api_server;
    std::unique_ptr<poly::WebSocketPriceStream> g_poly_ws;
    std::unique_ptr<poly::BinanceWebSocket> g_binance_ws;
    std::unique_ptr<poly::DirectionalEngineV2> g_engine;
    
    std::atomic<bool> g_running{true};
    
    // Orderbook data for dashboard broadcast
    std::mutex g_orderbook_mutex;
    double g_up_ask = 0, g_up_bid = 0, g_down_ask = 0, g_down_bid = 0;
    double g_up_ask_size = 0, g_up_bid_size = 0, g_down_ask_size = 0, g_down_bid_size = 0;
    
    // Current tokens
    std::string g_up_token;
    std::string g_down_token;
    std::mutex g_price_mutex;
    
    // CURL for market info
    CURL* g_curl_market = nullptr;
    
    void signal_handler(int signal) {
        if (signal == SIGINT || signal == SIGTERM) {
            std::cout << "\n[SHUTDOWN] 🛑 Signal received - shutting down gracefully..." << std::endl;
            g_running = false;
            if (g_engine) g_engine->stop();
            if (g_poly_ws) g_poly_ws->stop();
            if (g_binance_ws) g_binance_ws->stop();
            if (g_api_server) g_api_server->stop();
        }
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // 5-MINUTE WINDOW SUPPORT (btc-updown-5m markets)
    // ═══════════════════════════════════════════════════════════════════════════
    
    constexpr int WINDOW_SECONDS = 300;  // 5 minutes = 300 seconds
    
    int64_t get_current_window_timestamp() {
        auto now = std::chrono::system_clock::now();
        auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
        return (now_sec / WINDOW_SECONDS) * WINDOW_SECONDS;
    }
    
    int get_seconds_into_window() {
        auto now = std::chrono::system_clock::now();
        auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
        return now_sec % WINDOW_SECONDS;
    }
    
    std::string generate_market_slug(int64_t timestamp) {
        // 5-minute market format: btc-updown-5m-{epoch_timestamp}
        const char* prefix_env = std::getenv("MARKET_PREFIX");
        std::string prefix = prefix_env ? std::string(prefix_env) : "btc";
        return prefix + "-updown-5m-" + std::to_string(timestamp);
    }
    
    size_t write_cb(void* contents, size_t size, size_t nmemb, std::string* s) {
        s->append((char*)contents, size * nmemb);
        return size * nmemb;
    }
    
    bool fetch_market_tokens(const std::string& slug, std::string& question, int& up_fee_bps, int& down_fee_bps) {
        if (!g_curl_market) {
            g_curl_market = curl_easy_init();
            if (!g_curl_market) return false;
            curl_easy_setopt(g_curl_market, CURLOPT_WRITEFUNCTION, write_cb);
            curl_easy_setopt(g_curl_market, CURLOPT_TIMEOUT, 5L);
            curl_easy_setopt(g_curl_market, CURLOPT_USERAGENT, "PolyTrader-HFT/2.0");
        }
        
        std::string url = "https://gamma-api.polymarket.com/markets/slug/" + slug;
        std::string response;
        
        curl_easy_setopt(g_curl_market, CURLOPT_URL, url.c_str());
        curl_easy_setopt(g_curl_market, CURLOPT_WRITEDATA, &response);
        
        if (curl_easy_perform(g_curl_market) != CURLE_OK) return false;
        
        try {
            auto j = nlohmann::json::parse(response);
            question = j.value("question", "");
            
            // Get fee rate bps (CRITICAL - must fetch dynamically!)
            up_fee_bps = j.value("feeRateBps", 200);  // Default 2% for 15-min
            down_fee_bps = j.value("feeRateBps", 200);
            
            // clobTokenIds can be a JSON array or a string representation of array
            if (j.contains("clobTokenIds")) {
                std::vector<std::string> token_ids;
                
                if (j["clobTokenIds"].is_array()) {
                    // Direct JSON array
                    std::cout << "[MARKET] clobTokenIds is array" << std::endl;
                    for (const auto& token : j["clobTokenIds"]) {
                        token_ids.push_back(token.get<std::string>());
                    }
                } else if (j["clobTokenIds"].is_string()) {
                    // String representation - parse with regex
                    std::string tokens_str = j["clobTokenIds"].get<std::string>();
                    std::cout << "[MARKET] clobTokenIds is string: " << tokens_str.substr(0, 60) << "..." << std::endl;
                    std::regex token_regex("\"(\\d+)\"");
                    std::smatch matches;
                    std::string::const_iterator search_start(tokens_str.cbegin());
                    
                    while (std::regex_search(search_start, tokens_str.cend(), matches, token_regex)) {
                        token_ids.push_back(matches[1].str());
                        search_start = matches.suffix().first;
                    }
                } else {
                    std::cout << "[MARKET] clobTokenIds has unknown type" << std::endl;
                }
                
                std::cout << "[MARKET] Found " << token_ids.size() << " tokens" << std::endl;
                if (token_ids.size() >= 2) {
                    g_up_token = token_ids[0];
                    g_down_token = token_ids[1];
                    std::cout << "[MARKET] UP: " << g_up_token.substr(0, 30) << "..." << std::endl;
                    std::cout << "[MARKET] DOWN: " << g_down_token.substr(0, 30) << "..." << std::endl;
                    return true;
                }
            } else {
                std::cout << "[MARKET] No clobTokenIds in response" << std::endl;
            }
        } catch (...) {}
        
        return false;
    }
    
    // Beautiful console banner
    void print_banner() {
        std::cout << R"(
╔══════════════════════════════════════════════════════════════════════════════╗
║                                                                              ║
║   DIRECTIONAL  │  BTC 5‑min  │  Max $50                                  ║
║                                                                              ║
║   ████████╗██████╗  █████╗ ██████╗ ███████╗██████╗                          ║
║   ╚══██╔══╝██╔══██╗██╔══██╗██╔══██╗██╔════╝██╔══██╗                         ║
║      ██║   ██████╔╝███████║██║  ██║█████╗  ██████╔╝                          ║
║      ██║   ██╔══██╗██╔══██║██║  ██║██╔══╝  ██╔══██╗                          ║
║      ██║   ██║  ██║██║  ██║██████╔╝███████╗██║  ██║                          ║
║      ╚═╝   ╚═╝  ╚═╝╚═╝  ╚═╝╚═════╝ ╚══════╝╚═╝  ╚═╝                          ║
║                                                                              ║
║   One strategy: BTC 5‑min markets (btc-updown-5m), one side per window       ║
║                                                                              ║
╠══════════════════════════════════════════════════════════════════════════════╣
║   ⚡ v2.3 UPDATES:                                                            ║
║   ✅ 5-MINUTE windows (btc-updown-5m-{epoch})                                ║
║   ✅ Dynamic threshold = costs + uncertainty buffer                          ║
║   ✅ P(UP) = Φ((Δ + μt) / σ√t) using distance-to-open                       ║
║   ✅ Avoid taker near 0.50 (fees are 156+ bps per side there!)               ║
║   ✅ Size by max loss, not fixed dollars                                     ║
║   ✅ Window: 300s (5 min) | Entry after 10s | Exit 60s before end            ║
╚══════════════════════════════════════════════════════════════════════════════╝
)" << std::endl;
    }
    
    // Clean status display (no boxes - they render poorly in PM2)
    void print_status(const poly::DirectionalEngineV2& engine, double btc_price) {
        auto stats = engine.get_stats();
        auto prob = engine.get_probability();
        auto btc_state = engine.get_btc_state();
        
        int time_left = WINDOW_SECONDS - get_seconds_into_window();
        
        // Time
        auto now_t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
        std::tm* tm_now = std::localtime(&now_t);
        char time_buf[16];
        std::strftime(time_buf, sizeof(time_buf), "%H:%M:%S", tm_now);
        
        std::cout << std::endl;
        std::cout << "═══════════════════════════════════════════════════════════════════════" << std::endl;
        std::cout << "  STATUS " << time_buf << " | BTC: $" << std::fixed << std::setprecision(2) << btc_price 
                  << " | Time: " << time_left << "s | P(UP): " << std::setprecision(1) << (prob.p_up * 100) << "%" << std::endl;
        std::cout << "  Delta: " << std::showpos << std::setprecision(1) << btc_state.delta_bps << std::noshowpos 
                  << " bps | z: " << std::showpos << std::setprecision(2) << prob.z_score << std::noshowpos 
                  << " | Vol: " << std::setprecision(1) << btc_state.sigma_1s_bps << " bps/s" << std::endl;
        std::cout << "───────────────────────────────────────────────────────────────────────" << std::endl;
        std::cout << "  SESSION: " << stats.total_trades << " trades | WR: " << std::setprecision(0) << stats.win_rate << "%" 
                  << " | PnL: " << (stats.total_pnl >= 0 ? "+" : "") << "$" << std::setprecision(2) << stats.total_pnl 
                  << " | PF: " << stats.profit_factor << std::endl;
        std::cout << "  RISK: DD $" << stats.current_drawdown << " | MaxDD $" << stats.max_drawdown 
                  << " | Maker/Taker: " << stats.maker_entries << "/" << stats.taker_entries << std::endl;
        std::cout << "═══════════════════════════════════════════════════════════════════════" << std::endl;
        std::cout << std::flush;
    }
}

int main() {
    print_banner();
    
    std::signal(SIGINT, signal_handler);
    std::signal(SIGTERM, signal_handler);
    
    curl_global_init(CURL_GLOBAL_ALL);
    
    try {
        // ═══════════════════════════════════════════════════════════════════════════
        // CONFIGURATION v2.0 - Read from environment variables
        // ═══════════════════════════════════════════════════════════════════════════
        
        poly::DirectionalConfigV2 config;
        
        // Dynamic threshold parameters (NEW in v2!)
        const char* base_buffer_env = std::getenv("BASE_UNCERTAINTY_BUFFER_BPS");
        config.base_uncertainty_buffer_bps = base_buffer_env ? std::stod(base_buffer_env) : 30.0;
        
        const char* conf_scale_env = std::getenv("CONFIDENCE_BUFFER_SCALE");
        config.confidence_buffer_scale = conf_scale_env ? std::stod(conf_scale_env) : 2.0;
        
        const char* vol_scale_env = std::getenv("VOLATILITY_BUFFER_SCALE");
        config.volatility_buffer_scale = vol_scale_env ? std::stod(vol_scale_env) : 0.5;
        
        // High-fee zone avoidance (NEW in v2!)
        const char* fee_zone_env = std::getenv("HIGH_FEE_ZONE_THRESHOLD");
        config.high_fee_zone_threshold = fee_zone_env ? std::stod(fee_zone_env) : 0.10;
        
        const char* taker_override_env = std::getenv("TAKER_OVERRIDE_EDGE_BPS");
        config.taker_override_edge_bps = taker_override_env ? std::stod(taker_override_env) : 300.0;
        
        // Position sizing (by max loss, not fixed dollars!)
        const char* max_loss_trade_env = std::getenv("MAX_LOSS_PER_TRADE");
        config.max_loss_per_trade_usdc = max_loss_trade_env ? std::stod(max_loss_trade_env) : 120.0;
        
        const char* kelly_env = std::getenv("KELLY_FRACTION");
        config.kelly_fraction = kelly_env ? std::stod(kelly_env) : 0.15;
        
        const char* max_pos_env = std::getenv("MAX_POSITION_USDC");
        config.max_position_usdc = max_pos_env ? std::stod(max_pos_env) : 100.0;  // $100 max for LIVE
        
        const char* max_shares_env = std::getenv("MAX_SHARES_PER_SIDE");
        config.max_shares_per_side = max_shares_env ? std::stoi(max_shares_env) : 100;  // 🔒 100 shares HARDCAP
        
        // Risk limits
        const char* max_daily_env = std::getenv("MAX_DAILY_LOSS");
        config.max_daily_loss_usdc = max_daily_env ? std::stod(max_daily_env) : 100.0;
        
        const char* max_dd_env = std::getenv("MAX_DRAWDOWN_PCT");
        config.max_drawdown_pct = max_dd_env ? std::stod(max_dd_env) : 5.0;
        
        // Execution
        const char* cooldown_env = std::getenv("ORDER_COOLDOWN_MS");
        config.order_cooldown_ms = cooldown_env ? std::stoi(cooldown_env) : 100;
        
        const char* max_orders_env = std::getenv("MAX_ORDERS_PER_WINDOW");
        config.max_orders_per_window = max_orders_env ? std::stoi(max_orders_env) : 4;
        
        // Exit rules - STOP LOSS at 25% loss (trigger when bet is 25% in loss)
        const char* stop_pct_env = std::getenv("STOP_LOSS_PCT");
        config.stop_loss_pct = stop_pct_env ? std::stod(stop_pct_env) : 25.0;
        
        const char* max_hold_env = std::getenv("MAX_HOLD_SEC");
        config.max_hold_sec = max_hold_env ? std::stoi(max_hold_env) : 180;  // 3 min default
        
        // Paper mode - default to paper for safety
        const char* trading_mode_env = std::getenv("TRADING_MODE");
        config.paper_mode = !trading_mode_env || std::string(trading_mode_env) != "LIVE";
        
        // Print config
        std::cout << "\n";
        std::cout << "╔══════════════════════════════════════════════════════════════╗\n";
        std::cout << "║  ⚙️  CONFIGURATION v2.0                                       ║\n";
        std::cout << "╠══════════════════════════════════════════════════════════════╣\n";
        std::cout << "║  DYNAMIC THRESHOLD (NOT fixed MIN_EDGE!):                    ║\n";
        std::cout << "║    Base Buffer:     " << std::setw(5) << config.base_uncertainty_buffer_bps << " bps                            ║\n";
        std::cout << "║    Conf Scale:      " << std::setw(5) << config.confidence_buffer_scale << " x                              ║\n";
        std::cout << "║    Vol Scale:       " << std::setw(5) << config.volatility_buffer_scale << " x                              ║\n";
        std::cout << "║  HIGH-FEE ZONE AVOIDANCE:                                    ║\n";
        std::cout << "║    Threshold:       " << std::setw(5) << config.high_fee_zone_threshold << " from 0.50                      ║\n";
        std::cout << "║    Taker Override:  " << std::setw(5) << config.taker_override_edge_bps << " bps                            ║\n";
        std::cout << "║  POSITION SIZING (by max loss!):                             ║\n";
        std::cout << "║    Max Loss/Trade:  $" << std::setw(4) << config.max_loss_per_trade_usdc << "                               ║\n";
        std::cout << "║    Max Position:    $" << std::setw(4) << config.max_position_usdc << "                               ║\n";
        std::cout << "║    Kelly Fraction:  " << std::setw(5) << (config.kelly_fraction * 100) << " %                              ║\n";
        std::cout << "║  RISK:                                                       ║\n";
        std::cout << "║    Max Daily Loss:  $" << std::setw(4) << config.max_daily_loss_usdc << "                               ║\n";
        std::cout << "║    Max Drawdown:    " << std::setw(5) << config.max_drawdown_pct << " %                              ║\n";
        std::cout << "║  MODE:                                                       ║\n";
        std::cout << "║    " << (config.paper_mode ? "📝 PAPER MODE (simulated trades)" : "🔴 LIVE MODE (real trades)") << "                      ║\n";
        std::cout << "╚══════════════════════════════════════════════════════════════╝\n\n";
        
        // ═══════════════════════════════════════════════════════════════════════════
        // INITIALIZE COMPONENTS
        // ═══════════════════════════════════════════════════════════════════════════
        
        // Database
        const char* db_url_env = std::getenv("DATABASE_URL");
        std::string db_url = db_url_env ? db_url_env : 
            "postgresql://polytrader:polytrader@localhost:5432/polytrader";
        
        std::cout << "[DB] Connecting..." << std::endl;
        poly::Database db(db_url);
        if (db.connect()) {
            std::cout << "[DB] ✅ Connected" << std::endl;
        } else {
            std::cerr << "[DB] ⚠️  Connection failed - trades will NOT be saved!" << std::endl;
        }
        
        // Create directional engine v2
        g_engine = std::make_unique<poly::DirectionalEngineV2>(config);
        
        // Initialize Polymarket client
        auto polymarket_client = std::make_shared<poly::PolymarketClient>();
        polymarket_client->set_executor_path("scripts/order_executor.py");
        g_engine->set_polymarket_client(polymarket_client);

        // Persist each closed trade to DB so /trades page can show full history (283+)
        g_engine->set_persist_trade_callback([&db](const poly::DirTradeRecord& record, const std::string& market_slug, const std::string& token_id) {
            poly::TradeRecord tr;
            tr.id = record.id.empty() ? ("dir-" + std::to_string(std::chrono::system_clock::now().time_since_epoch().count())) : record.id;
            tr.market_slug = market_slug;
            tr.leg = record.won ? 1 : 2;
            tr.side = record.side;
            tr.token_id = token_id;
            tr.shares = static_cast<double>(record.shares);
            tr.price = record.entry_price;
            tr.cost = record.entry_cost;
            tr.fee = record.entry_fee;
            tr.timestamp = std::chrono::system_clock::to_time_t(record.exit_time);
            tr.pnl = record.net_pnl;
            if (db.insert_trade(tr)) {
                std::cout << "[DB] ✓ Directional trade saved: " << record.side << " PnL $" << std::fixed << std::setprecision(2) << record.net_pnl << std::endl;
            }
        });
        
        // Check live trading
        if (polymarket_client->is_live_trading_available()) {
            std::cout << "[WALLET] ✅ Live trading credentials detected" << std::endl;
            add_log("info", "WALLET", "Live trading enabled - v2.0");
            poly::init_wallet_address();
        } else {
            std::cout << "[WALLET] 📝 Paper trading mode (set POLYMARKET_PRIVATE_KEY for live)" << std::endl;
        }
        
        // ═══════════════════════════════════════════════════════════════════════════
        // BINANCE WEBSOCKET - Fast BTC price feed
        // ═══════════════════════════════════════════════════════════════════════════
        
        g_binance_ws = std::make_unique<poly::BinanceWebSocket>();
        
        // Trade callback - feed to engine
        g_binance_ws->set_trade_callback([](const poly::BinanceTrade& trade) {
            if (g_engine) {
                g_engine->on_btc_price(trade.price, trade.trade_time_ms);
            }
        });
        
        // Book ticker callback
        g_binance_ws->set_book_callback([](const poly::BinanceBookTicker& book) {
            // Can use for more accurate pricing if needed
            (void)book;
        });
        
        g_binance_ws->start();
        std::cout << "[BINANCE] ✅ WebSocket client started" << std::endl;
        
        // ═══════════════════════════════════════════════════════════════════════════
        // POLYMARKET WEBSOCKET - Orderbook updates
        // ═══════════════════════════════════════════════════════════════════════════
        
        g_poly_ws = std::make_unique<poly::WebSocketPriceStream>();
        
        // Orderbook callback - also broadcast to dashboard
        g_poly_ws->set_orderbook_callback([](const poly::OrderbookUpdate& update) {
            if (!g_engine) return;
            
            poly::DirOrderbook snapshot;
            snapshot.asks = update.asks;
            snapshot.bids = update.bids;
            snapshot.timestamp = std::chrono::system_clock::now();
            
            g_engine->on_orderbook(update.token_id, snapshot);
            
            // Store best prices for dashboard broadcast
            {
                std::lock_guard<std::mutex> lock(g_orderbook_mutex);
                if (update.token_id == g_up_token) {
                    if (!update.asks.empty()) {
                        g_up_ask = update.asks.front().first;
                        g_up_ask_size = update.asks.front().second;
                    }
                    if (!update.bids.empty()) {
                        g_up_bid = update.bids.front().first;
                        g_up_bid_size = update.bids.front().second;
                    }
                    // Store full orderbook for API
                    poly::set_orderbook_data("UP", update.asks, update.bids);
                } else if (update.token_id == g_down_token) {
                    if (!update.asks.empty()) {
                        g_down_ask = update.asks.front().first;
                        g_down_ask_size = update.asks.front().second;
                    }
                    if (!update.bids.empty()) {
                        g_down_bid = update.bids.front().first;
                        g_down_bid_size = update.bids.front().second;
                    }
                    // Store full orderbook for API
                    poly::set_orderbook_data("DOWN", update.asks, update.bids);
                }
            }
            
            // Broadcast orderbook update to dashboard immediately
            nlohmann::json ob_msg;
            ob_msg["type"] = "orderbook";
            {
                std::lock_guard<std::mutex> lock(g_orderbook_mutex);
                ob_msg["upAsk"] = g_up_ask;
                ob_msg["upBid"] = g_up_bid;
                ob_msg["downAsk"] = g_down_ask;
                ob_msg["downBid"] = g_down_bid;
                ob_msg["upAskSize"] = g_up_ask_size;
                ob_msg["upBidSize"] = g_up_bid_size;
                ob_msg["downAskSize"] = g_down_ask_size;
                ob_msg["downBidSize"] = g_down_bid_size;
            }
            poly::broadcast_orderbook(ob_msg.dump());
        });
        
        g_poly_ws->start();
        std::cout << "[POLYMARKET] ✅ WebSocket client started" << std::endl;
        
        // ═══════════════════════════════════════════════════════════════════════════
        // API SERVER & DASHBOARD
        // ═══════════════════════════════════════════════════════════════════════════
        
        const char* bot_port_env = std::getenv("BOT_PORT");
        const char* ws_port_env = std::getenv("WS_PORT");
        const char* ob_ws_port_env = std::getenv("OB_WS_PORT");
        
        int bot_port = bot_port_env ? std::atoi(bot_port_env) : 3001;
        int ws_port = ws_port_env ? std::atoi(ws_port_env) : 3002;
        int ob_ws_port = ob_ws_port_env ? std::atoi(ob_ws_port_env) : 3003;
        
        // Note: API server needs TradingEngine for compatibility
        // TODO: Refactor API server to work with DirectionalEngineV2 directly
        poly::Config dummy_config;
        poly::TradingEngine dummy_engine(dummy_config);
        poly::set_engine_ptr(&dummy_engine);
        // "exit" command from dashboard closes current position
        poly::set_force_exit_callback([&](const std::string& reason) {
            if (g_engine) g_engine->force_exit_all(reason);
        });
        
        g_api_server = std::make_unique<poly::APIServer>(dummy_engine, db, bot_port);
        g_api_server->start();

        // Expose directional trades to GET /status and /api/status for dashboard /trades page
        poly::set_directional_trades_callback([]() {
            nlohmann::json arr = nlohmann::json::array();
            if (!g_engine) return arr;
            auto recent = g_engine->get_recent_trades(500);
            for (const auto& trade : recent) {
                auto time_t = std::chrono::system_clock::to_time_t(trade.exit_time);
                char time_buf[20];
                std::strftime(time_buf, sizeof(time_buf), "%H:%M:%S", std::localtime(&time_t));
                arr.push_back({
                    {"timestamp", time_buf},
                    {"exitTimeEpoch", static_cast<int64_t>(std::chrono::system_clock::to_time_t(trade.exit_time))},
                    {"side", trade.side},
                    {"entryPrice", trade.entry_price},
                    {"exitPrice", trade.exit_price},
                    {"shares", trade.shares},
                    {"pnl", trade.net_pnl},
                    {"reason", trade.exit_reason},
                    {"isWin", trade.won}
                });
            }
            return arr;
        });
        
        poly::start_ws_server(ws_port);
        poly::start_orderbook_ws_server(ob_ws_port);
        
        std::cout << "\n";
        std::cout << "✅ API:          http://localhost:" << bot_port << "\n";
        std::cout << "✅ Dashboard WS: ws://localhost:" << ws_port << "\n";
        std::cout << "✅ Orderbook WS: ws://localhost:" << ob_ws_port << "\n";
        std::cout << "\n";
        
        // ═══════════════════════════════════════════════════════════════════════════
        // START ENGINE
        // ═══════════════════════════════════════════════════════════════════════════
        
        g_engine->start();
        
        std::cout << "╔══════════════════════════════════════════════════════════════╗\n";
        std::cout << "║  🚀 Directional running (BTC 5m, max $50)                   ║\n";
        std::cout << "║  Press Ctrl+C to stop                                        ║\n";
        std::cout << "╚══════════════════════════════════════════════════════════════╝\n\n";
        
        // ═══════════════════════════════════════════════════════════════════════════
        // MAIN LOOP
        // ═══════════════════════════════════════════════════════════════════════════
        
        std::string current_slug;
        int64_t current_window_ts = 0;
        auto last_status_time = std::chrono::steady_clock::now();
        auto last_log_time = std::chrono::steady_clock::now();
        
        // Pre-fetch state
        std::string next_up_token;
        std::string next_down_token;
        std::string next_slug;
        std::string next_question;
        int next_up_fee_bps = 200;
        int next_down_fee_bps = 200;
        bool next_tokens_ready = false;
        
        while (g_running) {
            int secs_in_window = get_seconds_into_window();
            int time_left = WINDOW_SECONDS - secs_in_window;
            
            // Sleep between iterations
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
            
            int64_t window_ts = get_current_window_timestamp();
            
            // ═══ PRE-FETCH NEXT MARKET ═══
            if (time_left <= 20 && time_left > 0 && !next_tokens_ready) {
                int64_t next_window_ts = window_ts + WINDOW_SECONDS;
                next_slug = generate_market_slug(next_window_ts);
                
                // Silent pre-fetch
                
                std::string old_up = g_up_token;
                std::string old_down = g_down_token;
                
                if (fetch_market_tokens(next_slug, next_question, next_up_fee_bps, next_down_fee_bps)) {
                    next_up_token = g_up_token;
                    next_down_token = g_down_token;
                    next_tokens_ready = true;
                    
                    g_up_token = old_up;
                    g_down_token = old_down;
                    
                    // Next market ready (silent)
                    
                    // Pre-subscribe
                    g_poly_ws->subscribe(next_up_token);
                    g_poly_ws->subscribe(next_down_token);
                }
            }
            
            // ═══ MARKET SWITCH ═══
            if (window_ts != current_window_ts) {
                current_window_ts = window_ts;
                current_slug = generate_market_slug(window_ts);
                
                auto switch_start = std::chrono::high_resolution_clock::now();
                
                std::cout << "\n";
                std::cout << "╔══════════════════════════════════════════════════════════════╗\n";
                std::cout << "║  🔄 NEW MARKET WINDOW                                        ║\n";
                std::cout << "╠══════════════════════════════════════════════════════════════╣\n";
                std::cout << "║  " << std::left << std::setw(58) << current_slug.substr(0, 58) << "  ║\n";
                std::cout << "╚══════════════════════════════════════════════════════════════╝\n\n";
                
                int up_fee_bps = 200;
                int down_fee_bps = 200;
                
                // Use pre-fetched tokens
                if (next_tokens_ready && next_slug == current_slug) {
                    g_poly_ws->reconnect();
                    
                    int wait_count = 0;
                    while (!g_poly_ws->is_connected() && wait_count < 50) {
                        std::this_thread::sleep_for(std::chrono::milliseconds(100));
                        wait_count++;
                    }
                    
                    g_up_token = next_up_token;
                    g_down_token = next_down_token;
                    up_fee_bps = next_up_fee_bps;
                    down_fee_bps = next_down_fee_bps;
                    
                    g_poly_ws->subscribe(g_up_token);
                    g_poly_ws->subscribe(g_down_token);
                    
                    g_engine->set_market(current_slug, g_up_token, g_down_token);
                    g_engine->set_fee_rate_bps(up_fee_bps, down_fee_bps);
                    g_engine->set_window_start(window_ts);
                    
                    set_market_info(current_slug, next_question);
                    poly::set_market_token_ids(g_up_token, g_down_token);
                    
                    // Silently using pre-fetched tokens
                } else {
                    std::string question;
                    if (fetch_market_tokens(current_slug, question, up_fee_bps, down_fee_bps)) {
                        g_poly_ws->reconnect();
                        int wait_count = 0;
                        while (!g_poly_ws->is_connected() && wait_count < 50) {
                            std::this_thread::sleep_for(std::chrono::milliseconds(100));
                            wait_count++;
                        }
                        
                        g_poly_ws->subscribe(g_up_token);
                        g_poly_ws->subscribe(g_down_token);
                        
                        g_engine->set_market(current_slug, g_up_token, g_down_token);
                        g_engine->set_fee_rate_bps(up_fee_bps, down_fee_bps);
                        g_engine->set_window_start(window_ts);
                        
                        set_market_info(current_slug, question);
                        poly::set_market_token_ids(g_up_token, g_down_token);
                    }
                }
                
                next_tokens_ready = false;
                
                auto switch_end = std::chrono::high_resolution_clock::now();
                auto switch_ms = std::chrono::duration_cast<std::chrono::milliseconds>(switch_end - switch_start).count();
                    // Market switch completed silently
                
                // Auto-redeem at window end - DISABLED to debug crash
                // std::thread([]() {
                //     poly::trigger_auto_redeem();
                // }).detach();
            }
            
            // ═══ PERIODIC STATUS DISPLAY (every 60 seconds) ═══
            auto now = std::chrono::steady_clock::now();
            if (std::chrono::duration_cast<std::chrono::seconds>(now - last_status_time).count() >= 60) {
                last_status_time = now;
                
                double btc_price = g_binance_ws->get_last_price();
                if (btc_price > 0) {
                    print_status(*g_engine, btc_price);
                }
            }
            
            // ═══ PERIODIC LOGGING ═══
            if (std::chrono::duration_cast<std::chrono::seconds>(now - last_log_time).count() >= 1) {
                last_log_time = now;
                
                double btc = g_binance_ws->get_last_price();
                auto prob = g_engine->get_probability();
                auto btc_state = g_engine->get_btc_state();
                
                if (btc > 0) {
                    std::ostringstream ss;
                    ss << "BTC: $" << std::fixed << std::setprecision(2) << btc
                       << " | P(UP): " << std::setprecision(1) << (prob.p_up * 100) << "%"
                       << " | Δopen: " << std::showpos << std::setprecision(1) << btc_state.delta_bps << " bps"
                       << std::noshowpos << " | z: " << std::setprecision(2) << prob.z_score
                       << " | Time: " << time_left << "s";
                    add_log("info", "TICK", ss.str());
                }
            }
            
            // ═══ BROADCAST TO DASHBOARD (frequent = live orderbook updates) ═══
            static auto last_broadcast_time = std::chrono::steady_clock::now();
            auto broadcast_now = std::chrono::steady_clock::now();
            if (std::chrono::duration_cast<std::chrono::milliseconds>(broadcast_now - last_broadcast_time).count() >= 50) {
                last_broadcast_time = broadcast_now;
                
                try {
                auto stats = g_engine->get_stats();
                auto prob = g_engine->get_probability();
                auto btc_state = g_engine->get_btc_state();
                auto market_state = g_engine->get_market_state();
                
                nlohmann::json ws_msg;
                ws_msg["type"] = "fullStatus";
                ws_msg["market"] = current_slug;
                ws_msg["timeLeft"] = time_left;
                ws_msg["inTrading"] = (time_left > 0);
                ws_msg["btcPrice"] = g_binance_ws->get_last_price();
                ws_msg["btcOpen"] = btc_state.open_price;
                ws_msg["btcDelta"] = btc_state.delta_bps;
                ws_msg["sigma1s"] = btc_state.sigma_1s_bps;
                ws_msg["pUp"] = prob.p_up;
                ws_msg["pDown"] = prob.p_down;
                ws_msg["zScore"] = prob.z_score;
                ws_msg["confidence"] = prob.confidence;
                ws_msg["upFee"] = market_state.up_fee_bps;
                ws_msg["downFee"] = market_state.down_fee_bps;
                ws_msg["totalTrades"] = stats.total_trades;
                ws_msg["winRate"] = stats.win_rate;
                ws_msg["totalPnl"] = stats.total_pnl;
                ws_msg["profitFactor"] = stats.profit_factor;
                ws_msg["currentDrawdown"] = stats.current_drawdown;
                ws_msg["makerEntries"] = stats.maker_entries;
                ws_msg["takerEntries"] = stats.taker_entries;
                ws_msg["strategy"] = "DIRECTIONAL";
                ws_msg["version"] = "2.0";
                
                // Add current position data for dashboard
                auto up_pos = g_engine->get_position("UP");
                auto down_pos = g_engine->get_position("DOWN");
                
                // Paper portfolio: so dashboard Total Balance / Cash / Position Value / Realized P&L update with trades
                const double PAPER_START = 1000.0;
                double position_cost = (up_pos.shares * up_pos.avg_entry_price) + (down_pos.shares * down_pos.avg_entry_price);
                double cash = PAPER_START - position_cost;
                double up_val = (market_state.up_bid > 0.0) ? (up_pos.shares * market_state.up_bid) : (up_pos.shares * up_pos.avg_entry_price);
                double down_val = (market_state.down_bid > 0.0) ? (down_pos.shares * market_state.down_bid) : (down_pos.shares * down_pos.avg_entry_price);
                double position_market_value = up_val + down_val;
                double equity = cash + position_market_value;
                ws_msg["portfolio"]["cash"] = cash;
                ws_msg["portfolio"]["equity"] = equity;
                ws_msg["portfolio"]["totalBalance"] = equity;
                ws_msg["portfolio"]["realizedPnL"] = stats.total_pnl;
                ws_msg["portfolio"]["positionValue"] = position_cost;
                ws_msg["portfolio"]["positions"]["UP"] = up_pos.shares;
                ws_msg["portfolio"]["positions"]["DOWN"] = down_pos.shares;
                ws_msg["portfolio"]["unrealizedPnL"] = position_market_value - position_cost;
                
                // Check if HEDGED (both positions have shares)
                bool is_hedged = (up_pos.shares > 0 && down_pos.shares > 0);
                
                if (is_hedged) {
                    // HEDGED: Show both positions!
                    auto now = std::chrono::system_clock::now();
                    int up_hold_sec = std::chrono::duration_cast<std::chrono::seconds>(now - up_pos.entry_time).count();
                    int down_hold_sec = std::chrono::duration_cast<std::chrono::seconds>(now - down_pos.entry_time).count();
                    
                    // Calculate combined P&L (at resolution, one side pays $1!)
                    double up_bid = market_state.up_bid;
                    double down_bid = market_state.down_bid;
                    double up_pnl = (up_bid - up_pos.avg_entry_price) * up_pos.shares;
                    double down_pnl = (down_bid - down_pos.avg_entry_price) * down_pos.shares;
                    double combined_pnl = up_pnl + down_pnl;
                    
                    // At resolution: winner pays $1, loser pays $0
                    double total_cost = (up_pos.avg_entry_price * up_pos.shares) + (down_pos.avg_entry_price * down_pos.shares);
                    
                    // Calculate BOTH outcomes
                    double pnl_if_up_wins = (up_pos.shares * 1.0) - total_cost;    // UP pays $1, DOWN pays $0
                    double pnl_if_down_wins = (down_pos.shares * 1.0) - total_cost; // DOWN pays $1, UP pays $0
                    
                    // Worst case is the "guaranteed" (minimum) outcome
                    double guaranteed_profit = std::min(pnl_if_up_wins, pnl_if_down_wins);
                    
                    ws_msg["position"]["side"] = "HEDGED";
                    ws_msg["position"]["isHedged"] = true;
                    ws_msg["position"]["shares"] = up_pos.shares + down_pos.shares;
                    ws_msg["position"]["entryPrice"] = total_cost / (up_pos.shares + down_pos.shares);
                    ws_msg["position"]["unrealizedPnl"] = combined_pnl;
                    ws_msg["position"]["stopLoss"] = 0.0;  // No stop when hedged
                    ws_msg["position"]["holdSeconds"] = std::max(up_hold_sec, down_hold_sec);
                    ws_msg["position"]["maxHoldSeconds"] = 0;  // Wait for resolution
                    ws_msg["position"]["guaranteedProfit"] = guaranteed_profit;
                    ws_msg["position"]["pnlIfUpWins"] = pnl_if_up_wins;
                    ws_msg["position"]["pnlIfDownWins"] = pnl_if_down_wins;
                    ws_msg["position"]["totalCost"] = total_cost;
                    
                    // Also include individual leg data
                    ws_msg["position"]["upLeg"]["shares"] = up_pos.shares;
                    ws_msg["position"]["upLeg"]["entryPrice"] = up_pos.avg_entry_price;
                    ws_msg["position"]["upLeg"]["currentBid"] = up_bid;
                    ws_msg["position"]["upLeg"]["pnl"] = up_pnl;
                    
                    ws_msg["position"]["downLeg"]["shares"] = down_pos.shares;
                    ws_msg["position"]["downLeg"]["entryPrice"] = down_pos.avg_entry_price;
                    ws_msg["position"]["downLeg"]["currentBid"] = down_bid;
                    ws_msg["position"]["downLeg"]["pnl"] = down_pnl;
                    
                    // For POLYCLAWD / dashboard: can we close in profit? when to force-close?
                    ws_msg["position"]["valueIfClose"] = up_val + down_val;
                    ws_msg["position"]["inProfit"] = (combined_pnl >= 0);
                    ws_msg["position"]["secondsToWindowEnd"] = time_left;
                    ws_msg["position"]["recommendForceClose"] = (combined_pnl < 0 && time_left <= 90);
                    
                } else if (up_pos.shares > 0) {
                    auto now = std::chrono::system_clock::now();
                    int hold_sec = std::chrono::duration_cast<std::chrono::seconds>(now - up_pos.entry_time).count();
                    ws_msg["position"]["side"] = "UP";
                    ws_msg["position"]["isHedged"] = false;
                    ws_msg["position"]["shares"] = up_pos.shares;
                    ws_msg["position"]["entryPrice"] = up_pos.avg_entry_price;
                    ws_msg["position"]["unrealizedPnl"] = up_pos.unrealized_pnl;
                    ws_msg["position"]["stopLoss"] = up_pos.stop_loss;
                    ws_msg["position"]["holdSeconds"] = hold_sec;
                    ws_msg["position"]["maxHoldSeconds"] = up_pos.max_hold_sec;
                } else if (down_pos.shares > 0) {
                    auto now = std::chrono::system_clock::now();
                    int hold_sec = std::chrono::duration_cast<std::chrono::seconds>(now - down_pos.entry_time).count();
                    ws_msg["position"]["side"] = "DOWN";
                    ws_msg["position"]["isHedged"] = false;
                    ws_msg["position"]["shares"] = down_pos.shares;
                    ws_msg["position"]["entryPrice"] = down_pos.avg_entry_price;
                    ws_msg["position"]["unrealizedPnl"] = down_pos.unrealized_pnl;
                    ws_msg["position"]["stopLoss"] = down_pos.stop_loss;
                    ws_msg["position"]["holdSeconds"] = hold_sec;
                    ws_msg["position"]["maxHoldSeconds"] = down_pos.max_hold_sec;
                } else {
                    ws_msg["position"] = nullptr;
                }
                
                // ═══ ADD HEDGED PAIRS (background hedges) ═══
                auto hedged_pairs = g_engine->get_hedged_pairs();
                nlohmann::json hedges_array = nlohmann::json::array();
                double up_bid = g_engine->get_market_state().up_bid;
                double down_bid = g_engine->get_market_state().down_bid;
                
                for (size_t i = 0; i < hedged_pairs.size(); i++) {
                    auto& up_pos = hedged_pairs[i].first;
                    auto& down_pos = hedged_pairs[i].second;
                    
                    double total_cost = (up_pos.avg_entry_price * up_pos.shares) + 
                                        (down_pos.avg_entry_price * down_pos.shares);
                    double up_pnl = (up_bid - up_pos.avg_entry_price) * up_pos.shares;
                    double down_pnl = (down_bid - down_pos.avg_entry_price) * down_pos.shares;
                    double pnl_if_up_wins = (up_pos.shares * 1.0) - total_cost;
                    double pnl_if_down_wins = (down_pos.shares * 1.0) - total_cost;
                    double guaranteed = std::min(pnl_if_up_wins, pnl_if_down_wins);
                    
                    nlohmann::json hedge;
                    hedge["id"] = i + 1;
                    hedge["totalCost"] = total_cost;
                    hedge["guaranteedProfit"] = guaranteed;
                    hedge["pnlIfUpWins"] = pnl_if_up_wins;
                    hedge["pnlIfDownWins"] = pnl_if_down_wins;
                    hedge["unrealizedPnl"] = up_pnl + down_pnl;
                    hedge["upLeg"]["shares"] = up_pos.shares;
                    hedge["upLeg"]["entryPrice"] = up_pos.avg_entry_price;
                    hedge["upLeg"]["currentBid"] = up_bid;
                    hedge["downLeg"]["shares"] = down_pos.shares;
                    hedge["downLeg"]["entryPrice"] = down_pos.avg_entry_price;
                    hedge["downLeg"]["currentBid"] = down_bid;
                    hedges_array.push_back(hedge);
                }
                ws_msg["hedgedPairs"] = hedges_array;
                ws_msg["hedgeCount"] = hedged_pairs.size();
                
                // Add recent logs for dashboard display (ENTRY, EXIT, RESULT events)
                auto recent_logs = g_engine->get_recent_logs(20);
                nlohmann::json logs_array = nlohmann::json::array();
                for (const auto& entry : recent_logs) {
                    nlohmann::json log_entry;
                    auto time_t = std::chrono::system_clock::to_time_t(entry.timestamp);
                    char time_buf[20];
                    std::strftime(time_buf, sizeof(time_buf), "%H:%M:%S", std::localtime(&time_t));
                    log_entry["timestamp"] = time_buf;
                    log_entry["level"] = static_cast<int>(entry.level);
                    log_entry["category"] = entry.category;
                    log_entry["message"] = entry.message;
                    logs_array.push_back(log_entry);
                }
                ws_msg["recentLogs"] = logs_array;
                
                // Add recent trade history for dashboard (up to 500; full history from DB via /api/trades)
                auto recent_trades = g_engine->get_recent_trades(500);
                nlohmann::json trades_array = nlohmann::json::array();
                for (const auto& trade : recent_trades) {
                    nlohmann::json trade_json;
                    auto time_t = std::chrono::system_clock::to_time_t(trade.exit_time);
                    char time_buf[20];
                    std::strftime(time_buf, sizeof(time_buf), "%H:%M:%S", std::localtime(&time_t));
                    trade_json["timestamp"] = time_buf;
                    trade_json["exitTimeEpoch"] = static_cast<int64_t>(time_t);  // Full time for export/analytics
                    trade_json["side"] = trade.side;
                    trade_json["entryPrice"] = trade.entry_price;
                    trade_json["exitPrice"] = trade.exit_price;
                    trade_json["shares"] = trade.shares;
                    trade_json["pnl"] = trade.net_pnl;
                    trade_json["reason"] = trade.exit_reason;
                    trade_json["isWin"] = trade.won;
                    trades_array.push_back(trade_json);
                }
                ws_msg["recentTrades"] = trades_array;
                
                // Include orderbooks so dashboard Live Orderbook (UP/DOWN) works from main WS
                ws_msg["orderbooks"] = poly::get_orderbooks_json();
                
                poly::broadcast_status(ws_msg.dump());
                } catch (const std::exception& e) {
                    std::cerr << "[BROADCAST] Error: " << e.what() << std::endl;
                } catch (...) {
                    std::cerr << "[BROADCAST] Unknown error in broadcast" << std::endl;
                }
            }
        }
        
        // Cleanup
        if (g_curl_market) curl_easy_cleanup(g_curl_market);
        curl_global_cleanup();
        
        std::cout << "\n[SHUTDOWN] ✅ Clean exit" << std::endl;
        return 0;
        
    } catch (const std::exception& e) {
        std::cerr << "[FATAL] ❌ " << e.what() << std::endl;
        return 1;
    }
}
