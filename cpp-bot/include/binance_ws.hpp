#pragma once

#include <string>
#include <functional>
#include <atomic>
#include <thread>
#include <mutex>
#include <deque>
#include <chrono>

#include <boost/beast/core.hpp>
#include <boost/beast/ssl.hpp>
#include <boost/beast/websocket.hpp>
#include <boost/beast/websocket/ssl.hpp>
#include <boost/asio/connect.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <boost/asio/ssl/stream.hpp>
#include <nlohmann/json.hpp>

namespace poly {

namespace beast = boost::beast;
namespace http = beast::http;
namespace websocket = beast::websocket;
namespace net = boost::asio;
namespace ssl = boost::asio::ssl;
using tcp = boost::asio::ip::tcp;

// ════════════════════════════════════════════════════════════════════════════════════
//  BINANCE WEBSOCKET CLIENT - SUB-50MS BTC PRICE FEED
//  ─────────────────────────────────────────────────────────────────────────────────
//  Uses Binance aggTrade stream for lowest latency price updates
//  Average latency: 10-30ms from Binance trade to callback
// ════════════════════════════════════════════════════════════════════════════════════

struct BinanceTrade {
    double price = 0.0;
    double quantity = 0.0;
    int64_t trade_time_ms = 0;      // Exchange timestamp (milliseconds)
    int64_t event_time_ms = 0;      // When Binance sent it
    bool is_buyer_maker = false;    // true = sell, false = buy
    std::chrono::system_clock::time_point local_time;  // When we received it
    int64_t latency_ms = 0;         // Exchange time to local time
};

struct BinanceBookTicker {
    double bid_price = 0.0;
    double bid_qty = 0.0;
    double ask_price = 0.0;
    double ask_qty = 0.0;
    int64_t update_id = 0;
    std::chrono::system_clock::time_point local_time;
};

using BinanceTradeCallback = std::function<void(const BinanceTrade&)>;
using BinanceBookCallback = std::function<void(const BinanceBookTicker&)>;

class BinanceWebSocket {
public:
    BinanceWebSocket();
    ~BinanceWebSocket();
    
    // ═══ LIFECYCLE ═══
    void start();
    void stop();
    bool is_connected() const { return connected_.load(); }
    
    // ═══ CALLBACKS ═══
    void set_trade_callback(BinanceTradeCallback cb);
    void set_book_callback(BinanceBookCallback cb);
    
    // ═══ STATUS ═══
    double get_last_price() const;
    double get_bid() const;
    double get_ask() const;
    int64_t get_avg_latency_ms() const;
    int64_t get_last_update_ms() const;
    
    // ═══ STATISTICS ═══
    struct Stats {
        int64_t messages_received = 0;
        int64_t trades_received = 0;
        int64_t book_updates = 0;
        int64_t reconnects = 0;
        double avg_latency_ms = 0.0;
        double min_latency_ms = 999999.0;
        double max_latency_ms = 0.0;
    };
    Stats get_stats() const;

private:
    void run();
    void connect();
    void read_loop();
    void handle_message(const std::string& msg);
    void update_latency_stats(int64_t latency_ms);
    
    // Network
    net::io_context ioc_;
    ssl::context ctx_{ssl::context::tlsv12_client};
    std::unique_ptr<websocket::stream<beast::ssl_stream<tcp::socket>>> ws_;
    
    // State
    std::atomic<bool> running_{false};
    std::atomic<bool> connected_{false};
    std::thread worker_thread_;
    mutable std::mutex mutex_;
    
    // Callbacks
    BinanceTradeCallback trade_callback_;
    BinanceBookCallback book_callback_;
    
    // Latest data
    std::atomic<double> last_price_{0.0};
    std::atomic<double> bid_price_{0.0};
    std::atomic<double> ask_price_{0.0};
    std::chrono::system_clock::time_point last_update_;
    
    // Statistics
    Stats stats_;
    std::deque<int64_t> latency_samples_;
    static constexpr size_t MAX_LATENCY_SAMPLES = 100;
};

} // namespace poly

