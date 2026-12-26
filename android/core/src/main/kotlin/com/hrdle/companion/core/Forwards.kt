package com.hrdle.companion.core

import java.net.Socket
import java.nio.ByteBuffer
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import kotlin.concurrent.thread

object Frame {
    const val OPEN = 1
    const val DATA = 2
    const val FIN = 3
    const val RESET = 4
    const val WINDOW = 5

    fun encode(kind: Int, stream: Int, payload: ByteArray = ByteArray(0), length: Int = payload.size): ByteArray =
        ByteBuffer.allocate(5 + length).put(kind.toByte()).putInt(stream).put(payload, 0, length).array()
}

data class ForwardView(val id: String, val target: String, val connections: Int)

/**
 * The phone's half of a forward: TCP to the one approved address. The window
 * on each stream bounds what either side holds for the other.
 */
class Forwards(
    private val lan: LanProvider,
    private val send: (ByteArray) -> Unit,
    private val onClosed: (id: String, reason: String) -> Unit,
    private val clock: () -> Long = System::currentTimeMillis,
    private val minuteMs: Long = 60_000,
) {
    private class Forward(val id: String, val ip: String, val port: Int, val wifi: WifiLan, val idleMs: Long, @Volatile var lastUsed: Long)

    private val forwards = ConcurrentHashMap<String, Forward>()
    private val streams = ConcurrentHashMap<Int, Stream>()

    fun ids(): List<String> = forwards.keys.toList()

    fun list(): List<ForwardView> =
        forwards.values.map { f -> ForwardView(f.id, "${f.ip}:${f.port}", streams.values.count { it.forward === f }) }

    /** Tries the address once, so that an approval is not reported as working
     *  when nothing answers there. */
    fun open(id: String, ip: String, port: Int, idleMinutes: Int, wifi: WifiLan) {
        try {
            WifiSockets(lan, wifi, ip).connect(port, 5000).close()
        } catch (e: RouteException) {
            throw LanException("route-not-wifi", e.message!!)
        } catch (e: java.io.IOException) {
            throw LanException("connect-failed", "cannot connect to $ip:$port: ${e.message}")
        }
        if (forwards.size >= 4) throw LanException("busy", "too many forwards are open")
        forwards[id] = Forward(id, ip, port, wifi, idleMinutes * minuteMs, clock())
    }

    fun close(id: String, reason: String?) {
        val forward = forwards.remove(id) ?: return
        streams.values.filter { it.forward === forward }.forEach { it.kill(tell = false) }
        if (reason != null) onClosed(id, reason)
    }

    fun closeAll(reason: String) = ids().forEach { close(it, reason) }

    fun dropStreams() = streams.values.forEach { it.kill(tell = false) }

    fun closeIdle() {
        val now = clock()
        forwards.values.filter { now - it.lastUsed >= it.idleMs }.forEach { close(it.id, "idle") }
    }

    fun frame(bytes: ByteBuffer) {
        if (bytes.remaining() < 5) return
        val kind = bytes.get().toInt()
        val id = bytes.getInt()
        val payload = ByteArray(bytes.remaining()).also { bytes.get(it) }
        if (kind == Frame.OPEN) {
            val forward = forwards[String(payload)]
            if (forward == null || streams.size >= 32 || streams.containsKey(id)) return send(Frame.encode(Frame.RESET, id))
            streams[id] = Stream(id, forward).also { it.start() }
            return
        }
        val stream = streams[id] ?: return
        when (kind) {
            Frame.DATA -> stream.receive(payload)
            Frame.FIN -> stream.queue.add(END)
            Frame.WINDOW -> if (payload.size == 4) stream.grant(ByteBuffer.wrap(payload).getInt())
            Frame.RESET -> stream.kill(tell = false)
        }
    }

    private inner class Stream(val id: Int, val forward: Forward) {
        val queue = LinkedBlockingQueue<ByteArray>()
        private val lock = Object()
        private var credit = WINDOW
        private var allowance = WINDOW
        private var dead = false
        private var halves = 2
        private var socket: Socket? = null

        fun start() {
            thread(name = "forward-$id", isDaemon = true) {
                val s = try {
                    WifiSockets(lan, forward.wifi, forward.ip).connect(forward.port, 10_000)
                } catch (_: java.io.IOException) {
                    return@thread kill(tell = true)
                }
                synchronized(lock) {
                    if (dead) return@thread s.close()
                    socket = s
                }
                runCatching { s.tcpNoDelay = true }
                thread(name = "forward-$id-out", isDaemon = true) { guard { toDevice(s) } }
                guard { fromDevice(s) }
            }
        }

        private fun guard(work: () -> Unit) {
            try {
                work()
            } catch (_: Exception) {
                kill(tell = true)
            }
        }

        fun receive(payload: ByteArray) {
            val fits = synchronized(lock) { (allowance >= payload.size).also { if (it) allowance -= payload.size } }
            if (!fits) return kill(tell = true)
            forward.lastUsed = clock()
            queue.add(payload)
        }

        fun grant(bytes: Int) = synchronized(lock) {
            if (bytes > 0) credit = (credit.toLong() + bytes).coerceAtMost(WINDOW.toLong()).toInt()
            lock.notifyAll()
        }

        private fun toDevice(s: Socket) {
            val out = s.getOutputStream()
            while (true) {
                val next = queue.take()
                if (next === END) break
                if (synchronized(lock) { dead }) return
                out.write(next)
                synchronized(lock) { allowance += next.size }
                send(Frame.encode(Frame.WINDOW, id, ByteBuffer.allocate(4).putInt(next.size).array()))
            }
            s.shutdownOutput()
            half()
        }

        private fun fromDevice(s: Socket) {
            val input = s.getInputStream()
            val buffer = ByteArray(32 * 1024)
            while (true) {
                val room = synchronized(lock) {
                    while (credit == 0 && !dead) lock.wait()
                    if (dead) return
                    minOf(credit, buffer.size)
                }
                val n = input.read(buffer, 0, room)
                if (n < 0) break
                synchronized(lock) { credit -= n }
                forward.lastUsed = clock()
                send(Frame.encode(Frame.DATA, id, buffer, n))
            }
            send(Frame.encode(Frame.FIN, id))
            half()
        }

        private fun half() {
            if (synchronized(lock) { --halves } == 0) kill(tell = false)
        }

        fun kill(tell: Boolean) {
            synchronized(lock) {
                if (dead) return
                dead = true
                lock.notifyAll()
            }
            streams.remove(id, this)
            queue.add(END)
            runCatching { socket?.close() }
            if (tell) send(Frame.encode(Frame.RESET, id))
        }
    }

    private companion object {
        const val WINDOW = 256 * 1024
        val END = ByteArray(0)
    }
}
