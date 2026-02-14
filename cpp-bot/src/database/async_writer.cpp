#include "async_writer.hpp"
#include <iostream>

namespace poly {

AsyncTradeWriter::AsyncTradeWriter(Database& db) : db_(db) {}

AsyncTradeWriter::~AsyncTradeWriter() {
    stop();
}

void AsyncTradeWriter::start() {
    if (running_.exchange(true)) return;
    worker_ = std::thread(&AsyncTradeWriter::worker_loop, this);
    std::cout << "[ASYNC] Trade writer started" << std::endl;
}

void AsyncTradeWriter::stop() {
    if (!running_.exchange(false)) return;
    cv_.notify_all();
    if (worker_.joinable()) {
        worker_.join();
    }
    std::cout << "[ASYNC] Trade writer stopped" << std::endl;
}

void AsyncTradeWriter::queue_trade(const TradeRecord& trade) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        trade_queue_.push(trade);
    }
    cv_.notify_one();
    std::cout << "[ASYNC] Trade queued for DB write (pending: " << pending_count() << ")" << std::endl;
}

void AsyncTradeWriter::queue_cycle(const CycleRecord& cycle) {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        cycle_queue_.push(cycle);
    }
    cv_.notify_one();
    std::cout << "[ASYNC] Cycle queued for DB write: " << cycle.id << std::endl;
}

size_t AsyncTradeWriter::pending_count() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return trade_queue_.size() + cycle_queue_.size();
}

void AsyncTradeWriter::worker_loop() {
    while (running_) {
        std::optional<TradeRecord> trade;
        std::optional<CycleRecord> cycle;
        
        {
            std::unique_lock<std::mutex> lock(mutex_);
            cv_.wait(lock, [this] { return !trade_queue_.empty() || !cycle_queue_.empty() || !running_; });
            
            if (!running_ && trade_queue_.empty() && cycle_queue_.empty()) break;
            
            // Process trades first, then cycles
            if (!trade_queue_.empty()) {
                trade = trade_queue_.front();
                trade_queue_.pop();
            } else if (!cycle_queue_.empty()) {
                cycle = cycle_queue_.front();
                cycle_queue_.pop();
            }
        }
        
        // Write to database (this is the slow part, but we're in background thread)
        if (trade.has_value()) {
            if (db_.insert_trade(trade.value())) {
                std::cout << "[ASYNC] ✓ Trade saved to DB: " << trade->side << " x" << trade->shares 
                          << " @ $" << trade->price << std::endl;
            } else {
                std::cerr << "[ASYNC] ✗ Failed to save trade to DB" << std::endl;
            }
        } else if (cycle.has_value()) {
            bool success = false;
            if (cycle->status == "complete") {
                // Complete cycles need UPDATE (cycle was already inserted on leg 1)
                success = db_.update_cycle(cycle.value());
                if (success) {
                    std::cout << "[ASYNC] ✓ Cycle completed in DB: " << cycle->id << std::endl;
                } else {
                    // If update fails (cycle doesn't exist), try insert
                    success = db_.insert_cycle(cycle.value());
                    if (success) {
                        std::cout << "[ASYNC] ✓ Cycle inserted to DB: " << cycle->id << std::endl;
                    }
                }
            } else {
                // New cycles (leg1_done) need INSERT
                success = db_.insert_cycle(cycle.value());
                if (success) {
                    std::cout << "[ASYNC] ✓ Cycle started in DB: " << cycle->id << std::endl;
                }
            }
            if (!success) {
                std::cerr << "[ASYNC] ✗ Failed to save cycle to DB: " << cycle->id << std::endl;
            }
        }
    }
    
    // Drain remaining trades and cycles on shutdown
    std::lock_guard<std::mutex> lock(mutex_);
    while (!trade_queue_.empty()) {
        auto trade = trade_queue_.front();
        trade_queue_.pop();
        db_.insert_trade(trade);
    }
    while (!cycle_queue_.empty()) {
        auto cycle = cycle_queue_.front();
        cycle_queue_.pop();
        db_.insert_cycle(cycle);
    }
}

} // namespace poly
