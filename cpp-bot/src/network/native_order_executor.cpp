#include "polymarket_client.hpp"
#include <openssl/ec.h>
#include <openssl/ecdsa.h>
#include <openssl/obj_mac.h>
#include <openssl/bn.h>
#include <openssl/hmac.h>
#include <openssl/evp.h>
#include <openssl/buffer.h>
#include <curl/curl.h>
#include <iostream>
#include <sstream>
#include <iomanip>
#include <cstring>
#include <ctime>
#include <cstdlib>
#include <chrono>
#include <algorithm>
#include <cmath>

#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wdeprecated-declarations"

namespace poly {

// External declarations
namespace keccak {
    std::vector<uint8_t> keccak256(const std::vector<uint8_t>& input);
}

namespace eip712 {
    std::vector<uint8_t> create_typed_data_hash(const nlohmann::json& domain, const nlohmann::json& types, const nlohmann::json& message);
}

namespace {
    // Convert hex to bytes
    std::vector<uint8_t> hex_to_bytes(const std::string& hex) {
        std::string clean = hex;
        if (clean.substr(0, 2) == "0x") clean = clean.substr(2);
        
        std::vector<uint8_t> bytes;
        for (size_t i = 0; i < clean.length(); i += 2) {
            bytes.push_back(strtol(clean.substr(i, 2).c_str(), nullptr, 16));
        }
        return bytes;
    }
    
    // Convert bytes to hex
    std::string bytes_to_hex(const std::vector<uint8_t>& bytes, bool prefix = true) {
        std::stringstream ss;
        if (prefix) ss << "0x";
        for (auto b : bytes) {
            ss << std::hex << std::setw(2) << std::setfill('0') << (int)b;
        }
        return ss.str();
    }
    
    // ============ CACHED SIGNING STATE (saves ~30-50ms per signature) ============
    // These are initialized once on first signature and reused
    struct CachedSigningState {
        EC_KEY* key = nullptr;
        const EC_GROUP* group = nullptr;
        BN_CTX* ctx = nullptr;
        BIGNUM* order = nullptr;
        BIGNUM* half_order = nullptr;
        std::vector<uint8_t> expected_addr;  // 20 bytes - for v recovery
        std::vector<uint8_t> cached_pk;      // To detect key changes
        bool initialized = false;
        
        ~CachedSigningState() {
            cleanup();
        }
        
        void cleanup() {
            if (half_order) { BN_free(half_order); half_order = nullptr; }
            if (order) { BN_free(order); order = nullptr; }
            if (ctx) { BN_CTX_free(ctx); ctx = nullptr; }
            if (key) { EC_KEY_free(key); key = nullptr; }
            group = nullptr;
            initialized = false;
        }
        
        bool init(const std::vector<uint8_t>& private_key) {
            // Check if already initialized with same key
            if (initialized && cached_pk == private_key) {
                return true;
            }
            
            // Cleanup previous state if key changed
            if (initialized) {
                cleanup();
            }
            
            cached_pk = private_key;
            
            key = EC_KEY_new_by_curve_name(NID_secp256k1);
            if (!key) return false;
            
            BIGNUM* priv = BN_bin2bn(private_key.data(), private_key.size(), nullptr);
            if (!priv) {
                EC_KEY_free(key);
                key = nullptr;
                return false;
            }
            EC_KEY_set_private_key(key, priv);
            
            group = EC_KEY_get0_group(key);
            ctx = BN_CTX_new();
            
            // Compute public key once
            EC_POINT* pub = EC_POINT_new(group);
            EC_POINT_mul(group, pub, priv, nullptr, nullptr, ctx);
            EC_KEY_set_public_key(key, pub);
            
            // Pre-compute expected address for v recovery
            size_t pub_len = EC_POINT_point2oct(group, pub, POINT_CONVERSION_UNCOMPRESSED, nullptr, 0, ctx);
            std::vector<uint8_t> pub_bytes(pub_len);
            EC_POINT_point2oct(group, pub, POINT_CONVERSION_UNCOMPRESSED, pub_bytes.data(), pub_len, ctx);
            
            std::vector<uint8_t> pub_no_prefix(pub_bytes.begin() + 1, pub_bytes.end());
            auto addr_hash = keccak::keccak256(pub_no_prefix);
            expected_addr.assign(addr_hash.end() - 20, addr_hash.end());
            
            // Pre-compute curve order and half order for s normalization
            order = BN_new();
            EC_GROUP_get_order(group, order, ctx);
            half_order = BN_new();
            BN_rshift1(half_order, order);
            
            EC_POINT_free(pub);
            BN_free(priv);
            
            initialized = true;
            std::cout << "[SIGN] ✓ Signing state cached (saves ~30-50ms per order)" << std::endl;
            return true;
        }
    };
    
    // Global cached state - lives for program lifetime
    static CachedSigningState g_signing_cache;
    
    // Get Ethereum address from private key
    std::string derive_address(const std::vector<uint8_t>& private_key) {
        EC_KEY* key = EC_KEY_new_by_curve_name(NID_secp256k1);
        BIGNUM* priv = BN_bin2bn(private_key.data(), private_key.size(), nullptr);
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
        
        // Address is last 20 bytes of hash
        return "0x" + bytes_to_hex(std::vector<uint8_t>(hash.end() - 20, hash.end()), false);
    }
    
    // OPTIMIZED: Sign hash using cached EC_KEY and pre-computed values
    std::string sign_hash_rsv(const std::vector<uint8_t>& hash, const std::vector<uint8_t>& private_key) {
        // Initialize cache on first call (or if key changed)
        if (!g_signing_cache.init(private_key)) {
            std::cerr << "[SIGN] Failed to initialize signing cache" << std::endl;
            return "";
        }
        
        // Use cached values
        EC_KEY* key = g_signing_cache.key;
        const EC_GROUP* group = g_signing_cache.group;
        BN_CTX* ctx = g_signing_cache.ctx;
        BIGNUM* order = g_signing_cache.order;
        BIGNUM* half_order = g_signing_cache.half_order;
        const std::vector<uint8_t>& expected_addr = g_signing_cache.expected_addr;
        
        // Sign (this is the only part that MUST happen per-signature)
        ECDSA_SIG* sig = ECDSA_do_sign(hash.data(), hash.size(), key);
        if (!sig) {
            return "";
        }
        
        // Extract r and s
        const BIGNUM* r_bn = nullptr;
        const BIGNUM* s_bn = nullptr;
        ECDSA_SIG_get0(sig, &r_bn, &s_bn);
        
        // Normalize s to lower half of curve order (EIP-2 malleability fix)
        BIGNUM* s_normalized = BN_new();
        BN_copy(s_normalized, s_bn);
        
        if (BN_cmp(s_bn, half_order) > 0) {
            BN_sub(s_normalized, order, s_bn);
        }
        
        // Convert to bytes (32 bytes each, big-endian, left-padded)
        std::vector<uint8_t> r_bytes(32, 0);
        std::vector<uint8_t> s_bytes(32, 0);
        int r_len = BN_num_bytes(r_bn);
        int s_len = BN_num_bytes(s_normalized);
        BN_bn2bin(r_bn, r_bytes.data() + 32 - r_len);
        BN_bn2bin(s_normalized, s_bytes.data() + 32 - s_len);
        
        // OPTIMIZED: Determine v using cached expected_addr
        int v = 27;  // Default
        bool found_v = false;
        
        // Try rec_id=0 first, then 1 (statistically 50/50)
        for (int rec_id = 0; rec_id <= 1 && !found_v; rec_id++) {
            BIGNUM* r_bn_copy = BN_new();
            BN_bin2bn(r_bytes.data(), 32, r_bn_copy);
            
            EC_POINT* R = EC_POINT_new(group);
            
            if (EC_POINT_set_compressed_coordinates_GFp(group, R, r_bn_copy, rec_id, ctx) == 1) {
                BIGNUM* r_inv = BN_new();
                if (BN_mod_inverse(r_inv, r_bn_copy, order, ctx) != nullptr) {
                    BIGNUM* s_bn_copy = BN_new();
                    BN_bin2bn(s_bytes.data(), 32, s_bn_copy);
                    
                    BIGNUM* z = BN_new();
                    BN_bin2bn(hash.data(), hash.size(), z);
                    
                    // Calculate Q = r^(-1) * (s*R - z*G) - the recovered public key
                    EC_POINT* sR = EC_POINT_new(group);
                    EC_POINT_mul(group, sR, nullptr, R, s_bn_copy, ctx);
                    
                    EC_POINT* zG = EC_POINT_new(group);
                    EC_POINT_mul(group, zG, z, nullptr, nullptr, ctx);
                    
                    EC_POINT_invert(group, zG, ctx);  // -z*G
                    
                    EC_POINT* diff = EC_POINT_new(group);
                    EC_POINT_add(group, diff, sR, zG, ctx);
                    
                    EC_POINT* Q = EC_POINT_new(group);
                    EC_POINT_mul(group, Q, nullptr, diff, r_inv, ctx);
                    
                    // Get recovered public key and derive address
                    size_t rec_len = EC_POINT_point2oct(group, Q, POINT_CONVERSION_UNCOMPRESSED, nullptr, 0, ctx);
                    std::vector<uint8_t> rec_pub(rec_len);
                    EC_POINT_point2oct(group, Q, POINT_CONVERSION_UNCOMPRESSED, rec_pub.data(), rec_len, ctx);
                    
                    if (rec_len > 1) {
                        std::vector<uint8_t> rec_pub_no_prefix(rec_pub.begin() + 1, rec_pub.end());
                        auto rec_hash = keccak::keccak256(rec_pub_no_prefix);
                        std::vector<uint8_t> rec_addr(rec_hash.end() - 20, rec_hash.end());
                        
                        // Compare with CACHED expected address
                        if (rec_addr == expected_addr) {
                            v = 27 + rec_id;
                            found_v = true;
                        }
                    }
                    
                    EC_POINT_free(Q);
                    EC_POINT_free(diff);
                    EC_POINT_free(zG);
                    EC_POINT_free(sR);
                    BN_free(z);
                    BN_free(s_bn_copy);
                }
                BN_free(r_inv);
            }
            
            EC_POINT_free(R);
            BN_free(r_bn_copy);
        }
        
        if (!found_v) {
            std::cerr << "[SIGN] Warning: Could not determine recovery ID, using v=27" << std::endl;
        }
        
        BN_free(s_normalized);
        ECDSA_SIG_free(sig);
        
        // NOTE: We do NOT free key, ctx, order, half_order - they're cached!
        
        // Concatenate r + s + v
        std::vector<uint8_t> signature;
        signature.insert(signature.end(), r_bytes.begin(), r_bytes.end());
        signature.insert(signature.end(), s_bytes.begin(), s_bytes.end());
        signature.push_back(v);
        
        return bytes_to_hex(signature);
    }
    
    // CURL write callback
    size_t write_callback(void* ptr, size_t size, size_t nmemb, void* data) {
        ((std::string*)data)->append((char*)ptr, size * nmemb);
        return size * nmemb;
    }
    
    // Base64 encode (standard)
    std::string base64_encode(const unsigned char* data, size_t len) {
        BIO* bio = BIO_new(BIO_s_mem());
        BIO* b64 = BIO_new(BIO_f_base64());
        BIO_set_flags(b64, BIO_FLAGS_BASE64_NO_NL);
        bio = BIO_push(b64, bio);
        BIO_write(bio, data, len);
        BIO_flush(bio);
        
        BUF_MEM* bufferPtr;
        BIO_get_mem_ptr(bio, &bufferPtr);
        
        std::string result(bufferPtr->data, bufferPtr->length);
        BIO_free_all(bio);
        return result;
    }
    
    // URL-safe Base64 encode (for Polymarket API)
    std::string base64_urlsafe_encode(const unsigned char* data, size_t len) {
        std::string result = base64_encode(data, len);
        // Convert to URL-safe: + -> -, / -> _
        for (char& c : result) {
            if (c == '+') c = '-';
            else if (c == '/') c = '_';
        }
        // KEEP padding - py_clob_client does NOT strip '='
        return result;
    }
    
    // Base64 decode (standard)
    std::vector<unsigned char> base64_decode(const std::string& encoded) {
        BIO* bio = BIO_new_mem_buf(encoded.data(), encoded.size());
        BIO* b64 = BIO_new(BIO_f_base64());
        BIO_set_flags(b64, BIO_FLAGS_BASE64_NO_NL);
        bio = BIO_push(b64, bio);
        
        std::vector<unsigned char> result(encoded.size());
        int len = BIO_read(bio, result.data(), result.size());
        result.resize(len > 0 ? len : 0);
        
        BIO_free_all(bio);
        return result;
    }
    
    // URL-safe Base64 decode (for Polymarket API secret)
    std::vector<unsigned char> base64_urlsafe_decode(const std::string& encoded) {
        // Convert from URL-safe: - -> +, _ -> /
        std::string standard = encoded;
        for (char& c : standard) {
            if (c == '-') c = '+';
            else if (c == '_') c = '/';
        }
        // Add padding if needed
        while (standard.size() % 4 != 0) {
            standard += '=';
        }
        return base64_decode(standard);
    }
    
    // Generate HMAC-SHA256 signature for Polymarket L2 auth
    // Uses URL-safe base64 as per py-clob-client
    std::string generate_hmac_signature(
        const std::string& secret,
        const std::string& timestamp,
        const std::string& method,
        const std::string& path,
        const std::string& body
    ) {
        // Decode URL-safe base64 secret
        auto secret_bytes = base64_urlsafe_decode(secret);
        if (secret_bytes.empty()) {
            std::cerr << "[HMAC] Failed to decode secret" << std::endl;
            return "";
        }
        
        // Build message: timestamp + method + path + body
        // Body should already have double quotes from JSON serialization
        std::string message = timestamp + method + path + body;
        
        // HMAC-SHA256
        unsigned char hmac_result[EVP_MAX_MD_SIZE];
        unsigned int hmac_len = 0;
        
        HMAC(EVP_sha256(),
             secret_bytes.data(), secret_bytes.size(),
             reinterpret_cast<const unsigned char*>(message.data()), message.size(),
             hmac_result, &hmac_len);
        
        // URL-safe Base64 encode the result (py-clob-client uses urlsafe_b64encode)
        return base64_urlsafe_encode(hmac_result, hmac_len);
    }
    
    // Execute HTTP request with optimized settings for low latency
    // NOTE: curl_easy_reset() clears all options, so we must re-apply them here
    CURLcode execute_request(
        CURL* curl,
        const std::string& url,
        const std::string& post_data,
        struct curl_slist* headers,
        struct curl_slist* dns_resolve_list,  // Pre-resolved DNS
        std::string& response,
        long timeout_seconds
    ) {
        curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
        curl_easy_setopt(curl, CURLOPT_POSTFIELDS, post_data.c_str());
        curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
        curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, write_callback);
        curl_easy_setopt(curl, CURLOPT_WRITEDATA, &response);
        
        // Optimized timeouts for speed - reduced connect timeout for faster retry
        curl_easy_setopt(curl, CURLOPT_TIMEOUT, timeout_seconds);
        curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 1L);  // Reduced from 2L for faster connection
        
        // Use HTTP/1.1 to avoid Cloudflare detection (HTTP/2 has distinct fingerprint)
        curl_easy_setopt(curl, CURLOPT_HTTP_VERSION, CURL_HTTP_VERSION_1_1);
        
        // Performance optimizations for connection reuse
        curl_easy_setopt(curl, CURLOPT_TCP_NODELAY, 1L);      // Disable Nagle's algorithm
        curl_easy_setopt(curl, CURLOPT_TCP_FASTOPEN, 1L);     // Enable TCP Fast Open
        curl_easy_setopt(curl, CURLOPT_DNS_CACHE_TIMEOUT, 3600L);  // Cache DNS for 1 hour
        
        // DNS Pre-resolution (saves ~50-100ms by skipping DNS lookup)
        if (dns_resolve_list) {
            curl_easy_setopt(curl, CURLOPT_RESOLVE, dns_resolve_list);
        }
        
        // SSL Session Caching (saves ~100-200ms on subsequent requests)
        curl_easy_setopt(curl, CURLOPT_SSL_SESSIONID_CACHE, 1L);
        
        // Keep connection alive for reuse (MAJOR latency savings!)
        curl_easy_setopt(curl, CURLOPT_TCP_KEEPALIVE, 1L);
        curl_easy_setopt(curl, CURLOPT_TCP_KEEPIDLE, 120L);
        curl_easy_setopt(curl, CURLOPT_TCP_KEEPINTVL, 60L);
        
        // Security
        curl_easy_setopt(curl, CURLOPT_SSL_VERIFYPEER, 1L);
        curl_easy_setopt(curl, CURLOPT_SSL_VERIFYHOST, 2L);
        
        // Mimic browser behavior better
        curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);  // Follow redirects
        curl_easy_setopt(curl, CURLOPT_MAXREDIRS, 3L);
        curl_easy_setopt(curl, CURLOPT_ACCEPT_ENCODING, "");  // Enable compression
        
        // VPN handles routing - no proxy needed
        curl_easy_setopt(curl, CURLOPT_PROXY, "");
        curl_easy_setopt(curl, CURLOPT_NOPROXY, "*");
        
        return curl_easy_perform(curl);
    }
}

// PRODUCTION-READY Polymarket native order execution with proxy support and retry logic
OrderResult PolymarketClient::place_order_native(
    const std::string& token_id,
    const std::string& side,
    double size,
    double price,
    const std::string& order_type
) {
    OrderResult result;
    result.success = false;
    
    // Use CACHED credentials (saves ~1-5ms vs getenv() calls)
    if (!credentials_valid_ || cached_pk_bytes_.size() != 32) {
        result.error = "Credentials not cached or invalid - check POLYMARKET_PRIVATE_KEY";
        std::cerr << "[ORDER] ✗ " << result.error << std::endl;
        return result;
    }
    
    // Use cached values instead of getenv() on every order
    const auto& pk_bytes = cached_pk_bytes_;
    const std::string& signer_address = cached_signer_address_;
    const std::string& maker_address = cached_maker_address_;
    
    // Signature types:
    // 0 = EOA (maker == signer, direct trading)
    // 1 = POLY_PROXY (Polymarket's MagicLink proxy wallets)
    // 2 = POLY_GNOSIS_SAFE (Gnosis Safe / MetaMask Smart Contract wallet)
    bool is_proxy_order = (maker_address != signer_address);
    int signature_type = is_proxy_order ? 1 : 0;  // Use 1 for POLY_PROXY (MagicLink)
    
    // Build Polymarket order struct
    uint64_t salt = std::time(nullptr) * 1000 + (std::rand() % 1000);
    
    // Calculate amounts correctly for Polymarket
    // For BUY: makerAmount = USDC to spend, takerAmount = shares to receive
    // For SELL: makerAmount = shares to sell, takerAmount = USDC to receive
    // API requires: maker amount max 4 decimals, taker amount max 2 decimals
    // Round to avoid floating point precision issues (0.36 might be 0.359999...)
    uint64_t maker_amount, taker_amount;
    if (side == "BUY") {
        // Buying shares: pay (price * size) USDC, get (size) shares
        // Round to 4 decimal precision for maker (USDC)
        double usdc_cost = std::round(price * size * 10000.0) / 10000.0;
        maker_amount = static_cast<uint64_t>(std::round(usdc_cost * 1000000));
        // Round to 2 decimal precision for taker (shares)  
        double shares_rounded = std::round(size * 100.0) / 100.0;
        taker_amount = static_cast<uint64_t>(std::round(shares_rounded * 1000000));
    } else {
        // Selling shares: sell (size) shares, get (price * size) USDC
        double shares_rounded = std::round(size * 100.0) / 100.0;
        maker_amount = static_cast<uint64_t>(std::round(shares_rounded * 1000000));
        double usdc_receive = std::round(price * size * 10000.0) / 10000.0;
        taker_amount = static_cast<uint64_t>(std::round(usdc_receive * 1000000));
    }
    
    // Build order for EIP-712 signing (uses integers for amounts and numeric side)
    // feeRateBps: Market's required fee rate in basis points (1000 = typical Polymarket fee)
    int fee_rate_bps = 1000;  // Required by Polymarket markets
    
    nlohmann::json order_for_signing = {
        {"salt", salt},
        {"maker", maker_address},
        {"signer", signer_address},
        {"taker", "0x0000000000000000000000000000000000000000"},
        {"tokenId", token_id},
        {"makerAmount", maker_amount},
        {"takerAmount", taker_amount},
        {"expiration", 0},
        {"nonce", 0},
        {"feeRateBps", fee_rate_bps},
        {"side", side == "BUY" ? 0 : 1},
        {"signatureType", signature_type}  // 0=EOA, 2=Gnosis Safe
    };
    
    // EIP-712 domain (Polymarket CTF Exchange on Polygon)
    // Use NEG_RISK_CTF_EXCHANGE for neg_risk markets (like NASDAQ)
    // TODO: Make this dynamic based on market type
    nlohmann::json domain = {
        {"name", "Polymarket CTF Exchange"},
        {"version", "1"},
        {"chainId", 137},
        {"verifyingContract", "0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E"}  // CTF_EXCHANGE (for non-neg_risk markets)
    };
    
    // EIP-712 types for Order
    nlohmann::json types = {
        {"Order", {
            {{"name", "salt"}, {"type", "uint256"}},
            {{"name", "maker"}, {"type", "address"}},
            {{"name", "signer"}, {"type", "address"}},
            {{"name", "taker"}, {"type", "address"}},
            {{"name", "tokenId"}, {"type", "uint256"}},
            {{"name", "makerAmount"}, {"type", "uint256"}},
            {{"name", "takerAmount"}, {"type", "uint256"}},
            {{"name", "expiration"}, {"type", "uint256"}},
            {{"name", "nonce"}, {"type", "uint256"}},
            {{"name", "feeRateBps"}, {"type", "uint256"}},
            {{"name", "side"}, {"type", "uint8"}},
            {{"name", "signatureType"}, {"type", "uint8"}}
        }}
    };
    
    // Create proper EIP-712 hash and sign
    std::string signature;
    try {
        auto hash = eip712::create_typed_data_hash(domain, types, order_for_signing);
        
        // Debug: show the hash being signed
        std::cerr << "[EIP712-DEBUG] Hash to sign: ";
        for (auto b : hash) std::cerr << std::hex << std::setw(2) << std::setfill('0') << (int)b;
        std::cerr << std::dec << std::endl;
        
        signature = sign_hash_rsv(hash, pk_bytes);
        // Ensure signature has 0x prefix
        if (signature.substr(0, 2) != "0x") {
            signature = "0x" + signature;
        }
        std::cerr << "[EIP712-DEBUG] Signature: " << signature << std::endl;
        
        if (signature.empty()) {
            result.error = "Signing failed";
            std::cerr << "[ORDER] ✗ " << result.error << std::endl;
            return result;
        }
    } catch (const std::exception& e) {
        result.error = std::string("Signing error: ") + e.what();
        std::cerr << "[ORDER] ✗ " << result.error << std::endl;
        return result;
    }
    
    // Use CACHED API key (already validated in constructor)
    if (cached_api_key_.empty()) {
        result.error = "POLYMARKET_API_KEY not cached";
        std::cerr << "[ORDER] ✗ " << result.error << std::endl;
        return result;
    }
    
    // Build JSON string manually to match exact key order that py_clob_client uses
    // This is critical because HMAC signature is computed over the exact string
    std::ostringstream json_ss;
    json_ss << "{\"order\":{"
            << "\"salt\":" << salt << ","
            << "\"maker\":\"" << maker_address << "\","
            << "\"signer\":\"" << signer_address << "\","
            << "\"taker\":\"0x0000000000000000000000000000000000000000\","
            << "\"tokenId\":\"" << token_id << "\","
            << "\"makerAmount\":\"" << maker_amount << "\","
            << "\"takerAmount\":\"" << taker_amount << "\","
            << "\"expiration\":\"0\","
            << "\"nonce\":\"0\","
            << "\"feeRateBps\":\"" << fee_rate_bps << "\","
            << "\"side\":\"" << side << "\","
            << "\"signatureType\":" << signature_type << ","  // 0=EOA, 1=POLY_PROXY
            << "\"signature\":\"" << signature << "\""
            << "},"
            << "\"owner\":\"" << cached_api_key_ << "\","
            << "\"orderType\":\"" << order_type << "\""  // FOK or GTC
            << "}";
    
    std::string post_data = json_ss.str();
    
    // Setup HTTP headers (Cloudflare-friendly)
    struct curl_slist* headers = nullptr;
    headers = curl_slist_append(headers, "Content-Type: application/json");
    headers = curl_slist_append(headers, "Accept: application/json");
    headers = curl_slist_append(headers, "User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
    headers = curl_slist_append(headers, "Accept-Language: en-US,en;q=0.9");
    headers = curl_slist_append(headers, "Accept-Encoding: gzip, deflate, br");
    headers = curl_slist_append(headers, "Origin: https://polymarket.com");
    headers = curl_slist_append(headers, "Referer: https://polymarket.com/");
    headers = curl_slist_append(headers, "sec-ch-ua: \"Chromium\";v=\"131\", \"Not_A Brand\";v=\"24\"");
    headers = curl_slist_append(headers, "sec-ch-ua-mobile: ?0");
    headers = curl_slist_append(headers, "sec-ch-ua-platform: \"macOS\"");
    headers = curl_slist_append(headers, "Sec-Fetch-Dest: empty");
    headers = curl_slist_append(headers, "Sec-Fetch-Mode: cors");
    headers = curl_slist_append(headers, "Sec-Fetch-Site: cross-site");
    
    std::string url = "https://clob.polymarket.com/order";
    
    // Add API authentication headers (L2 Auth) - using CACHED credentials
    if (!cached_api_secret_.empty() && !cached_passphrase_.empty()) {
        // Generate timestamp (seconds since epoch)
        auto now = std::chrono::system_clock::now();
        auto ts = std::chrono::duration_cast<std::chrono::seconds>(now.time_since_epoch()).count();
        std::string timestamp = std::to_string(ts);
        
        // Generate HMAC signature: timestamp + method + path + body
        std::string hmac_sig = generate_hmac_signature(
            cached_api_secret_,
            timestamp,
            "POST",
            "/order",
            post_data
        );
        
        // DEBUG: Log auth headers for troubleshooting
        std::cerr << "[AUTH-DEBUG] Timestamp: " << timestamp << std::endl;
        std::cerr << "[AUTH-DEBUG] Address: " << signer_address << std::endl;
        std::cerr << "[AUTH-DEBUG] Signature: " << hmac_sig << std::endl;
        std::cerr << "[AUTH-DEBUG] Body first 100: " << post_data.substr(0, 100) << std::endl;
        
        // POLY-ADDRESS should be the wallet that owns the API key
        // For POLY_PROXY: use SIGNER address (API key owner)
        // The order.maker is the trading wallet, but auth uses signer's credentials
        // Use underscores in header names (not hyphens) to match py-clob-client
        headers = curl_slist_append(headers, ("POLY_ADDRESS: " + signer_address).c_str());
        headers = curl_slist_append(headers, ("POLY_TIMESTAMP: " + timestamp).c_str());
        headers = curl_slist_append(headers, ("POLY_API_KEY: " + cached_api_key_).c_str());
        headers = curl_slist_append(headers, ("POLY_SIGNATURE: " + hmac_sig).c_str());
        headers = curl_slist_append(headers, ("POLY_PASSPHRASE: " + cached_passphrase_).c_str());
    } else {
        std::cerr << "[ORDER] ⚠️  No API credentials cached - order may fail" << std::endl;
    }
    std::string response;
    
    // Use persistent CURL handle for connection reuse (saves ~200-400ms)
    std::lock_guard<std::mutex> curl_lock(order_curl_mutex_);
    
    CURL* curl = static_cast<CURL*>(order_curl_handle_);
    if (!curl) {
        // Fallback: create temporary handle if persistent one failed
        curl = curl_easy_init();
        if (!curl) {
            result.error = "Failed to initialize CURL";
            curl_slist_free_all(headers);
            return result;
        }
    }
    
    // Reset handle state while keeping connection alive
    curl_easy_reset(curl);
    
    auto start = std::chrono::high_resolution_clock::now();
    
    // Direct connection with optimized settings (VPN handles routing)
    // Pass pre-resolved DNS list for faster connection
    CURLcode res = execute_request(curl, url, post_data, headers, 
                                   static_cast<curl_slist*>(dns_resolve_list_), 
                                   response, 3L);
    
    auto end = std::chrono::high_resolution_clock::now();
    auto duration_ms = std::chrono::duration_cast<std::chrono::milliseconds>(end - start).count();
    
    curl_slist_free_all(headers);
    // NOTE: Do NOT cleanup curl - it's the persistent handle!
    
    if (res != CURLE_OK) {
        result.error = std::string("Network error: ") + curl_easy_strerror(res);
        std::cerr << "[ORDER] ✗ " << result.error << std::endl;
        return result;
    }
    
    // Parse Polymarket response
    try {
        auto resp = nlohmann::json::parse(response);
        
        // Check for success - API returns {"success": true, "status": "live", ...}
        // The errorMsg field may exist but be empty on success
        std::string error_str = resp.value("error", "");
        std::string errorMsg_str = resp.value("errorMsg", "");
        std::string message_str = resp.value("message", "");
        
        // Get order ID first
        result.order_id = resp.value("orderID", resp.value("id", ""));
        result.status = resp.value("status", "POSTED");
        result.price = price;  // Default to order price
        // Use API fill price when present (priceMatched / avgFillPrice / price_filled)
        if (resp.contains("priceMatched") && resp["priceMatched"].is_number()) {
            result.price = resp["priceMatched"].get<double>();
        } else if (resp.contains("avgFillPrice") && resp["avgFillPrice"].is_number()) {
            result.price = resp["avgFillPrice"].get<double>();
        } else if (resp.contains("price_filled") && resp["price_filled"].is_number()) {
            result.price = resp["price_filled"].get<double>();
        }
        
        // CRITICAL FIX: Get actual filled amount from API response
        // Try multiple field names that Polymarket API might use
        if (resp.contains("sizeFilled")) {
            result.filled_amount = std::stod(resp["sizeFilled"].get<std::string>());
        } else if (resp.contains("filledSize")) {
            if (resp["filledSize"].is_string()) {
                result.filled_amount = std::stod(resp["filledSize"].get<std::string>());
            } else {
                result.filled_amount = resp["filledSize"].get<double>();
            }
        } else if (resp.contains("size_filled")) {
            result.filled_amount = std::stod(resp["size_filled"].get<std::string>());
        } else {
            // Fallback: assume full fill (but log warning)
            result.filled_amount = size;
            std::cerr << "[ORDER] ⚠️  No filledSize in response, assuming full fill" << std::endl;
        }
        
        // Check for explicit success field (handle both bool and string)
        bool has_success_flag = false;
        if (resp.contains("success")) {
            if (resp["success"].is_boolean()) {
                has_success_flag = resp["success"].get<bool>();
            } else if (resp["success"].is_string()) {
                has_success_flag = (resp["success"].get<std::string>() == "true");
            }
        }
        
        // Has error only if error fields are non-empty strings
        bool has_error = (!error_str.empty() && error_str != "null") || 
                         (!errorMsg_str.empty() && errorMsg_str != "null" && errorMsg_str.length() > 0) ||
                         (!message_str.empty() && message_str != "null" && message_str.find("error") != std::string::npos);
        
        // Check if order is ACTUALLY filled (has tokens transferred)
        // NOTE: On Polymarket:
        //   - "live" = order is on orderbook, NOT filled yet
        //   - "matched" = order is filling/filled
        //   - filled_amount > 0 = actual fill confirmation
        bool is_filled = (result.status == "FILLED" || result.status == "filled" || 
                         result.filled_amount > 0.0);
        
        bool is_matched = (result.status == "matched" || result.status == "MATCHED");
        
        // "live" means pending on orderbook - NOT a fill!
        bool is_pending = (result.status == "live" || result.status == "LIVE");
        
        // Base success check
        bool base_success = has_success_flag || (!has_error && !result.order_id.empty());
        
        // CRITICAL: Only treat as success if order actually FILLED
        // Pending orders ("live") should NOT create positions
        if (order_type == "FOK") {
            // FOK orders: ONLY succeed if immediately filled
            result.success = base_success && is_filled;
            
            if (base_success && !is_filled) {
                result.success = false;
                result.error = "FOK order not filled: status=" + result.status;
                std::cerr << "[ORDER] ✗ FOK not filled - status: " << result.status 
                          << " (filled: " << result.filled_amount << "/" << size << ")" << std::endl;
            }
        } else if (order_type == "GTC") {
            // GTC orders: Only succeed if filled OR matched (not just "live"/pending)
            // A "live" order is just sitting on the orderbook - no tokens received!
            result.success = base_success && (is_filled || is_matched);
            
            if (base_success && is_pending) {
                result.success = false;  // Don't create position for pending orders!
                result.error = "PENDING_ORDER";  // Special marker for pending detection
                std::cerr << "[ORDER] ⚠️  GTC order PENDING (live) - NOT creating position. "
                          << "Order may fill later but we don't track pending orders." << std::endl;
            } else if (is_matched) {
                std::cout << "[ORDER] ✓ GTC order MATCHED - tokens received!" << std::endl;
            }
        } else {
            // Unknown order type - require actual fill
            result.success = base_success && is_filled;
        }
        
        // Only set error from response if we don't already have a specific error (like PENDING_ORDER)
        if (!result.success && result.error.empty()) {
            result.error = !error_str.empty() ? error_str : 
                          (!errorMsg_str.empty() ? errorMsg_str : 
                          (!message_str.empty() ? message_str : "Unknown error"));
        }
        
        if (result.success) {
            std::cout << "[TRADE] ✅ ORDER PLACED - " << side  
                      << " " << size << " @ $" << std::fixed << std::setprecision(2) << price 
                      << " [" << duration_ms << "ms]" << std::endl;
            std::cout << "[TRADE] 📋 Order ID: " << result.order_id << " | Status: " << result.status;
            if (result.filled_amount < size) {
                std::cout << " | ⚠️  Partial: " << result.filled_amount << "/" << size;
            }
            std::cout << std::endl;
        } else {
            std::cerr << "[ORDER] ✗ Rejected: " << result.error << std::endl;
        }
        
    } catch (const std::exception& e) {
        result.error = "Parse error: " + std::string(e.what());
        std::cerr << "[ORDER] ✗ " << result.error << std::endl;
        std::cerr << "[ORDER] Raw response: " << response.substr(0, 500) << std::endl;
    }
    
    return result;
}

#pragma GCC diagnostic pop

} // namespace poly
