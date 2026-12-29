package com.hrdle.companion.core

import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import okio.Buffer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.nio.ByteBuffer
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

private class FixedLan(@Volatile var wifi: WifiLan?) : LanProvider {
    override fun current() = wifi
}

/** Loopback stands in for the Wi-Fi: 127.0.0.1 is the phone, 127.0.0.2 a device. */
private val LOOP = HOME.copy(address = "127.0.0.1", prefixLength = 8)
private const val DEVICE = "127.0.0.2"

class HttpSenderTest {
    private val device = MockWebServer().apply { start(InetAddress.getByName(DEVICE), 0) }
    private val sender = HttpSender(FixedLan(LOOP), maxBody = 1000)
    private fun ask(method: String = "GET", body: ByteArray? = null, timeoutMs: Long = 1000) =
        HttpAsk.of(method, "http://192.168.1.10:${device.port}/x", listOf("X-Key" to "1"), body, timeoutMs, false)

    @After
    fun close() = device.shutdown()

    @Test
    fun `sends what was asked to the address that was checked`() {
        device.enqueue(MockResponse().setBody("ok").addHeader("X-A", "b"))
        val a = sender.send(ask("POST", "hi".toByteArray()), DEVICE, LOOP)
        assertEquals("200 ok", "${a.status} ${String(a.body)}")
        val got = device.takeRequest()
        assertEquals("POST /x HTTP/1.1 hi 1", "${got.requestLine} ${got.body.readUtf8()} ${got.getHeader("X-Key")}")
        assertEquals("192.168.1.10:${device.port}", got.getHeader("Host"))
    }

    @Test
    fun `follows no redirect and cuts a long answer`() {
        device.enqueue(MockResponse().setResponseCode(302).addHeader("Location", "http://example.com/").setBody("x".repeat(5000)))
        val a = sender.send(ask(), DEVICE, LOOP)
        assertEquals(302, a.status)
        assertEquals(1000, a.body.size)
        assertTrue(a.truncated)
    }

    @Test
    fun `never sends a change twice`() {
        for (method in listOf("POST", "DELETE")) {
            device.enqueue(MockResponse().setResponseCode(503).addHeader("Retry-After", "0"))
            assertEquals(503, sender.send(ask(method), DEVICE, LOOP).status)
        }
        assertEquals(2, device.requestCount)
        device.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
        assertEquals("unknown-outcome", codeOf { sender.send(ask("POST"), DEVICE, LOOP) })
        assertEquals(3, device.requestCount)
    }

    @Test
    fun `tells a slow device from a lost change`() {
        repeat(2) { device.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)) }
        assertEquals("timeout", codeOf { sender.send(ask(timeoutMs = 200), DEVICE, LOOP) })
        assertEquals("unknown-outcome", codeOf { sender.send(ask("PUT", timeoutMs = 200), DEVICE, LOOP) })
    }

    @Test
    fun `sends nothing when the route is not the Wi-Fi`() {
        assertEquals("route-not-wifi", codeOf { sender.send(ask("POST"), DEVICE, HOME) })
        assertEquals(0, device.requestCount)
    }

    @Test
    fun `takes a self-signed certificate only when told to`() {
        val certificate = HeldCertificate.Builder().commonName("device").build()
        device.useHttps(HandshakeCertificates.Builder().heldCertificate(certificate).build().sslSocketFactory(), false)
        device.enqueue(MockResponse().setBody("ok"))
        fun ask(insecure: Boolean) =
            HttpAsk.of("POST", "https://192.168.1.10:${device.port}/", emptyList(), null, 2000, insecure)
        assertEquals("connect-failed", codeOf { sender.send(ask(false), DEVICE, LOOP) })
        assertEquals(200, sender.send(ask(true), DEVICE, LOOP).status)
    }

    @Test
    fun `nobody there is a failed connection, a change included`() {
        val port = ServerSocket(0).use { it.localPort }
        val ask = HttpAsk.of("POST", "http://192.168.1.10:$port/", emptyList(), null, 500, false)
        assertEquals("connect-failed", codeOf { sender.send(ask, DEVICE, LOOP) })
    }
}

class ForwardsTest {
    private val echo = ServerSocket(0, 50, InetAddress.getByName(DEVICE))
    private val frames = LinkedBlockingQueue<ByteBuffer>()
    private val closed = LinkedBlockingQueue<String>()
    private var now = 0L
    private val forwards = Forwards(FixedLan(LOOP), { frames.add(ByteBuffer.wrap(it)) }, { id, why -> closed.add("$id $why") }, { now })

    init {
        thread(isDaemon = true) {
            while (true) {
                val s = runCatching { echo.accept() }.getOrNull() ?: break
                thread(isDaemon = true) { runCatching { s.getInputStream().copyTo(s.getOutputStream()); s.close() } }
            }
        }
    }

    @After
    fun close() = echo.close()

    private fun say(kind: Int, stream: Int, payload: ByteArray = ByteArray(0)) =
        forwards.frame(ByteBuffer.wrap(Frame.encode(kind, stream, payload)))

    @Test
    fun `carries megabytes both ways intact, inside the window`() {
        forwards.open("f", DEVICE, echo.localPort, 10, LOOP)
        say(Frame.OPEN, 7, "f".toByteArray())
        val sent = ByteArray(3_000_000) { (it * 31 / 7).toByte() }
        val got = Buffer()
        var offset = 0
        var credit = 256 * 1024
        var unacked = 0
        var finished = false
        while (!finished) {
            while (offset < sent.size && credit > 0) {
                val n = minOf(32 * 1024, credit, sent.size - offset)
                say(Frame.DATA, 7, sent.copyOfRange(offset, offset + n))
                offset += n
                credit -= n
                if (offset == sent.size) say(Frame.FIN, 7)
            }
            val f = frames.poll(5, TimeUnit.SECONDS) ?: throw AssertionError("stalled at $offset sent, ${got.size} back")
            val kind = f.get().toInt()
            assertEquals(7, f.getInt())
            when (kind) {
                Frame.WINDOW -> credit += f.getInt()
                Frame.DATA -> {
                    unacked += f.remaining()
                    assertTrue(unacked <= 256 * 1024)
                    val n = f.remaining()
                    got.write(f)
                    say(Frame.WINDOW, 7, ByteBuffer.allocate(4).putInt(n).array())
                    unacked -= n
                }
                Frame.FIN -> finished = true
                else -> throw AssertionError("frame $kind")
            }
        }
        assertArrayEquals(sent, got.readByteArray())
    }

    @Test
    fun `opens only what was approved, and only while something answers there`() {
        say(Frame.OPEN, 1, "nope".toByteArray())
        assertEquals(Frame.RESET, frames.poll(1, TimeUnit.SECONDS)!!.get().toInt())
        val port = ServerSocket(0).use { it.localPort }
        assertEquals("connect-failed", codeOf { forwards.open("g", DEVICE, port, 10, LOOP) })
        assertEquals("route-not-wifi", codeOf { forwards.open("g", DEVICE, echo.localPort, 10, HOME) })
        assertEquals(emptyList<String>(), forwards.ids())
    }

    @Test
    fun `closes when nothing passes`() {
        forwards.open("f", DEVICE, echo.localPort, 10, LOOP)
        now = 599_999
        forwards.closeIdle()
        assertEquals(listOf("f"), forwards.ids())
        now = 600_000
        forwards.closeIdle()
        assertEquals("f idle", closed.poll())
    }
}

class RelayTest {
    private val server = MockWebServer()
    private val said = LinkedBlockingQueue<JSONObject>()
    private val sockets = LinkedBlockingQueue<WebSocket>()
    private val lan = FixedLan(HOME)
    private val approvals = Approvals(timeoutMs = 5000)
    private var positions = PositionProvider { Position(12.5, -45.25, 8.5, 1_700_000_000_000, 1.5) }
    private var activities = ActivityProvider { _, accelMs ->
        ActivityReading(
            MovementHistory().plus(MovementChange(Movement.WALKING, 1_700_000_000_000)).plus(MovementChange(Movement.VEHICLE, 1_700_000_600_000)),
            MovementGuess(Movement.VEHICLE, 87),
            if (accelMs == 5000L) Shaking(250, 5000, 9.75, 0.5, 1.5) else null,
        )
    }
    private val relay by lazy { Relay(server.url("/").toString(), "secret", "0.1.0", lan, { t, a -> activities.read(t, a) }, approvals, { positions.find(it) }, { ask, _ -> speaker.handle(ask, 0) }, { ask, _ -> alerts.show(ask, 0) }) }
    private val asked = LinkedBlockingQueue<SpeakerAsk>()
    private var speaker = SpeakerProvider { ask, _ ->
        asked.add(ask)
        SpeakerState(SpeakerState.Phase.PLAYING, "morning.mp3", false, 1500, 60_000, 40, false)
    }

    private val alerted = LinkedBlockingQueue<AlertAsk>()
    private var alerts = AlertProvider { ask, _ ->
        alerted.add(ask)
        AlertShown(listOf(AlertShown.Muted.DND))
    }

    private fun accept() = server.enqueue(
        MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) { sockets.add(webSocket) }
            override fun onMessage(webSocket: WebSocket, text: String) { said.add(JSONObject(text)) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, null) }
        }),
    )
    private fun next(type: String): JSONObject {
        while (true) {
            val m = said.poll(5, TimeUnit.SECONDS) ?: throw AssertionError("no $type")
            if (m.getString("type") == type) return m
        }
    }
    private fun sample(id: String): String {
        val all = fixtures.getJSONArray("serverMessages")
        return (0 until all.length()).map { all.getJSONObject(it) }.first { it.optString("id") == id }.toString()
    }

    @After
    fun close() {
        relay.stop()
        server.shutdown()
    }

    @Test
    fun `answers the shared samples`() {
        accept()
        relay.start()
        assertEquals("Bearer secret", server.takeRequest().getHeader("Authorization"))
        assertEquals("0.1.0", next("hello").getString("appVersion"))
        val socket = sockets.take()
        socket.send(sample("r1"))
        assertTrue(fixtures.getJSONObject("infoResult").similar(next("result").getJSONObject("value")))
        socket.send(sample("r3"))
        next("awaiting-approval")
        while (approvals.pending().isEmpty()) Thread.sleep(1)
        val shown = approvals.pending().single()
        assertEquals("POST http://192.168.1.10/api {\"on\":true}", "${shown.target} ${shown.body}")
        approvals.answer("r3", false)
        assertTrue(fixtures.getJSONArray("appMessages").getJSONObject(2).similar(next("result")))
        socket.send(sample("r4"))
        next("awaiting-approval")
        lan.wifi = HOME.copy(id = "w2")
        relay.networkChanged()
        assertEquals("failed", next("result").getJSONObject("error").getString("code"))
    }

    @Test
    fun `gives the location when asked, or the reason it does not`() {
        accept()
        relay.start()
        next("hello")
        val socket = sockets.take()
        socket.send(sample("r5"))
        assertTrue(fixtures.getJSONObject("locationResult").similar(next("result").getJSONObject("value")))
        assertEquals("location ok", relay.recent().first().let { "${it.what} ${it.outcome}" })
        lan.wifi = null
        positions = PositionProvider { throw LanException("location-off", "off") }
        socket.send(sample("r5"))
        assertEquals("location-off", next("result").getJSONObject("error").getString("code"))
    }

    @Test
    fun `gives the activity when asked, or the reason it does not`() {
        accept()
        relay.start()
        next("hello")
        val socket = sockets.take()
        socket.send(sample("r10"))
        assertTrue(fixtures.getJSONObject("activityResult").similar(next("result").getJSONObject("value")))
        assertEquals("activity ok", relay.recent().first().let { "${it.what} ${it.outcome}" })
        activities = ActivityProvider { _, _ -> throw LanException("activity-off", "off") }
        socket.send(sample("r10"))
        assertEquals("activity-off", next("result").getJSONObject("error").getString("code"))
    }

    @Test
    fun `plays what the server holds, and says why it does not`() {
        accept()
        relay.start()
        next("hello")
        val socket = sockets.take()
        socket.send(sample("r6"))
        assertTrue(fixtures.getJSONObject("speakerResult").similar(next("result").getJSONObject("value")))
        listOf("r7", "r8", "r9").forEach {
            socket.send(sample(it))
            next("result")
        }
        assertEquals(
            listOf(
                SpeakerAsk.Play("6f0f7f0e-3b0a-4c53-9d0f-0b8f4f1f2a11", "morning.mp3", false),
                SpeakerAsk.Say("Build finished", "en-US"), SpeakerAsk.Volume(40), SpeakerAsk.Pause,
            ),
            asked.toList(),
        )
        assertEquals(listOf("speaker pause", "speaker volume", "speaker say", "speaker play morning.mp3"), relay.recent().map { it.what })
        speaker = SpeakerProvider { _, _ -> throw LanException("speaker-off", "off") }
        socket.send(sample("r9"))
        assertEquals("speaker-off", next("result").getJSONObject("error").getString("code"))
    }

    @Test
    fun `shows an alert without keeping its words, or says why it does not`() {
        accept()
        relay.start()
        next("hello")
        val socket = sockets.take()
        socket.send(sample("r11"))
        assertTrue(fixtures.getJSONObject("alertResult").similar(next("result").getJSONObject("value")))
        assertEquals(AlertAsk("Train", "5 minutes to go"), alerted.poll())
        assertEquals("alert ok", relay.recent().first().let { "${it.what} ${it.outcome}" })
        alerts = AlertProvider { _, _ -> throw LanException("alert-denied", "no") }
        socket.send(sample("r11"))
        assertEquals("alert-denied", next("result").getJSONObject("error").getString("code"))
        assertEquals("invalid", codeOf { AlertAsk.of(JSONObject().put("text", " ")) })
        assertEquals(null, AlertAsk.of(JSONObject().put("text", "x")).title)
    }

    @Test
    fun `takes an id for audio, never an address`() {
        for (audio in listOf("http://192.168.1.10/on", "../../api/sessions", "")) {
            assertEquals("invalid", codeOf { SpeakerAsk.of(JSONObject().put("action", "play").put("audio", audio)) })
        }
        assertEquals("invalid", codeOf { SpeakerAsk.of(JSONObject().put("action", "say").put("text", "x".repeat(4001))) })
        assertEquals("invalid", codeOf { SpeakerAsk.of(JSONObject().put("action", "record")) })
        assertEquals("https://a.ts.net:5924/ws/lan/audio/x", SpeakerAsk.audioUrl("https://a.ts.net:5924/", "x"))
    }

    @Test
    fun `comes back after a lost connection, and stops when unpaired`() {
        accept()
        relay.start()
        next("hello")
        accept()
        sockets.take().close(1011, "lost")
        next("hello")
        server.enqueue(MockResponse().setResponseCode(401))
        sockets.take().close(1011, "lost")
        val end = System.currentTimeMillis() + 5000
        while (relay.state != Relay.State.UNPAIRED && System.currentTimeMillis() < end) Thread.sleep(10)
        assertEquals(Relay.State.UNPAIRED, relay.state)
    }
}
