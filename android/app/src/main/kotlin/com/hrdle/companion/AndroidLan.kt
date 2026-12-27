package com.hrdle.companion

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import com.hrdle.companion.core.LanProvider
import com.hrdle.companion.core.WifiLan
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.Socket

class AndroidLan(private val context: Context, private val onChange: () -> Unit) : LanProvider {
    private class Seen(var link: LinkProperties? = null, var ssid: String? = null)

    private val connectivity = context.getSystemService(ConnectivityManager::class.java)
    private val networks = LinkedHashMap<Network, Seen>()

    // The Wi-Fi's name comes only to a callback that asks for it, and only
    // while the app may use location.
    private inner class WifiCallback : ConnectivityManager.NetworkCallback(FLAG_INCLUDE_LOCATION_INFO) {
        override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
            val name = (capabilities.transportInfo as? WifiInfo)?.ssid
                ?.takeIf { it.startsWith('"') }?.trim('"')
            update(network) { it.ssid = name }
        }

        override fun onLinkPropertiesChanged(network: Network, link: LinkProperties) = update(network) { it.link = link }

        override fun onLost(network: Network) {
            synchronized(networks) { networks.remove(network) }
            onChange()
        }
    }

    private var wifi = WifiCallback()

    // The way to the server can change while the Wi-Fi stays as it is.
    private val default = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) = onChange()
    }

    fun start() {
        register(wifi)
        connectivity.registerDefaultNetworkCallback(default)
    }

    private fun register(callback: WifiCallback) = connectivity.registerNetworkCallback(
        NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), callback,
    )

    /**
     * After the location was allowed: a callback already registered hears the
     * name only at the next change of the Wi-Fi. The two overlap, so no loss of
     * the Wi-Fi goes unheard in between.
     */
    fun askNameAgain() {
        val old = wifi
        wifi = WifiCallback()
        register(wifi)
        connectivity.unregisterNetworkCallback(old)
    }

    fun stop() {
        connectivity.unregisterNetworkCallback(wifi)
        connectivity.unregisterNetworkCallback(default)
    }

    private fun update(network: Network, change: (Seen) -> Unit) {
        synchronized(networks) { change(networks.getOrPut(network) { Seen() }) }
        onChange()
    }

    override fun current(): WifiLan? = synchronized(networks) {
        networks.entries.firstNotNullOfOrNull { (network, seen) ->
            val link = seen.link ?: return@firstNotNullOfOrNull null
            val own = link.linkAddresses.firstOrNull { it.address is Inet4Address } ?: return@firstNotNullOfOrNull null
            WifiLan(
                id = "${network.networkHandle} ${own.address.hostAddress}",
                ssid = seen.ssid,
                ssidReason = if (seen.ssid == null) ssidReason() else null,
                address = own.address.hostAddress!!,
                prefixLength = own.prefixLength,
                gateway = link.routes.firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address }?.gateway?.hostAddress,
                interfaceName = link.interfaceName ?: return@firstNotNullOfOrNull null,
            )
        }
    }

    private fun ssidReason() =
        if (!context.mayLocate(precisely = true)) {
            "location permission not granted"
        } else "location is off, or the app may not use it now"

    private fun network(): Network? = synchronized(networks) { networks.keys.firstOrNull() }

    override fun prefer(socket: Socket) {
        network()?.bindSocket(socket)
    }

    override fun prefer(socket: DatagramSocket) {
        network()?.bindSocket(socket)
    }
}
