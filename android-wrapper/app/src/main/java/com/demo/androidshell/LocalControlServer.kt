package com.demo.androidshell

import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStream
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.Executors

class LocalControlServer(
    private val port: Int = 8080,
    private val onCommand: (String, String?) -> Unit,
    private val getStatusJson: () -> String
) {
    private var serverSocket: ServerSocket? = null
    @Volatile private var running = false
    private val executor = Executors.newCachedThreadPool()

    fun start() {
        if (running) return
        running = true
        executor.execute {
            try {
                serverSocket = ServerSocket(port)
                while (running) {
                    val client = serverSocket?.accept() ?: break
                    executor.execute { handleClient(client) }
                }
            } catch (_: Exception) {
            }
        }
    }

    fun stop() {
        running = false
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        executor.shutdownNow()
    }

    private fun handleClient(socket: Socket) {
        socket.use { s ->
            try {
                val reader = BufferedReader(InputStreamReader(s.getInputStream()))
                val requestLine = reader.readLine() ?: return
                val parts = requestLine.split(" ")
                if (parts.size < 2) return

                val path = parts[1].substringBefore("?")
                var contentLength = 0
                var line: String?
                while (true) {
                    line = reader.readLine()
                    if (line.isNullOrEmpty()) break
                    if (line.lowercase().startsWith("content-length:")) {
                        contentLength = line.substringAfter(":").trim().toIntOrNull() ?: 0
                    }
                }

                var body: String? = null
                if (contentLength > 0) {
                    val chars = CharArray(contentLength)
                    val read = reader.read(chars, 0, contentLength)
                    if (read > 0) body = String(chars, 0, read)
                }

                val responseBody = when (path) {
                    "/start" -> {
                        onCommand("start", body)
                        """{"ok":true,"action":"start"}"""
                    }
                    "/stop" -> {
                        onCommand("stop", body)
                        """{"ok":true,"action":"stop"}"""
                    }
                    "/lock" -> {
                        onCommand("lock", body)
                        """{"ok":true,"action":"lock"}"""
                    }
                    "/status" -> getStatusJson()
                    else -> """{"ok":false,"error":"unknown_endpoint"}"""
                }

                val status = if (path in listOf("/start", "/stop", "/lock", "/status")) "200 OK" else "404 Not Found"
                writeHttpResponse(s.getOutputStream(), status, responseBody)
            } catch (_: Exception) {
            }
        }
    }

    private fun writeHttpResponse(out: OutputStream, status: String, json: String) {
        val bytes = json.toByteArray(Charsets.UTF_8)
        val headers = buildString {
            append("HTTP/1.1 $status\r\n")
            append("Content-Type: application/json\r\n")
            append("Access-Control-Allow-Origin: *\r\n")
            append("Content-Length: ${bytes.size}\r\n")
            append("Connection: close\r\n\r\n")
        }
        out.write(headers.toByteArray(Charsets.UTF_8))
        out.write(bytes)
        out.flush()
    }
}
