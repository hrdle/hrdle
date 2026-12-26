package com.hrdle.companion.core

import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.Socket

/** The Wi-Fi the phone is on. [id] changes with every new connection to one. */
data class WifiLan(
    val id: String,
    val ssid: String?,
    val ssidReason: String?,
    val address: String,
    val prefixLength: Int,
    val gateway: String?,
    val interfaceName: String,
)

interface LanProvider {
    fun current(): WifiLan?

    /**
     * Ask for the socket to go out over Wi-Fi. Best effort: a VPN that forbids
     * going around it (Tailscale's does) refuses, and the route check after
     * connecting is what decides either way.
     */
    fun prefer(socket: Socket) {}

    fun prefer(socket: DatagramSocket) {}
}

/** An error the server knows by its code (`LanErrorCode` in shared/lan.ts). */
class LanException(val code: String, message: String) : Exception(message)

object LanPolicy {
    private val ipv4 = Regex("""(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})""")
    private val localName =
        Regex("""[a-z0-9_][a-z0-9_-]{0,62}(\.[a-z0-9_][a-z0-9_-]{0,62})*\.local""", RegexOption.IGNORE_CASE)

    fun octets(host: String): List<Int>? =
        ipv4.matchEntire(host)?.groupValues?.drop(1)?.map { it.toInt() }?.takeIf { all -> all.all { it <= 255 } }

    /** RFC 1918 and IPv4 link-local. Not 100.64/10: that is the tailnet. */
    fun isPrivate(host: String): Boolean {
        val (a, b, _, d) = octets(host) ?: return false
        return d != 255 && (a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168) || (a == 169 && b == 254))
    }

    fun isLocalName(host: String): Boolean = host.length <= 253 && localName.matches(host)

    /** Whether [ip] is a device on the far side of [wifi], and not the phone. */
    fun allowed(ip: String, wifi: WifiLan): Boolean {
        if (!isPrivate(ip) || ip == wifi.address) return false
        val hostBits = 32 - wifi.prefixLength
        if (hostBits < 2) return true
        val target = toInt(ip)
        val mask = if (hostBits >= 32) 0 else -1 shl hostBits
        if (target and mask != toInt(wifi.address) and mask) return true
        val host = target and mask.inv()
        return host != 0 && host != mask.inv()
    }

    fun address(ip: String, name: String? = null): Inet4Address {
        val o = octets(ip) ?: throw LanException("address-not-allowed", "not an IPv4 address")
        return InetAddress.getByAddress(name, ByteArray(4) { o[it].toByte() }) as Inet4Address
    }

    private fun toInt(ip: String): Int = octets(ip)!!.fold(0) { acc, o -> (acc shl 8) or o }
}

/** A connected socket whose far end is reached over Wi-Fi, or an exception. */
fun checkRoute(socket: Socket, wifi: WifiLan) {
    if (socket.localAddress.hostAddress == wifi.address) return
    // A tailnet that routes the same subnet would otherwise answer from a
    // different building.
    socket.close()
    throw RouteException()
}

class RouteException : java.io.IOException("the address is routed through a VPN or mobile data, not Wi-Fi")
