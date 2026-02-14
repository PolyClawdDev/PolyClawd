#include "database.hpp"
#include <iostream>
#include <sstream>
#include <iomanip>

namespace poly {

// PQgetvalue() returns nullptr for SQL NULL; assigning to std::string causes
// "basic_string::_M_construct null not valid". Use these helpers everywhere.
static std::string pq_str(PGresult* res, int row, int col) {
    const char* p = PQgetvalue(res, row, col);
    return p ? std::string(p) : std::string();
}
static int pq_int(PGresult* res, int row, int col) {
    const char* p = PQgetvalue(res, row, col);
    if (!p) return 0;
    try { return std::stoi(p); } catch (...) { return 0; }
}
static long long pq_int64(PGresult* res, int row, int col) {
    const char* p = PQgetvalue(res, row, col);
    if (!p) return 0;
    try { return std::stoll(p); } catch (...) { return 0; }
}
static double pq_double(PGresult* res, int row, int col) {
    const char* p = PQgetvalue(res, row, col);
    if (!p) return 0.0;
    try { return std::stod(p); } catch (...) { return 0.0; }
}

Database::Database(const std::string& connection_string)
    : connection_string_(connection_string) {
}

Database::~Database() {
    disconnect();
}

Database::Database(Database&& other) noexcept
    : connection_string_(std::move(other.connection_string_))
    , conn_(other.conn_) {
    other.conn_ = nullptr;
}

Database& Database::operator=(Database&& other) noexcept {
    if (this != &other) {
        disconnect();
        connection_string_ = std::move(other.connection_string_);
        conn_ = other.conn_;
        other.conn_ = nullptr;
    }
    return *this;
}

bool Database::connect() {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    conn_ = PQconnectdb(connection_string_.c_str());
    
    if (PQstatus(conn_) != CONNECTION_OK) {
        std::cerr << "[DB] Connection failed: " << PQerrorMessage(conn_) << std::endl;
        PQfinish(conn_);
        conn_ = nullptr;
        return false;
    }
    
    std::cout << "[DB] Connected to PostgreSQL" << std::endl;
    return true;
}

void Database::disconnect() {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (conn_) {
        PQfinish(conn_);
        conn_ = nullptr;
        std::cout << "[DB] Disconnected" << std::endl;
    }
}

bool Database::check_connection() {
    // NOTE: This is a PRIVATE function called WITH lock already held
    // Don't lock here - caller holds the lock
    if (!conn_ || PQstatus(conn_) != CONNECTION_OK) {
        // Reconnect (but don't call connect() which has its own lock)
        conn_ = PQconnectdb(connection_string_.c_str());
        if (PQstatus(conn_) != CONNECTION_OK) {
            std::cerr << "[DB] Reconnect failed: " << PQerrorMessage(conn_) << std::endl;
            PQfinish(conn_);
            conn_ = nullptr;
            return false;
        }
    }
    return true;
}

bool Database::ensure_market_exists(const std::string& slug, const std::string& title) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return false;
    
    // Use INSERT ... ON CONFLICT DO NOTHING (upsert)
    std::ostringstream query;
    query << "INSERT INTO markets (id, slug, question, status, created_at, updated_at) "
          << "VALUES ("
          << "'" << slug << "', "  // Use slug as id
          << "'" << slug << "', "
          << "'" << (title.empty() ? slug : title) << "', "
          << "'live', "
          << "NOW(), NOW()) "
          << "ON CONFLICT (slug) DO NOTHING";
    
    // Execute inline to avoid double-locking
    PGresult* res = PQexec(conn_, query.str().c_str());
    bool success = (PQresultStatus(res) == PGRES_COMMAND_OK);
    if (!success) {
        std::cerr << "[DB] Query failed: " << PQerrorMessage(conn_) << std::endl;
        std::cerr << "[DB] Query: " << query.str() << std::endl;
    }
    PQclear(res);
    return success;
}

bool Database::insert_trade(const TradeRecord& trade) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return false;
    
    // Ensure market exists first (for foreign key) - inline to avoid double-locking
    std::ostringstream market_query;
    market_query << "INSERT INTO markets (id, slug, question, status, created_at, updated_at) "
                 << "VALUES ('" << trade.market_slug << "', '" << trade.market_slug << "', '" 
                 << trade.market_slug << "', 'live', NOW(), NOW()) ON CONFLICT (slug) DO NOTHING";
    PGresult* market_res = PQexec(conn_, market_query.str().c_str());
    PQclear(market_res);
    
    std::ostringstream query;
    query << "INSERT INTO trades (id, market_slug, leg, side, token_id, shares, price, cost, fee, cash_after, ts, cycle_id, pnl) "
          << "VALUES ("
          << "'" << trade.id << "', "
          << "'" << trade.market_slug << "', "
          << trade.leg << ", "
          << "'" << trade.side << "', "
          << "'" << trade.token_id << "', "
          << trade.shares << ", "
          << trade.price << ", "
          << trade.cost << ", "
          << trade.fee << ", "
          << "0, "  // cash_after placeholder
          << "to_timestamp(" << trade.timestamp << "), "
          << (!trade.cycle_id.has_value() || trade.cycle_id.value().empty() ? std::string("NULL") : (std::string("'") + trade.cycle_id.value() + "'")) << ", "
          << (trade.pnl.has_value() ? std::to_string(trade.pnl.value()) : "NULL") << ") "
          << "ON CONFLICT (id) DO UPDATE SET "
          << "pnl = COALESCE(EXCLUDED.pnl, trades.pnl), "
          << "cycle_id = COALESCE(EXCLUDED.cycle_id, trades.cycle_id)";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    bool success = (PQresultStatus(res) == PGRES_COMMAND_OK);
    if (!success) {
        std::cerr << "[DB] insert_trade failed: " << PQerrorMessage(conn_) << std::endl;
        std::cerr << "[DB] Query was: " << query.str() << std::endl;
    }
    PQclear(res);
    return success;
}

std::vector<TradeRecord> Database::get_trades(const std::string& market_slug) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    std::vector<TradeRecord> trades;
    
    if (!check_connection()) return trades;
    
    std::ostringstream query;
    query << "SELECT id, market_slug, leg, side, token_id, shares, price, cost, fee, "
          << "EXTRACT(EPOCH FROM timestamp) as timestamp "
          << "FROM trades WHERE market_slug = '" << market_slug << "' "
          << "ORDER BY timestamp DESC";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    
    if (PQresultStatus(res) == PGRES_TUPLES_OK) {
        int rows = PQntuples(res);
        
        for (int i = 0; i < rows; i++) {
            TradeRecord trade;
            trade.id = pq_str(res, i, 0);
            trade.market_slug = pq_str(res, i, 1);
            trade.leg = pq_int(res, i, 2);
            trade.side = pq_str(res, i, 3);
            trade.token_id = pq_str(res, i, 4);
            trade.shares = pq_double(res, i, 5);
            trade.price = pq_double(res, i, 6);
            trade.cost = pq_double(res, i, 7);
            trade.fee = pq_double(res, i, 8);
            trade.timestamp = pq_int64(res, i, 9);

            trades.push_back(trade);
        }
    }

    PQclear(res);
    return trades;
}

std::vector<TradeRecord> Database::get_all_trades(int limit, const std::string& market_prefix) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    std::vector<TradeRecord> trades;
    if (!check_connection()) return trades;
    
    std::ostringstream query;
    query << "SELECT id, market_slug, leg, side, token_id, shares, price, cost, fee, "
          << "EXTRACT(EPOCH FROM ts)::bigint as ts, cycle_id, pnl "
          << "FROM trades ";
    
    // Filter by market prefix if provided (e.g., "btc" or "eth")
    if (!market_prefix.empty()) {
        query << "WHERE market_slug LIKE '" << market_prefix << "%' ";
    }
    
    query << "ORDER BY ts DESC "
          << "LIMIT " << limit;
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    
    if (PQresultStatus(res) == PGRES_TUPLES_OK) {
        int rows = PQntuples(res);
        for (int i = 0; i < rows; i++) {
            TradeRecord trade;
            trade.id = pq_str(res, i, 0);
            trade.market_slug = pq_str(res, i, 1);
            trade.leg = pq_int(res, i, 2);
            trade.side = pq_str(res, i, 3);
            trade.token_id = pq_str(res, i, 4);
            trade.shares = pq_double(res, i, 5);
            trade.price = pq_double(res, i, 6);
            trade.cost = pq_double(res, i, 7);
            trade.fee = pq_double(res, i, 8);
            trade.timestamp = pq_int64(res, i, 9);

            // Handle optional fields (might be NULL)
            if (!PQgetisnull(res, i, 10)) {
                trade.cycle_id = pq_str(res, i, 10);
            }
            if (!PQgetisnull(res, i, 11)) {
                trade.pnl = pq_double(res, i, 11);
            }

            trades.push_back(trade);
        }
    }

    PQclear(res);
    return trades;
}

bool Database::insert_cycle(const CycleRecord& cycle) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return false;
    
    std::ostringstream query;
    query << "INSERT INTO cycles (id, market_slug, started_at, status) "
          << "VALUES ("
          << "'" << cycle.id << "', "
          << "'" << cycle.market_slug << "', "
          << "to_timestamp(" << cycle.started_at << "), "
          << "'" << cycle.status << "')";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    bool success = (PQresultStatus(res) == PGRES_COMMAND_OK);
    if (!success) {
        std::cerr << "[DB] insert_cycle failed: " << PQerrorMessage(conn_) << std::endl;
    }
    PQclear(res);
    return success;
}

bool Database::update_cycle(const CycleRecord& cycle) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return false;
    
    std::ostringstream query;
    query << "UPDATE cycles SET status = '" << cycle.status << "'";
    
    if (cycle.ended_at) {
        query << ", ended_at = to_timestamp(" << *cycle.ended_at << ")";
    }
    if (cycle.leg1_side) {
        query << ", leg1_side = '" << *cycle.leg1_side << "'";
    }
    if (cycle.leg1_price) {
        query << ", leg1_price = " << *cycle.leg1_price;
    }
    if (cycle.leg1_time) {
        query << ", leg1_time = to_timestamp(" << *cycle.leg1_time << ")";
    }
    if (cycle.leg1_shares) {
        query << ", leg1_shares = " << *cycle.leg1_shares;
    }
    if (cycle.leg2_side) {
        query << ", leg2_side = '" << *cycle.leg2_side << "'";
    }
    if (cycle.leg2_price) {
        query << ", leg2_price = " << *cycle.leg2_price;
    }
    if (cycle.leg2_time) {
        query << ", leg2_time = to_timestamp(" << *cycle.leg2_time << ")";
    }
    if (cycle.leg2_shares) {
        query << ", leg2_shares = " << *cycle.leg2_shares;
    }
    if (cycle.total_cost) {
        query << ", total_cost = " << *cycle.total_cost;
    }
    if (cycle.locked_in_profit) {
        query << ", locked_in_profit = " << *cycle.locked_in_profit;
    }
    if (cycle.locked_in_pct) {
        query << ", locked_in_pct = " << *cycle.locked_in_pct;
    }
    
    query << " WHERE id = '" << cycle.id << "'";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    bool success = (PQresultStatus(res) == PGRES_COMMAND_OK);
    if (!success) {
        std::cerr << "[DB] update_cycle failed: " << PQerrorMessage(conn_) << std::endl;
    }
    PQclear(res);
    return success;
}

std::optional<CycleRecord> Database::get_active_cycle() {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return std::nullopt;
    
    // Get the most recent cycle with status "leg1_done" (waiting for hedge)
    std::ostringstream query;
    query << "SELECT id, market_slug, EXTRACT(EPOCH FROM started_at)::bigint as started_at, "
          << "EXTRACT(EPOCH FROM ended_at)::bigint as ended_at, "
          << "leg1_side, leg1_price, EXTRACT(EPOCH FROM leg1_time)::bigint as leg1_time, leg1_shares, "
          << "leg2_side, leg2_price, EXTRACT(EPOCH FROM leg2_time)::bigint as leg2_time, leg2_shares, "
          << "total_cost, locked_in_profit, locked_in_pct, status "
          << "FROM cycles "
          << "WHERE status = 'leg1_done' "
          << "ORDER BY started_at DESC "
          << "LIMIT 1";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    
    if (PQresultStatus(res) == PGRES_TUPLES_OK && PQntuples(res) > 0) {
        CycleRecord cycle;
        cycle.id = pq_str(res, 0, 0);
        cycle.market_slug = pq_str(res, 0, 1);
        cycle.started_at = pq_int64(res, 0, 2);

        if (!PQgetisnull(res, 0, 3)) cycle.ended_at = pq_int64(res, 0, 3);
        if (!PQgetisnull(res, 0, 4)) cycle.leg1_side = pq_str(res, 0, 4);
        if (!PQgetisnull(res, 0, 5)) cycle.leg1_price = pq_double(res, 0, 5);
        if (!PQgetisnull(res, 0, 6)) cycle.leg1_time = pq_int64(res, 0, 6);
        if (!PQgetisnull(res, 0, 7)) cycle.leg1_shares = pq_double(res, 0, 7);
        if (!PQgetisnull(res, 0, 8)) cycle.leg2_side = pq_str(res, 0, 8);
        if (!PQgetisnull(res, 0, 9)) cycle.leg2_price = pq_double(res, 0, 9);
        if (!PQgetisnull(res, 0, 10)) cycle.leg2_time = pq_int64(res, 0, 10);
        if (!PQgetisnull(res, 0, 11)) cycle.leg2_shares = pq_double(res, 0, 11);
        if (!PQgetisnull(res, 0, 12)) cycle.total_cost = pq_double(res, 0, 12);
        if (!PQgetisnull(res, 0, 13)) cycle.locked_in_profit = pq_double(res, 0, 13);
        if (!PQgetisnull(res, 0, 14)) cycle.locked_in_pct = pq_double(res, 0, 14);
        cycle.status = pq_str(res, 0, 15);

        PQclear(res);
        return cycle;
    }
    
    PQclear(res);
    return std::nullopt;
}

std::optional<TradeRecord> Database::get_last_incomplete_position() {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return std::nullopt;
    
    // Find the most recent leg 1 trade that doesn't have a corresponding leg 2
    // in the same cycle (identified by market_slug and timestamp proximity)
    std::ostringstream query;
    query << "SELECT t.id, t.market_slug, t.leg, t.side, t.token_id, t.shares, t.price, t.cost, t.fee, "
          << "EXTRACT(EPOCH FROM t.ts)::bigint * 1000 as ts, t.cycle_id, t.pnl "
          << "FROM trades t "
          << "WHERE t.leg = 1 "
          << "AND NOT EXISTS ("
          << "  SELECT 1 FROM trades t2 "
          << "  WHERE t2.leg = 2 "
          << "  AND t2.market_slug = t.market_slug "
          << "  AND t2.ts > t.ts "
          << "  AND t2.ts < t.ts + interval '15 minutes'"  // Same 15-min window
          << ") "
          << "AND t.ts > NOW() - interval '30 minutes' "  // Only look at recent trades
          << "ORDER BY t.ts DESC "
          << "LIMIT 1";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    
    if (PQresultStatus(res) == PGRES_TUPLES_OK && PQntuples(res) > 0) {
        TradeRecord trade;
        trade.id = pq_str(res, 0, 0);
        trade.market_slug = pq_str(res, 0, 1);
        trade.leg = pq_int(res, 0, 2);
        trade.side = pq_str(res, 0, 3);
        trade.token_id = pq_str(res, 0, 4);
        trade.shares = pq_double(res, 0, 5);
        trade.price = pq_double(res, 0, 6);
        trade.cost = pq_double(res, 0, 7);
        trade.fee = pq_double(res, 0, 8);
        trade.timestamp = pq_int64(res, 0, 9);

        if (!PQgetisnull(res, 0, 10)) {
            trade.cycle_id = pq_str(res, 0, 10);
        }
        if (!PQgetisnull(res, 0, 11)) {
            trade.pnl = pq_double(res, 0, 11);
        }

        PQclear(res);
        std::cout << "[DB] Found incomplete position: " << trade.side << " x" << trade.shares
                  << " @ $" << trade.price << " in " << trade.market_slug << std::endl;
        return trade;
    }
    
    PQclear(res);
    return std::nullopt;
}

std::vector<CycleRecord> Database::get_all_cycles(int limit, const std::string& market_prefix) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    std::vector<CycleRecord> cycles;
    if (!check_connection()) return cycles;
    
    std::ostringstream query;
    query << "SELECT id, market_slug, EXTRACT(EPOCH FROM started_at)::bigint as started_at, "
          << "EXTRACT(EPOCH FROM ended_at)::bigint as ended_at, "
          << "leg1_side, leg1_price, EXTRACT(EPOCH FROM leg1_time)::bigint as leg1_time, leg1_shares, "
          << "leg2_side, leg2_price, EXTRACT(EPOCH FROM leg2_time)::bigint as leg2_time, leg2_shares, "
          << "total_cost, locked_in_profit, locked_in_pct, status "
          << "FROM cycles ";
    
    // Filter by market prefix if provided
    if (!market_prefix.empty()) {
        query << "WHERE market_slug LIKE '" << market_prefix << "%' ";
    }
    
    query << "ORDER BY started_at DESC "
          << "LIMIT " << limit;
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    
    if (PQresultStatus(res) == PGRES_TUPLES_OK) {
        int nrows = PQntuples(res);
        for (int i = 0; i < nrows; ++i) {
            CycleRecord cycle;
            cycle.id = pq_str(res, i, 0);
            cycle.market_slug = pq_str(res, i, 1);
            cycle.started_at = pq_int64(res, i, 2);

            if (!PQgetisnull(res, i, 3)) cycle.ended_at = pq_int64(res, i, 3);
            if (!PQgetisnull(res, i, 4)) cycle.leg1_side = pq_str(res, i, 4);
            if (!PQgetisnull(res, i, 5)) cycle.leg1_price = pq_double(res, i, 5);
            if (!PQgetisnull(res, i, 6)) cycle.leg1_time = pq_int64(res, i, 6);
            if (!PQgetisnull(res, i, 7)) cycle.leg1_shares = pq_double(res, i, 7);
            if (!PQgetisnull(res, i, 8)) cycle.leg2_side = pq_str(res, i, 8);
            if (!PQgetisnull(res, i, 9)) cycle.leg2_price = pq_double(res, i, 9);
            if (!PQgetisnull(res, i, 10)) cycle.leg2_time = pq_int64(res, i, 10);
            if (!PQgetisnull(res, i, 11)) cycle.leg2_shares = pq_double(res, i, 11);
            if (!PQgetisnull(res, i, 12)) cycle.total_cost = pq_double(res, i, 12);
            if (!PQgetisnull(res, i, 13)) cycle.locked_in_profit = pq_double(res, i, 13);
            if (!PQgetisnull(res, i, 14)) cycle.locked_in_pct = pq_double(res, i, 14);
            cycle.status = pq_str(res, i, 15);

            cycles.push_back(cycle);
        }
    }

    PQclear(res);
    return cycles;
}

bool Database::insert_price_snapshot(const PriceSnapshot& snapshot) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return false;
    
    std::ostringstream query;
    query << "INSERT INTO price_snapshots (id, market_slug, up_price, down_price, ts) "
          << "VALUES ("
          << "'" << snapshot.market_slug << "-" << snapshot.timestamp << "', "
          << "'" << snapshot.market_slug << "', "
          << snapshot.up_price << ", "
          << snapshot.down_price << ", "
          << "to_timestamp(" << snapshot.timestamp << "))";
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    bool success = (PQresultStatus(res) == PGRES_COMMAND_OK);
    if (!success) {
        std::cerr << "[DB] insert_price_snapshot failed: " << PQerrorMessage(conn_) << std::endl;
    }
    PQclear(res);
    return success;
}

std::vector<PriceSnapshot> Database::get_price_snapshots(const std::string& market_slug, int64_t since_timestamp, int limit) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    std::vector<PriceSnapshot> snapshots;
    if (!check_connection()) return snapshots;
    
    std::ostringstream query;
    query << "SELECT market_slug, EXTRACT(EPOCH FROM ts)::bigint as ts, up_price, down_price "
          << "FROM price_snapshots";
    
    bool has_where = false;
    if (!market_slug.empty()) {
        query << " WHERE market_slug = '" << market_slug << "'";
        has_where = true;
    }
    
    if (since_timestamp > 0) {
        query << (has_where ? " AND" : " WHERE") 
              << " EXTRACT(EPOCH FROM ts)::bigint >= " << since_timestamp;
        has_where = true;
    }
    
    query << " ORDER BY ts DESC LIMIT " << limit;
    
    PGresult* res = PQexec(conn_, query.str().c_str());
    
    if (PQresultStatus(res) == PGRES_TUPLES_OK) {
        int nrows = PQntuples(res);
        for (int i = 0; i < nrows; ++i) {
            PriceSnapshot snapshot;
            snapshot.market_slug = pq_str(res, i, 0);
            snapshot.timestamp = pq_int64(res, i, 1);
            snapshot.up_price = pq_double(res, i, 2);
            snapshot.down_price = pq_double(res, i, 3);
            snapshots.push_back(snapshot);
        }
    }

    PQclear(res);
    return snapshots;
}

bool Database::execute(const std::string& query) {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    if (!check_connection()) return false;
    
    PGresult* res = PQexec(conn_, query.c_str());
    ExecStatusType status = PQresultStatus(res);
    
    bool success = (status == PGRES_COMMAND_OK || status == PGRES_TUPLES_OK);
    
    if (!success) {
        std::cerr << "[DB] Query failed: " << PQerrorMessage(conn_) << std::endl;
        std::cerr << "[DB] Query: " << query << std::endl;
    }
    
    PQclear(res);
    return success;
}

// ============ ANALYTICS ============

HedgeMetrics Database::get_hedge_metrics() {
    std::lock_guard<std::mutex> lock(db_mutex_);
    
    HedgeMetrics metrics;
    
    if (!check_connection()) return metrics;
    
    // Query to get comprehensive cycle statistics
    const char* query = R"(
        SELECT 
            COUNT(*) FILTER (WHERE status IN ('leg1_done', 'complete')) as cycles_started,
            COUNT(*) FILTER (WHERE status = 'complete') as total_hedges,
            COUNT(*) FILTER (WHERE status = 'complete' AND locked_in_profit > 0) as winning_hedges,
            COUNT(*) FILTER (WHERE status = 'complete' AND locked_in_profit <= 0) as losing_hedges,
            COUNT(*) FILTER (WHERE status = 'leg1_done') as pending_hedges,
            COALESCE(SUM(locked_in_profit) FILTER (WHERE status = 'complete'), 0) as total_profit,
            COALESCE(AVG(locked_in_profit) FILTER (WHERE status = 'complete' AND locked_in_profit > 0), 0) as avg_winning,
            COALESCE(AVG(locked_in_profit) FILTER (WHERE status = 'complete' AND locked_in_profit <= 0), 0) as avg_losing,
            COALESCE(MAX(locked_in_profit) FILTER (WHERE status = 'complete'), 0) as best_hedge,
            COALESCE(MIN(locked_in_profit) FILTER (WHERE status = 'complete'), 0) as worst_hedge,
            COALESCE(AVG(EXTRACT(EPOCH FROM (ended_at - started_at))) FILTER (WHERE status = 'complete' AND ended_at IS NOT NULL), 0) as avg_time
        FROM cycles
    )";
    
    PGresult* res = PQexec(conn_, query);
    
    if (PQresultStatus(res) != PGRES_TUPLES_OK) {
        std::cerr << "[DB] Failed to fetch hedge metrics: " << PQerrorMessage(conn_) << std::endl;
        PQclear(res);
        return metrics;
    }
    
    if (PQntuples(res) > 0) {
        metrics.cycles_started = pq_int(res, 0, 0);
        metrics.total_hedges = pq_int(res, 0, 1);
        metrics.winning_hedges = pq_int(res, 0, 2);
        metrics.losing_hedges = pq_int(res, 0, 3);
        metrics.pending_hedges = pq_int(res, 0, 4);
        metrics.total_profit = pq_double(res, 0, 5);
        metrics.avg_winning_hedge = pq_double(res, 0, 6);
        metrics.avg_losing_hedge = pq_double(res, 0, 7);
        metrics.best_hedge = pq_double(res, 0, 8);
        metrics.worst_hedge = pq_double(res, 0, 9);
        metrics.avg_hedge_time_seconds = pq_double(res, 0, 10);
        
        // Calculate success rate
        if (metrics.cycles_started > 0) {
            metrics.success_rate = (double)metrics.total_hedges / metrics.cycles_started * 100.0;
        }
    }
    
    PQclear(res);
    
    std::cout << "[DB-ANALYTICS] Hedge Metrics - Cycles: " << metrics.cycles_started 
              << " | Hedges: " << metrics.total_hedges 
              << " | Success: " << std::fixed << std::setprecision(1) << metrics.success_rate << "%"
              << " | Profit: $" << std::setprecision(2) << metrics.total_profit << std::endl;
    
    return metrics;
}

} // namespace poly

