package com.hrdle.companion.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.util.Random

class DiscoveryTest {
    private fun packet(vararg records: Triple<String, Int, ByteArray>): ByteArray {
        val bytes = ByteArrayOutputStream()
        val out = DataOutputStream(bytes)
        out.writeShort(0); out.writeShort(0x8400); out.writeShort(0); out.writeShort(records.size); out.writeShort(0); out.writeShort(0)
        for ((name, type, data) in records) {
            out.write(encoded(name)); out.writeShort(type); out.writeShort(1); out.writeInt(120)
            out.writeShort(data.size); out.write(data)
        }
        return bytes.toByteArray()
    }
    private fun encoded(name: String) = name.split("|", ".").fold(ByteArray(0)) { acc, l -> acc + l.length.toByte() + l.toByteArray() } + 0
    private fun srv(port: Int, target: String) = byteArrayOf(0, 0, 0, 0, (port shr 8).toByte(), port.toByte()) + encoded(target)
    private fun ip(vararg o: Int) = o.map { it.toByte() }.toByteArray()

    private val found = Findings { LanPolicy.allowed(it, HOME) }

    @Test
    fun `puts a device together from separate answers`() {
        found.mdns(Dns.parse(packet(Triple("_services._dns-sd._udp.local", Dns.PTR, encoded("_adb._tcp.local")))), "192.168.1.20")
        assertTrue("_adb._tcp.local" to Dns.PTR in found.questions())
        found.mdns(Dns.parse(packet(Triple("_adb._tcp.local", Dns.PTR, encoded("My TV|_adb|_tcp|local")))), "192.168.1.20")
        assertTrue("My TV._adb._tcp.local" to Dns.SRV in found.questions())
        found.mdns(Dns.parse(packet(Triple("My TV|_adb|_tcp|local", Dns.SRV, srv(5555, "tv.local")))), "192.168.1.20")
        assertTrue("tv.local" to Dns.A in found.questions())
        found.mdns(Dns.parse(packet(Triple("tv.local", Dns.A, ip(192, 168, 1, 20)))), "192.168.1.20")
        found.ssdp("HTTP/1.1 200 OK\r\nST: upnp:rootdevice\r\nSERVER: TV/1\r\nLOCATION: http://192.168.1.20:80/d.xml\r\n\r\n", "192.168.1.20")
        assertEquals(
            listOf(
                Device(
                    "192.168.1.20", listOf("tv.local"), listOf(FoundService("_adb._tcp", "My TV", 5555)),
                    listOf(SsdpAnswer("upnp:rootdevice", "TV/1", "http://192.168.1.20:80/d.xml")),
                ),
            ),
            found.devices(),
        )
    }

    @Test
    fun `a name that points outside the LAN is not an answer`() {
        found.mdns(Dns.parse(packet(Triple("tv.local", Dns.A, ip(8, 8, 8, 8)))), "192.168.1.20")
        assertEquals(null, found.address("tv.local"))
        assertEquals(emptyList<Device>(), found.devices())
    }

    @Test
    fun `a name that points at itself ends`() {
        val loop = byteArrayOf(0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0xc0.toByte(), 12)
        assertEquals(emptyList<Dns.Record>(), Dns.parse(loop))
    }

    @Test
    fun `noise is survived`() {
        val random = Random(1)
        repeat(20_000) {
            val noise = ByteArray(random.nextInt(120)).also(random::nextBytes)
            if (noise.size > 8) { noise[4] = 0; noise[5] = 0; noise[6] = 0 }
            found.mdns(Dns.parse(noise), "192.168.1.20")
        }
        found.devices()
    }
}
