// Tiny Keccak-256 implementation for Ethereum compatibility
// Based on the FIPS-202 standard with Ethereum-specific padding

#include <cstdint>
#include <cstring>
#include <vector>
#include <string>
#include <sstream>
#include <iomanip>

namespace poly {
namespace keccak {

#define ROTL64(x, y) (((x) << (y)) | ((x) >> (64 - (y))))

static const uint64_t keccakf_rndc[24] = {
    0x0000000000000001, 0x0000000000008082, 0x800000000000808a,
    0x8000000080008000, 0x000000000000808b, 0x0000000080000001,
    0x8000000080008081, 0x8000000000008009, 0x000000000000008a,
    0x0000000000000088, 0x0000000080008009, 0x000000008000000a,
    0x000000008000808b, 0x800000000000008b, 0x8000000000008089,
    0x8000000000008003, 0x8000000000008002, 0x8000000000000080,
    0x000000000000800a, 0x800000008000000a, 0x8000000080008081,
    0x8000000000008080, 0x0000000080000001, 0x8000000080008008
};

static const int keccakf_rotc[24] = {
    1,  3,  6,  10, 15, 21, 28, 36, 45, 55, 2,  14,
    27, 41, 56, 8,  25, 43, 62, 18, 39, 61, 20, 44
};

static const int keccakf_piln[24] = {
    10, 7,  11, 17, 18, 3, 5,  16, 8,  21, 24, 4,
    15, 23, 19, 13, 12, 2, 20, 14, 22, 9,  6,  1
};

void keccakf(uint64_t st[25]) {
    for (int round = 0; round < 24; round++) {
        uint64_t bc[5];
        
        // Theta
        for (int i = 0; i < 5; i++)
            bc[i] = st[i] ^ st[i + 5] ^ st[i + 10] ^ st[i + 15] ^ st[i + 20];
        
        for (int i = 0; i < 5; i++) {
            uint64_t t = bc[(i + 4) % 5] ^ ROTL64(bc[(i + 1) % 5], 1);
            for (int j = 0; j < 25; j += 5)
                st[j + i] ^= t;
        }
        
        // Rho Pi
        uint64_t t = st[1];
        for (int i = 0; i < 24; i++) {
            int j = keccakf_piln[i];
            bc[0] = st[j];
            st[j] = ROTL64(t, keccakf_rotc[i]);
            t = bc[0];
        }
        
        // Chi
        for (int j = 0; j < 25; j += 5) {
            for (int i = 0; i < 5; i++)
                bc[i] = st[j + i];
            for (int i = 0; i < 5; i++)
                st[j + i] ^= (~bc[(i + 1) % 5]) & bc[(i + 2) % 5];
        }
        
        // Iota
        st[0] ^= keccakf_rndc[round];
    }
}

std::vector<uint8_t> keccak256(const std::vector<uint8_t>& input) {
    uint64_t st[25];
    uint8_t temp[144];
    int rsiz = 136;  // 200 - (256/4) for Keccak-256
    int rsizw = rsiz / 8;
    
    memset(st, 0, sizeof(st));
    
    size_t offset = 0;
    while (offset < input.size()) {
        int len = std::min((size_t)rsiz, input.size() - offset);
        memcpy(temp, input.data() + offset, len);
        
        if (len < rsiz) {
            // Pad
            memset(temp + len, 0, rsiz - len);
            temp[len] = 0x01;  // Keccak padding (not SHA3!)
            temp[rsiz - 1] |= 0x80;
        }
        
        for (int i = 0; i < rsizw; i++) {
            st[i] ^= ((uint64_t *) temp)[i];
        }
        
        keccakf(st);
        offset += rsiz;
        
        if (len < rsiz) break;
    }
    
    // Final block if needed
    if (offset == input.size() && input.size() % rsiz == 0) {
        memset(temp, 0, rsiz);
        temp[0] = 0x01;
        temp[rsiz - 1] |= 0x80;
        for (int i = 0; i < rsizw; i++) {
            st[i] ^= ((uint64_t *) temp)[i];
        }
        keccakf(st);
    }
    
    // Extract 256 bits (32 bytes)
    std::vector<uint8_t> hash(32);
    memcpy(hash.data(), st, 32);
    
    return hash;
}

std::string keccak256_hex(const std::vector<uint8_t>& input) {
    auto hash = keccak256(input);
    std::stringstream ss;
    ss << "0x";
    for (uint8_t byte : hash) {
        ss << std::hex << std::setw(2) << std::setfill('0') << (int)byte;
    }
    return ss.str();
}

} // namespace keccak
} // namespace poly

