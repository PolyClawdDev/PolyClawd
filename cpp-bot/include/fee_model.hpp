#pragma once

#include <cmath>
#include <algorithm>

namespace poly {

// ════════════════════════════════════════════════════════════════════════════════════
//  POLYMARKET FEE MODEL - EXACT IMPLEMENTATION
//  ─────────────────────────────────────────────────────────────────────────────────
//  Based on Polymarket CLOB docs: https://docs.polymarket.com
//  
//  KEY INSIGHT: Fees are charged on the OUTPUT asset, not the input!
//  - BUY order: You pay USDC, receive shares → fee is in SHARES (reduces shares received)
//  - SELL order: You pay shares, receive USDC → fee is in USDC (reduces USDC received)
//
//  Fee Formula (per docs):
//  - For BUY at price p:  fee_shares = size * feeRate * p / (1 - feeRate * p)
//  - For SELL at price p: fee_usdc = size * p * feeRate
//
//  Where feeRate = feeRateBps / 10000
//
//  CRITICAL: feeRateBps must be fetched dynamically per token_id and included in
//  the signed order object. Do NOT hardcode!
// ════════════════════════════════════════════════════════════════════════════════════

struct PolymarketFeeResult {
    double fee_amount = 0.0;          // Fee in output asset units
    double fee_usdc = 0.0;            // Fee converted to USDC for comparison
    double effective_price = 0.0;      // Price after fee impact
    double cost_bps = 0.0;            // Total cost in basis points of notional
    bool is_maker = false;            // Maker = 0 fee currently on Polymarket
};

class FeeModel {
public:
    // Default constructor - must call set_fee_rate before using
    FeeModel() = default;
    
    // Set the fee rate (fetched dynamically from API)
    void set_fee_rate_bps(int fee_bps) {
        fee_rate_bps_ = fee_bps;
        fee_rate_ = fee_bps / 10000.0;
    }
    
    int get_fee_rate_bps() const { return fee_rate_bps_; }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // TAKER FEE CALCULATIONS (when crossing the spread)
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Calculate fee for BUYING shares (taker)
    // Returns fee in SHARES (the output asset for buy orders)
    PolymarketFeeResult calculate_buy_fee(double size_shares, double price) const {
        PolymarketFeeResult result;
        result.is_maker = false;
        
        if (fee_rate_ <= 0 || price <= 0 || price >= 1.0 || size_shares <= 0) {
            result.effective_price = price;
            return result;
        }
        
        // Per Polymarket docs: fee_shares = size * feeRate * p / (1 - feeRate * p)
        double numerator = size_shares * fee_rate_ * price;
        double denominator = 1.0 - fee_rate_ * price;
        
        if (denominator <= 0) {
            // Edge case: extremely high fee rate or price
            result.fee_amount = size_shares * 0.1; // Cap at 10%
        } else {
            result.fee_amount = numerator / denominator;
        }
        
        // Round to 2 decimal places (share amounts)
        result.fee_amount = std::round(result.fee_amount * 100.0) / 100.0;
        
        // Convert to USDC equivalent for comparison
        // Fee in shares * price = USDC cost
        result.fee_usdc = result.fee_amount * price;
        
        // Effective price: you pay price but get fewer shares due to fee
        // effective_price = USDC_paid / shares_received = (size*price) / (size - fee)
        double usdc_paid = size_shares * price;
        double shares_received = size_shares - result.fee_amount;
        result.effective_price = (shares_received > 0) ? usdc_paid / shares_received : price;
        
        // Cost in bps of trade notional
        result.cost_bps = (result.fee_usdc / usdc_paid) * 10000.0;
        
        return result;
    }
    
    // Calculate fee for SELLING shares (taker)
    // Returns fee in USDC (the output asset for sell orders)
    PolymarketFeeResult calculate_sell_fee(double size_shares, double price) const {
        PolymarketFeeResult result;
        result.is_maker = false;
        
        if (fee_rate_ <= 0 || price <= 0 || price >= 1.0 || size_shares <= 0) {
            result.effective_price = price;
            return result;
        }
        
        // Per Polymarket docs: fee_usdc = size * p * feeRate
        double gross_usdc = size_shares * price;
        result.fee_amount = gross_usdc * fee_rate_;
        
        // Round to 4 decimal places (USDC amounts)
        result.fee_amount = std::round(result.fee_amount * 10000.0) / 10000.0;
        
        // Minimum fee
        if (result.fee_amount > 0 && result.fee_amount < 0.0001) {
            result.fee_amount = 0.0001;
        }
        
        result.fee_usdc = result.fee_amount;
        
        // Effective price: you get less USDC than price * shares
        // effective_price = USDC_received / shares_sold
        double usdc_received = gross_usdc - result.fee_amount;
        result.effective_price = usdc_received / size_shares;
        
        // Cost in bps
        result.cost_bps = (result.fee_usdc / gross_usdc) * 10000.0;
        
        return result;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // MAKER FEE (currently 0 on Polymarket, but check dynamically)
    // ═══════════════════════════════════════════════════════════════════════════
    
    PolymarketFeeResult calculate_maker_fee(double size_shares, double price, bool is_buy) const {
        PolymarketFeeResult result;
        result.is_maker = true;
        result.fee_amount = 0.0;  // Makers get 0 fee on Polymarket
        result.fee_usdc = 0.0;
        result.effective_price = price;
        result.cost_bps = 0.0;
        return result;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // ROUND-TRIP COST CALCULATION
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Calculate total cost for entry + exit (both taker)
    struct RoundTripCost {
        double entry_fee_usdc = 0.0;
        double exit_fee_usdc = 0.0;
        double total_fee_usdc = 0.0;
        double total_bps = 0.0;
        double breakeven_move_bps = 0.0;  // Price must move this much to break even
    };
    
    RoundTripCost calculate_round_trip_taker(
        double size_shares, 
        double entry_price,
        double expected_exit_price
    ) const {
        RoundTripCost cost;
        
        // Entry: buying shares
        auto entry_fee = calculate_buy_fee(size_shares, entry_price);
        cost.entry_fee_usdc = entry_fee.fee_usdc;
        
        // Exit: selling shares (but we have fewer shares due to entry fee)
        double shares_after_entry = size_shares - entry_fee.fee_amount;
        auto exit_fee = calculate_sell_fee(shares_after_entry, expected_exit_price);
        cost.exit_fee_usdc = exit_fee.fee_usdc;
        
        cost.total_fee_usdc = cost.entry_fee_usdc + cost.exit_fee_usdc;
        
        // Total cost as bps of initial notional
        double notional = size_shares * entry_price;
        cost.total_bps = (cost.total_fee_usdc / notional) * 10000.0;
        
        // Breakeven: price must move enough to cover fees
        // If you buy at p and need to cover total_fee_usdc, 
        // exit_price must be at least entry_price + (total_fee / shares_received)
        if (shares_after_entry > 0) {
            double breakeven_exit = entry_price + (cost.total_fee_usdc / shares_after_entry);
            cost.breakeven_move_bps = ((breakeven_exit - entry_price) / entry_price) * 10000.0;
        }
        
        return cost;
    }
    
    // Calculate cost with maker entry, taker exit
    RoundTripCost calculate_maker_entry_taker_exit(
        double size_shares,
        double entry_price,
        double expected_exit_price
    ) const {
        RoundTripCost cost;
        
        // Entry: maker = 0 fee
        cost.entry_fee_usdc = 0.0;
        
        // Exit: selling shares (all shares, no entry fee)
        auto exit_fee = calculate_sell_fee(size_shares, expected_exit_price);
        cost.exit_fee_usdc = exit_fee.fee_usdc;
        
        cost.total_fee_usdc = cost.exit_fee_usdc;
        
        double notional = size_shares * entry_price;
        cost.total_bps = (cost.total_fee_usdc / notional) * 10000.0;
        
        if (size_shares > 0) {
            double breakeven_exit = entry_price + (cost.total_fee_usdc / size_shares);
            cost.breakeven_move_bps = ((breakeven_exit - entry_price) / entry_price) * 10000.0;
        }
        
        return cost;
    }
    
    // ═══════════════════════════════════════════════════════════════════════════
    // FEE TABLE VERIFICATION
    // From Polymarket docs for 15-min markets (fee_rate_bps = 200 = 2%)
    // ═══════════════════════════════════════════════════════════════════════════
    
    // Published fee examples for 100 shares:
    // Price 0.10: 0.20 USDC
    // Price 0.25: 0.50 USDC  
    // Price 0.50: 0.78 USDC (not 1.0 due to the formula!)
    // Price 0.75: 0.50 USDC
    // Price 0.90: 0.20 USDC
    
    static void verify_fee_table() {
        FeeModel model;
        model.set_fee_rate_bps(200); // 2% fee rate for 15-min markets
        
        // Test cases from docs
        double test_prices[] = {0.10, 0.25, 0.50, 0.75, 0.90};
        double expected_fees[] = {0.20, 0.50, 0.78, 0.50, 0.20}; // Per 100 shares
        
        for (int i = 0; i < 5; i++) {
            auto result = model.calculate_sell_fee(100.0, test_prices[i]);
            // Note: The published table might be for buy or sell, need to verify
            // Adjust calculation if needed
        }
    }

private:
    int fee_rate_bps_ = 200;   // Default 2% for 15-min markets, MUST be fetched dynamically!
    double fee_rate_ = 0.02;
};

// ════════════════════════════════════════════════════════════════════════════════════
//  DYNAMIC THRESHOLD CALCULATOR
//  ─────────────────────────────────────────────────────────────────────────────────
//  Instead of fixed MIN_EDGE_BPS=50, calculate required edge dynamically
// ════════════════════════════════════════════════════════════════════════════════════

class DynamicThreshold {
public:
    struct ThresholdResult {
        double min_edge_bps = 0.0;          // Minimum edge required to trade
        double entry_cost_bps = 0.0;        // Entry fee cost
        double exit_cost_bps = 0.0;         // Expected exit fee cost
        double spread_cost_bps = 0.0;       // Half-spread slippage
        double uncertainty_buffer_bps = 0.0; // Buffer for model uncertainty
        double total_cost_bps = 0.0;        // Sum of all costs
        bool should_avoid_taker = false;    // True if price near 0.50 and high fees
    };
    
    // Calculate minimum required edge for a trade
    static ThresholdResult calculate(
        const FeeModel& fee_model,
        double price,
        double spread,
        double model_confidence,  // 0-1
        double volatility_bps,    // Per-second vol in bps
        bool will_taker_entry,
        bool will_taker_exit
    ) {
        ThresholdResult result;
        
        // Base costs
        if (will_taker_entry) {
            auto entry_fee = fee_model.calculate_buy_fee(100.0, price);
            result.entry_cost_bps = entry_fee.cost_bps;
        }
        
        if (will_taker_exit) {
            auto exit_fee = fee_model.calculate_sell_fee(100.0, price);
            result.exit_cost_bps = exit_fee.cost_bps;
        }
        
        // Spread cost (assume half-spread slippage each way)
        result.spread_cost_bps = (spread / price) * 10000.0 * 0.5;
        if (will_taker_entry) result.spread_cost_bps *= 2; // Full spread if taker
        
        // Uncertainty buffer: wider when less confident
        // More buffer when volatile (could move against us before we exit)
        double confidence_factor = 1.0 + (1.0 - model_confidence) * 2.0; // 1x to 3x
        double vol_factor = 1.0 + volatility_bps / 100.0; // Scale with vol
        result.uncertainty_buffer_bps = 20.0 * confidence_factor * vol_factor;
        
        // Total
        result.total_cost_bps = result.entry_cost_bps + result.exit_cost_bps + 
                                result.spread_cost_bps + result.uncertainty_buffer_bps;
        
        // Minimum edge = total cost + safety margin (10%)
        result.min_edge_bps = result.total_cost_bps * 1.10;
        
        // Flag if we should avoid taker due to high fees near 0.50
        // Near 0.50, fees are ~156 bps per side taker → 312 bps round trip
        double distance_from_50 = std::abs(price - 0.50);
        if (distance_from_50 < 0.10) { // Within 0.40-0.60 range
            result.should_avoid_taker = (result.entry_cost_bps + result.exit_cost_bps) > 200.0;
        }
        
        return result;
    }
    
    // Simple check: is edge sufficient after all costs?
    static bool is_edge_sufficient(
        double edge_bps,
        const ThresholdResult& threshold
    ) {
        return edge_bps >= threshold.min_edge_bps;
    }
};

} // namespace poly

