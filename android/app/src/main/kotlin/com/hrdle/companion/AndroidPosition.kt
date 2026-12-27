package com.hrdle.companion

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationManager
import android.location.LocationRequest
import android.os.CancellationSignal
import com.hrdle.companion.core.LanException
import com.hrdle.companion.core.Position
import com.hrdle.companion.core.PositionProvider
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

fun Context.mayLocate(precisely: Boolean = false): Boolean {
    val fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
    return fine || (!precisely && checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED)
}

/** [inForeground]: whether Android lets the service know the location now. */
class AndroidPosition(private val context: Context, private val inForeground: () -> Boolean) : PositionProvider {
    private val store = Store(context)

    @SuppressLint("MissingPermission") // mayLocate
    override fun find(timeoutMs: Long): Position {
        if (!store.sharesLocation) throw LanException("location-off", "sharing the location is off in the app")
        if (!context.mayLocate()) throw LanException("location-denied", "location permission not granted")
        if (!inForeground()) throw LanException("location-background", "the app has to be opened once on the phone")
        val manager = context.getSystemService(LocationManager::class.java)
        if (!manager.isLocationEnabled) throw LanException("no-location", "location is off on the phone")
        val provider = listOf(LocationManager.FUSED_PROVIDER, LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER)
            .firstOrNull { manager.hasProvider(it) && manager.isProviderEnabled(it) }
            ?: throw LanException("no-location", "nothing on the phone gives a location")
        val request = LocationRequest.Builder(0).setQuality(LocationRequest.QUALITY_HIGH_ACCURACY).setDurationMillis(timeoutMs).build()
        val stop = CancellationSignal()
        val answer = CompletableFuture<Location?>()
        manager.getCurrentLocation(provider, request, stop, Runnable::run) { answer.complete(it) }
        val found = try {
            answer.get(timeoutMs + 1000, TimeUnit.MILLISECONDS)
        } catch (_: TimeoutException) {
            null
        } finally {
            stop.cancel()
        } ?: throw LanException("no-location", "no position was found in time")
        // Switched off while it was looking.
        if (!store.sharesLocation) throw LanException("location-off", "sharing the location is off in the app")
        return Position(found.latitude, found.longitude, if (found.hasAccuracy()) found.accuracy.toDouble() else null, found.time,
            if (found.hasSpeed()) found.speed.toDouble() else null)
    }
}
