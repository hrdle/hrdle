package com.hrdle.companion.core

import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import kotlin.concurrent.thread

data class FoundService(val type: String, val name: String, val port: Int)
data class SsdpAnswer(val type: String, val server: String, val location: String)
data class Device(val ip: String, val names: List<String>, val services: List<FoundService>, val ssdp: List<SsdpAnswer>)

/** What has been heard so far, and what is still worth asking. */
class Findings(private val allowed: (String) -> Boolean) {
    private val types = LinkedHashSet<String>()
    private val instances = LinkedHashSet<String>()
    private val services = LinkedHashMap<String, Dns.Service>()
    private val addresses = LinkedHashMap<String, String>()
    private val saidBy = HashMap<String, String>()
    private val ssdp = LinkedHashMap<String, LinkedHashSet<SsdpAnswer>>()

    fun mdns(records: List<Dns.Record>, from: String) {
        for (r in records) {
            if (types.size + instances.size + addresses.size + services.size > MAX) return
            val name = r.name.lowercase()
            when (r) {
                is Dns.Pointer ->
                    if (name == ALL_TYPES) types += r.target.lowercase()
                    else if (name.endsWith("._tcp.local") || name.endsWith("._udp.local")) {
                        types += name
                        instances += r.target
                    }
                is Dns.Service -> {
                    services[r.name] = r
                    saidBy[r.target.lowercase()] = from
                }
                is Dns.Address -> addresses[name] = r.ip
            }
        }
    }

    fun ssdp(text: String, from: String) {
        if (!allowed(from) || (ssdp.size >= 256 && from !in ssdp)) return
        val headers = text.lineSequence().drop(1).mapNotNull { line ->
            val at = line.indexOf(':')
            if (at < 1) null else line.substring(0, at).trim().lowercase() to clip(line.substring(at + 1).trim())
        }.toMap()
        val answers = ssdp.getOrPut(from) { LinkedHashSet() }
        if (answers.size < 20) {
            answers += SsdpAnswer(headers["st"].orEmpty(), headers["server"].orEmpty(), headers["location"].orEmpty())
        }
    }

    fun address(name: String): String? = addresses[name.lowercase()]?.takeIf(allowed)

    fun questions(): List<Pair<String, Int>> =
        types.map { it to Dns.PTR } +
            instances.filter { it !in services }.map { it to Dns.SRV } +
            services.values.map { it.target }.filter { it.lowercase() !in addresses }.distinct().map { it to Dns.A }

    fun devices(): List<Device> {
        val names = LinkedHashMap<String, LinkedHashSet<String>>()
        val found = LinkedHashMap<String, LinkedHashSet<FoundService>>()
        for (s in services.values) {
            val host = s.target.lowercase()
            val ip = addresses[host] ?: saidBy[host] ?: continue
            if (!allowed(ip)) continue
            val instance = Dns.firstLabel(s.name)
            val type = s.name.lowercase().let { full -> types.firstOrNull { full.endsWith(".$it") } }
                ?.removeSuffix(".local") ?: continue
            found.getOrPut(ip) { LinkedHashSet() } += FoundService(clip(type), clip(instance), s.port)
            names.getOrPut(ip) { LinkedHashSet() } += clip(s.target)
        }
        for ((name, ip) in addresses) if (allowed(ip)) names.getOrPut(ip) { LinkedHashSet() }.let { all ->
            if (all.none { it.equals(name, ignoreCase = true) }) all += clip(name)
        }
        return (names.keys + ssdp.keys).distinct()
            .sortedBy { ip -> LanPolicy.octets(ip)!!.fold(0L) { acc, o -> acc * 256 + o } }
            .map { Device(it, names[it].orEmpty().toList(), found[it].orEmpty().toList(), ssdp[it].orEmpty().toList()) }
    }

    private fun clip(s: String) = s.take(200)

    companion object {
        const val ALL_TYPES = "_services._dns-sd._udp.local"
        private const val MAX = 2000
    }
}

/**
 * mDNS and SSDP, asked from an ordinary port so that the answers come straight
 * back to it: nothing has to join a group, which a phone's Wi-Fi filters.
 */
class Discovery(private val lan: LanProvider) {
    fun scan(wifi: WifiLan, durationMs: Long): List<Device> {
        val found = Findings { LanPolicy.allowed(it, wifi) }
        val ssdp = thread(name = "lan-ssdp") {
            val query = ("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\n" +
                "MX: 2\r\nST: ssdp:all\r\n\r\n").toByteArray()
            runCatching {
                exchange(wifi, SSDP, durationMs, { query }) { data, from ->
                    synchronized(found) { found.ssdp(String(data, Charsets.UTF_8), from) }
                    false
                }
            }
        }
        val first = listOf(Findings.ALL_TYPES to Dns.PTR) + COMMON.map { "$it.local" to Dns.PTR }
        val failure = runCatching {
            exchange(wifi, MDNS, durationMs, { round ->
                val next = synchronized(found) { found.questions() }
                Dns.query(if (round == 0) first else (listOf(Findings.ALL_TYPES to Dns.PTR) + next).take(40))
            }) { data, from ->
                synchronized(found) { found.mdns(Dns.parse(data), from) }
                false
            }
        }.exceptionOrNull()
        ssdp.join()
        val devices = synchronized(found) { found.devices() }
        if (failure != null && devices.isEmpty()) {
            throw LanException("failed", "cannot send a multicast query on Wi-Fi: ${failure.message}")
        }
        return devices.take(200)
    }

    fun resolve(name: String, wifi: WifiLan): String {
        val found = Findings { LanPolicy.allowed(it, wifi) }
        runCatching {
            exchange(wifi, MDNS, 3000, { Dns.query(listOf(name to Dns.A)) }) { data, from ->
                found.mdns(Dns.parse(data), from)
                found.address(name) != null
            }
        }
        return found.address(name) ?: throw LanException("name-not-found", "no device on the Wi-Fi answers to $name")
    }

    /** Sends every second and hands over each answer until [onAnswer] has enough. */
    private fun exchange(
        wifi: WifiLan,
        group: InetSocketAddress,
        durationMs: Long,
        query: (round: Int) -> ByteArray,
        onAnswer: (ByteArray, String) -> Boolean,
    ) {
        MulticastSocket(InetSocketAddress(LanPolicy.address(wifi.address), 0)).use { socket ->
            runCatching { lan.prefer(socket as DatagramSocket) }
            NetworkInterface.getByName(wifi.interfaceName)?.let { socket.networkInterface = it }
            socket.timeToLive = 4
            val buffer = ByteArray(9000)
            val end = System.nanoTime() + durationMs * 1_000_000
            var next = 0L
            var round = 0
            while (true) {
                val now = System.nanoTime()
                if (now >= end) return
                if (round == 0 || now >= next) {
                    val payload = query(round++)
                    socket.send(DatagramPacket(payload, payload.size, group))
                    next = now + 1_000_000_000
                }
                socket.soTimeout = ((minOf(end, next) - now) / 1_000_000).toInt().coerceAtLeast(1)
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    socket.receive(packet)
                } catch (_: SocketTimeoutException) {
                    continue
                }
                val from = packet.address.hostAddress ?: continue
                if (onAnswer(buffer.copyOf(packet.length), from)) return
            }
        }
    }

    private companion object {
        val MDNS = InetSocketAddress(LanPolicy.address("224.0.0.251"), 5353)
        val SSDP = InetSocketAddress(LanPolicy.address("239.255.255.250"), 1900)

        // Some devices answer for their own type and not the list of all types.
        val COMMON = listOf(
            "_http._tcp", "_adb._tcp", "_adb-tls-connect._tcp", "_androidtvremote2._tcp", "_googlecast._tcp",
            "_airplay._tcp", "_ipp._tcp", "_printer._tcp", "_hap._tcp", "_matter._tcp", "_shelly._tcp",
        )
    }
}
