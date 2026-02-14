#include "api_server.hpp"
#include "ws_server.hpp"
#include "polymarket_client.hpp"
#include <iostream>
#include <thread>
#include <chrono>
#include <sstream>
#include <iomanip>
#include <cstring>
#include <cstdlib>
#include <mutex>
#include <atomic>
#include <functional>
#include <vector>
#include <deque>
#include <algorithm>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <unistd.h>
#include <fcntl.h>
#include <openssl/ec.h>
#include <openssl/bn.h>
#include <openssl/obj_mac.h>
#include <curl/curl.h>

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"

namespace poly {

// Safe JSON string: never construct std::string from null (avoids basic_string::_M_construct null not valid)
static std::string safe_json_str(const nlohmann::json& j, const char* key) {
    if (!j.contains(key)) return std::string();
    const auto& v = j[key];
    if (v.is_null() || !v.is_string()) return std::string();
    try {
        return v.get<std::string>();
    } catch (...) {
        return std::string();
    }
}

// External keccak256 declaration
namespace keccak {
    std::vector<uint8_t> keccak256(const std::vector<uint8_t>& input);
}

// Helper functions for wallet
namespace {
    std::vector<uint8_t> hex_to_bytes(const std::string& hex) {
        std::string clean = hex;
        if (clean.substr(0, 2) == "0x") clean = clean.substr(2);
        std::vector<uint8_t> bytes;
        for (size_t i = 0; i < clean.length(); i += 2) {
            bytes.push_back(strtol(clean.substr(i, 2).c_str(), nullptr, 16));
        }
        return bytes;
    }
    
    std::string bytes_to_hex_lower(const std::vector<uint8_t>& bytes) {
        std::stringstream ss;
        for (auto b : bytes) {
            ss << std::hex << std::setw(2) << std::setfill('0') << (int)b;
        }
        return ss.str();
    }
    
    // Derive Ethereum address from private key
    std::string derive_eth_address(const std::string& private_key_hex) {
        auto pk_bytes = hex_to_bytes(private_key_hex);
        if (pk_bytes.size() != 32) return "";
        
        EC_KEY* key = EC_KEY_new_by_curve_name(NID_secp256k1);
        if (!key) return "";
        
        BIGNUM* priv = BN_bin2bn(pk_bytes.data(), pk_bytes.size(), nullptr);
        if (!priv) { EC_KEY_free(key); return ""; }
        
        EC_KEY_set_private_key(key, priv);
        const EC_GROUP* group = EC_KEY_get0_group(key);
        EC_POINT* pub = EC_POINT_new(group);
        BN_CTX* ctx = BN_CTX_new();
        
        EC_POINT_mul(group, pub, priv, nullptr, nullptr, ctx);
        
        size_t pub_len = EC_POINT_point2oct(group, pub, POINT_CONVERSION_UNCOMPRESSED, nullptr, 0, ctx);
        std::vector<uint8_t> pub_bytes(pub_len);
        EC_POINT_point2oct(group, pub, POINT_CONVERSION_UNCOMPRESSED, pub_bytes.data(), pub_len, ctx);
        
        // Remove 0x04 prefix, hash, take last 20 bytes
        std::vector<uint8_t> pub_no_prefix(pub_bytes.begin() + 1, pub_bytes.end());
        auto hash = keccak::keccak256(pub_no_prefix);
        
        BN_CTX_free(ctx);
        EC_POINT_free(pub);
        BN_free(priv);
        EC_KEY_free(key);
        
        // Address is last 20 bytes
        return "0x" + bytes_to_hex_lower(std::vector<uint8_t>(hash.end() - 20, hash.end()));
    }
    
    // HTTP callback for curl
    size_t write_callback(void* ptr, size_t size, size_t nmemb, std::string* data) {
        data->append((char*)ptr, size * nmemb);
        return size * nmemb;
    }
    
    // Helper to fetch ERC20 balance
    double fetch_erc20_balance(const std::string& address, const std::string& contract, int decimals) {
        const std::string rpc_url = "https://polygon-rpc.com";
        
        // Build balanceOf call data - address must be lowercase for some RPCs
        std::string addr_clean = address.substr(2); // Remove 0x
        std::transform(addr_clean.begin(), addr_clean.end(), addr_clean.begin(), ::tolower);
        std::string call_data = "0x70a08231000000000000000000000000" + addr_clean;
        
        nlohmann::json request = {
            {"jsonrpc", "2.0"},
            {"method", "eth_call"},
            {"params", {
                {{"to", contract}, {"data", call_data}},
                "latest"
            }},
            {"id", 1}
        };
        
        CURL* curl = curl_easy_init();
        if (!curl) return 0.0;
        
        std::string response;
        std::string post_data = request.dump();
        
        struct curl_slist* headers = nullptr;
        headers = curl_slist_append(headers, "Content-Type: application/json");
        
        curl_easy_setopt(curl, CURLOPT_URL, rpc_url.c_str());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, post_data.c_str());
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 3L);  // 3 second timeout (was 10)
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 2L);  // 2 second connect timeout
        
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
                    double result = 0.0;
                    for (char c : hex) {
                        result *= 16.0;
                        if (c >= '0' && c <= '9') result += (c - '0');
                        else if (c >= 'a' && c <= 'f') result += (c - 'a' + 10);
                        else if (c >= 'A' && c <= 'F') result += (c - 'A' + 10);
                    }
                    // Convert based on decimals
                    for (int i = 0; i < decimals; i++) result /= 10.0;
                    return result;
                }
            }
        } catch (...) {}
        
        return 0.0;
    }
    
    // Fetch USDC balance from Polygon RPC (both native USDC and bridged USDC.e)
    double fetch_usdc_balance(const std::string& address) {
        // Native USDC on Polygon: 0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359
        const std::string usdc_native = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";
        // Bridged USDC.e on Polygon: 0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174
        const std::string usdc_bridged = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
        
        // Fetch both and sum them
        double native = fetch_erc20_balance(address, usdc_native, 6);
        double bridged = fetch_erc20_balance(address, usdc_bridged, 6);
        
        return native + bridged;
    }
        
    
    // Fetch POL/MATIC balance from Polygon RPC
    double fetch_pol_balance(const std::string& address) {
        const std::string rpc_url = "https://polygon-rpc.com";
        
        nlohmann::json request = {
            {"jsonrpc", "2.0"},
            {"method", "eth_getBalance"},
            {"params", {address, "latest"}},
            {"id", 1}
        };
        
        CURL* curl = curl_easy_init();
        if (!curl) return 0.0;
        
        std::string response;
        std::string post_data = request.dump();
        
        struct curl_slist* headers = nullptr;
        headers = curl_slist_append(headers, "Content-Type: application/json");
        
        curl_easy_setopt(curl, CURLOPT_URL, rpc_url.c_str());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, post_data.c_str());
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, 3L);  // 3 second timeout (was 10)
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 2L);  // 2 second connect timeout
        
        CURLcode res = curl_easy_perform(curl);
        curl_slist_free_all(headers);
        curl_easy_cleanup(curl);
        
        if (res != CURLE_OK) return 0.0;
        
        try {
            auto resp = nlohmann::json::parse(response);
            if (resp.contains("result")) {
                std::string hex_balance = resp["result"].get<std::string>();
                if (hex_balance.length() > 2) {
                    // Remove 0x prefix
                    std::string hex = hex_balance.substr(2);
                    
                    // For large numbers, convert hex to double manually
                    // Process in chunks to avoid overflow
                    double result = 0.0;
                    for (char c : hex) {
                        result *= 16.0;
                        if (c >= '0' && c <= '9') result += (c - '0');
                        else if (c >= 'a' && c <= 'f') result += (c - 'a' + 10);
                        else if (c >= 'A' && c <= 'F') result += (c - 'A' + 10);
                    }
                    // POL/MATIC has 18 decimals
                    return result / 1e18;
                }
            }
        } catch (...) {}
        
        return 0.0;
    }
}

static std::mutex g_log_mutex;
static std::deque<nlohmann::json> g_logs;
static const size_t MAX_LOGS = 200;

static std::mutex g_price_mutex;
static double g_up_price = 0.0;
static double g_down_price = 0.0;
static std::string g_market_slug;
static std::string g_market_question;
static std::string g_current_market_up_token;
static std::string g_current_market_down_token;

// Global orderbook storage for API (written by WS callback, read by API)
static std::mutex g_orderbook_api_mutex;
static std::vector<std::pair<double, double>> g_up_asks_api;
static std::vector<std::pair<double, double>> g_up_bids_api;
static std::vector<std::pair<double, double>> g_down_asks_api;
static std::vector<std::pair<double, double>> g_down_bids_api;

static std::atomic<bool> g_auto_enabled{true};  // BOT ON by default
static TradingEngine* g_engine_ptr = nullptr;

// Current cycle tracking
struct CurrentCycle {
    std::string id;
    std::string status;  // "pending", "leg1_done", "complete", "incomplete"
    std::string leg1Side;
    double leg1Price = 0.0;
    double leg1Shares = 0.0;
    std::string leg2Side;
    double leg2Price = 0.0;
    double leg2Shares = 0.0;
    double totalCost = 0.0;
    double lockedInPct = 0.0;
    double lockedInProfit = 0.0;
    bool active = false;
};
static CurrentCycle g_current_cycle;
static std::mutex g_cycle_mutex;

// Claimable positions tracking
struct ClaimablePosition {
    std::string condition_id;
    std::string market_slug;
    double size;
    double estimated_payout;
    bool is_neg_risk;
};

static std::mutex g_claimable_mutex;
static std::vector<ClaimablePosition> g_claimable_positions;
static double g_total_claimable = 0.0;
static std::chrono::system_clock::time_point g_last_claim_check;
static std::atomic<bool> g_auto_redeem_enabled{true};

// Forward declaration
nlohmann::json check_claimable_positions();
void trigger_auto_redeem();

void set_engine_ptr(TradingEngine* engine) {
    g_engine_ptr = engine;
}

TradingEngine* get_engine_ptr() {
    return g_engine_ptr;
}

static std::function<void(const std::string&)> g_force_exit_callback;
void set_force_exit_callback(std::function<void(const std::string&)> f) {
    g_force_exit_callback = f;
}

static std::function<nlohmann::json()> g_directional_trades_callback;
void set_directional_trades_callback(std::function<nlohmann::json()> f) {
    g_directional_trades_callback = f;
}

void add_log(const std::string& level, const std::string& name, const std::string& message) {
    std::lock_guard<std::mutex> lock(g_log_mutex);
    
    auto now = std::chrono::system_clock::now();
    auto time_t = std::chrono::system_clock::to_time_t(now);
    std::stringstream ss;
    ss << std::put_time(std::gmtime(&time_t), "%Y-%m-%dT%H:%M:%SZ");
    
    nlohmann::json log_entry = {
        {"timestamp", ss.str()},
        {"level", level},
        {"name", name},
        {"message", message}
    };
    
    g_logs.push_back(log_entry);
    if (g_logs.size() > MAX_LOGS) {
        g_logs.pop_front();
    }
}

void set_live_prices(double up_price, double down_price) {
    std::lock_guard<std::mutex> lock(g_price_mutex);
    g_up_price = up_price;
    g_down_price = down_price;
}

void set_market_info(const std::string& slug, const std::string& question) {
    std::lock_guard<std::mutex> lock(g_price_mutex);
    g_market_slug = slug;
    g_market_question = question;
}

void set_market_token_ids(const std::string& up_token, const std::string& down_token) {
    std::lock_guard<std::mutex> lock(g_price_mutex);
    
    bool market_changed = (g_current_market_up_token != up_token || g_current_market_down_token != down_token);
    
    g_current_market_up_token = up_token;
    g_current_market_down_token = down_token;
    
    if (market_changed) {
        std::cout << "[API] Market CHANGED - Token IDs set: UP=" << up_token.substr(0, 20) << "..., DOWN=" << down_token.substr(0, 20) << "..." << std::endl;
    } else {
        std::cout << "[API] Token IDs set: UP=" << up_token.substr(0, 20) << "..., DOWN=" << down_token.substr(0, 20) << "..." << std::endl;
    }
}

// Set orderbook data from WS callback
void set_orderbook_data(const std::string& side, 
                        const std::vector<std::pair<double, double>>& asks,
                        const std::vector<std::pair<double, double>>& bids) {
    std::lock_guard<std::mutex> lock(g_orderbook_api_mutex);
    if (side == "UP") {
        g_up_asks_api = asks;
        g_up_bids_api = bids;
    } else if (side == "DOWN") {
        g_down_asks_api = asks;
        g_down_bids_api = bids;
    }
}

// Return orderbooks JSON for WebSocket status broadcast (dashboard live orderbook)
nlohmann::json get_orderbooks_json() {
    nlohmann::json orderbooks = {
        {"UP", {{"bids", nlohmann::json::array()}, {"asks", nlohmann::json::array()}}},
        {"DOWN", {{"bids", nlohmann::json::array()}, {"asks", nlohmann::json::array()}}}
    };
    std::lock_guard<std::mutex> lock(g_orderbook_api_mutex);
    for (const auto& [price, size] : g_up_asks_api) {
        orderbooks["UP"]["asks"].push_back({{"price", price}, {"size", size}});
    }
    for (const auto& [price, size] : g_up_bids_api) {
        orderbooks["UP"]["bids"].push_back({{"price", price}, {"size", size}});
    }
    for (const auto& [price, size] : g_down_asks_api) {
        orderbooks["DOWN"]["asks"].push_back({{"price", price}, {"size", size}});
    }
    for (const auto& [price, size] : g_down_bids_api) {
        orderbooks["DOWN"]["bids"].push_back({{"price", price}, {"size", size}});
    }
    return orderbooks;
}

// Called when leg 1 is executed
void set_cycle_leg1(const std::string& side, double price, double shares, double cost) {
    std::lock_guard<std::mutex> lock(g_cycle_mutex);
    
    g_current_cycle.id = "cycle_" + std::to_string(
        std::chrono::system_clock::now().time_since_epoch().count()
    );
    g_current_cycle.status = "leg1_done";
    g_current_cycle.leg1Side = side;
    g_current_cycle.leg1Price = price;
    g_current_cycle.leg1Shares = shares;
    g_current_cycle.totalCost = cost;
    g_current_cycle.active = true;
    
    add_log("info", "CYCLE", "Leg 1 executed: " + side + " @ $" + std::to_string(price));
}

// Called when leg 2 is executed (cycle complete)
void set_cycle_leg2(const std::string& side, double price, double shares, double profit, double pct) {
    std::lock_guard<std::mutex> lock(g_cycle_mutex);
    
    if (g_current_cycle.active) {
        g_current_cycle.status = "complete";
        g_current_cycle.leg2Side = side;
        g_current_cycle.leg2Price = price;
        g_current_cycle.leg2Shares = shares;
        g_current_cycle.totalCost += price * shares;
        g_current_cycle.lockedInProfit = profit;
        g_current_cycle.lockedInPct = pct;
        
        add_log("info", "CYCLE", "Cycle complete! Profit: $" + std::to_string(profit) + 
                " (" + std::to_string(pct * 100) + "%)");
    }
}

// Called to clear the cycle after it's done
void clear_cycle() {
    std::lock_guard<std::mutex> lock(g_cycle_mutex);
    g_current_cycle = CurrentCycle();
}

// ============ CLAIMABLE POSITIONS / AUTO-REDEEM ============

nlohmann::json check_claimable_positions() {
    // Execute Python script to check for claimable positions (from project root)
    std::string script_path = "../../scripts/redeem_positions.py";
    std::string command = "python3 -c \""
        "import os, sys, json\n"
        "sys.path.insert(0, './scripts')\n"
        "from redeem_positions import get_web3, get_user_positions_from_api, check_market_resolved\n"
        "import os\n"
        "maker = os.environ.get('POLYMARKET_MAKER_ADDRESS', '')\n"
        "pk = os.environ.get('POLYMARKET_PRIVATE_KEY', '')\n"
        "if not maker and not pk:\n"
        "    print(json.dumps({'success': False, 'error': 'No wallet configured', 'positions': [], 'total': 0}))\n"
        "    sys.exit(0)\n"
        "from eth_account import Account\n"
        "addr = maker if maker else Account.from_key(pk).address\n"
        "w3 = get_web3()\n"
        "positions = get_user_positions_from_api(addr)\n"
        "claimable = []\n"
        "total = 0.0\n"
        "for p in positions:\n"
        "    cid = p.get('conditionId') or p.get('condition_id')\n"
        "    size = float(p.get('size', 0))\n"
        "    if cid and size > 0 and check_market_resolved(w3, cid):\n"
        "        claimable.append({'condition_id': cid, 'size': size, 'neg_risk': p.get('neg_risk', False)})\n"
        "        total += size\n"
        "print(json.dumps({'success': True, 'positions': claimable, 'total': total, 'count': len(claimable)}))\n"
        "\" 2>&1";
    
    std::array<char, 8192> buffer;
    std::string result;
    
    FILE* pipe = popen(command.c_str(), "r");
    if (!pipe) {
        return {{"success", false}, {"error", "Failed to execute check script"}, {"positions", nlohmann::json::array()}, {"total", 0}};
    }
    
    while (fgets(buffer.data(), buffer.size(), pipe) != nullptr) {
        result += buffer.data();
    }
    pclose(pipe);
    
    try {
        // Find the JSON in the output (skip any Python warnings)
        size_t json_start = result.find('{');
        if (json_start != std::string::npos) {
            return nlohmann::json::parse(result.substr(json_start));
        }
    } catch (...) {}
    
    return {{"success", false}, {"error", "Failed to parse result"}, {"positions", nlohmann::json::array()}, {"total", 0}};
}

void trigger_auto_redeem() {
    try {
        if (!g_auto_redeem_enabled) return;
        
        add_log("info", "REDEEM", "Auto-checking for claimable positions...");
        
        // Execute TypeScript redemption script using npx tsx (from project root)
        // The script outputs JSON: {"checked": N, "redeemed": N, "errors": [...]}
        std::string command = "cd /home/ec2-user/poly-trader && npx tsx scripts/redeem_proxy.ts 2>&1";
        
        std::array<char, 4096> buffer;
        std::string result;
        
        FILE* pipe = popen(command.c_str(), "r");
        if (!pipe) {
            add_log("error", "REDEEM", "Failed to execute redemption script");
            return;
        }
        
        while (fgets(buffer.data(), buffer.size(), pipe) != nullptr) {
            result += buffer.data();
        }
        int exit_code = pclose(pipe);
        
        if (exit_code == 0) {
            try {
                // Find JSON in output
                size_t json_start = result.find('{');
                if (json_start != std::string::npos) {
                    auto json_result = nlohmann::json::parse(result.substr(json_start));
                    int redeemed = json_result.value("redeemed", 0);
                    int checked = json_result.value("checked", 0);
                    
                    if (redeemed > 0) {
                        std::string msg = "✅ AUTO-REDEEMED " + std::to_string(redeemed) + " positions!";
                        add_log("info", "REDEEM", msg);
                        std::cout << "[REDEEM] " << msg << std::endl;
                    } else if (checked > 0) {
                        add_log("info", "REDEEM", "Checked " + std::to_string(checked) + " positions - none ready to redeem");
                    }
                }
            } catch (...) {
                add_log("warn", "REDEEM", "Could not parse redemption result");
            }
        }
    } catch (const std::exception& e) {
        std::cerr << "[REDEEM] Error: " << e.what() << std::endl;
    } catch (...) {
        std::cerr << "[REDEEM] Unknown error" << std::endl;
    }
}

void update_claimable_cache() {
    try {
        auto result = check_claimable_positions();
        
        std::lock_guard<std::mutex> lock(g_claimable_mutex);
        g_claimable_positions.clear();
        g_total_claimable = 0.0;
        
        if (result.value("success", false)) {
            auto positions = result.value("positions", nlohmann::json::array());
            for (const auto& p : positions) {
                ClaimablePosition cp;
                cp.condition_id = safe_json_str(p, "condition_id");
                cp.size = p.value("size", 0.0);
                cp.is_neg_risk = p.value("neg_risk", false);
                g_claimable_positions.push_back(cp);
            }
            g_total_claimable = result.value("total", 0.0);
        }
        
        g_last_claim_check = std::chrono::system_clock::now();
    } catch (const std::exception& e) {
        std::cerr << "[CLAIMABLE] Error: " << e.what() << std::endl;
    } catch (...) {
        std::cerr << "[CLAIMABLE] Unknown error" << std::endl;
    }
}

nlohmann::json get_claimable_info() {
    std::lock_guard<std::mutex> lock(g_claimable_mutex);
    
    nlohmann::json positions = nlohmann::json::array();
    for (const auto& p : g_claimable_positions) {
        positions.push_back({
            {"condition_id", p.condition_id},
            {"size", p.size},
            {"is_neg_risk", p.is_neg_risk}
        });
    }
    
    return {
        {"count", g_claimable_positions.size()},
        {"total", g_total_claimable},
        {"positions", positions}
    };
}

// ============ END CLAIMABLE POSITIONS ============

APIServer::APIServer(TradingEngine& engine, Database& db, int port)
    : engine_(engine), db_(db), port_(port), running_(false), server_socket_(-1) {
    std::cout << "[API] Server initialized" << std::endl;
    add_log("info", "API", "Server initialized");
}

APIServer::~APIServer() {
    stop();
}

void APIServer::start() {
    running_ = true;
    server_thread_ = std::thread(&APIServer::run, this);
    add_log("info", "API", "Server starting on port " + std::to_string(port_));
}

void APIServer::stop() {
    running_ = false;
    if (server_socket_ >= 0) {
        close(server_socket_);
        server_socket_ = -1;
    }
    if (server_thread_.joinable()) {
        server_thread_.join();
    }
}

std::string base64_decode(const std::string& encoded) {
    static const std::string chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string decoded;
    std::vector<int> T(256, -1);
    for (int i = 0; i < 64; i++) T[chars[i]] = i;
    
    int val = 0, valb = -8;
    for (unsigned char c : encoded) {
        if (T[c] == -1) break;
        val = (val << 6) + T[c];
        valb += 6;
        if (valb >= 0) {
            decoded.push_back(char((val >> valb) & 0xFF));
            valb -= 8;
        }
    }
    return decoded;
}

// Get auth credentials from environment
std::string get_auth_credentials() {
    const char* creds = std::getenv("BOT_AUTH_CREDENTIALS");
    if (creds && strlen(creds) > 0) {
        return std::string(creds);
    }
    // Fallback to DASH_USER:DASH_PASS
    const char* user = std::getenv("DASH_USER");
    const char* pass = std::getenv("DASH_PASS");
    if (user && pass && strlen(user) > 0 && strlen(pass) > 0) {
        return std::string(user) + ":" + std::string(pass);
    }
    // SECURITY: No default credentials - require environment config
    return "";
}

bool check_auth(const std::string& request) {
    std::string expected_creds = get_auth_credentials();
    if (expected_creds.empty()) {
        // No credentials configured - deny all access
        std::cerr << "[AUTH] WARNING: No auth credentials configured! Set BOT_AUTH_CREDENTIALS in .env" << std::endl;
        return false;
    }
    
    // Accept Bearer token (for backward compatibility)
    size_t bearer_pos = request.find("Authorization: Bearer ");
    if (bearer_pos == std::string::npos) {
        bearer_pos = request.find("authorization: Bearer ");
    }
    if (bearer_pos != std::string::npos) {
        size_t start = bearer_pos + 22;
        size_t end = request.find("\r\n", start);
        if (end == std::string::npos) end = request.find("\n", start);
        if (end == std::string::npos) end = request.length();
        
        std::string token = request.substr(start, end - start);
        while (!token.empty() && (token.back() == ' ' || token.back() == '\r' || token.back() == '\n')) {
            token.pop_back();
        }
        
        // Compare bearer token with password part of credentials
        size_t colon = expected_creds.find(':');
        std::string expected_pass = (colon != std::string::npos) ? expected_creds.substr(colon + 1) : expected_creds;
        if (token == expected_pass) return true;
    }
    
    // Accept Basic auth
    size_t auth_pos = request.find("Authorization: Basic ");
    if (auth_pos == std::string::npos) {
        auth_pos = request.find("authorization: Basic ");
    }
    if (auth_pos != std::string::npos) {
        size_t start = auth_pos + 21;
        size_t end = request.find("\r\n", start);
        if (end == std::string::npos) end = request.find("\n", start);
        if (end == std::string::npos) return false;
        
        std::string encoded = request.substr(start, end - start);
        while (!encoded.empty() && (encoded.back() == ' ' || encoded.back() == '\r' || encoded.back() == '\n')) {
            encoded.pop_back();
        }
        
        std::string decoded = base64_decode(encoded);
        if (decoded == expected_creds) return true;
    }
    
    // SECURITY: Require proper authentication - no bypass!
    return false;
}

// Cached wallet balance to avoid blocking HTTP calls
static std::atomic<double> g_cached_usdc_balance{0.0};
static std::atomic<double> g_cached_pol_balance{0.0};
static std::atomic<int64_t> g_last_balance_fetch{0};
static std::string g_cached_wallet_address;
static std::atomic<bool> g_balance_thread_running{false};
static std::thread g_balance_thread;

// Cached positions from Polymarket Data API
struct CachedPosition {
    std::string token_id;
    std::string outcome;  // "Yes" or "No" 
    std::string market_slug;
    double size;
    double avg_cost;
    double current_value;
};
static std::mutex g_positions_mutex;
static std::vector<CachedPosition> g_cached_positions;
static std::atomic<double> g_cached_position_value{0.0};
static std::atomic<int> g_cached_up_shares{0};
static std::atomic<int> g_cached_down_shares{0};

// Current market position tracking (filtered by token IDs)
struct CurrentMarketPosition {
    std::string token_id;
    std::string side;  // "UP" or "DOWN"
    double shares = 0.0;  // DOUBLE to handle fractional shares from Polymarket!
    double avg_price = 0.0;
    double current_value = 0.0;
    bool sold = false;
    int64_t sold_at = 0;
};
static std::mutex g_current_market_mutex;
static std::vector<CurrentMarketPosition> g_current_market_positions;
static std::string g_current_market_slug;

// ═══ EXTERN ACCESSORS FOR TRADING ENGINE ═══
// Returns actual shares on Polymarket for UP and DOWN positions (DOUBLE for fractions!)
std::pair<double, double> get_actual_polymarket_positions() {
    std::lock_guard<std::mutex> lock(g_current_market_mutex);
    double up_shares = 0.0, down_shares = 0.0;
    for (const auto& pos : g_current_market_positions) {
        if (pos.side == "UP" && !pos.sold) up_shares = pos.shares;
        else if (pos.side == "DOWN" && !pos.sold) down_shares = pos.shares;
    }
    return {up_shares, down_shares};
}

// Get detailed position info for a specific side (DOUBLE for fractional shares!)
bool get_polymarket_position(const std::string& side, double& shares_out, double& avg_price_out) {
    std::lock_guard<std::mutex> lock(g_current_market_mutex);
    for (const auto& pos : g_current_market_positions) {
        if (pos.side == side && !pos.sold && pos.shares > 0.001) {  // > 0.001 to handle floating point
            shares_out = pos.shares;
            avg_price_out = pos.avg_price;
            return true;
        }
    }
    shares_out = 0.0;
    avg_price_out = 0.0;
    return false;
}

// Fetch positions for current market from Polymarket API
void fetch_current_market_positions(const std::string& address, const std::string& up_token, const std::string& down_token) {
    if (address.empty() || (up_token.empty() && down_token.empty())) return;
    
    CURL* curl = curl_easy_init();
    if (!curl) return;
    
    std::string url = "https://data-api.polymarket.com/positions?user=" + address;
    std::string response;
    
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 5L);
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, curl_slist_append(nullptr, "Accept: application/json"));
    
    CURLcode res = curl_easy_perform(curl);
    curl_easy_cleanup(curl);
    
    if (res != CURLE_OK) return;
    
    try {
        auto json_data = nlohmann::json::parse(response);
        if (!json_data.is_array()) return;
        
        // Build map of current API positions
        std::map<std::string, CurrentMarketPosition> api_positions;
        
        for (const auto& pos : json_data) {
            std::string asset = safe_json_str(pos, "asset");
            double size = pos.value("size", 0.0);
            
            // Only include positions matching current market tokens
            if (size > 0 && (asset == up_token || asset == down_token)) {
                CurrentMarketPosition cmp;
                cmp.token_id = asset;
                cmp.side = (asset == up_token) ? "UP" : "DOWN";
                cmp.shares = size;  // Keep full double - no truncation!
                cmp.avg_price = pos.value("avgPrice", 0.0);
                cmp.current_value = pos.value("currentValue", 0.0);
                cmp.sold = false;
                cmp.sold_at = 0;
                api_positions[asset] = cmp;
            }
        }
        
        auto now = std::chrono::duration_cast<std::chrono::seconds>(
            std::chrono::system_clock::now().time_since_epoch()).count();
        
        {
            std::lock_guard<std::mutex> lock(g_current_market_mutex);
            
            // Check if market changed - clear everything
            if (g_current_market_up_token != up_token || g_current_market_down_token != down_token) {
                g_current_market_positions.clear();
                g_current_market_up_token = up_token;
                g_current_market_down_token = down_token;
            }
            
            std::vector<CurrentMarketPosition> new_positions;
            
            // Check existing positions - mark as sold if no longer in API
            for (auto& old_pos : g_current_market_positions) {
                if (old_pos.token_id != up_token && old_pos.token_id != down_token) continue;
                
                auto it = api_positions.find(old_pos.token_id);
                if (it != api_positions.end()) {
                    new_positions.push_back(it->second);
                    api_positions.erase(it);
                } else if (!old_pos.sold) {
                    old_pos.sold = true;
                    old_pos.sold_at = now;
                    old_pos.shares = 0;
                    new_positions.push_back(old_pos);
                } else if (old_pos.sold && (now - old_pos.sold_at) < 30) {
                    new_positions.push_back(old_pos);
                }
            }
            
            // Add new positions from API
            for (const auto& [token, pos] : api_positions) {
                new_positions.push_back(pos);
            }
            
            g_current_market_positions = std::move(new_positions);
        }
    } catch (...) {}
}

// Structure for old/stale positions that need cleanup
struct StalePosition {
    std::string token_id;
    double shares;
    double avg_price;
    std::string outcome;  // "Yes" or "No"
    std::string market_slug;
};

// Get ALL old positions that are NOT from the current market (for cleanup)
std::vector<StalePosition> get_stale_positions() {
    std::vector<StalePosition> stale;
    
    if (g_cached_wallet_address.empty()) return stale;
    
    std::string up_token, down_token;
    {
        std::lock_guard<std::mutex> lock(g_current_market_mutex);
        up_token = g_current_market_up_token;
        down_token = g_current_market_down_token;
    }
    
    CURL* curl = curl_easy_init();
    if (!curl) return stale;
    
    std::string url = "https://data-api.polymarket.com/positions?user=" + g_cached_wallet_address;
    std::string response;
    
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 10L);
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, curl_slist_append(nullptr, "Accept: application/json"));
    
    CURLcode res = curl_easy_perform(curl);
    curl_easy_cleanup(curl);
    
    if (res != CURLE_OK) return stale;
    
    try {
        auto json_data = nlohmann::json::parse(response);
        if (!json_data.is_array()) return stale;
        
        for (const auto& pos : json_data) {
            std::string asset = safe_json_str(pos, "asset");
            double size = pos.value("size", 0.0);
            
            // Skip if no shares or if it matches current market
            if (size < 0.01) continue;
            if (asset == up_token || asset == down_token) continue;
            
            // This is a STALE position from an old market!
            StalePosition sp;
            sp.token_id = asset;
            sp.shares = size;
            sp.avg_price = pos.value("avgPrice", 0.0);
            sp.outcome = safe_json_str(pos, "outcome");
            sp.market_slug = safe_json_str(pos, "slug");
            stale.push_back(sp);
            
            std::cout << "[CLEANUP] Found stale position: " << size << " shares of " 
                      << sp.outcome << " (" << sp.market_slug << ") @ $" << sp.avg_price << std::endl;
        }
    } catch (...) {}
    
    return stale;
}

// Fetch positions from Polymarket Data API
void fetch_positions_from_api(const std::string& address) {
    if (address.empty()) return;
    
    CURL* curl = curl_easy_init();
    if (!curl) return;
    
    std::string url = "https://data-api.polymarket.com/positions?user=" + address;
    std::string response;
    
    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, 10L);
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, curl_slist_append(nullptr, "Accept: application/json"));
    
    CURLcode res = curl_easy_perform(curl);
    curl_easy_cleanup(curl);
    
    if (res != CURLE_OK) return;
    
    try {
        auto json_data = nlohmann::json::parse(response);
        if (!json_data.is_array()) return;
        
        std::vector<CachedPosition> new_positions;
        double total_value = 0.0;
        int up_shares = 0, down_shares = 0;
        
        for (const auto& pos : json_data) {
            CachedPosition cp;
            cp.token_id = safe_json_str(pos, "asset");
            cp.outcome = safe_json_str(pos, "outcome");
            cp.market_slug = safe_json_str(pos, "slug");
            cp.size = pos.value("size", 0.0);
            cp.avg_cost = pos.value("avgCost", 0.0);
            cp.current_value = pos.value("currentValue", 0.0);
            
            if (cp.size > 0) {
                new_positions.push_back(cp);
                total_value += cp.current_value;
                
                // Track BTC up/down positions
                std::string title = safe_json_str(pos, "title");
                std::string outcome_lower = cp.outcome;
                std::transform(outcome_lower.begin(), outcome_lower.end(), outcome_lower.begin(), ::tolower);
                
                if (title.find("BTC") != std::string::npos || title.find("Bitcoin") != std::string::npos) {
                    if (outcome_lower == "up" || outcome_lower == "yes") {
                        up_shares += static_cast<int>(cp.size);
                    } else if (outcome_lower == "down" || outcome_lower == "no") {
                        down_shares += static_cast<int>(cp.size);
                    }
                }
            }
        }
        
        {
            std::lock_guard<std::mutex> lock(g_positions_mutex);
            g_cached_positions = std::move(new_positions);
        }
        g_cached_position_value.store(total_value);
        g_cached_up_shares.store(up_shares);
        g_cached_down_shares.store(down_shares);
        
    } catch (...) {
        // JSON parse error - ignore
    }
}

// Background thread that fetches positions every 500ms, balance every 30 seconds
void balance_fetch_loop() {
    int tick = 0;
    while (g_balance_thread_running.load()) {
        try {
            std::this_thread::sleep_for(std::chrono::milliseconds(500));  // 500ms = 2x per second
            tick++;
            
            if (!g_balance_thread_running.load() || g_cached_wallet_address.empty()) continue;
            
            // EVERY tick (500ms): fetch current market positions - bot is FAST, sync must be FAST!
            {
                std::string up_token, down_token;
                {
                    // Use g_price_mutex to match set_market_token_ids!
                    std::lock_guard<std::mutex> lock(g_price_mutex);
                    up_token = g_current_market_up_token;
                    down_token = g_current_market_down_token;
                }
                if (!up_token.empty() || !down_token.empty()) {
                    fetch_current_market_positions(g_cached_wallet_address, up_token, down_token);
                }
            }
            
            // Every 60 ticks (30 seconds): fetch USDC/POL balance and all positions
            if (tick % 60 == 0) {
                double usdc = fetch_usdc_balance(g_cached_wallet_address);
                if (usdc >= 0) g_cached_usdc_balance.store(usdc);
                
                double pol = fetch_pol_balance(g_cached_wallet_address);
                if (pol >= 0) g_cached_pol_balance.store(pol);
                
                fetch_positions_from_api(g_cached_wallet_address);
                
                auto now = std::chrono::system_clock::now().time_since_epoch();
                g_last_balance_fetch.store(std::chrono::duration_cast<std::chrono::seconds>(now).count());
            }
        } catch (const std::exception& e) {
            std::cerr << "[BALANCE] Error in fetch loop: " << e.what() << std::endl;
        } catch (...) {
            std::cerr << "[BALANCE] Unknown error in fetch loop" << std::endl;
        }
    }
}

// Initialize wallet address and start background fetch thread
void init_wallet_address() {
    const char* maker_addr = std::getenv("POLYMARKET_MAKER_ADDRESS");
    if (maker_addr && strlen(maker_addr) > 0) {
        g_cached_wallet_address = maker_addr;
    } else {
        const char* pk_env = std::getenv("POLYMARKET_PRIVATE_KEY");
        if (pk_env && strlen(pk_env) > 0) {
            std::string pk = pk_env;
            if (pk.substr(0, 2) == "0x") pk = pk.substr(2);
            g_cached_wallet_address = derive_eth_address(pk);
        }
    }
    
    if (!g_cached_wallet_address.empty() && !g_balance_thread_running.load()) {
        // Do initial fetch synchronously (but with short timeout)
        double usdc = fetch_usdc_balance(g_cached_wallet_address);
        if (usdc >= 0) {
            g_cached_usdc_balance.store(usdc);
        }
        double pol = fetch_pol_balance(g_cached_wallet_address);
        if (pol >= 0) {
            g_cached_pol_balance.store(pol);
        }
        
        // Fetch initial positions from Polymarket
        fetch_positions_from_api(g_cached_wallet_address);
        
        auto now = std::chrono::system_clock::now().time_since_epoch();
        g_last_balance_fetch.store(std::chrono::duration_cast<std::chrono::seconds>(now).count());
        
        // Start background thread for periodic updates
        g_balance_thread_running.store(true);
        g_balance_thread = std::thread(balance_fetch_loop);
        g_balance_thread.detach();
    }
}

// No-op now - balance is fetched by background thread
void do_balance_fetch_if_needed() {
    // Background thread handles this
}

std::string get_status_json() {
    try {
    auto now = std::chrono::system_clock::now();
    auto now_sec = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
    int secs_into_window = now_sec % 900;
    int time_left = 900 - secs_into_window;
    // Trading is active when there's more than 30 seconds left (and window has started)
    bool in_trading = time_left > 30 && time_left <= 900;
    
    // Get live config from engine
    int shares = 10;
    double sum_target = 0.99;
    int trading_window = 900;
    int max_trades = 10;
    double cash = 1000.0;
    double realized_pnl = 0.0;
    double equity = 1000.0;
    int up_pos = 0, down_pos = 0;
    int64_t uptime = 0;
    std::string trading_mode = "PAPER";
    bool live_available = false;
    EngineStatus::OrderbookData up_orderbook, down_orderbook;
    double current_sum = 0;
    bool arb_available = false;
    int total_orders = 0;
    int orders_this_window = 0;
    EngineStatus engine_status;
    
    if (g_engine_ptr) {
        auto cfg = g_engine_ptr->get_config();
        shares = cfg.max_order_size;  // Use max_order_size for display
        sum_target = cfg.sum_target;
        trading_window = cfg.trading_window_sec;
        max_trades = 9999;  // Effectively unlimited in new system
        
        engine_status = g_engine_ptr->get_status();
        cash = engine_status.cash;
        realized_pnl = engine_status.realized_pnl;
        equity = engine_status.equity;
        uptime = engine_status.uptime_seconds;
        trading_mode = engine_status.mode;
        live_available = engine_status.live_trading_available;
        up_orderbook = engine_status.up_orderbook;
        down_orderbook = engine_status.down_orderbook;
        current_sum = engine_status.current_sum;
        arb_available = (current_sum <= sum_target && current_sum > 0);
        total_orders = engine_status.total_orders;
        orders_this_window = engine_status.orders_this_window;
        
        // Update global market token IDs for position fetching
        // This ensures background thread fetches correct positions
        // NOTE: Only update if engine returns non-empty tokens (dummy engine returns empty)
        {
            std::lock_guard<std::mutex> lock(g_current_market_mutex);
            std::string new_up_token = engine_status.up_token_id;
            std::string new_down_token = engine_status.down_token_id;
            
            // Only overwrite if engine provides valid tokens (not empty from dummy engine)
            if (!new_up_token.empty() && !new_down_token.empty()) {
                if (g_current_market_up_token != new_up_token || g_current_market_down_token != new_down_token) {
                    // Market changed - clear positions
                    g_current_market_positions.clear();
                    g_current_market_up_token = new_up_token;
                    g_current_market_down_token = new_down_token;
                }
            }
        }
        
        // For PAPER mode, ensure equity = cash + positions
        if (engine_status.mode == "PAPER") {
            // In paper mode, use the engine's cash value and calculate equity
            double up_value = up_pos * (up_orderbook.bids.empty() ? 0.5 : up_orderbook.bids[0].first);
            double down_value = down_pos * (down_orderbook.bids.empty() ? 0.5 : down_orderbook.bids[0].first);
            equity = cash + up_value + down_value;
        }
        
        // In LIVE mode, use CACHED wallet balance and positions from Polymarket Data API
        if (engine_status.mode == "LIVE") {
            double cached_balance = g_cached_usdc_balance.load();
            if (cached_balance > 0) {
                cash = cached_balance;
            }
            
            // Use cached positions from Polymarket Data API (actual positions on-chain)
            int api_up = g_cached_up_shares.load();
            int api_down = g_cached_down_shares.load();
            double api_value = g_cached_position_value.load();
            
            // Combine: engine tracks active LEG 1, API tracks completed hedges
            if (api_up > 0 || api_down > 0) {
                up_pos = api_up;
                down_pos = api_down;
            }
            
            // Total equity = cash + position value from API
            if (api_value > 0) {
                equity = cash + api_value;
            } else {
                // Fallback to estimated value using orderbook prices
                double up_value = up_pos * (up_orderbook.bids.empty() ? 0.5 : up_orderbook.bids[0].first);
                double down_value = down_pos * (down_orderbook.bids.empty() ? 0.5 : down_orderbook.bids[0].first);
                equity = cash + up_value + down_value;
            }
        }
    }
    
    // Now get price data with short lock
    double up_price = 0.0, down_price = 0.0;
    std::string market_slug, market_question;
    {
        std::lock_guard<std::mutex> price_lock(g_price_mutex);
        up_price = g_up_price;
        down_price = g_down_price;
        market_slug = g_market_slug;
        market_question = g_market_question;
    }
    
    // Get cycle data with short lock
    CurrentCycle current_cycle_copy;
    {
        std::lock_guard<std::mutex> cycle_lock(g_cycle_mutex);
        current_cycle_copy = g_current_cycle;
    }
    
    // Build orderbooks from GLOBAL orderbook data (set by WS callback)
    nlohmann::json orderbooks = {
        {"UP", {
            {"bids", nlohmann::json::array()},
            {"asks", nlohmann::json::array()}
        }},
        {"DOWN", {
            {"bids", nlohmann::json::array()},
            {"asks", nlohmann::json::array()}
        }}
    };
    
    // Read from global orderbook storage (set by WS callback)
    {
        std::lock_guard<std::mutex> ob_lock(g_orderbook_api_mutex);
        for (const auto& [price, size] : g_up_asks_api) {
            nlohmann::json level;
            level["price"] = price;
            level["size"] = size;
            orderbooks["UP"]["asks"].push_back(level);
        }
        for (const auto& [price, size] : g_up_bids_api) {
            nlohmann::json level;
            level["price"] = price;
            level["size"] = size;
            orderbooks["UP"]["bids"].push_back(level);
        }
        for (const auto& [price, size] : g_down_asks_api) {
            nlohmann::json level;
            level["price"] = price;
            level["size"] = size;
            orderbooks["DOWN"]["asks"].push_back(level);
        }
        for (const auto& [price, size] : g_down_bids_api) {
            nlohmann::json level;
            level["price"] = price;
            level["size"] = size;
            orderbooks["DOWN"]["bids"].push_back(level);
        }
    }
    
    // Build current cycle info from positions
    nlohmann::json currentCycle = nullptr;
    
    // If we have a position, show it as leg1_done
    if (up_pos > 0 || down_pos > 0) {
        std::string side = up_pos > 0 ? "UP" : "DOWN";
        int pos_shares = up_pos > 0 ? up_pos : down_pos;
        double price = up_pos > 0 ? up_price : down_price;
        double cost = pos_shares * price;
        
        currentCycle = {
            {"id", "cycle_live"},
            {"status", "leg1_done"},
            {"leg1Side", side},
            {"leg1Price", price > 0 ? price : 0.35},
            {"leg1Shares", pos_shares},
            {"totalCost", cost > 0 ? cost : pos_shares * 0.35}
        };
    }
    // Legacy cycle support (safe string copy to avoid null)
    else if (current_cycle_copy.active) {
        std::string id_s = current_cycle_copy.id.empty() ? std::string() : std::string(current_cycle_copy.id);
        std::string status_s = current_cycle_copy.status.empty() ? std::string() : std::string(current_cycle_copy.status);
        std::string leg1_s = current_cycle_copy.leg1Side.empty() ? std::string() : std::string(current_cycle_copy.leg1Side);
        currentCycle = {
            {"id", id_s},
            {"status", status_s},
            {"leg1Side", leg1_s},
            {"leg1Price", current_cycle_copy.leg1Price},
            {"leg1Shares", current_cycle_copy.leg1Shares},
            {"totalCost", current_cycle_copy.totalCost}
        };
        
        if (current_cycle_copy.status == "complete") {
            std::string leg2_s = current_cycle_copy.leg2Side.empty() ? std::string() : std::string(current_cycle_copy.leg2Side);
            currentCycle["leg2Side"] = leg2_s;
            currentCycle["leg2Price"] = current_cycle_copy.leg2Price;
            currentCycle["leg2Shares"] = current_cycle_copy.leg2Shares;
            currentCycle["lockedInPct"] = current_cycle_copy.lockedInPct;
            currentCycle["lockedInProfit"] = current_cycle_copy.lockedInProfit;
        }
    }
    
    // Position tracking for LIVE mode
    double position_value = g_cached_position_value.load();
    
    nlohmann::json status = {
        {"success", true},
        {"data", {
            {"bot", {
                {"enabled", g_auto_enabled.load()},
                {"mode", trading_mode},
                {"tradingMode", trading_mode},
                {"liveAvailable", live_available},
                {"uptime", uptime},
                {"config", {
                    {"shares", shares},
                    {"sumTarget", sum_target},
                    {"tradingWindowSec", trading_window},
                    {"maxTradesPerWindow", max_trades}
                }}
            }},
            {"portfolio", {
                {"cash", cash},
                {"positions", {{"UP", up_pos}, {"DOWN", down_pos}}},
                {"positionValue", position_value},
                {"unrealizedPnL", 0.0},
                {"realizedPnL", realized_pnl},
                {"equity", equity},
                {"totalBalance", equity}
            }},
            {"arbitrage", {
                {"currentSum", current_sum},
                {"available", arb_available},
                {"totalOrders", total_orders},
                {"ordersThisWindow", orders_this_window}
            }},
            {"currentMarket", {
                {"slug", market_slug},
                {"title", market_question},
                {"url", "https://polymarket.com/event/" + market_slug},
                {"status", in_trading ? "TRADING" : "WATCHING"},
                {"timeLeft", time_left},
                {"inTradingWindow", in_trading},
                {"emergencyHedge", time_left <= 180 && time_left > 30},  // 3 min: accepting up to 1.2 sum
                {"emergencySell", time_left <= 30},  // 30 sec: selling at market
                {"upTokenId", g_current_market_up_token},
                {"downTokenId", g_current_market_down_token}
            }},
            {"orderbooks", orderbooks},
            {"currentCycle", currentCycle},
            {"uptime", uptime},
            {"claimable", get_claimable_info()},
            {"activeHedges", nlohmann::json::array()}
        }}
    };
    
    // Build activeHedges - use engine_status for PAPER mode, API positions for LIVE mode
    double up_bid = up_orderbook.bids.empty() ? 0.5 : up_orderbook.bids[0].first;
    double down_bid = down_orderbook.bids.empty() ? 0.5 : down_orderbook.bids[0].first;
    double up_ask = up_orderbook.asks.empty() ? 0.5 : up_orderbook.asks[0].first;
    double down_ask = down_orderbook.asks.empty() ? 0.5 : down_orderbook.asks[0].first;
    
    // Show recent window trades in response (safe copy to avoid null string from engine)
    status["data"]["recentTrades"] = nlohmann::json::array();
    for (const auto& window : engine_status.recent_windows) {
        std::string slug_safe = window.market_slug.empty() ? std::string() : std::string(window.market_slug);
        status["data"]["recentTrades"].push_back({
            {"marketSlug", slug_safe},
            {"upShares", window.up_shares},
            {"upCost", window.up_cost},
            {"downShares", window.down_shares},
            {"downCost", window.down_cost},
            {"totalCost", window.total_cost},
            {"profitIfUp", window.profit_if_up},
            {"profitIfDown", window.profit_if_down},
            {"totalOrders", window.total_orders}
        });
    }
    
    // ========== LIVE MODE: Use Polymarket API positions ==========
    if (trading_mode == "LIVE") {
        std::lock_guard<std::mutex> lock(g_current_market_mutex);
        
        // Find UP and DOWN positions
        const CurrentMarketPosition* up_pos_ptr = nullptr;
        const CurrentMarketPosition* down_pos_ptr = nullptr;
        
        for (const auto& pos : g_current_market_positions) {
            if (pos.side == "UP") up_pos_ptr = &pos;
            else if (pos.side == "DOWN") down_pos_ptr = &pos;
        }
        
        // If we have both legs - complete hedge
        if (up_pos_ptr && down_pos_ptr && !up_pos_ptr->sold && !down_pos_ptr->sold) {
            double up_pnl = (up_bid - up_pos_ptr->avg_price) * up_pos_ptr->shares;
            double down_pnl = (down_bid - down_pos_ptr->avg_price) * down_pos_ptr->shares;
            double sum_at_entry = up_pos_ptr->avg_price + down_pos_ptr->avg_price;
            int min_shares = std::min(up_pos_ptr->shares, down_pos_ptr->shares);
            double guaranteed = (1.0 - sum_at_entry) * min_shares;
            
            nlohmann::json hedge = {
                {"id", "hedge_" + market_slug},
                {"marketSlug", market_slug},
                {"pending", false},
                {"sold", false},
                {"leg1", {
                    {"side", "UP"},
                    {"tokenId", g_current_market_up_token},
                    {"shares", up_pos_ptr->shares},
                    {"entryPrice", up_pos_ptr->avg_price},
                    {"currentBid", up_bid},
                    {"unrealizedPnL", up_pnl},
                    {"sold", false}
                }},
                {"leg2", {
                    {"side", "DOWN"},
                    {"tokenId", g_current_market_down_token},
                    {"shares", down_pos_ptr->shares},
                    {"entryPrice", down_pos_ptr->avg_price},
                    {"currentBid", down_bid},
                    {"unrealizedPnL", down_pnl},
                    {"sold", false}
                }},
                {"totalCost", (up_pos_ptr->avg_price * up_pos_ptr->shares) + (down_pos_ptr->avg_price * down_pos_ptr->shares)},
                {"currentValue", (up_bid * up_pos_ptr->shares) + (down_bid * down_pos_ptr->shares)},
                {"sumAtEntry", sum_at_entry},
                {"guaranteedProfit", guaranteed},
                {"resolved", false}
            };
            status["data"]["activeHedges"].push_back(hedge);
        }
        // Only one leg - pending hedge
        else if ((up_pos_ptr && !up_pos_ptr->sold) || (down_pos_ptr && !down_pos_ptr->sold)) {
            bool is_up = up_pos_ptr && !up_pos_ptr->sold;
            const auto* pos = is_up ? up_pos_ptr : down_pos_ptr;
            double current_bid = is_up ? up_bid : down_bid;
            double leg2_ask_price = is_up ? down_ask : up_ask;
            double unrealized_pnl = (current_bid - pos->avg_price) * pos->shares;
            
            nlohmann::json pending_hedge = {
                {"id", "pending_leg1"},
                {"marketSlug", market_slug},
                {"pending", true},
                {"sold", false},
                {"leg1", {
                    {"side", is_up ? "UP" : "DOWN"},
                    {"tokenId", is_up ? g_current_market_up_token : g_current_market_down_token},
                    {"shares", pos->shares},
                    {"entryPrice", pos->avg_price},
                    {"currentBid", current_bid},
                    {"unrealizedPnL", unrealized_pnl},
                    {"sold", false}
                }},
                {"leg2", {
                    {"side", is_up ? "DOWN" : "UP"},
                    {"tokenId", is_up ? g_current_market_down_token : g_current_market_up_token},
                    {"shares", 0},
                    {"entryPrice", 0.0},
                    {"currentBid", leg2_ask_price},
                    {"unrealizedPnL", 0.0},
                    {"sold", false}
                }},
                {"totalCost", pos->avg_price * pos->shares},
                {"currentValue", current_bid * pos->shares},
                {"sumAtEntry", 0.0},
                {"guaranteedProfit", 0.0},
                {"resolved", false}
            };
            status["data"]["activeHedges"].push_back(pending_hedge);
        }
        // Check for sold positions (show for 30 seconds)
        else if ((up_pos_ptr && up_pos_ptr->sold) || (down_pos_ptr && down_pos_ptr->sold)) {
            nlohmann::json sold_hedge = {
                {"id", "sold_hedge"},
                {"marketSlug", market_slug},
                {"pending", false},
                {"sold", true},
                {"leg1", {
                    {"side", "UP"},
                    {"tokenId", g_current_market_up_token},
                    {"shares", 0},
                    {"entryPrice", up_pos_ptr ? up_pos_ptr->avg_price : 0.0},
                    {"currentBid", up_bid},
                    {"unrealizedPnL", 0.0},
                    {"sold", true}
                }},
                {"leg2", {
                    {"side", "DOWN"},
                    {"tokenId", g_current_market_down_token},
                    {"shares", 0},
                    {"entryPrice", down_pos_ptr ? down_pos_ptr->avg_price : 0.0},
                    {"currentBid", down_bid},
                    {"unrealizedPnL", 0.0},
                    {"sold", true}
                }},
                {"totalCost", 0.0},
                {"currentValue", 0.0},
                {"sumAtEntry", 0.0},
                {"guaranteedProfit", 0.0},
                {"resolved", false}
            };
            status["data"]["activeHedges"].push_back(sold_hedge);
        }
    }
    
    // Add order statistics
    status["data"]["tradeStats"] = {
        {"total", total_orders},
        {"thisWindow", orders_this_window}
    };

    // Directional bot: expose recent trades for dashboard /trades page
    if (g_directional_trades_callback) {
        try {
            nlohmann::json dir_trades = g_directional_trades_callback();
            status["data"]["directional"] = {{"recentTrades", std::move(dir_trades)}};
        } catch (const std::exception& e) {
            std::cerr << "[API] directional trades callback error: " << e.what() << std::endl;
        }
    }

    return status.dump();
    } catch (const std::exception& e) {
        std::cerr << "[API] get_status_json exception: " << e.what() << std::endl;
        return "{\"success\":false,\"data\":null,\"error\":\"status_error\"}";
    } catch (...) {
        std::cerr << "[API] get_status_json unknown exception" << std::endl;
        return "{\"success\":false,\"data\":null,\"error\":\"status_error\"}";
    }
}

std::string get_logs_json() {
    try {
        std::lock_guard<std::mutex> lock(g_log_mutex);
        nlohmann::json response = {
            {"success", true},
            {"data", nlohmann::json::array()}
        };
        for (const auto& log : g_logs) {
            nlohmann::json safe_log;
            safe_log["timestamp"] = safe_json_str(log, "timestamp");
            safe_log["level"] = safe_json_str(log, "level");
            safe_log["name"] = safe_json_str(log, "name");
            safe_log["message"] = safe_json_str(log, "message");
            response["data"].push_back(safe_log);
        }
        return response.dump();
    } catch (const std::exception& e) {
        std::cerr << "[API] get_logs_json exception: " << e.what() << std::endl;
        return "{\"success\":false,\"data\":[],\"error\":\"logs_error\"}";
    } catch (...) {
        return "{\"success\":false,\"data\":[],\"error\":\"logs_error\"}";
    }
}

std::string process_command(const std::string& cmd) {
    if (cmd == "help") {
        add_log("info", "CMD", "help - showing commands");
        return 
            "╔══════════════════════════════════════════════════════════════╗\n"
            "║           ⚡ POLY TRADER C++ ⚡                              ║\n"
            "╠══════════════════════════════════════════════════════════════╣\n"
            "║                                                              ║\n"
            "║  📊 STATUS                                                   ║\n"
            "║  ─────────────────────────────────────────────────────────   ║\n"
            "║  help              Show this help menu                       ║\n"
            "║  status            Bot status, prices & P&L                  ║\n"
            "║  config            Current configuration                     ║\n"
            "║                                                              ║\n"
            "║  🤖 TRADING                                                  ║\n"
            "║  ─────────────────────────────────────────────────────────   ║\n"
            "║  auto on           Enable auto trading                       ║\n"
            "║  auto off          Disable auto trading                      ║\n"
            "║  exit              SELL current position (minimize loss)     ║\n"
            "║                                                              ║\n"
            "║  ⚙️  CONFIGURATION                                           ║\n"
            "║  ─────────────────────────────────────────────────────────   ║\n"
            "║  set entry <$>     Entry threshold    (e.g. set entry 0.36)  ║\n"
            "║  set shares <n>    Shares per trade   (e.g. set shares 10)   ║\n"
            "║  set sum <$>       Sum target         (e.g. set sum 0.99)    ║\n"
            "║  set window <s>    Trading window     (e.g. set window 120)  ║\n"
            "║  set cycles <n>    Max cycles/window  (e.g. set cycles 3)    ║\n"
            "║  set dca on/off    Toggle DCA mode                           ║\n"
            "║  set stoploss <n>  Stop-loss %        (e.g. set stoploss 10) ║\n"
            "║  set stoploss on/off  Toggle stop-loss                       ║\n"
            "║                                                              ║\n"
            "║  💰 ACCOUNT                                                  ║\n"
            "║  ─────────────────────────────────────────────────────────   ║\n"
            "║  redeem            Claim winnings from resolved markets      ║\n"
            "║  mode live         Enable LIVE trading (real $)              ║\n"
            "║  mode paper        Enable paper trading (simulated)          ║\n"
            "║                                                              ║\n"
            "╚══════════════════════════════════════════════════════════════╝";
    }
    else if (cmd == "status") {
        add_log("info", "CMD", "status - showing bot status");
        std::lock_guard<std::mutex> lock(g_price_mutex);
        std::ostringstream oss;
        
        double cash = 1000.0;
        double realized_pnl = 0.0;
        if (g_engine_ptr) {
            auto status = g_engine_ptr->get_status();
            cash = status.cash;
            realized_pnl = status.realized_pnl;
        }
        
        std::string auto_status = g_auto_enabled.load() ? "🟢 ON" : "🔴 OFF";
        double sum = g_up_price + g_down_price;
        std::string pnl_color = realized_pnl >= 0 ? "+" : "";
        
        oss << "╔══════════════════════════════════════════════╗\n"
            << "║           📊 BOT STATUS                      ║\n"
            << "╠══════════════════════════════════════════════╣\n"
            << "║                                              ║\n"
            << "║  Mode      PAPER TRADING                     ║\n"
            << "║  Auto      " << auto_status << std::string(33 - auto_status.length() + 4, ' ') << "║\n"
            << "║                                              ║\n"
            << "║  📈 PRICES                                   ║\n"
            << "║  ──────────────────────────────────────────  ║\n"
            << "║  ▲ UP      $" << std::fixed << std::setprecision(4) << g_up_price << std::string(30, ' ') << "║\n"
            << "║  ▼ DOWN    $" << std::fixed << std::setprecision(4) << g_down_price << std::string(30, ' ') << "║\n"
            << "║  Σ SUM     $" << std::fixed << std::setprecision(4) << sum << std::string(30, ' ') << "║\n"
            << "║                                              ║\n"
            << "║  💰 PORTFOLIO                                ║\n"
            << "║  ──────────────────────────────────────────  ║\n"
            << "║  Cash      $" << std::fixed << std::setprecision(2) << cash << std::string(30, ' ') << "║\n"
            << "║  P&L       " << pnl_color << "$" << std::fixed << std::setprecision(2) << realized_pnl << std::string(30, ' ') << "║\n"
            << "║                                              ║\n"
            << "║  Market    " << g_market_slug.substr(0, 30) << std::string(std::max(0, 33 - (int)g_market_slug.length()), ' ') << "║\n"
            << "║                                              ║\n"
            << "╚══════════════════════════════════════════════╝";
        return oss.str();
    }
    else if (cmd == "config") {
        add_log("info", "CMD", "config - showing configuration");
        std::ostringstream oss;
        
        if (g_engine_ptr) {
            auto cfg = g_engine_ptr->get_config();
            double min_profit_pct = (1.0 - cfg.sum_target) * 100.0;
            
            oss << "╔══════════════════════════════════════════════╗\n"
                << "║      🎯 MULTI-ORDER TRADING CONFIG           ║\n"
                << "╠══════════════════════════════════════════════╣\n"
                << "║                                              ║\n"
                << "║  Sum Target    $" << std::fixed << std::setprecision(2) << cfg.sum_target << std::string(25, ' ') << "║\n"
                << "║  Order Size    " << cfg.min_order_size << "-" << cfg.max_order_size << " shares" << std::string(20, ' ') << "║\n"
                << "║  Max Position  " << cfg.max_position_per_side << " per side" << std::string(18, ' ') << "║\n"
                << "║  Buy Trigger   $" << std::setprecision(2) << cfg.buy_threshold << " drop" << std::string(20, ' ') << "║\n"
                << "║                                              ║\n"
                << "╚══════════════════════════════════════════════╝";
        } else {
            oss << "╔══════════════════════════════════════════════╗\n"
                << "║        🎯 ARBITRAGE CONFIGURATION            ║\n"
                << "╠══════════════════════════════════════════════╣\n"
                << "║  Sum Target    $0.99 (min 1% profit)         ║\n"
                << "║  Shares        10 per side                   ║\n"
                << "║  Window        900s (full 15min)             ║\n"
                << "╚══════════════════════════════════════════════╝";
        }
        return oss.str();
    }
    else if (cmd == "auto on") {
        g_auto_enabled = true;
        if (g_engine_ptr) g_engine_ptr->start();
        add_log("info", "CMD", "Auto trading ENABLED");
        return "✅ Auto trading ENABLED - Bot is now actively trading";
    }
    else if (cmd == "auto off") {
        g_auto_enabled = false;
        if (g_engine_ptr) g_engine_ptr->stop();
        add_log("info", "CMD", "Auto trading DISABLED");
        return "⏹️ Auto trading DISABLED - Bot is paused";
    }
    // EXIT POSITION COMMAND - directional bot closes position when callback set
    else if (cmd == "exit") {
        if (g_force_exit_callback) {
            g_force_exit_callback("Manual exit (dashboard)");
            add_log("info", "CMD", "Close position requested");
            return "✅ Closing position...";
        }
        return "⚠️ Arbitrage mode - positions auto-resolve at market end";
    }
    // MODE COMMANDS
    else if (cmd == "mode live") {
        if (g_engine_ptr) {
            g_engine_ptr->set_trading_mode(poly::TradingMode::LIVE);
            add_log("warn", "MODE", "🔴 LIVE TRADING ENABLED - Real money!");
            return "🔴 LIVE TRADING ENABLED - Orders will be executed on Polymarket!";
        }
        return "❌ Engine not available";
    }
    else if (cmd == "mode paper") {
        if (g_engine_ptr) {
            g_engine_ptr->set_trading_mode(poly::TradingMode::PAPER);
            add_log("info", "MODE", "📝 Paper trading mode enabled");
            return "📝 Paper trading enabled";
        }
        return "❌ Engine not available";
    }
    // RESET COMMAND
    else if (cmd == "reset") {
        if (g_engine_ptr) {
            g_auto_enabled = false;
            g_engine_ptr->stop();
            add_log("info", "CMD", "🔄 Bot stopped");
            return "🔄 Bot stopped. Use 'auto on' to restart.";
        }
        return "❌ Engine not available";
    }
    // Handle 'set shares X' command
    else if (cmd.rfind("set shares ", 0) == 0) {
        try {
            int val = std::stoi(cmd.substr(11));
            if (val > 0 && val <= 10000) {
                if (g_engine_ptr) {
                    g_engine_ptr->set_shares(val);
                    add_log("info", "CMD", "Shares set to " + std::to_string(val));
                    return "✅ Shares set to " + std::to_string(val);
                }
                return "❌ Engine not available";
            }
            return "❌ Invalid value. Shares must be between 1 and 10000";
        } catch (...) {
            return "❌ Invalid number. Usage: set shares 10";
        }
    }
    // Handle 'set sum X' command
    else if (cmd.rfind("set sum ", 0) == 0) {
        try {
            double val = std::stod(cmd.substr(8));
            if (val > 0.5 && val <= 1.0) {
                if (g_engine_ptr) {
                    g_engine_ptr->set_sum_target(val);
                    double profit_pct = (1.0 - val) * 100.0;
                    add_log("info", "CMD", "Sum target set to $" + std::to_string(val));
                    return "✅ Sum target set to $" + std::to_string(val).substr(0, 4) + " (min " + std::to_string((int)profit_pct) + "% profit)";
                }
                return "❌ Engine not available";
            }
            return "❌ Invalid value. Sum target must be between 0.5 and 1.0 (e.g. 0.99)";
        } catch (...) {
            return "❌ Invalid number. Usage: set sum 0.99";
        }
    }
    // Handle 'set window X' command
    else if (cmd.rfind("set window ", 0) == 0) {
        try {
            int val = std::stoi(cmd.substr(11));
            if (val >= 10 && val <= 900) {
                if (g_engine_ptr) {
                    g_engine_ptr->set_trading_window(val);
                    add_log("info", "CMD", "Trading window set to " + std::to_string(val) + "s");
                    
                    // Broadcast config update immediately via WebSocket
                    auto cfg = g_engine_ptr->get_config();
                    nlohmann::json config_update = {
                        {"type", "configUpdate"},
                        {"config", {
                            {"minOrderSize", cfg.min_order_size},
                            {"maxOrderSize", cfg.max_order_size},
                            {"maxPositionPerSide", cfg.max_position_per_side},
                            {"sumTarget", cfg.sum_target},
                            {"tradingWindowSec", cfg.trading_window_sec},
                            {"buyThreshold", cfg.buy_threshold}
                        }}
                    };
                    poly::broadcast_status(config_update.dump());
                    
                    return "✅ Trading window set to " + std::to_string(val) + " seconds";
                }
                return "❌ Engine not available";
            }
            return "❌ Invalid value. Window must be between 10 and 900 seconds";
        } catch (...) {
            return "❌ Invalid number. Usage: set window 900";
        }
    }
    
    // Handle 'redeem' command - redeem resolved positions
    else if (cmd == "redeem") {
        add_log("info", "CMD", "Checking for resolved positions to redeem...");
        
        // Execute Python redemption script (from project root)
        std::string script_path = "../../scripts/redeem_positions.py";
        std::string command = "python3 " + script_path + " 2>&1";
        
        std::array<char, 4096> buffer;
        std::string result;
        
        FILE* pipe = popen(command.c_str(), "r");
        if (!pipe) {
            return "❌ Failed to execute redemption script";
        }
        
        while (fgets(buffer.data(), buffer.size(), pipe) != nullptr) {
            result += buffer.data();
        }
        
        int exit_code = pclose(pipe);
        
        if (exit_code == 0) {
            // Parse result
            try {
                auto json_result = nlohmann::json::parse(result);
                int redeemed = json_result.value("redeemed", 0);
                int checked = json_result.value("checked", 0);
                
                if (redeemed > 0) {
                    return std::string("✅ REDEEMED ") + std::to_string(redeemed) + " positions!\n" +
                           "Checked: " + std::to_string(checked) + " positions\n" +
                           "USDC returned to wallet";
                } else {
                    return std::string("ℹ️ No resolved positions to redeem\n") +
                           "Checked: " + std::to_string(checked) + " positions";
                }
            } catch (...) {
                return "⚠️ Redemption result:\n" + result;
            }
        } else {
            return "❌ Redemption failed:\n" + result;
        }
    }
    
    add_log("warn", "CMD", "Unknown command: " + cmd);
    return "❌ Unknown command. Type 'help' for available commands.";
}

void APIServer::run() {
    std::cout << "[API] Starting server on port " << port_ << std::endl;
    
    server_socket_ = socket(AF_INET, SOCK_STREAM, 0);
    if (server_socket_ < 0) {
        std::cerr << "[API] Failed to create socket" << std::endl;
        return;
    }
    
    int opt = 1;
    setsockopt(server_socket_, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));
    
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_family = AF_INET;
    addr.sin_addr.s_addr = INADDR_ANY;
    addr.sin_port = htons(port_);
    
    if (bind(server_socket_, (struct sockaddr*)&addr, sizeof(addr)) < 0) {
        std::cerr << "[API] Failed to bind to port " << port_ << std::endl;
        return;
    }
    
    if (listen(server_socket_, 10) < 0) {
        std::cerr << "[API] Failed to listen" << std::endl;
        return;
    }
    
    std::cout << "[API] Server listening on port " << port_ << " (multi-threaded)" << std::endl;
    add_log("info", "API", "Server listening on port " + std::to_string(port_));
    
    while (running_) {
        struct sockaddr_in client_addr;
        socklen_t client_len = sizeof(client_addr);
        
        int client = accept(server_socket_, (struct sockaddr*)&client_addr, &client_len);
        if (client < 0) continue;
        
        // Extract client IP address
        char ip_str[INET_ADDRSTRLEN];
        inet_ntop(AF_INET, &client_addr.sin_addr, ip_str, INET_ADDRSTRLEN);
        std::string client_ip(ip_str);
        
        // Handle each connection in a separate thread to prevent blocking
        std::thread([this, client, client_ip]() {
            handle_client(client, client_ip);
        }).detach();
    }
}

// Security helper: check if request came through Cloudflare (external)
// Cloudflare adds CF-Connecting-IP header for all external requests
inline bool is_external_request(const std::string& request) {
    std::string lower = request;
    std::transform(lower.begin(), lower.end(), lower.begin(), ::tolower);
    // If CF-Connecting-IP exists, request came from outside (through Cloudflare tunnel)
    return lower.find("cf-connecting-ip:") != std::string::npos;
}

// Security helper: check if endpoint is dangerous (requires localhost/internal)
inline bool is_dangerous_endpoint(const std::string& path, const std::string& method) {
    if (method == "POST") {
        return path == "/api/command" ||
               path == "/api/config" ||
               path == "/api/trading-mode" ||
               path == "/api/wallet/withdraw" ||
               path == "/api/wallet/generate" ||
               path == "/api/redeem" ||
               path == "/api/claimable/redeem" ||
               path == "/api/claimable/check";
    }
    return false;
}

void APIServer::handle_client(int client, const std::string& client_ip) {
    try {
    // Short timeouts to prevent hung connections
    struct timeval tv;
    tv.tv_sec = 2;  // 2 second timeout
    tv.tv_usec = 0;
    setsockopt(client, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));
    setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &tv, sizeof(tv));
    
    char buffer[8192] = {0};
    std::string request;
    ssize_t bytes;
    
    // Read initial data (headers + possibly body)
    bytes = recv(client, buffer, sizeof(buffer) - 1, 0);
    if (bytes > 0) {
        request.append(buffer, bytes);
    }
    
    // Check if we need to read more (for POST with body)
    try {
        size_t header_end = request.find("\r\n\r\n");
        if (header_end != std::string::npos) {
            // Find Content-Length (case-insensitive)
            std::string lower_req = request;
            std::transform(lower_req.begin(), lower_req.end(), lower_req.begin(), ::tolower);
            size_t cl_pos = lower_req.find("content-length:");
                
                if (cl_pos != std::string::npos) {
                    size_t cl_end = request.find("\r\n", cl_pos);
                    if (cl_end != std::string::npos) {
                        std::string cl_str = request.substr(cl_pos + 15, cl_end - cl_pos - 15);
                        // Trim whitespace and colon
                        size_t start = cl_str.find_first_not_of(" :\t");
                        size_t end = cl_str.find_last_not_of(" \t\r\n");
                        if (start != std::string::npos && end != std::string::npos) {
                            cl_str = cl_str.substr(start, end - start + 1);
                        }
                        
                        int content_length = std::stoi(cl_str);
                        
                        // Calculate how much body we have vs need
                        size_t body_start = header_end + 4;
                        size_t body_received = request.size() - body_start;
                        
                        // Keep reading until we have full body
                        int read_attempts = 0;
                        while ((int)body_received < content_length && read_attempts < 100) {
                            memset(buffer, 0, sizeof(buffer));
                            bytes = recv(client, buffer, sizeof(buffer) - 1, 0);
                            if (bytes <= 0) break;
                            request.append(buffer, bytes);
                            body_received = request.size() - body_start;
                            read_attempts++;
                        }
                    }
                }
            }
        } catch (const std::exception& e) {
            std::cerr << "[API] Error reading request body: " << e.what() << std::endl;
        }
        
        if (request.size() > 0) {
            std::string response;
            
            std::string method, path;
            std::istringstream req_stream(request);
            req_stream >> method >> path;
            
            std::string base_path = path;
            size_t qpos = path.find('?');
            if (qpos != std::string::npos) {
                base_path = path.substr(0, qpos);
            }
            
            std::string cors = "Access-Control-Allow-Origin: *\r\n"
                             "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                             "Access-Control-Allow-Headers: Authorization, Content-Type\r\n"
                             "Connection: close\r\n";
            
            // 🛡️ SECURITY: Block dangerous endpoints from external network (via Cloudflare)
            if (is_dangerous_endpoint(base_path, method) && is_external_request(request)) {
                std::cout << "[API] 🚫 BLOCKED external access to " << base_path << std::endl;
                response = "HTTP/1.1 403 Forbidden\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n"
                          "{\"error\":\"Access denied - operation not allowed from external network\",\"success\":false}";
                send(client, response.c_str(), response.size(), 0);
                close(client);
                return;
            }
            
            try {
            if (method == "OPTIONS") {
                response = "HTTP/1.1 204 No Content\r\n" + cors + "\r\n";
            }
            else if (base_path == "/health") {
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n"
                          "{\"status\":\"ok\"}";
            }
            // Only require auth for dangerous endpoints (POST commands, config changes, etc.)
            else if (is_dangerous_endpoint(base_path, method) && !check_auth(request)) {
                response = "HTTP/1.1 401 Unauthorized\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n"
                          "{\"error\":\"Unauthorized\",\"success\":false}";
            }
            else if (base_path == "/status" || base_path == "/api/status") {
                try {
                    response = "HTTP/1.1 200 OK\r\n" + cors +
                              "Content-Type: application/json\r\n\r\n" +
                              get_status_json();
                } catch (const std::exception& e) {
                    std::cerr << "[API] /api/status exception: " << e.what() << std::endl;
                    response = "HTTP/1.1 500 Internal Server Error\r\n" + cors +
                              "Content-Type: application/json\r\n\r\n{\"success\":false,\"error\":\"status\"}";
                }
            }
            else if (base_path == "/api/logs") {
                try {
                    response = "HTTP/1.1 200 OK\r\n" + cors +
                              "Content-Type: application/json\r\n\r\n" +
                              get_logs_json();
                } catch (const std::exception& e) {
                    std::cerr << "[API] /api/logs exception: " << e.what() << std::endl;
                    response = "HTTP/1.1 500 Internal Server Error\r\n" + cors +
                              "Content-Type: application/json\r\n\r\n{\"success\":false,\"error\":\"logs\"}";
                }
            }
            else if (base_path == "/api/config") {
                nlohmann::json cfg = {
                    {"success", true},
                    {"data", {
                        {"entryThreshold", 0.36},
                        {"shares", 10},
                        {"sumTarget", 0.99},
                        {"dcaEnabled", false},
                        {"tradingWindowSec", 120}
                    }}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + cfg.dump();
            }
            else if (base_path == "/api/trades") {
                nlohmann::json trades_data = nlohmann::json::array();
                
                // Parse limit from query parameters (default 1000)
                int limit = 1000;
                if (path.find("?limit=") != std::string::npos) {
                    size_t pos = path.find("?limit=") + 7;
                    size_t end = path.find("&", pos);
                    std::string limit_str = (end != std::string::npos) ? path.substr(pos, end - pos) : path.substr(pos);
                    try {
                        limit = std::stoi(limit_str);
                    } catch (...) {
                        limit = 1000;
                    }
                }
                
                // Get market prefix from env var (btc or eth)
                const char* prefix_env = std::getenv("MARKET_PREFIX");
                std::string market_prefix = prefix_env ? std::string(prefix_env) : "btc";
                
                // Query historical trades from database (filtered by market)
                auto db_trades = db_.get_all_trades(limit, market_prefix);
                
                // Calculate stats
                double total_pnl = 0.0, total_volume = 0.0;
                int total_wins = 0;
                
                for (const auto& trade : db_trades) {
                    nlohmann::json t;
                    t["id"] = trade.id;
                    t["marketSlug"] = trade.market_slug;
                    t["market_slug"] = trade.market_slug;  // Keep for backward compatibility
                    t["leg"] = trade.leg;
                    t["side"] = trade.side;
                    t["token_id"] = trade.token_id;
                    t["tokenId"] = trade.token_id;  // camelCase for frontend
                    t["shares"] = trade.shares;
                    t["price"] = trade.price;
                    t["cost"] = trade.cost;
                    t["fee"] = trade.fee;
                    t["size"] = trade.shares;  // Alias for compatibility
                    if (trade.cycle_id.has_value()) {
                        t["cycleId"] = trade.cycle_id.value();
                        t["cycle_id"] = trade.cycle_id.value();  // snake_case for backward compatibility
                    } else {
                        t["cycleId"] = nullptr;
                        t["cycle_id"] = nullptr;
                    }
                    if (trade.pnl.has_value()) {
                        t["pnl"] = trade.pnl.value();
                    } else {
                        t["pnl"] = nullptr;
                    }
                    t["timestamp"] = trade.timestamp * 1000;  // Convert to milliseconds
                    
                    total_volume += trade.cost;
                    trades_data.push_back(t);
                }
                
                nlohmann::json stats_obj;
                stats_obj["count"] = static_cast<int>(db_trades.size());
                stats_obj["volume"] = total_volume;
                
                nlohmann::json trades;
                trades["success"] = true;
                trades["data"] = trades_data;
                trades["stats"] = stats_obj;
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + trades.dump();
            }
            else if (base_path == "/api/cycles") {
                nlohmann::json cycles_data = nlohmann::json::array();
                
                // Parse limit from query parameters (default 100)
                int limit = 100;
                if (path.find("?limit=") != std::string::npos) {
                    size_t pos = path.find("?limit=") + 7;
                    size_t end = path.find("&", pos);
                    std::string limit_str = (end != std::string::npos) ? path.substr(pos, end - pos) : path.substr(pos);
                    try {
                        limit = std::stoi(limit_str);
                    } catch (...) {
                        limit = 100;
                    }
                }
                
                // Query historical cycles from database
                // Get market prefix from env var (btc or eth)
                const char* prefix_env2 = std::getenv("MARKET_PREFIX");
                std::string market_prefix2 = prefix_env2 ? std::string(prefix_env2) : "btc";
                
                auto db_cycles = db_.get_all_cycles(limit, market_prefix2);
                
                for (const auto& cycle : db_cycles) {
                    nlohmann::json c;
                    c["id"] = cycle.id;
                    c["market_slug"] = cycle.market_slug;
                    c["started_at"] = cycle.started_at * 1000;  // Convert to milliseconds
                    c["status"] = cycle.status;
                    
                    if (cycle.ended_at) c["ended_at"] = *cycle.ended_at * 1000;
                    if (cycle.leg1_side) c["leg1_side"] = *cycle.leg1_side;
                    if (cycle.leg1_price) c["leg1_price"] = *cycle.leg1_price;
                    if (cycle.leg1_time) c["leg1_time"] = *cycle.leg1_time * 1000;
                    if (cycle.leg1_shares) c["leg1_shares"] = *cycle.leg1_shares;
                    if (cycle.leg2_side) c["leg2_side"] = *cycle.leg2_side;
                    if (cycle.leg2_price) c["leg2_price"] = *cycle.leg2_price;
                    if (cycle.leg2_time) c["leg2_time"] = *cycle.leg2_time * 1000;
                    if (cycle.leg2_shares) c["leg2_shares"] = *cycle.leg2_shares;
                    if (cycle.total_cost) c["total_cost"] = *cycle.total_cost;
                    if (cycle.locked_in_profit) c["locked_in_profit"] = *cycle.locked_in_profit;
                    if (cycle.locked_in_pct) c["locked_in_pct"] = *cycle.locked_in_pct;
                    
                    // Calculate sum and pnl for compatibility
                    if (cycle.leg1_price && cycle.leg2_price) {
                        c["sum"] = *cycle.leg1_price + *cycle.leg2_price;
                        if (cycle.leg1_shares) {
                            c["pnl"] = (1.0 - (*cycle.leg1_price + *cycle.leg2_price)) * *cycle.leg1_shares;
                        }
                    }
                    
                    // Use leg2_time as timestamp for sorting/display
                    if (cycle.leg2_time) {
                        c["timestamp"] = *cycle.leg2_time * 1000;
                    } else if (cycle.ended_at) {
                        c["timestamp"] = *cycle.ended_at * 1000;
                    } else {
                        c["timestamp"] = cycle.started_at * 1000;
                    }
                    
                    cycles_data.push_back(c);
                }
                
                nlohmann::json cycles = {{"success", true}, {"data", cycles_data}};
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + cycles.dump();
            }
            else if (base_path == "/api/analytics") {
                // Combined analytics from both database and Polymarket API
                nlohmann::json analytics_response;
                
                try {
                    // Get local database metrics
                    auto hedge_metrics = db_.get_hedge_metrics();
                    
                    // Get trades from database for general stats
                    auto db_trades = db_.get_all_trades(1000);
                    
                    // Calculate trade analytics from local DB
                    int leg1_count = 0, leg2_count = 0;
                    int up_count = 0, down_count = 0;
                    double leg1_volume = 0.0, leg2_volume = 0.0;
                    double up_volume = 0.0, down_volume = 0.0;
                    double total_volume = 0.0;
                    double total_pnl = 0.0;
                    double best_trade = 0.0, worst_trade = 0.0;
                    int winning = 0, losing = 0;
                    
                    for (const auto& t : db_trades) {
                        double trade_val = t.shares * t.price;
                        total_volume += trade_val;
                        
                        if (t.pnl.has_value()) {
                            total_pnl += t.pnl.value();
                            if (t.pnl.value() > 0) winning++;
                            else if (t.pnl.value() < 0) losing++;
                            
                            if (t.pnl.value() > best_trade) best_trade = t.pnl.value();
                            if (t.pnl.value() < worst_trade) worst_trade = t.pnl.value();
                        }
                        
                        if (t.leg == 1) {
                            leg1_count++;
                            leg1_volume += trade_val;
                        } else if (t.leg == 2) {
                            leg2_count++;
                            leg2_volume += trade_val;
                        }
                        
                        std::string side_upper = t.side;
                        std::transform(side_upper.begin(), side_upper.end(), side_upper.begin(), ::toupper);
                        if (side_upper == "UP") {
                            up_count++;
                            up_volume += trade_val;
                        } else if (side_upper == "DOWN") {
                            down_count++;
                            down_volume += trade_val;
                        }
                    }
                    
                    double win_rate = 0.0;
                    if (winning + losing > 0) {
                        win_rate = (double)winning / (winning + losing) * 100.0;
                    }
                    
                    double avg_trade = db_trades.empty() ? 0.0 : total_volume / db_trades.size();
                    double avg_win = winning > 0 ? best_trade / winning : 0.0;
                    double avg_loss = losing > 0 ? worst_trade / losing : 0.0;
                    double profit_factor = (losing > 0 && avg_loss != 0.0) ? std::abs(avg_win / avg_loss) : 0.0;
                    
                    // Build response
                    analytics_response = {
                        {"success", true},
                        {"tradeAnalytics", {
                            {"totalTrades", (int)db_trades.size()},
                            {"winRate", win_rate},
                            {"totalVolume", total_volume},
                            {"winning", winning},
                            {"losing", losing},
                            {"totalPnl", total_pnl},
                            {"profitFactor", profit_factor},
                            {"avgTrade", avg_trade},
                            {"avgWin", avg_win},
                            {"avgLoss", avg_loss},
                            {"bestTrade", best_trade},
                            {"worstTrade", worst_trade},
                            {"tradeLegs", {
                                {"leg1", {{"count", leg1_count}, {"volume", leg1_volume}}},
                                {"leg2", {{"count", leg2_count}, {"volume", leg2_volume}}}
                            }},
                            {"tradeSides", {
                                {"up", {{"count", up_count}, {"volume", up_volume}}},
                                {"down", {{"count", down_count}, {"volume", down_volume}}}
                            }}
                        }},
                        {"hedgeMetrics", {
                            {"cyclesStarted", hedge_metrics.cycles_started},
                            {"totalHedges", hedge_metrics.total_hedges},
                            {"winningHedges", hedge_metrics.winning_hedges},
                            {"losingHedges", hedge_metrics.losing_hedges},
                            {"pendingHedges", hedge_metrics.pending_hedges},
                            {"successRate", hedge_metrics.success_rate},
                            {"totalProfit", hedge_metrics.total_profit},
                            {"avgWinningHedge", hedge_metrics.avg_winning_hedge},
                            {"avgLosingHedge", hedge_metrics.avg_losing_hedge},
                            {"bestHedge", hedge_metrics.best_hedge},
                            {"worstHedge", hedge_metrics.worst_hedge},
                            {"avgHedgeTimeSeconds", hedge_metrics.avg_hedge_time_seconds}
                        }}
                    };
                    
                } catch (const std::exception& e) {
                    analytics_response = {
                        {"success", false},
                        {"error", std::string("Failed to fetch analytics: ") + e.what()}
                    };
                }
                
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + analytics_response.dump();
            }
            else if (base_path == "/api/polymarket-trades") {
                // Fetch LIVE trade data directly from Polymarket API
                nlohmann::json poly_response;
                
                try {
                    // Create a PolymarketClient to fetch data
                    PolymarketClient poly_client;
                    
                    std::cout << "[API] Fetching LIVE trade data from Polymarket..." << std::endl;
                    
                    auto trade_history = poly_client.get_trade_history(100);
                    
                    if (trade_history.success) {
                        nlohmann::json trades_array = nlohmann::json::array();
                        
                        int winning = 0, losing = 0;
                        double total_pnl = 0.0;
                        double best_trade = 0.0, worst_trade = 0.0;
                        int up_count = 0, down_count = 0;
                        double up_volume = 0.0, down_volume = 0.0;
                        int leg1_count = 0, leg2_count = 0;
                        double leg1_volume = 0.0, leg2_volume = 0.0;
                        
                        for (const auto& t : trade_history.trades) {
                            double trade_val = t.size * t.price;
                            
                            nlohmann::json trade_obj = {
                                {"id", t.id},
                                {"market", t.market},
                                {"side", t.side},
                                {"outcome", t.outcome},
                                {"size", t.size},
                                {"price", t.price},
                                {"fee", t.fee},
                                {"timestamp", t.timestamp}
                            };
                            trades_array.push_back(trade_obj);
                            
                            // Track UP/DOWN (BUY is typically entry, SELL is exit)
                            if (t.side == "BUY") {
                                leg1_count++;
                                leg1_volume += trade_val;
                            } else {
                                leg2_count++;
                                leg2_volume += trade_val;
                            }
                            
                            // Track outcome
                            std::string outcome_upper = t.outcome;
                            std::transform(outcome_upper.begin(), outcome_upper.end(), 
                                          outcome_upper.begin(), ::toupper);
                            if (outcome_upper.find("YES") != std::string::npos) {
                                up_count++;
                                up_volume += trade_val;
                            } else {
                                down_count++;
                                down_volume += trade_val;
                            }
                        }
                        
                        double win_rate = (winning + losing > 0) ? 
                            (double)winning / (winning + losing) * 100.0 : 0.0;
                        double avg_trade = trade_history.total_trades > 0 ? 
                            trade_history.total_volume / trade_history.total_trades : 0.0;
                        
                        // Get wallet from env
                        const char* wallet_env = std::getenv("POLYMARKET_MAKER_ADDRESS");
                        std::string wallet = wallet_env ? wallet_env : "0x44F8D91057760DE633F5aFeC8d53eD5CA5e33Dbc";
                        
                        poly_response = {
                            {"success", true},
                            {"source", "Polymarket API (LIVE)"},
                            {"wallet", wallet},
                            {"tradeAnalytics", {
                                {"totalTrades", trade_history.total_trades},
                                {"winRate", win_rate},
                                {"totalVolume", trade_history.total_volume},
                                {"winning", winning},
                                {"losing", losing},
                                {"totalPnl", total_pnl},
                                {"avgTrade", avg_trade},
                                {"bestTrade", best_trade},
                                {"worstTrade", worst_trade},
                                {"tradeLegs", {
                                    {"leg1", {{"count", leg1_count}, {"volume", leg1_volume}}},
                                    {"leg2", {{"count", leg2_count}, {"volume", leg2_volume}}}
                                }},
                                {"tradeSides", {
                                    {"up", {{"count", up_count}, {"volume", up_volume}}},
                                    {"down", {{"count", down_count}, {"volume", down_volume}}}
                                }}
                            }},
                            {"trades", trades_array}
                        };
                        
                        std::cout << "[API] ✅ Fetched " << trade_history.total_trades 
                                  << " trades from Polymarket API" << std::endl;
                    } else {
                        const char* wallet_env = std::getenv("POLYMARKET_MAKER_ADDRESS");
                        std::string wallet = wallet_env ? wallet_env : "unknown";
                        
                        poly_response = {
                            {"success", false},
                            {"error", trade_history.error},
                            {"source", "Polymarket API"},
                            {"wallet", wallet}
                        };
                    }
                    
                } catch (const std::exception& e) {
                    poly_response = {
                        {"success", false},
                        {"error", std::string("Failed to fetch from Polymarket: ") + e.what()}
                    };
                }
                
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + poly_response.dump();
            }
            else if (base_path == "/api/price-snapshots") {
                nlohmann::json prices_data = nlohmann::json::array();
                
                // Parse market_slug and since from query parameters
                std::string market_slug = "";
                int64_t since_timestamp = 0;
                int limit = 1000;
                
                if (path.find("?") != std::string::npos) {
                    std::string query_string = path.substr(path.find("?") + 1);
                    std::istringstream iss(query_string);
                    std::string param;
                    
                    while (std::getline(iss, param, '&')) {
                        auto eq_pos = param.find('=');
                        if (eq_pos != std::string::npos) {
                            std::string key = param.substr(0, eq_pos);
                            std::string value = param.substr(eq_pos + 1);
                            
                            if (key == "market") {
                                market_slug = value;
                            } else if (key == "since") {
                                try {
                                    since_timestamp = std::stoll(value);
                                } catch (...) {}
                            } else if (key == "limit") {
                                try {
                                    limit = std::stoi(value);
                                } catch (...) {}
                            }
                        }
                    }
                }
                
                // Get snapshots (pass empty string to get all markets)
                auto snapshots = db_.get_price_snapshots(market_slug, since_timestamp, limit);
                
                for (const auto& snap : snapshots) {
                    nlohmann::json s;
                    s["market_slug"] = snap.market_slug;
                    s["timestamp"] = snap.timestamp * 1000;  // Convert to milliseconds
                    s["up_price"] = snap.up_price;
                    s["down_price"] = snap.down_price;
                    prices_data.push_back(s);
                }
                
                nlohmann::json prices = {{"success", true}, {"data", prices_data}};
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + prices.dump();
            }
            else if (base_path == "/api/wallet") {
                try {
                // Check if we have a wallet configured
                bool has_wallet = false;
                std::string wallet_address;
                double usdc_balance = 0.0;
                double matic_balance = 0.0;
                bool live_available = false;
                std::string trading_mode = "PAPER";
                
                if (g_engine_ptr) {
                    auto status = g_engine_ptr->get_status();
                    live_available = status.live_trading_available;
                    if (!status.mode.empty()) trading_mode = status.mode;
                }
                
                // For POLY_PROXY setup:
                // - POLYMARKET_MAKER_ADDRESS is the TRADING wallet (0x44F8...) - this is what we display
                // - POLYMARKET_PRIVATE_KEY is for the SIGNER wallet (0x2D2a...) - used for signing
                // The dashboard should show the TRADING wallet since that's where funds are
                const char* maker_addr = std::getenv("POLYMARKET_MAKER_ADDRESS");
                if (maker_addr && strlen(maker_addr) > 0) {
                    wallet_address = maker_addr;
                    has_wallet = true;
                    
                    // Use cached balances from background thread (non-blocking)
                    usdc_balance = g_cached_usdc_balance.load();
                    matic_balance = g_cached_pol_balance.load();
                } else {
                    // Fallback: derive from private key (for non-POLY_PROXY setups)
                    const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
                    if (pk && strlen(pk) > 0) {
                        std::string pk_str(pk);
                        if (pk_str.substr(0, 2) == "0x") pk_str = pk_str.substr(2);
                        
                        if (pk_str.length() == 64) {
                            wallet_address = derive_eth_address(pk_str);
                            if (!wallet_address.empty()) {
                                has_wallet = true;
                                // Use cached balances (non-blocking)
                                usdc_balance = g_cached_usdc_balance.load();
                                matic_balance = g_cached_pol_balance.load();
                            }
                        }
                    }
                }
                
                // Never pass nullptr for string keys - nlohmann can trigger basic_string::_M_construct null
                nlohmann::json wallet = {
                    {"success", true},
                    {"data", {
                        {"hasWallet", has_wallet},
                        {"address", has_wallet ? wallet_address : std::string("")},
                        {"balance", {{"usdc", usdc_balance}, {"matic", matic_balance}}},
                        {"liveAvailable", live_available},
                        {"tradingMode", trading_mode.empty() ? std::string("PAPER") : trading_mode},
                        {"canTradeLive", has_wallet && live_available}
                    }}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + wallet.dump();
                } catch (const std::exception& e) {
                    std::cerr << "[API] /api/wallet exception: " << e.what() << std::endl;
                    response = "HTTP/1.1 500 Internal Server Error\r\n" + cors +
                              "Content-Type: application/json\r\n\r\n{\"success\":false,\"error\":\"wallet\"}";
                }
            }
            // SECURITY: Private key endpoint REMOVED - keys should never be exposed via API
            // Bot still reads from environment variables for trading (no impact on functionality)
            else if (base_path == "/api/wallet/generate" && method == "POST") {
                // Generate new wallet - for now just return info about manual setup
                nlohmann::json resp = {
                    {"success", false},
                    {"error", "Wallet generation must be done manually. Set POLYMARKET_PRIVATE_KEY in .env file."}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + resp.dump();
            }
            else if (base_path == "/api/wallet/withdraw" && method == "POST") {
                // Withdrawal not yet implemented
                nlohmann::json resp = {
                    {"success", false},
                    {"error", "Withdrawal not implemented. Use Polymarket UI to withdraw funds."}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + resp.dump();
            }
            else if (base_path == "/api/claimable") {
                // Get claimable positions
                auto claimable = get_claimable_info();
                nlohmann::json resp = {
                    {"success", true},
                    {"data", claimable}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + resp.dump();
            }
            else if (base_path == "/api/claimable/check" && method == "POST") {
                // Trigger a fresh check for claimable positions
                std::thread([]() {
                    update_claimable_cache();
                }).detach();
                
                nlohmann::json resp = {
                    {"success", true},
                    {"message", "Checking for claimable positions..."}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + resp.dump();
            }
            else if (base_path == "/api/claimable/redeem" && method == "POST") {
                // Trigger redemption
                add_log("info", "REDEEM", "Manual redemption triggered via API");
                
                std::thread([]() {
                    trigger_auto_redeem();
                    update_claimable_cache();
                }).detach();
                
                nlohmann::json resp = {
                    {"success", true},
                    {"message", "Redemption process started..."}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + resp.dump();
            }
            else if (base_path == "/api/trading-mode" && method == "POST") {
                size_t body_start = request.find("\r\n\r\n");
                if (body_start != std::string::npos) {
                    std::string body = request.substr(body_start + 4);
                    try {
                        auto j = nlohmann::json::parse(body);
                        std::string mode = "PAPER";
                        if (j.contains("mode") && j["mode"].is_string() && !j["mode"].is_null())
                            mode = j["mode"].get<std::string>();

                        nlohmann::json resp;
                        if (mode == "LIVE") {
                            // Check if live trading is available
                            const char* pk = std::getenv("POLYMARKET_PRIVATE_KEY");
                            if (pk && strlen(pk) > 0) {
                                if (g_engine_ptr) {
                                    g_engine_ptr->set_trading_mode(TradingMode::LIVE);
                                }
                                add_log("warn", "MODE", "⚠️ LIVE TRADING ENABLED - Real money trades!");
                                resp = {{"success", true}, {"data", {{"mode", "LIVE"}, {"message", "Live trading enabled!"}}}};
                            } else {
                                resp = {{"success", false}, {"error", "Cannot enable live trading: No private key configured"}};
                            }
                        } else {
                            if (g_engine_ptr) {
                                g_engine_ptr->set_trading_mode(TradingMode::PAPER);
                            }
                            add_log("info", "MODE", "Paper trading mode");
                            resp = {{"success", true}, {"data", {{"mode", "PAPER"}, {"message", "Paper trading mode enabled"}}}};
                        }
                        response = "HTTP/1.1 200 OK\r\n" + cors +
                                  "Content-Type: application/json\r\n\r\n" + resp.dump();
                    } catch (...) {
                        response = "HTTP/1.1 400 Bad Request\r\n" + cors +
                                  "Content-Type: application/json\r\n\r\n"
                                  "{\"error\":\"Invalid JSON\",\"success\":false}";
                    }
                } else {
                    response = "HTTP/1.1 400 Bad Request\r\n" + cors + "\r\n";
                }
            }
            else if (base_path == "/api/equity") {
                // Return equity history (empty for now, just return current equity)
                nlohmann::json equity = {
                    {"success", true},
                    {"data", nlohmann::json::array()}
                };
                response = "HTTP/1.1 200 OK\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n" + equity.dump();
            }
            else if (base_path == "/api/redeem" && method == "POST") {
                // Redeem resolved positions
                add_log("info", "API", "Redeem request received");
                
                std::string script_path = "../../scripts/redeem_positions.py";
                std::string command = "python3 " + script_path + " 2>&1";
                
                std::array<char, 4096> buffer;
                std::string result;
                
                FILE* pipe = popen(command.c_str(), "r");
                if (!pipe) {
                    nlohmann::json err = {{"success", false}, {"error", "Failed to execute redemption script"}};
                    response = "HTTP/1.1 500 Internal Server Error\r\n" + cors +
                              "Content-Type: application/json\r\n\r\n" + err.dump();
                } else {
                    while (fgets(buffer.data(), buffer.size(), pipe) != nullptr) {
                        result += buffer.data();
                    }
                    int exit_code = pclose(pipe);
                    
                    try {
                        auto json_result = nlohmann::json::parse(result);
                        json_result["success"] = (exit_code == 0);
                        response = "HTTP/1.1 200 OK\r\n" + cors +
                                  "Content-Type: application/json\r\n\r\n" + json_result.dump();
                    } catch (...) {
                        nlohmann::json resp = {
                            {"success", exit_code == 0},
                            {"raw_output", result}
                        };
                        response = "HTTP/1.1 200 OK\r\n" + cors +
                                  "Content-Type: application/json\r\n\r\n" + resp.dump();
                    }
                }
            }
            else if (base_path == "/api/command" && method == "POST") {
                size_t body_start = request.find("\r\n\r\n");
                if (body_start != std::string::npos) {
                    std::string body = request.substr(body_start + 4);
                    try {
                        auto j = nlohmann::json::parse(body);
                        std::string cmd;
                        if (j.contains("command") && j["command"].is_string() && !j["command"].is_null())
                            cmd = j["command"].get<std::string>();
                        std::string result = process_command(cmd);
                        nlohmann::json resp = {{"success", true}, {"data", result}};
                        response = "HTTP/1.1 200 OK\r\n" + cors +
                                  "Content-Type: application/json\r\n\r\n" + resp.dump();
                    } catch (...) {
                        response = "HTTP/1.1 400 Bad Request\r\n" + cors +
                                  "Content-Type: application/json\r\n\r\n"
                                  "{\"error\":\"Invalid JSON\",\"success\":false}";
                    }
                } else {
                    response = "HTTP/1.1 400 Bad Request\r\n" + cors + "\r\n";
                }
            }
            else {
                response = "HTTP/1.1 404 Not Found\r\n" + cors +
                          "Content-Type: application/json\r\n\r\n"
                          "{\"error\":\"Not Found\",\"success\":false}";
            }
            
            send(client, response.c_str(), response.size(), 0);
            } catch (const std::exception& e) {
                std::cerr << "[API] Error building response for " << base_path << ": " << e.what() << std::endl;
                std::string err_resp = "HTTP/1.1 500 Internal Server Error\r\n" + cors +
                    "Content-Type: application/json\r\n\r\n{\"success\":false,\"error\":\"internal\"}";
                send(client, err_resp.c_str(), err_resp.size(), 0);
            }
        }
        
        close(client);
    } catch (const std::exception& e) {
        std::cerr << "[API] Error handling client: " << e.what() << std::endl;
        try { close(client); } catch (...) {}
    } catch (...) {
        std::cerr << "[API] Unknown error handling client" << std::endl;
        try { close(client); } catch (...) {}
    }
}

#pragma GCC diagnostic pop

} // namespace poly
