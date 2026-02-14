#pragma once

#include <string>
#include <vector>
#include <cstdint>

namespace poly {

class OrderSigner {
public:
    OrderSigner();
    ~OrderSigner();
    
    // Load private key from hex string
    bool load_private_key(const std::string& private_key_hex);
    
    // Sign order hash
    std::string sign_order(const std::string& order_hash);
    
    // Get Ethereum address from private key
    std::string get_address();
    
private:
    struct Impl;
    Impl* pimpl_ = nullptr;
};

// Helper functions
std::string create_order_hash(
    const std::string& token_id,
    const std::string& side,  // "BUY" or "SELL"
    double size,
    double price,
    uint64_t nonce,
    uint64_t expiration
);

std::vector<uint8_t> hex_to_bytes(const std::string& hex);
std::string bytes_to_hex(const std::vector<uint8_t>& bytes);
std::string keccak256(const std::string& data);

} // namespace poly







