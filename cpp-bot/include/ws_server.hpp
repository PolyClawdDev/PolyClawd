#pragma once
#include <boost/beast/core.hpp>
#include <boost/beast/websocket.hpp>
#include <boost/asio/ip/tcp.hpp>
#include <memory>
#include <set>
#include <mutex>
#include <thread>
#include <queue>
#include <atomic>
#include <functional>

namespace beast = boost::beast;
namespace websocket = beast::websocket;
namespace net = boost::asio;
using tcp = boost::asio::ip::tcp;

namespace poly {

class WSSession : public std::enable_shared_from_this<WSSession> {
public:
    WSSession(tcp::socket socket, 
              std::function<void(std::shared_ptr<WSSession>)> on_connect,
              std::function<void(std::shared_ptr<WSSession>)> on_close);
    void run();
    void send(const std::string& msg);
private:
    void do_read();
    void do_write();
    websocket::stream<beast::tcp_stream> ws_;
    beast::flat_buffer buffer_;
    std::function<void(std::shared_ptr<WSSession>)> on_connect_;
    std::function<void(std::shared_ptr<WSSession>)> on_close_;
    std::queue<std::string> write_queue_;
    std::atomic<bool> is_writing_{false};
};

class WSServer {
public:
    explicit WSServer(unsigned short port);
    ~WSServer();
    void start();
    void stop();
    void broadcast(const std::string& msg);
private:
    void do_accept();
    void on_session_connect(std::shared_ptr<WSSession> session);
    void on_session_close(std::shared_ptr<WSSession> session);
    net::io_context ioc_;
    tcp::acceptor acceptor_;
    std::set<std::shared_ptr<WSSession>> sessions_;
    std::mutex sessions_mutex_;
    std::thread worker_;
    std::atomic<bool> running_{false};
    unsigned short port_;
};

extern std::unique_ptr<WSServer> g_ws_server;
extern std::unique_ptr<WSServer> g_orderbook_ws_server;

void start_ws_server(unsigned short port);
void start_orderbook_ws_server(unsigned short port);
void broadcast_status(const std::string& json);
void broadcast_orderbook(const std::string& json);

} // namespace poly
