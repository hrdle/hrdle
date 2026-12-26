package com.hrdle.companion.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.util.concurrent.CompletableFuture

val fixtures = JSONObject(File(System.getProperty("lan.fixtures")).readText())
fun JSONArray.strings() = (0 until length()).map { getString(it) }
val HOME = WifiLan("w1", null, "location permission not granted", "192.168.1.5", 24, "192.168.1.1", "wlan0")
fun codeOf(work: () -> Unit): String = try { work(); "ok" } catch (e: LanException) { e.code }

class PolicyTest {
    private fun ok(host: String) = LanPolicy.isPrivate(host) || LanPolicy.isLocalName(host)

    @Test
    fun `agrees with the server about hosts`() {
        fixtures.getJSONArray("allowedHosts").strings().forEach { assertTrue(it, ok(it)) }
        fixtures.getJSONArray("refusedHosts").strings().forEach { assertFalse(it, ok(it)) }
    }

    @Test
    fun `agrees with the server about URLs`() {
        for (u in fixtures.getJSONArray("refusedUrls").strings()) {
            assertThrows(u, LanException::class.java) { HttpAsk.of("GET", u, emptyList(), null, 1000, false) }
        }
        assertEquals("ok", codeOf { HttpAsk.of("GET", "http://192.168.1.10/a?b=c", emptyList(), null, 1000, false) })
    }

    @Test
    fun `refuses what would make the approval screen and the request differ`() {
        fun post(vararg h: Pair<String, String>) = codeOf { HttpAsk.of("POST", "http://192.168.1.10/", h.toList(), null, 1000, false) }
        assertEquals("ok", post("X-Key" to "1"))
        assertEquals("invalid", post("Host" to "other"))
        assertEquals("invalid", post("X-Key" to "1\r\nX-Other: 2"))
        assertEquals("invalid", codeOf { HttpAsk.of("GET", "http://192.168.1.10/", emptyList(), ByteArray(1), 1000, false) })
    }

    @Test
    fun `the phone itself and the broadcast address are not devices`() {
        assertTrue(LanPolicy.allowed("192.168.1.20", HOME))
        assertFalse(LanPolicy.allowed("192.168.1.5", HOME))
        assertFalse(LanPolicy.allowed("192.168.1.0", HOME))
        val wide = HOME.copy(address = "10.0.1.5", prefixLength = 23)
        assertTrue(LanPolicy.allowed("10.0.1.0", wide))
        assertFalse(LanPolicy.allowed("10.0.0.0", wide))
        assertFalse(LanPolicy.allowed("8.8.8.8", wide))
    }

    @Test
    fun `frames are the bytes the server reads`() {
        val frames = fixtures.getJSONArray("frames")
        for (i in 0 until frames.length()) {
            val f = frames.getJSONObject(i)
            val hex = Frame.encode(f.getInt("kind"), f.getInt("stream"), bytes(f.getString("payloadHex")))
            assertArrayEquals(bytes(f.getString("hex")), hex)
        }
    }
    private fun bytes(hex: String) = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()

    @Test
    fun `text shows what it hides`() {
        assertEquals("a\\u{202e}b\\u{a}", visible("a\u202eb\n"))
        assertEquals("{\"on\":\ntrue}", describeBody("{\"on\":\ntrue}".toByteArray()))
        assertTrue(describeBody(byteArrayOf(0, 1, 2)).startsWith("3 bytes, SHA-256 "))
    }

    @Test
    fun `a short address is a Tailscale one`() {
        assertEquals("100.91.210.90", Pairing.tailscaleIp("91.210.90"))
        assertEquals("100.91.210.90", Pairing.tailscaleIp("100.91.210.90"))
        for (bad in listOf("192.168.1.1", "1.2.3", "host", "100.1.2.3")) assertEquals(bad, null, Pairing.tailscaleIp(bad))
    }
}

class ApprovalsTest {
    private fun ask(id: String, kind: Approval.Kind = Approval.Kind.CHANGE, ip: String = "192.168.1.10", insecure: Boolean = false) =
        Approval(id, kind, "x", ip, 80, null, insecure = insecure)
    private fun Approvals.later(a: Approval): CompletableFuture<String> {
        val f = CompletableFuture.supplyAsync { codeOf { require(a) } }
        while (!f.isDone && pending().none { it.id == a.id }) Thread.sleep(1)
        return f
    }

    @Test
    fun `every change is asked about, and silence is a refusal`() {
        val a = Approvals(timeoutMs = 60)
        val first = a.later(ask("1"))
        a.answer("1", true)
        assertEquals("ok", first.get())
        assertEquals("approval-timeout", a.later(ask("2")).get())
        assertEquals(emptyList<Approval>(), a.pending())
    }

    @Test
    fun `a device is read without asking again until the grant is forgotten`() {
        val a = Approvals(timeoutMs = 2000)
        val get = Approval.Kind.FIRST_GET
        val both = listOf(a.later(ask("1", get)), a.later(ask("2", get)))
        a.answer("1", true)
        assertEquals(listOf("ok", "ok"), both.map { it.get() })
        assertEquals("ok", codeOf { a.require(ask("3", get)) })
        for (other in listOf(ask("4", get, ip = "192.168.1.11"), ask("5", get, insecure = true), ask("6"))) {
            val f = a.later(other)
            a.answer(other.id, false)
            assertEquals("denied", f.get())
        }
        a.forget()
        val again = a.later(ask("7", get))
        a.cancel("7")
        assertEquals("failed", again.get())
    }

    @Test
    fun `an approved change does not open the device for reading`() {
        val a = Approvals(timeoutMs = 2000)
        val change = a.later(ask("1"))
        a.answer("1", true)
        change.get()
        val read = a.later(ask("2", Approval.Kind.FIRST_GET))
        assertFalse(read.isDone)
        a.answer("2", false)
        assertEquals("denied", read.get())
    }
}
