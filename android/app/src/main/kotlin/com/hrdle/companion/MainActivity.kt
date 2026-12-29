package com.hrdle.companion

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Switch
import com.hrdle.companion.core.Pairing
import com.hrdle.companion.core.PairingException
import com.hrdle.companion.core.Relay
import java.text.DateFormat
import java.util.Date
import kotlin.concurrent.thread

class MainActivity : Activity() {
    private val store by lazy { Store(this) }
    private val activity by lazy { ActivitySwitch(this) { showMain() } }
    private val alerts by lazy { AlertSwitch(this) { showMain() } }
    private val refresh: () -> Unit = { showMain() }

    override fun onStart() {
        super.onStart()
        if (store.load() == null) showPairing() else showMain()
        // The permission may have been given in Android's settings meanwhile.
        if (RelayService.relay != null) AndroidActivity(this).listen()
        // A relay the system brought back by itself has no location until a screen asks.
        if (RelayService.relay != null && mayLocate()) RelayService.turnOn(this)
        RelayService.listeners += refresh
    }

    override fun onStop() {
        RelayService.listeners -= refresh
        super.onStop()
    }

    private fun showPairing() {
        val address = EditText(this).apply {
            hint = getString(R.string.address_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
        }
        val password = EditText(this).apply {
            hint = getString(R.string.password_hint, getString(R.string.product))
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        val message = text("")
        lateinit var go: android.widget.Button
        go = button(getString(R.string.pair)) {
            go.isEnabled = false
            message.text = getString(R.string.pairing)
            val (a, p) = address.text.toString() to password.text.toString()
            thread {
                val result = runCatching { Pairing(BuildConfig.SERVER_PORT).pair(a, p) }
                runOnUiThread {
                    go.isEnabled = true
                    result.onSuccess {
                        store.save(Store.Server(it.serverUrl, it.token))
                        password.text.clear()
                        showMain()
                    }.onFailure { message.text = explain(it) }
                }
            }
        }
        showScreen(
            column().apply {
                addView(text(getString(R.string.app_name), 24f, bold = true))
                addView(text(getString(R.string.intro, getString(R.string.product))))
                listOf(address, password, go, message).forEach(::addView)
            },
        )
    }

    private fun explain(e: Throwable) = getString(
        when ((e as? PairingException)?.key) {
            "address" -> R.string.error_address
            "password" -> R.string.error_password
            "old-server" -> R.string.error_old_server
            else -> R.string.error_unreachable
        },
    )

    @SuppressLint("UseSwitchCompatOrMaterialCode") // No AppCompat here.
    private fun showMain() {
        val server = store.load() ?: return showPairing()
        val relay = RelayService.relay
        val time = DateFormat.getTimeInstance(DateFormat.SHORT)
        showScreen(
            column().apply {
                addView(text(getString(R.string.app_name), 24f, bold = true))
                addView(text(server.url, 14f))
                addView(
                    Switch(this@MainActivity).apply {
                        text = getString(R.string.relay_switch)
                        textSize = 18f
                        minHeight = dp(56)
                        isChecked = relay != null
                        setOnCheckedChangeListener { _, on -> if (on) turnOn() else RelayService.turnOff(this@MainActivity) }
                    },
                )
                addView(text(getString(describe(relay?.state)), bold = true))
                relay?.let { addView(text(RelayService.describe(this@MainActivity, it.wifi()))) }
                sharing(relay != null)
                activity.addTo(this, relay != null)
                speaker(relay != null)
                alerts.addTo(this, relay != null)
                options()
                val forwards = relay?.openForwards().orEmpty()
                if (forwards.isNotEmpty()) addView(text(getString(R.string.forwards), 18f, bold = true))
                for (f in forwards) addView(button(getString(R.string.close_forward, f.target)) { relay?.closeForward(f.id) })
                addView(text(getString(R.string.recent), 18f, bold = true))
                val recent = relay?.recent().orEmpty()
                if (recent.isEmpty()) addView(text(getString(R.string.recent_none), 14f))
                for (r in recent) addView(text("${time.format(Date(r.at))}  ${r.what}  ${r.outcome}", 13f, mono = true))
                addView(button(getString(R.string.unpair), ::confirmUnpair))
            },
        )
    }

    private fun describe(state: Relay.State?) = when (state) {
        null, Relay.State.STOPPED -> R.string.state_off
        Relay.State.CONNECTING -> R.string.state_connecting
        Relay.State.CONNECTED -> R.string.state_connected
        Relay.State.UNPAIRED -> R.string.state_unpaired
        Relay.State.OUTDATED -> R.string.state_outdated
    }

    @SuppressLint("UseSwitchCompatOrMaterialCode") // No AppCompat here.
    private fun LinearLayout.sharing(relayOn: Boolean) {
        val product = getString(R.string.product)
        addView(
            Switch(this@MainActivity).apply {
                text = getString(R.string.share_switch, product)
                textSize = 18f
                minHeight = dp(56)
                isChecked = store.sharesLocation
                setOnCheckedChangeListener { _, on -> if (on) explainSharing() else share(false) }
            },
        )
        val state = when {
            !store.sharesLocation -> R.string.share_off
            !mayLocate() -> R.string.share_denied
            !relayOn -> R.string.share_relay_off
            !mayLocate(precisely = true) -> R.string.share_approximate
            else -> R.string.share_on
        }
        addView(text(getString(state, product), 14f))
        if (state == R.string.share_denied) addView(button(getString(R.string.share_allow)) { askLocation(SHARING) })
    }

    @SuppressLint("UseSwitchCompatOrMaterialCode") // No AppCompat here.
    private fun LinearLayout.speaker(relayOn: Boolean) {
        val product = getString(R.string.product)
        addView(
            Switch(this@MainActivity).apply {
                text = getString(R.string.speaker_switch, product)
                textSize = 18f
                minHeight = dp(56)
                isChecked = store.playsSound
                setOnCheckedChangeListener { _, on ->
                    store.playsSound = on
                    // Takes or gives back what Android wants of a service that plays.
                    if (RelayService.relay != null) RelayService.turnOn(this@MainActivity)
                    showMain()
                }
            },
        )
        val state = when {
            !store.playsSound -> R.string.speaker_off
            !relayOn -> R.string.speaker_relay_off
            else -> R.string.speaker_on
        }
        addView(text(getString(state, product), 14f))
    }

    /** Before Android's own question, which says nothing of what it is for. */
    private fun explainSharing() {
        AlertDialog.Builder(this).setTitle(R.string.share_title)
            .setMessage(getString(R.string.share_why, getString(R.string.product)))
            .setPositiveButton(R.string.share_agree) { _, _ -> if (mayLocate()) share(true) else askLocation(SHARING) }
            .setNegativeButton(R.string.cancel) { _, _ -> showMain() }
            .setOnCancelListener { showMain() }
            .show()
    }

    private fun share(on: Boolean) {
        store.sharesLocation = on
        if (on && RelayService.relay != null) RelayService.turnOn(this)
        showMain()
    }

    private fun askLocation(purpose: Int) = requestPermissions(
        arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION), purpose,
    )

    /** Once refused twice, Android refuses by itself without showing anything. */
    private fun explainDenied() {
        AlertDialog.Builder(this).setMessage(R.string.need_location)
            .setPositiveButton(R.string.open_settings) { _, _ ->
                startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
            }
            .setNegativeButton(R.string.cancel, null).show()
    }

    @SuppressLint("BatteryLife") // Holding a connection for the person is what the app is for.
    private fun LinearLayout.options() {
        if (!mayLocate(precisely = true)) addView(button(getString(R.string.allow_ssid)) { askLocation(WIFI_NAME) })
        if (!getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(packageName)) {
            addView(
                button(getString(R.string.allow_battery)) {
                    startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")))
                },
            )
        }
    }

    private fun turnOn() {
        if (getSystemService(NotificationManager::class.java).areNotificationsEnabled()) return RelayService.turnOn(this)
        requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), NOTIFICATIONS)
    }

    override fun onRequestPermissionsResult(request: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(request, permissions, results)
        val granted = results.firstOrNull() == PackageManager.PERMISSION_GRANTED
        if (request == NOTIFICATIONS && granted) return RelayService.turnOn(this)
        if (request == ActivitySwitch.REQUEST) return activity.answered()
        if (request == SHARING && mayLocate()) return share(true)
        if (request == WIFI_NAME && mayLocate() && RelayService.relay != null) RelayService.turnOn(this)
        showMain()
        if (request == SHARING || (request == WIFI_NAME && !mayLocate(precisely = true))) explainDenied()
        if (request == NOTIFICATIONS) {
            AlertDialog.Builder(this).setMessage(R.string.need_notifications)
                .setPositiveButton(R.string.open_settings) { _, _ ->
                    startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
                }
                .setNegativeButton(R.string.cancel, null).show()
        }
    }

    private fun confirmUnpair() {
        AlertDialog.Builder(this).setMessage(R.string.unpair_confirm)
            .setPositiveButton(R.string.unpair) { _, _ ->
                RelayService.turnOff(this)
                activity.forget()
                store.clear()
                showPairing()
            }
            .setNegativeButton(R.string.cancel, null).show()
    }

    private companion object {
        const val WIFI_NAME = 1
        const val NOTIFICATIONS = 2
        const val SHARING = 3
    }
}
