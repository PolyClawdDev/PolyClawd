#include "binance_ws.hpp"
#include <iostream>
#include <iomanip>
#include <numeric>

namespace poly {

// ════════════════════════════════════════════════════════════════════════════════════
//  BINANCE WEBSOCKET - REAL-TIME BTC FEED
//  ─────────────────────────────────────────────────────────────────────────────────
//  Streams:
//  - aggTrade: Aggregated trades (lowest latency for price)
//  - bookTicker: Real-time best bid/ask
// ════════════════════════════════════════════════════════════════════════════════════

BinanceWebSocket::BinanceWebSocket() {
    ctx_.set_default_verify_paths();
    ctx_.set_verify_mode(ssl::verify_none);
}

BinanceWebSocket::~BinanceWebSocket() {
    stop();
}

void BinanceWebSocket::set_trade_callback(BinanceTradeCallback cb) {
    std::lock_guard<std::mutex> lock(mutex_);
    trade_callback_ = std::move(cb);
}

void BinanceWebSocket::set_book_callback(BinanceBookCallback cb) {
    std::lock_guard<std::mutex> lock(mutex_);
    book_callback_ = std::move(cb);
}

void BinanceWebSocket::start() {
    if (running_.exchange(true)) return;
    worker_thread_ = std::thread(&BinanceWebSocket::run, this);
    std::cout << "[BINANCE-WS] 🚀 Starting WebSocket client..." << std::endl;
}

void BinanceWebSocket::stop() {
    running_ = false;
    
    if (ws_ && connected_) {
        try {
            beast::get_lowest_layer(*ws_).cancel();
        } catch (...) {}
    }
    
    if (worker_thread_.joinable()) {
        worker_thread_.join();
    }
    
    connected_ = false;
}

void BinanceWebSocket::run() {
    while (running_) {
        try {
            ioc_.restart();
            connect();
            
            if (connected_) {
                std::cout << "[BINANCE-WS] ✅ Connected to Binance real-time stream" << std::endl;
                read_loop();
            }
        } catch (const std::exception& e) {
            std::cerr << "[BINANCE-WS] ❌ Error: " << e.what() << std::endl;
            connected_ = false;
            stats_.reconnects++;
        }
        
        if (running_) {
            std::cout << "[BINANCE-WS] 🔄 Reconnecting in 2s..." << std::endl;
            std::this_thread::sleep_for(std::chrono::seconds(2));
        }
    }
}

void BinanceWebSocket::connect() {
    // Binance WebSocket endpoint for combined streams
    const std::string host = "stream.binance.com";
    const std::string port = "9443";
    // Combined stream: aggTrades + bookTicker for BTCUSDT
    const std::string target = "/stream?streams=btcusdt@aggTrade/btcusdt@bookTicker";
    
    std::cout << "[BINANCE-WS] 📡 Connecting to " << host << ":" << port << target << std::endl;
    
    tcp::resolver resolver(ioc_);
    auto const results = resolver.resolve(host, port);
    
    ws_ = std::make_unique<websocket::stream<beast::ssl_stream<tcp::socket>>>(ioc_, ctx_);
    
    // Set SNI hostname
    if (!SSL_set_tlsext_host_name(ws_->next_layer().native_handle(), host.c_str())) {
        throw beast::system_error(
            beast::error_code(static_cast<int>(::ERR_get_error()), net::error::get_ssl_category()),
            "Failed to set SNI hostname"
        );
    }
    
    // Connect TCP
    auto ep = net::connect(beast::get_lowest_layer(*ws_), results);
    
    // SSL handshake
    ws_->next_layer().handshake(ssl::stream_base::client);
    
    // WebSocket options - low latency settings
    websocket::stream_base::timeout opt{
        std::chrono::seconds(30),   // Handshake timeout
        websocket::stream_base::none(),  // No idle timeout (Binance sends pings)
        true                        // Enable ping/pong keepalive
    };
    ws_->set_option(opt);
    
    ws_->set_option(websocket::stream_base::decorator(
        [](websocket::request_type& req) {
            req.set(http::field::user_agent, "PolyTrader-HFT/1.0");
        }
    ));
    
    // WebSocket handshake
    std::string ws_host = host + ":" + std::to_string(ep.port());
    ws_->handshake(ws_host, target);
    
    connected_ = true;
    last_update_ = std::chrono::system_clock::now();
}

void BinanceWebSocket::read_loop() {
    beast::flat_buffer buffer;
    
    while (running_ && connected_) {
        try {
            buffer.clear();
            ws_->read(buffer);
            
            std::string msg = beast::buffers_to_string(buffer.data());
            stats_.messages_received++;
            
            handle_message(msg);
            
        } catch (const beast::system_error& e) {
            if (e.code() != websocket::error::closed) {
                std::cerr << "[BINANCE-WS] Read error: " << e.what() << std::endl;
            }
            break;
        } catch (const std::exception& e) {
            std::cerr << "[BINANCE-WS] Error: " << e.what() << std::endl;
            // Continue processing - don't break
        } catch (...) {
            std::cerr << "[BINANCE-WS] Unknown error" << std::endl;
        }
    }
    
    connected_ = false;
}

void BinanceWebSocket::handle_message(const std::string& msg) {
    try {
        auto j = nlohmann::json::parse(msg);
        
        // Combined stream format: {"stream": "btcusdt@aggTrade", "data": {...}}
        if (!j.contains("stream") || !j["stream"].is_string() || !j.contains("data")) {
            return;
        }
        
        std::string stream = j["stream"].get<std::string>();
        auto& data = j["data"];
        
        auto now = std::chrono::system_clock::now();
        last_update_ = now;
        
        // ═══ AGGREGATE TRADE STREAM ═══
        if (stream == "btcusdt@aggTrade") {
            BinanceTrade trade;
            
            // Parse price and quantity (they're strings in Binance API)
            trade.price = std::stod(data["p"].get<std::string>());
            trade.quantity = std::stod(data["q"].get<std::string>());
            trade.trade_time_ms = data["T"].get<int64_t>();
            trade.event_time_ms = data["E"].get<int64_t>();
            trade.is_buyer_maker = data["m"].get<bool>();
            trade.local_time = now;
            
            // Calculate latency
            auto now_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                now.time_since_epoch()
            ).count();
            trade.latency_ms = now_ms - trade.event_time_ms;
            
            // Update stats
            update_latency_stats(trade.latency_ms);
            stats_.trades_received++;
            
            // Update last price
            last_price_.store(trade.price);
            
            // Callback
            if (trade_callback_) {
                trade_callback_(trade);
            }
        }
        // ═══ BOOK TICKER STREAM ═══
        else if (stream == "btcusdt@bookTicker") {
            BinanceBookTicker book;
            
            book.bid_price = std::stod(data["b"].get<std::string>());
            book.bid_qty = std::stod(data["B"].get<std::string>());
            book.ask_price = std::stod(data["a"].get<std::string>());
            book.ask_qty = std::stod(data["A"].get<std::string>());
            book.update_id = data["u"].get<int64_t>();
            book.local_time = now;
            
            // Update atomic prices
            bid_price_.store(book.bid_price);
            ask_price_.store(book.ask_price);
            
            stats_.book_updates++;
            
            // Callback
            if (book_callback_) {
                book_callback_(book);
            }
        }
        
    } catch (const std::exception& e) {
        // Silently ignore parse errors for non-critical messages
    }
}

void BinanceWebSocket::update_latency_stats(int64_t latency_ms) {
    std::lock_guard<std::mutex> lock(mutex_);
    
    latency_samples_.push_back(latency_ms);
    if (latency_samples_.size() > MAX_LATENCY_SAMPLES) {
        latency_samples_.pop_front();
    }
    
    // Update min/max
    if (latency_ms < stats_.min_latency_ms) stats_.min_latency_ms = latency_ms;
    if (latency_ms > stats_.max_latency_ms) stats_.max_latency_ms = latency_ms;
    
    // Calculate average
    if (!latency_samples_.empty()) {
        double sum = std::accumulate(latency_samples_.begin(), latency_samples_.end(), 0.0);
        stats_.avg_latency_ms = sum / latency_samples_.size();
    }
}

// ═══ GETTERS ═══

double BinanceWebSocket::get_last_price() const {
    return last_price_.load();
}

double BinanceWebSocket::get_bid() const {
    return bid_price_.load();
}

double BinanceWebSocket::get_ask() const {
    return ask_price_.load();
}

int64_t BinanceWebSocket::get_avg_latency_ms() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return static_cast<int64_t>(stats_.avg_latency_ms);
}

int64_t BinanceWebSocket::get_last_update_ms() const {
    auto now = std::chrono::system_clock::now();
    auto diff = std::chrono::duration_cast<std::chrono::milliseconds>(now - last_update_).count();
    return diff;
}

BinanceWebSocket::Stats BinanceWebSocket::get_stats() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return stats_;
}

} // namespace poly

