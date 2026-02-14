#include <vector>
#include <string>
#include <sstream>
#include <iomanip>
#include <iostream>
#include <nlohmann/json.hpp>

// Set to true for verbose EIP-712 debug output
#define EIP712_DEBUG false

namespace poly {
namespace keccak {
    extern std::vector<uint8_t> keccak256(const std::vector<uint8_t>& input);
}

namespace eip712 {

using json = nlohmann::json;

// Helper to convert bytes to hex string
static std::string to_hex(const std::vector<uint8_t>& bytes) {
    std::stringstream ss;
    ss << "0x";
    for (auto b : bytes) {
        ss << std::hex << std::setw(2) << std::setfill('0') << (int)b;
    }
    return ss.str();
}

// EIP-712 type encoding
std::string encode_type(const std::string& name, const json& types) {
    std::string result = name + "(";
    bool first = true;
    for (const auto& field : types) {
        if (!first) result += ",";
        result += field["type"].get<std::string>() + " " + field["name"].get<std::string>();
        first = false;
    }
    result += ")";
    return result;
}

// Hash type string
std::vector<uint8_t> hash_type(const std::string& type_str) {
    std::vector<uint8_t> data(type_str.begin(), type_str.end());
    return keccak::keccak256(data);
}

// Encode field value based on type
std::vector<uint8_t> encode_value(const std::string& type, const json& value) {
    std::vector<uint8_t> result;
    
    // Debug: print the value being encoded
    if (type == "uint256" || type.rfind("uint", 0) == 0) {
        if (value.is_string()) {
            if (EIP712_DEBUG) std::cout << "[EIP712] DEBUG encoding " << type << ": \"" << value.get<std::string>() << "\" (string)" << std::endl;
        } else if (value.is_number_unsigned()) {
            if (EIP712_DEBUG) std::cout << "[EIP712] DEBUG encoding " << type << ": " << value.get<uint64_t>() << " (uint64)" << std::endl;
        } else if (value.is_number_integer()) {
            if (EIP712_DEBUG) std::cout << "[EIP712] DEBUG encoding " << type << ": " << value.get<int64_t>() << " (int64)" << std::endl;
        }
    }
    
    if (type == "address") {
        // Address: 20 bytes, left-padded to 32 bytes
        std::string addr = value.get<std::string>();
        if (addr.substr(0, 2) == "0x") addr = addr.substr(2);
        
        // Pad to 32 bytes
        for (int i = 0; i < 12; i++) result.push_back(0);
        for (size_t i = 0; i < 40; i += 2) {
            uint8_t byte = strtol(addr.substr(i, 2).c_str(), nullptr, 16);
            result.push_back(byte);
        }
    }
    else if (type == "uint256" || type.rfind("uint", 0) == 0) {
        // uint256: 32 bytes, big-endian
        std::string num_str;
        if (value.is_string()) {
            num_str = value.get<std::string>();
        } else if (value.is_number_unsigned()) {
            num_str = std::to_string(value.get<uint64_t>());
        } else if (value.is_number_integer()) {
            num_str = std::to_string(value.get<int64_t>());
        } else {
            num_str = "0";
        }
        
        // Convert decimal string to bytes (big integer division)
        std::vector<uint8_t> bytes;
        std::string temp = num_str;
        
        while (!temp.empty() && temp != "0") {
            int remainder = 0;
            std::string new_temp;
            for (char c : temp) {
                int digit = remainder * 10 + (c - '0');
                if (!new_temp.empty() || digit >= 256) {
                    new_temp += ('0' + digit / 256);
                }
                remainder = digit % 256;
            }
            bytes.insert(bytes.begin(), static_cast<uint8_t>(remainder));
            temp = new_temp.empty() ? "0" : new_temp;
        }
        
        // Pad to 32 bytes
        while (bytes.size() < 32) {
            bytes.insert(bytes.begin(), 0);
        }
        
        result = bytes;
    }
    else if (type == "uint8") {
        // uint8: single byte padded to 32 bytes
        std::vector<uint8_t> bytes(32, 0);
        if (value.is_number()) {
            bytes[31] = static_cast<uint8_t>(value.get<int>());
        }
        result = bytes;
    }
    else if (type == "string" || type == "bytes") {
        // String/bytes: keccak256 of the value
        std::string str = value.get<std::string>();
        std::vector<uint8_t> str_bytes(str.begin(), str.end());
        return keccak::keccak256(str_bytes);
    }
    
    return result;
}

// Create EIP-712 domain separator
std::vector<uint8_t> domain_separator(const json& domain) {
    // Debug: print domain JSON
    if (EIP712_DEBUG) std::cout << "[EIP712] Domain JSON: " << domain.dump() << std::endl;
    
    // Domain type hash - include verifyingContract if present
    std::string domain_type;
    if (domain.contains("verifyingContract")) {
        domain_type = "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)";
    } else {
        domain_type = "EIP712Domain(string name,string version,uint256 chainId)";
    }
    auto type_hash = hash_type(domain_type);
    if (EIP712_DEBUG) std::cout << "[EIP712] Domain type hash: " << to_hex(type_hash) << std::endl;
    
    // Hash name
    std::string name = domain["name"].get<std::string>();
    std::vector<uint8_t> name_bytes(name.begin(), name.end());
    auto name_hash = keccak::keccak256(name_bytes);
    if (EIP712_DEBUG) std::cout << "[EIP712] Name hash: " << to_hex(name_hash) << std::endl;
    
    // Hash version
    std::string version = domain["version"].get<std::string>();
    std::vector<uint8_t> version_bytes(version.begin(), version.end());
    auto version_hash = keccak::keccak256(version_bytes);
    if (EIP712_DEBUG) std::cout << "[EIP712] Version hash: " << to_hex(version_hash) << std::endl;
    
    // Encode chain ID (32 bytes)
    uint64_t chain_id = domain["chainId"].get<uint64_t>();
    std::vector<uint8_t> chain_bytes(32, 0);
    for (int i = 0; i < 8; i++) {
        chain_bytes[31 - i] = (chain_id >> (i * 8)) & 0xFF;
    }
    if (EIP712_DEBUG) std::cout << "[EIP712] Chain ID: " << to_hex(chain_bytes) << std::endl;
    
    // Concatenate: typeHash + nameHash + versionHash + chainId
    std::vector<uint8_t> encoded;
    encoded.insert(encoded.end(), type_hash.begin(), type_hash.end());
    encoded.insert(encoded.end(), name_hash.begin(), name_hash.end());
    encoded.insert(encoded.end(), version_hash.begin(), version_hash.end());
    encoded.insert(encoded.end(), chain_bytes.begin(), chain_bytes.end());
    
    // Add verifying contract if present
    if (domain.contains("verifyingContract")) {
        auto contract_encoded = encode_value("address", domain["verifyingContract"]);
        if (EIP712_DEBUG) std::cout << "[EIP712] Contract addr: " << to_hex(contract_encoded) << std::endl;
        encoded.insert(encoded.end(), contract_encoded.begin(), contract_encoded.end());
    }
    
    return keccak::keccak256(encoded);
}

// Encode struct and hash
std::vector<uint8_t> hash_struct(const std::string& type_str, const json& types, const json& data) {
    auto type_hash = hash_type(type_str);
    if (EIP712_DEBUG) std::cout << "[EIP712] Type hash: " << to_hex(type_hash) << std::endl;
    
    std::vector<uint8_t> encoded;
    encoded.insert(encoded.end(), type_hash.begin(), type_hash.end());
    
    // Encode each field
    for (const auto& field : types) {
        std::string field_name = field["name"];
        std::string field_type = field["type"];
        
        if (data.contains(field_name)) {
            auto encoded_value = encode_value(field_type, data[field_name]);
            encoded.insert(encoded.end(), encoded_value.begin(), encoded_value.end());
            
            // Debug: Print first and last 4 bytes of encoded value
            if (encoded_value.size() >= 32) {
                std::stringstream ss;
                ss << std::hex << std::setw(2) << std::setfill('0');
                for (int i = 0; i < 4; i++) ss << (int)encoded_value[i];
                ss << "...";
                for (int i = 28; i < 32; i++) ss << (int)encoded_value[i];
                if (EIP712_DEBUG) std::cout << "[EIP712]   " << field_name << " (" << field_type << "): " << ss.str() << std::endl;
            }
        } else {
            // Field not present, encode as zero
            std::vector<uint8_t> zero_value(32, 0);
            encoded.insert(encoded.end(), zero_value.begin(), zero_value.end());
            if (EIP712_DEBUG) std::cout << "[EIP712]   " << field_name << " (missing): 0x00...00" << std::endl;
        }
    }
    
    return keccak::keccak256(encoded);
}

// Create final EIP-712 hash
std::vector<uint8_t> create_typed_data_hash(const json& domain, const json& types, const json& message) {
    // Domain separator
    auto domain_sep = domain_separator(domain);
    if (EIP712_DEBUG) std::cout << "[EIP712] Domain separator: " << to_hex(domain_sep) << std::endl;
    
    // Message hash
    std::string primary_type = types.begin().key();
    auto message_types = types[primary_type];
    std::string type_str = encode_type(primary_type, message_types);
    if (EIP712_DEBUG) std::cout << "[EIP712] Type string: " << type_str << std::endl;
    auto message_hash = hash_struct(type_str, message_types, message);
    if (EIP712_DEBUG) std::cout << "[EIP712] Order struct hash: " << to_hex(message_hash) << std::endl;
    
    // Final hash: keccak256("\x19\x01" + domainSeparator + messageHash)
    std::vector<uint8_t> final_data;
    final_data.push_back(0x19);
    final_data.push_back(0x01);
    final_data.insert(final_data.end(), domain_sep.begin(), domain_sep.end());
    final_data.insert(final_data.end(), message_hash.begin(), message_hash.end());
    
    auto result = keccak::keccak256(final_data);
    if (EIP712_DEBUG) std::cout << "[EIP712] Final hash: " << to_hex(result) << std::endl;
    
    return result;
}

} // namespace eip712
} // namespace poly
