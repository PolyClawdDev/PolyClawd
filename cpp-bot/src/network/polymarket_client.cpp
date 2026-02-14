#include "polymarket_client.hpp"
#include <curl/curl.h>
#include <openssl/hmac.h>
#include <openssl/evp.h>
#include <stdexcept>
#include <sstream>
#include <iostream>
#include <array>
#include <memory>
#include <cstdio>
#include <cstring>
#include <algorithm>
#include <chrono>
#include <cstdlib>

namespace poly {

namespace {
    size_t write_callback(void* contents, size_t size, size_t nmemb, std::string* userp) {
        userp->append(static_cast<char*>(contents), size * nmemb);
        return size * nmemb;
    }
}

// Helper to convert hex string to bytes (needed for caching private key)
namespace {
    std::vector<uint8_t> hex_to_bytes_helper(const std::string& hex) {
        std::string clean = hex;
        if (clean.size() >= 2 && clean.substr(0, 2) == "0x") clean = clean.substr(2);
        
        std::vector<uint8_t> bytes;
        for (size_t i = 0; i < clean.length(); i += 2) {
            bytes.push_back(strtol(clean.substr(i, 2).c_str(), nullptr, 16));
        }
        return bytes;
    }
}

PolymarketClient::PolymarketClient(
    const std::string& api_url,
    const std::string& gamma_url
) : api_url_(api_url), gamma_url_(gamma_url) {
    curl_global_init(CURL_GLOBAL_ALL);
    
    // ============ CACHE ENVIRONMENT VARIABLES (saves ~1-5ms per order) ============
    const char* pk_env = std::getenv("POLYMARKET_PRIVATE_KEY");
    const char* maker_env = std::getenv("POLYMARKET_MAKER_ADDRESS");
    const char* api_key_env = std::getenv("POLYMARKET_API_KEY");
    const char* api_secret_env = std::getenv("POLYMARKET_SECRET");
    const char* passphrase_env = std::getenv("POLYMARKET_PASSPHRASE");
    
    if (pk_env && std::strlen(pk_env) > 0) {
        cached_private_key_ = pk_env;
        cached_pk_bytes_ = hex_to_bytes_helper(cached_private_key_);
        
        // MAKER_ADDRESS = Trading/Safe wallet (where orders are placed)
        // SIGNER_ADDRESS = EOA wallet that controls the Safe (for API auth)
        const char* signer_env = std::getenv("POLYMARKET_SIGNER_ADDRESS");
        cached_maker_address_ = maker_env ? maker_env : "0x06EDd9661BA049Af524f68Be13B07e91A38CFd9a";
        cached_signer_address_ = signer_env ? signer_env : cached_maker_address_;
        
        std::cout << "[CACHE] Maker (trading wallet): " << cached_maker_address_ << std::endl;
        std::cout << "[CACHE] Signer (auth wallet): " << cached_signer_address_ << std::endl;
        
        if (api_key_env) cached_api_key_ = api_key_env;
        if (api_secret_env) cached_api_secret_ = api_secret_env;
        if (passphrase_env) cached_passphrase_ = passphrase_env;
        
        credentials_valid_ = (cached_pk_bytes_.size() == 32 && !cached_api_key_.empty());
        
        std::cout << "[CACHE] ✓ Credentials cached: pk=" << (cached_pk_bytes_.size() == 32 ? "valid" : "invalid")
                  << " api_key=" << (!cached_api_key_.empty() ? "set" : "missing") << std::endl;
    }
    
    // ============ PRE-RESOLVE DNS (saves ~50-100ms on first request) ============
    // Pre-resolve clob.polymarket.com to avoid DNS lookup
    // Format: "HOST:PORT:ADDRESS"
    dns_resolve_list_ = curl_slist_append(nullptr, "clob.polymarket.com:443:104.18.28.126");
    dns_resolve_list_ = curl_slist_append(static_cast<curl_slist*>(dns_resolve_list_), 
                                          "clob.polymarket.com:443:104.18.29.126");
    
    // ============ INITIALIZE PERSISTENT CURL HANDLE ============
    order_curl_handle_ = curl_easy_init();
    if (order_curl_handle_) {
        CURL* curl = static_cast<CURL*>(order_curl_handle_);
        
        // TCP optimizations
        curl_easy_setopt(curl, CURLOPT_TCP_NODELAY, 1L);      // Disable Nagle's algorithm
        curl_easy_setopt(curl, CURLOPT_TCP_FASTOPEN, 1L);     // Enable TCP Fast Open
        curl_easy_setopt(curl, CURLOPT_TCP_KEEPALIVE, 1L);    // Enable keepalive
        curl_easy_setopt(curl, CURLOPT_TCP_KEEPIDLE, 120L);   // Keepalive idle time
        curl_easy_setopt(curl, CURLOPT_TCP_KEEPINTVL, 60L);   // Keepalive interval
        
        // DNS optimization - use pre-resolved addresses
        curl_easy_setopt(curl, CURLOPT_DNS_CACHE_TIMEOUT, 3600L);  // Cache DNS for 1 hour
        if (dns_resolve_list_) {
            curl_easy_setopt(curl, CURLOPT_RESOLVE, static_cast<curl_slist*>(dns_resolve_list_));
        }
        
        // SSL Session Caching (saves ~100-200ms on subsequent requests)
        curl_easy_setopt(curl, CURLOPT_SSL_SESSIONID_CACHE, 1L);  // Enable SSL session reuse
        
        std::cout << "[CURL] ✓ Persistent connection initialized with DNS pre-resolve + SSL caching" << std::endl;
    }
    
    // ============ PRE-WARM CONNECTION (establish TCP+TLS before first order) ============
    warmup_connection();
}

PolymarketClient::~PolymarketClient() {
    // Cleanup persistent CURL handle
    if (order_curl_handle_) {
        curl_easy_cleanup(static_cast<CURL*>(order_curl_handle_));
        order_curl_handle_ = nullptr;
    }
    
    // Cleanup DNS resolve list
    if (dns_resolve_list_) {
        curl_slist_free_all(static_cast<curl_slist*>(dns_resolve_list_));
        dns_resolve_list_ = nullptr;
    }
}

void PolymarketClient::warmup_connection() {
    if (!order_curl_handle_) return;
    
    std::cout << "[WARMUP] Pre-warming connection to clob.polymarket.com..." << std::flush;
    
    auto start = std::chrono::high_resolution_clock::now();
    
    CURL* curl = static_cast<CURL*>(order_curl_handle_);
    std::string response;
    
    // Make a lightweight GET request to establish connection
    curl_easy_setopt(curl, CURLOPT_URL, "https://clob.polymarket.com/");
    curl_easy_setopt(curl, CURLOPT_NOBODY, 1L);  // HEAD request - don't download body
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 5L);
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 3L);
    curl_easy_setopt(curl, CURLOPT_TCP_NODELAY, 1L);
    curl_easy_setopt(curl, CURLOPT_TCP_KEEPALIVE, 1L);
    curl_easy_setopt(curl, CURLOPT_SSL_SESSIONID_CACHE, 1L);
    
    // Apply DNS pre-resolution
    if (dns_resolve_list_) {
        curl_easy_setopt(curl, CURLOPT_RESOLVE, static_cast<curl_slist*>(dns_resolve_list_));
    }
    
    CURLcode res = curl_easy_perform(curl);
    
    auto end = std::chrono::high_resolution_clock::now();
    auto duration_ms = std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count();
    
    // Reset for next use but keep connection alive
    curl_easy_reset(curl);
    
    if (res == CURLE_OK) {
        std::cout << " ✓ Connection established [" << duration_ms << "ms]" << std::endl;
        std::cout << "[WARMUP] ✓ First order will reuse this connection (saves ~200-400ms)" << std::endl;
    } else {
        std::cout << " ✗ Warmup failed: " << curl_easy_strerror(res) << " [" << duration_ms << "ms]" << std::endl;
    }
}

void PolymarketClient::set_executor_path(const std::string& path) {
    executor_path_ = path;
}

std::vector<Market> PolymarketClient::get_markets(const std::string& query) {
    std::string url = gamma_url_ + "/markets";
    if (!query.empty()) {
        url += "?query=" + query;
    }
    
    auto response = http_get(url);
    std::vector<Market> markets;
    return markets;
}

Market PolymarketClient::get_market(const std::string& slug) {
    std::string url = gamma_url_ + "/markets/slug/" + slug;
    std::cout << "[POLY] Fetching: " << url << std::endl;
    
    auto response = http_get(url);
    
    Market market;
    market.slug = response.value("slug", "");
    market.condition_id = response.value("conditionId", "");
    market.question = response.value("question", "");
    market.active = response.value("active", false);
    
    if (response.contains("outcomes") && response["outcomes"].is_array()) {
        for (const auto& outcome : response["outcomes"]) {
            market.outcomes.push_back(outcome);
        }
    }
    
    if (response.contains("clobTokenIds")) {
        auto tokens_val = response["clobTokenIds"];
        if (tokens_val.is_string()) {
            try {
                auto tokens = json::parse(tokens_val.get<std::string>());
                if (tokens.is_array()) {
                    for (const auto& t : tokens) {
                        market.token_ids.push_back(t.get<std::string>());
                    }
                }
            } catch (...) {}
        } else if (tokens_val.is_array()) {
            for (const auto& t : tokens_val) {
                market.token_ids.push_back(t.get<std::string>());
            }
        }
    }
    
    return market;
}

Orderbook PolymarketClient::get_orderbook(const std::string& token_id) {
    std::string url = api_url_ + "/book?token_id=" + token_id;
    auto response = http_get(url);
    
    Orderbook book;
    book.asset_id = token_id;
    
    // Handle timestamp as string or number
    if (response.contains("timestamp")) {
        if (response["timestamp"].is_string()) {
            book.timestamp = std::stoull(response["timestamp"].get<std::string>());
        } else {
            book.timestamp = response["timestamp"].get<uint64_t>();
        }
    }
    
    if (response.contains("bids") && response["bids"].is_array()) {
        for (const auto& level : response["bids"]) {
            OrderbookLevel bid;
            // Handle price/size as string or number
            if (level.contains("price")) {
                if (level["price"].is_string()) {
                    bid.price = std::stod(level["price"].get<std::string>());
                } else {
                    bid.price = level["price"].get<double>();
                }
            }
            if (level.contains("size")) {
                if (level["size"].is_string()) {
                    bid.size = std::stod(level["size"].get<std::string>());
                } else {
                    bid.size = level["size"].get<double>();
                }
            }
            book.bids.push_back(bid);
        }
    }
    
    if (response.contains("asks") && response["asks"].is_array()) {
        for (const auto& level : response["asks"]) {
            OrderbookLevel ask;
            if (level.contains("price")) {
                if (level["price"].is_string()) {
                    ask.price = std::stod(level["price"].get<std::string>());
                } else {
                    ask.price = level["price"].get<double>();
                }
            }
            if (level.contains("size")) {
                if (level["size"].is_string()) {
                    ask.size = std::stod(level["size"].get<std::string>());
                } else {
                    ask.size = level["size"].get<double>();
                }
            }
            book.asks.push_back(ask);
        }
    }
    
    return book;
}

// ============ LIVE TRADING FUNCTIONS ============

json PolymarketClient::execute_python(const std::string& args) {
    std::string command = "python3 " + executor_path_ + " " + args + " 2>&1";
    
    std::array<char, 4096> buffer;
    std::string result;
    
    std::unique_ptr<FILE, decltype(&pclose)> pipe(popen(command.c_str(), "r"), pclose);
    if (!pipe) {
        return json{{"success", false}, {"error", "Failed to execute Python script"}};
    }
    
    while (fgets(buffer.data(), buffer.size(), pipe.get()) != nullptr) {
        result += buffer.data();
    }
    
    // Parse JSON response
    try {
        return json::parse(result);
    } catch (const json::exception& e) {
        return json{
            {"success", false}, 
            {"error", "Failed to parse Python response: " + result}
        };
    }
}

OrderResult PolymarketClient::place_order(
    const std::string& token_id,
    const std::string& side,
    double size,
    double price
) {
    // NATIVE C++ ONLY - Maximum speed!
    return place_order_native(token_id, side, size, price);
}

OrderResult PolymarketClient::place_market_order(
    const std::string& token_id,
    const std::string& side,
    double size
) {
    // Get current best price from orderbook
    auto book = get_orderbook(token_id);
    double price = 0.5;  // Fallback
    
    if (side == "BUY" && !book.asks.empty()) {
        price = book.asks[0].price;
    } else if (side == "SELL" && !book.bids.empty()) {
        price = book.bids[0].price;
    }
    
    // Use native execution with market price
    return place_order_native(token_id, side, size, price);
}

bool PolymarketClient::cancel_order(const std::string& order_id) {
    std::ostringstream cmd;
    cmd << "cancel --order-id \"" << order_id << "\"";
    
    auto response = execute_python(cmd.str());
    return response.value("success", false);
}

bool PolymarketClient::cancel_all_orders() {
    auto response = execute_python("cancel-all");
    return response.value("success", false);
}

BalanceResult PolymarketClient::get_balance() {
    BalanceResult result;
    result.currency = "USDC";
    
    // Get maker address from environment
    const char* maker_addr = std::getenv("POLYMARKET_MAKER_ADDRESS");
    if (!maker_addr || std::strlen(maker_addr) == 0) {
        result.error = "POLYMARKET_MAKER_ADDRESS not set";
        return result;
    }
    
    std::string address = maker_addr;
    
    // Native RPC fetch for USDC balance on Polygon
    auto fetch_erc20 = [](const std::string& addr, const std::string& contract, int decimals) -> double {
        const std::string rpc_url = "https://polygon-rpc.com";
        
        // Build balanceOf call data
        std::string addr_clean = addr.substr(2); // Remove 0x
        std::transform(addr_clean.begin(), addr_clean.end(), addr_clean.begin(), ::tolower);
        std::string call_data = "0x70a08231000000000000000000000000" + addr_clean;
        
        nlohmann::json request = {
            {"jsonrpc", "2.0"},
            {"method", "eth_call"},
            {"params", {{{"to", contract}, {"data", call_data}}, "latest"}},
            {"id", 1}
        };
        
        CURL* curl = curl_easy_init();
        if (!curl) return 0.0;
        
        std::string response;
        std::string post_data = request.dump();
        
        struct curl_slist* headers = nullptr;
        headers = curl_slist_append(headers, "Content-Type: application/json");
        
        auto write_cb = [](char* ptr, size_t size, size_t nmemb, void* userdata) -> size_t {
            ((std::string*)userdata)->append(ptr, size * nmemb);
            return size * nmemb;
        };
        
        curl_easy_setopt(curl, CURLOPT_URL, rpc_url.c_str());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, post_data.c_str());
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, static_cast<size_t(*)(char*, size_t, size_t, void*)>(write_cb));
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 10L);
        
        CURLcode res = curl_easy_perform(curl);
        curl_slist_free_all(headers);
        curl_easy_cleanup(curl);
        
        if (res != CURLE_OK) return 0.0;
        
        try {
            auto resp = nlohmann::json::parse(response);
            if (resp.contains("result")) {
                std::string hex_balance = resp["result"].get<std::string>();
                if (hex_balance.length() > 2) {
                    std::string hex = hex_balance.substr(2);
                    double val = 0.0;
                    for (char c : hex) {
                        val *= 16.0;
                        if (c >= '0' && c <= '9') val += (c - '0');
                        else if (c >= 'a' && c <= 'f') val += (c - 'a' + 10);
                        else if (c >= 'A' && c <= 'F') val += (c - 'A' + 10);
                    }
                    for (int i = 0; i < decimals; i++) val /= 10.0;
                    return val;
                }
            }
        } catch (...) {}
        
        return 0.0;
    };
    
    // Fetch both native USDC and bridged USDC.e
    double native = fetch_erc20(address, "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6);
    double bridged = fetch_erc20(address, "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", 6);
    
    result.balance = native + bridged;
    result.success = true;
    
    return result;
}

PositionsResult PolymarketClient::get_positions() {
    auto response = execute_python("positions");
    
    PositionsResult result;
    result.success = response.value("success", false);
    result.error = response.value("error", "");
    
    if (response.contains("positions") && response["positions"].is_array()) {
        for (const auto& pos : response["positions"]) {
            Position p;
            p.token_id = pos.value("token_id", "");
            p.size = pos.value("size", 0.0);
            p.avg_price = pos.value("avg_price", 0.0);
            result.positions.push_back(p);
        }
    }
    
    return result;
}

bool PolymarketClient::is_live_trading_available() const {
    // Check if required environment variables are set
    const char* private_key = std::getenv("POLYMARKET_PRIVATE_KEY");
    return private_key != nullptr && std::strlen(private_key) > 0;
}

// ============ TRADE HISTORY & ANALYTICS ============

// Helper: URL-safe Base64 decode (matching py-clob-client format)
namespace {
    std::vector<uint8_t> base64_urlsafe_decode_local(const std::string& encoded) {
        // Convert URL-safe to standard base64
        std::string standard = encoded;
        for (char& c : standard) {
            if (c == '-') c = '+';
            else if (c == '_') c = '/';
        }
        // Add padding if needed
        while (standard.size() % 4 != 0) {
            standard += '=';
        }
        
        static const std::string chars = 
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        
        std::vector<uint8_t> decoded;
        std::vector<int> T(256, -1);
        for (int i = 0; i < 64; i++) T[chars[i]] = i;
        
        int val = 0, valb = -8;
        for (unsigned char c : standard) {
            if (c == '=') break;
            if (T[c] == -1) break;
            val = (val << 6) + T[c];
            valb += 6;
            if (valb >= 0) {
                decoded.push_back((val >> valb) & 0xFF);
                valb -= 8;
            }
        }
        return decoded;
    }
    
    std::string base64_urlsafe_encode_local(const unsigned char* data, size_t len) {
        static const char* chars = 
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        std::string result;
        int val = 0, valb = -6;
        for (size_t i = 0; i < len; i++) {
            val = (val << 8) + data[i];
            valb += 8;
            while (valb >= 0) {
                result.push_back(chars[(val >> valb) & 0x3F]);
                valb -= 6;
            }
        }
        if (valb > -6) result.push_back(chars[((val << 8) >> (valb + 8)) & 0x3F]);
        while (result.size() % 4) result.push_back('=');
        
        // Convert to URL-safe
        for (char& c : result) {
            if (c == '+') c = '-';
            else if (c == '/') c = '_';
        }
        // Remove padding for URL-safe - NO! py-clob-client KEEPS padding!
        // while (!result.empty() && result.back() == '=') result.pop_back();
        
        return result;
    }
    
    // Generate HMAC signature matching py-clob-client format
    std::string generate_hmac_sig(
        const std::string& secret,
        const std::string& timestamp,
        const std::string& method,
        const std::string& path,
        const std::string& body = ""
    ) {
        auto secret_bytes = base64_urlsafe_decode_local(secret);
        if (secret_bytes.empty()) {
            std::cerr << "[HMAC] Failed to decode secret" << std::endl;
            return "";
        }
        
        // Build message: timestamp + method + path + body
        std::string message = timestamp + method + path + body;
        
        // HMAC-SHA256
        unsigned char hmac_result[EVP_MAX_MD_SIZE];
        unsigned int hmac_len = 0;
        
        HMAC(EVP_sha256(),
             secret_bytes.data(), secret_bytes.size(),
             reinterpret_cast<const unsigned char*>(message.data()), message.size(),
             hmac_result, &hmac_len);
        
        // URL-safe Base64 encode
        return base64_urlsafe_encode_local(hmac_result, hmac_len);
    }
}

TradeHistoryResult PolymarketClient::get_trade_history(int limit) {
    TradeHistoryResult result;
    
    // Use wallet address from environment or cached value
    std::string address = cached_maker_address_;
    if (address.empty()) {
        const char* maker_addr = std::getenv("POLYMARKET_MAKER_ADDRESS");
        if (maker_addr && std::strlen(maker_addr) > 0) {
            address = maker_addr;
        } else {
            address = "0x44F8D91057760DE633F5aFeC8d53eD5CA5e33Dbc";  // Default
        }
    }
    
    // Check if we have API credentials
    if (cached_api_key_.empty() || cached_api_secret_.empty()) {
        result.error = "API credentials not configured";
        std::cerr << "[POLY-HISTORY] " << result.error << std::endl;
        return result;
    }
    
    // Build URL for trade history
    std::string path = "/data/trades";
    std::ostringstream query;
    query << "?maker=" << address << "&limit=" << limit;
    std::string full_url = api_url_ + path + query.str();
    
    std::cout << "[POLY-HISTORY] Fetching trades for wallet: " << address << std::endl;
    
    try {
        CURL* curl = curl_easy_init();
        if (!curl) {
            result.error = "Failed to initialize CURL";
            return result;
        }
        
        std::string response_data;
        
        // Generate timestamp for auth (seconds since epoch)
        auto now = std::chrono::system_clock::now();
        auto timestamp = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
        std::string ts_str = std::to_string(timestamp);
        
        // Generate HMAC signature: timestamp + method + path (no body for GET)
        std::string method = "GET";
        std::string full_path = path + query.str();
        std::string signature = generate_hmac_sig(cached_api_secret_, ts_str, method, full_path, "");
        
        if (signature.empty()) {
            result.error = "Failed to generate HMAC signature";
            std::cerr << "[POLY-HISTORY] " << result.error << std::endl;
            return result;
        }
        
        std::cout << "[POLY-HISTORY] Auth: wallet=" << address.substr(0,10) << "... timestamp=" << ts_str << std::endl;
        
        // Set up headers with authentication (UNDERSCORES not hyphens!)
        struct curl_slist* headers = nullptr;
        headers = curl_slist_append(headers, ("POLY_ADDRESS: " + address).c_str());
        headers = curl_slist_append(headers, ("POLY_SIGNATURE: " + signature).c_str());
        headers = curl_slist_append(headers, ("POLY_TIMESTAMP: " + ts_str).c_str());
        headers = curl_slist_append(headers, ("POLY_API_KEY: " + cached_api_key_).c_str());
        headers = curl_slist_append(headers, ("POLY_PASSPHRASE: " + cached_passphrase_).c_str());
        
        curl_easy_setopt(curl, CURLOPT_URL, full_url.c_str());
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response_data);
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 15L);
        curl_easy_setopt(curl, CURLOPT_USERAGENT, "PolyTrader/1.0");
        
        CURLcode res = curl_easy_perform(curl);
        long http_code = 0;
        curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &http_code);
        
        curl_slist_free_all(headers);
        curl_easy_cleanup(curl);
        
        if (res != CURLE_OK) {
            result.error = std::string("CURL error: ") + curl_easy_strerror(res);
            std::cerr << "[POLY-HISTORY] " << result.error << std::endl;
            return result;
        }
        
        std::cout << "[POLY-HISTORY] Response code: " << http_code << std::endl;
        
        if (http_code != 200) {
            result.error = "HTTP " + std::to_string(http_code) + ": " + response_data.substr(0, 200);
            std::cerr << "[POLY-HISTORY] " << result.error << std::endl;
            return result;
        }
        
        // Parse JSON response
        auto response = json::parse(response_data);
        
        if (!response.is_array()) {
            // Check if it's an error response
            if (response.contains("error")) {
                result.error = response["error"].get<std::string>();
                std::cerr << "[POLY-HISTORY] API Error: " << result.error << std::endl;
                return result;
            }
            result.error = "Invalid response format (expected array)";
            std::cerr << "[POLY-HISTORY] Response: " << response_data.substr(0, 500) << std::endl;
            return result;
        }
        
        // Parse trades
        for (const auto& trade_json : response) {
            TradeHistoryEntry entry;
            
            entry.id = trade_json.value("id", "");
            entry.market = trade_json.value("market", "");
            entry.side = trade_json.value("side", "");
            entry.outcome = trade_json.value("outcome", "");
            
            // Parse size and price (may be strings)
            if (trade_json.contains("size")) {
                if (trade_json["size"].is_string()) {
                    entry.size = std::stod(trade_json["size"].get<std::string>());
                } else {
                    entry.size = trade_json["size"].get<double>();
                }
            }
            
            if (trade_json.contains("price")) {
                if (trade_json["price"].is_string()) {
                    entry.price = std::stod(trade_json["price"].get<std::string>());
                } else {
                    entry.price = trade_json["price"].get<double>();
                }
            }
            
            if (trade_json.contains("fee")) {
                if (trade_json["fee"].is_string()) {
                    entry.fee = std::stod(trade_json["fee"].get<std::string>());
                } else {
                    entry.fee = trade_json["fee"].get<double>();
                }
            }
            
            entry.status = trade_json.value("status", "");
            entry.transaction_hash = trade_json.value("transaction_hash", "");
            
            // Parse timestamp
            if (trade_json.contains("timestamp")) {
                if (trade_json["timestamp"].is_string()) {
                    entry.timestamp = std::stoll(trade_json["timestamp"].get<std::string>());
                } else {
                    entry.timestamp = trade_json["timestamp"].get<int64_t>();
                }
            }
            
            result.trades.push_back(entry);
            result.total_volume += entry.size * entry.price;
        }
        
        result.total_trades = result.trades.size();
        result.success = true;
        
        std::cout << "[POLY-HISTORY] ✅ Fetched " << result.total_trades << " trades from Polymarket, $" 
                  << std::fixed << std::setprecision(2) << result.total_volume << " volume" << std::endl;
        
    } catch (const std::exception& e) {
        result.error = std::string("Failed to fetch trade history: ") + e.what();
        std::cerr << "[POLY-HISTORY] " << result.error << std::endl;
    }
    
    return result;
}

TradeAnalytics PolymarketClient::get_trade_analytics() {
    TradeAnalytics analytics;
    
    // Fetch recent trade history (last 500 trades for comprehensive stats)
    auto history = get_trade_history(500);
    
    if (!history.success) {
        analytics.error = history.error;
        return analytics;
    }
    
    if (history.trades.empty()) {
        analytics.success = true;
        return analytics;  // No trades yet
    }
    
    // Calculate analytics from trade history
    analytics.total_trades = history.trades.size();
    analytics.total_volume = history.total_volume;
    
    // Track wins/losses and calculate PnL
    // Note: For proper PnL, we need to match entry/exit pairs
    // For now, we'll use a simplified approach based on trade sides
    double total_wins = 0.0, total_losses = 0.0;
    
    for (const auto& trade : history.trades) {
        double trade_value = trade.size * trade.price;
        
        // Track leg breakdown (if available in metadata)
        // For now, we'll count BUY as leg 1, SELL as leg 2
        if (trade.side == "BUY") {
            analytics.leg1.count++;
            analytics.leg1.volume += trade_value;
        } else if (trade.side == "SELL") {
            analytics.leg2.count++;
            analytics.leg2.volume += trade_value;
        }
        
        // Track outcome breakdown (UP/DOWN or YES/NO)
        std::string outcome_upper = trade.outcome;
        std::transform(outcome_upper.begin(), outcome_upper.end(), 
                      outcome_upper.begin(), ::toupper);
        
        if (outcome_upper.find("UP") != std::string::npos || 
            outcome_upper.find("YES") != std::string::npos) {
            analytics.up_side.count++;
            analytics.up_side.volume += trade_value;
        } else if (outcome_upper.find("DOWN") != std::string::npos || 
                   outcome_upper.find("NO") != std::string::npos) {
            analytics.down_side.count++;
            analytics.down_side.volume += trade_value;
        }
    }
    
    // Calculate averages
    if (analytics.total_trades > 0) {
        analytics.avg_trade = analytics.total_volume / analytics.total_trades;
    }
    
    if (analytics.winning_trades > 0) {
        analytics.avg_win = total_wins / analytics.winning_trades;
    }
    
    if (analytics.losing_trades > 0) {
        analytics.avg_loss = total_losses / analytics.losing_trades;
    }
    
    // Calculate profit factor
    if (analytics.avg_loss != 0.0) {
        analytics.profit_factor = std::abs(analytics.avg_win / analytics.avg_loss);
    }
    
    // Calculate win rate
    int total_closed = analytics.winning_trades + analytics.losing_trades;
    if (total_closed > 0) {
        analytics.win_rate = (double)analytics.winning_trades / total_closed * 100.0;
    }
    
    analytics.success = true;
    
    std::cout << "[POLY-ANALYTICS] Trades: " << analytics.total_trades 
              << " | Volume: $" << std::fixed << std::setprecision(2) << analytics.total_volume
              << " | Win Rate: " << std::setprecision(1) << analytics.win_rate << "%" << std::endl;
    
    return analytics;
}

json PolymarketClient::http_get(const std::string& url) {
    CURL* curl = curl_easy_init();
    if (!curl) {
        throw std::runtime_error("Failed to initialize CURL");
    }
    
    std::string response_data;
    
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response_data);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 10L);
    curl_easy_setopt(curl, CURLOPT_USERAGENT, "PolyTrader/1.0");
    
    CURLcode res = curl_easy_perform(curl);
    long http_code = 0;
    curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &http_code);
    curl_easy_cleanup(curl);
    
    if (res != CURLE_OK) {
        throw std::runtime_error(std::string("CURL error: ") + curl_easy_strerror(res));
    }
    
    if (http_code != 200) {
        throw std::runtime_error("HTTP error: " + std::to_string(http_code));
    }
    
    return json::parse(response_data);
}

json PolymarketClient::http_post(const std::string& url, const json& body) {
    CURL* curl = curl_easy_init();
    if (!curl) {
        throw std::runtime_error("Failed to initialize CURL");
    }
    
    std::string response_data;
    std::string post_data = body.dump();
    
    struct curl_slist* headers = nullptr;
    headers = curl_slist_append(headers, "Content-Type: application/json");
    
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
    curl_easy_setopt(curl, CURLOPT_POSTFIELDS, post_data.c_str());
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response_data);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 10L);
    
    CURLcode res = curl_easy_perform(curl);
    curl_slist_free_all(headers);
    curl_easy_cleanup(curl);
    
    if (res != CURLE_OK) {
        throw std::runtime_error(std::string("CURL error: ") + curl_easy_strerror(res));
    }
    
    return json::parse(response_data);
}

} // namespace poly
