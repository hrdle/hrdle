package com.hrdle.companion.core

import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.decodeBase64
import okio.ByteString.Companion.toByteString
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

const val LAN_PROTOCOL = 1

data class LogEntry(val at: Long, val what: String, val outcome: String)

/**
 * The connection to the server and everything asked over it.
 *
 * Lives from the relay being switched on until it is switched off. A lost
 * connection is retried and nothing asked before it is carried over, except
 * forwards, which wait two minutes for it.
 */
class Relay(
    private val serverUrl: String,
    private val token: String,
    private val appVersion: String,
    private val lan: LanProvider,
    private val activities: ActivityProvider,
    val approvals: Approvals,
    private val positions: PositionProvider,
    private val speaker: SpeakerProvider,
    private val alerts: AlertProvider,
    private val onChange: () -> Unit = {},
    /** Keep the processor on for this long. Each call replaces the last. */
    private val stayAwake: (ms: Long) -> Unit = {},
    private val client: OkHttpClient = OkHttpClient.Builder().pingInterval(45, TimeUnit.SECONDS).build(),
) {
    enum class State { CONNECTING, CONNECTED, UNPAIRED, OUTDATED, STOPPED }

    @Volatile
    var state = State.CONNECTING
        private set

    private val timer = Executors.newSingleThreadScheduledExecutor { Thread(it, "relay-timer").apply { isDaemon = true } }
    private val workers = Executors.newCachedThreadPool { Thread(it, "relay-worker").apply { isDaemon = true } }
    private val calls = ConcurrentHashMap<String, Call>()
    private val cancelled = ConcurrentHashMap.newKeySet<String>()
    private val log = ArrayDeque<LogEntry>()
    private val serving = AtomicInteger()
    private var awakeAt = 0L
    private val discovery = Discovery(lan)
    private val http = HttpSender(lan)
    private val forwards = Forwards(lan, ::sendFrame, { id, reason ->
        post(JSONObject().put("type", "forward-close").put("forwardId", id).put("reason", reason))
        note("forward", reason)
    })

    @Volatile
    private var socket: WebSocket? = null
    private var attempts = 0
    private var retry: ScheduledFuture<*>? = null
    private var grace: ScheduledFuture<*>? = null
    private var wifiId: String? = lan.current()?.id

    fun start() {
        timer.scheduleWithFixedDelay({ runCatching { forwards.closeIdle() } }, 10, 10, TimeUnit.SECONDS)
        timer.execute(::connect)
    }

    fun stop() {
        state = State.STOPPED
        approvals.forget()
        cancelCalls()
        forwards.closeAll("switched off")
        socket?.close(1000, "switched off")
        socket = null
        timer.shutdownNow()
        workers.shutdown()
        client.dispatcher.executorService.shutdown()
        onChange()
    }

    fun wifi(): WifiLan? = lan.current()

    fun openForwards(): List<ForwardView> = forwards.list()

    fun closeForward(id: String) {
        workers.execute { forwards.close(id, "closed on the phone") }
    }

    fun recent(): List<LogEntry> = synchronized(log) { log.toList() }

    /** Something about the phone's networks changed. */
    fun networkChanged() = onTimer {
        val now = lan.current()?.id
        if (now != wifiId) {
            wifiId = now
            approvals.forget()
            cancelCalls()
            forwards.closeAll("the Wi-Fi changed")
        }
        if (state == State.CONNECTING) {
            attempts = 0
            retry?.cancel(false)
            connect()
        }
        onChange()
    }

    private fun onTimer(work: () -> Unit) {
        runCatching { timer.execute { runCatching(work) } }
    }

    private fun connect() {
        if (state == State.STOPPED) return
        socket?.cancel()
        val request = Request.Builder()
            .url(serverUrl.trimEnd('/').replaceFirst("https://", "wss://") + "/ws/lan")
            .header("Authorization", "Bearer $token")
            .build()
        socket = client.newWebSocket(request, Listener())
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = onTimer {
            if (webSocket !== socket) return@onTimer
            attempts = 0
            grace?.cancel(false)
            webSocket.send(
                JSONObject().put("type", "hello").put("protocol", LAN_PROTOCOL).put("appVersion", appVersion)
                    .put("forwards", JSONArray(forwards.ids())).toString(),
            )
            state = State.CONNECTED
            onChange()
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket === socket) runCatching { handle(JSONObject(text)) }
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (webSocket !== socket) return
            val now = System.nanoTime() / 1_000_000
            if (serving.get() == 0 && now - awakeAt > 5_000) {
                awakeAt = now
                stayAwake(10_000)
            }
            forwards.frame(bytes.asByteBuffer())
        }

        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
            lost(webSocket, code)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = lost(webSocket, response?.code ?: 0)
    }

    private fun lost(from: WebSocket, code: Int) = onTimer {
        if (from !== socket || state == State.STOPPED) return@onTimer
        socket = null
        approvals.cancelAll()
        cancelCalls()
        forwards.dropStreams()
        state = when (code) {
            401, 4001 -> State.UNPAIRED
            4002 -> State.OUTDATED
            else -> State.CONNECTING
        }
        if (state == State.CONNECTING) {
            if (grace?.isDone != false) {
                grace = timer.schedule({ forwards.closeAll("the server stayed away") }, 120, TimeUnit.SECONDS)
            }
            retry = timer.schedule(::connect, minOf(60L, 1L shl attempts.coerceAtMost(6)), TimeUnit.SECONDS)
            attempts++
        } else {
            approvals.forget()
            forwards.closeAll("not paired")
        }
        onChange()
    }

    private fun cancelCalls() {
        calls.values.forEach { it.cancel() }
    }

    private fun handle(m: JSONObject) {
        when (m.optString("type")) {
            "request" -> socket.let { asker ->
                // Before the hand-over: a sleeping phone was woken by this
                // message alone.
                serving.incrementAndGet()
                stayAwake(130_000)
                workers.execute {
                    try {
                        serve(m, asker)
                    } finally {
                        if (serving.decrementAndGet() == 0) stayAwake(5_000)
                    }
                }
            }
            "cancel" -> m.getString("id").let { id ->
                cancelled += id
                timer.schedule({ cancelled -= id }, 5, TimeUnit.MINUTES)
                approvals.cancel(id)
                calls[id]?.cancel()
            }
            "forward-close" -> m.getString("forwardId").let { id -> workers.execute { forwards.close(id, null) } }
        }
    }

    private fun serve(m: JSONObject, asker: WebSocket?) {
        val id = m.optString("id")
        val p = m.optJSONObject("params") ?: JSONObject()
        val op = m.optString("op")
        val what = when (op) {
            "http" -> "${p.optString("method")} ${p.optString("url")}"
            "forward" -> "forward ${p.optString("host")}:${p.optInt("port")}"
            // Not the text itself, which would stay on the screen.
            "speaker" -> "speaker ${p.optString("action")} ${p.optString("title")}".trim()
            else -> op
        }
        val reply = JSONObject().put("type", "result").put("id", id)
        val outcome = try {
            val value = when (op) {
                "info" -> info()
                "scan" -> scan(p)
                "activity" -> activity(p)
                "location" -> location(p)
                "speaker" -> speaker.handle(SpeakerAsk.of(p), p.optLong("timeoutMs", 15_000).coerceIn(1000, 60_000)).toJson()
                "alert" -> alerts.show(AlertAsk.of(p), p.optLong("timeoutMs", 5_000).coerceIn(1000, 15_000)).toJson()
                "http" -> http(id, p)
                "forward" -> forward(id, p)
                else -> throw LanException("invalid", "this app does not know $op")
            }
            reply.put("value", value)
            if (op == "http") value.getInt("status").toString() else "ok"
        } catch (e: LanException) {
            reply.put("error", error(e.code, e.message))
            e.code
        } catch (e: Exception) {
            reply.put("error", error("failed", e.message ?: e.javaClass.simpleName))
            "failed"
        }
        note(visible(what).take(300), outcome)
        // OkHttp drops a connection with 16 MB waiting, and four full answers are more.
        while (asker != null && asker === socket && asker.queueSize() > 4 * 1024 * 1024) Thread.sleep(20)
        if (asker === socket) asker?.send(reply.toString())
    }

    private fun error(code: String, message: String?) =
        JSONObject().put("code", code).put("message", message.orEmpty().take(1000))

    private fun needWifi(): WifiLan = lan.current() ?: throw LanException("no-wifi", "the phone is not on Wi-Fi")

    private fun info(): JSONObject {
        val w = lan.current() ?: return JSONObject().put("wifi", JSONObject.NULL)
        val wifi = JSONObject().put("ssid", w.ssid ?: JSONObject.NULL)
        if (w.ssid == null && w.ssidReason != null) wifi.put("ssidReason", w.ssidReason)
        wifi.put("address", w.address).put("prefixLength", w.prefixLength).put("gateway", w.gateway ?: JSONObject.NULL)
        return JSONObject().put("wifi", wifi)
    }

    private fun scan(p: JSONObject): JSONObject {
        val devices = JSONArray()
        for (d in discovery.scan(needWifi(), p.getLong("durationMs").coerceIn(1000, 15_000))) {
            val services = JSONArray()
            d.services.forEach { services.put(JSONObject().put("type", it.type).put("name", it.name).put("port", it.port)) }
            val ssdp = JSONArray()
            d.ssdp.forEach { ssdp.put(JSONObject().put("type", it.type).put("server", it.server).put("location", it.location)) }
            devices.put(JSONObject().put("ip", d.ip).put("names", JSONArray(d.names)).put("services", services).put("ssdp", ssdp))
        }
        return JSONObject().put("devices", devices)
    }

    private fun activity(p: JSONObject): JSONObject =
        activities.read(p.getLong("timeoutMs").coerceIn(1000, 15_000), p.optLong("accelMs").coerceIn(0, 30_000)).toJson()

    private fun location(p: JSONObject): JSONObject {
        val found = positions.find(p.getLong("timeoutMs").coerceIn(1000, 15_000))
        val value = JSONObject().put("latitude", found.latitude).put("longitude", found.longitude).put("capturedAt", found.at)
        found.accuracy?.let { value.put("accuracy", it) }
        found.speed?.let { value.put("speed", it) }
        return value
    }

    private fun http(id: String, p: JSONObject): JSONObject {
        val rows = p.optJSONArray("headers") ?: JSONArray()
        val body = if (p.has("body")) {
            p.getString("body").decodeBase64()?.toByteArray() ?: throw LanException("invalid", "the body is not base64")
        } else null
        val ask = HttpAsk.of(
            p.getString("method"), p.getString("url"),
            (0 until rows.length()).map { rows.getJSONArray(it).let { r -> r.getString(0) to r.getString(1) } },
            body, p.optLong("timeoutMs", 10_000), p.optBoolean("insecure"),
        )
        val wifi = needWifi()
        val ip = locate(ask.url.host, wifi)
        approve(
            wifi,
            Approval(
                id, if (ask.reads) Approval.Kind.FIRST_GET else Approval.Kind.CHANGE, "${ask.method} ${ask.url}", ip, ask.url.port,
                wifi.ssid, ask.headers, describeBody(ask.body ?: ByteArray(0)), ask.insecure,
            ),
        )
        val answer = try {
            http.send(ask, ip, wifi) {
                calls[id] = it
                if (id in cancelled) it.cancel()
            }
        } finally {
            calls.remove(id)
        }
        val headers = JSONArray()
        answer.headers.forEach { headers.put(JSONArray(listOf(it.first, it.second))) }
        return JSONObject().put("status", answer.status).put("statusText", answer.statusText).put("ip", ip)
            .put("headers", headers).put("body", answer.body.toByteString().base64()).put("truncated", answer.truncated)
    }

    private fun forward(id: String, p: JSONObject): JSONObject {
        val host = p.getString("host")
        val port = p.getInt("port")
        val idle = p.getInt("idleMinutes").coerceIn(1, 60)
        if (port !in 1..65535) throw LanException("invalid", "not a port")
        if (!LanPolicy.isPrivate(host) && !LanPolicy.isLocalName(host)) {
            throw LanException("address-not-allowed", "only private IPv4 addresses and .local names are reached")
        }
        val wifi = needWifi()
        val ip = locate(host, wifi)
        val forwardId = p.getString("forwardId")
        approve(wifi, Approval(id, Approval.Kind.FORWARD, "$host:$port", ip, port, wifi.ssid, idleMinutes = idle))
        forwards.open(forwardId, ip, port, idle, wifi)
        if (id in cancelled || lan.current()?.id != wifi.id || state != State.CONNECTED) {
            forwards.close(forwardId, null)
            throw LanException("failed", "cancelled")
        }
        onChange()
        return JSONObject().put("ip", ip)
    }

    private fun locate(host: String, wifi: WifiLan): String {
        val ip = if (LanPolicy.isLocalName(host)) discovery.resolve(host, wifi) else host
        if (!LanPolicy.allowed(ip, wifi)) throw LanException("address-not-allowed", "$ip is not a device on the Wi-Fi")
        return ip
    }

    private fun approve(wifi: WifiLan, approval: Approval) {
        if (approval.id in cancelled) throw LanException("failed", "cancelled")
        approvals.require(approval) {
            // Either may have happened just before there was anything to cancel.
            if (approval.id in cancelled || lan.current()?.id != wifi.id) approvals.cancel(approval.id)
            post(JSONObject().put("type", "awaiting-approval").put("id", approval.id))
        }
        // The yes was about a device on that Wi-Fi.
        if (lan.current()?.id != wifi.id) throw LanException("no-wifi", "the Wi-Fi changed while waiting for approval")
        if (approval.id in cancelled) throw LanException("failed", "cancelled")
    }

    private fun post(message: JSONObject) {
        socket?.send(message.toString())
    }

    private fun sendFrame(bytes: ByteArray) {
        socket?.send(bytes.toByteString())
    }

    private fun note(what: String, outcome: String) {
        synchronized(log) {
            log.addFirst(LogEntry(System.currentTimeMillis(), what, outcome))
            while (log.size > 50) log.removeLast()
        }
        onChange()
    }
}
