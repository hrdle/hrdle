package com.hrdle.companion

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.provider.Settings
import android.widget.LinearLayout
import android.widget.Switch
import com.hrdle.companion.core.AlertAsk
import com.hrdle.companion.core.AlertShown
import com.hrdle.companion.core.LanException
import kotlin.concurrent.thread

/** The part of the main screen about alerts. [redraw] shows that screen again. */
class AlertSwitch(private val screen: Activity, private val redraw: () -> Unit) {
    private val store = Store(screen)
    private val alerts = AndroidAlerts(screen)
    private val product = screen.getString(R.string.product)

    @SuppressLint("UseSwitchCompatOrMaterialCode") // No AppCompat here.
    fun addTo(column: LinearLayout, relayOn: Boolean) {
        column.addView(
            Switch(screen).apply {
                text = screen.getString(R.string.alert_switch, product)
                textSize = 18f
                minHeight = screen.dp(56)
                isChecked = store.showsAlerts
                setOnCheckedChangeListener { _, on ->
                    store.showsAlerts = on
                    if (on) alerts.createChannel()
                    redraw()
                }
            },
        )
        val state = when {
            !store.showsAlerts -> R.string.alert_off
            !alerts.allowed() -> R.string.alert_denied
            !relayOn -> R.string.alert_relay_off
            else -> R.string.alert_on
        }
        column.addView(screen.text(screen.getString(state, product), 14f))
        if (state == R.string.alert_denied) column.addView(screen.button(screen.getString(R.string.open_settings), ::openSettings))
        // Also how the app gets into the Even app's list, which holds only apps
        // that have notified before.
        else if (store.showsAlerts) column.addView(screen.button(screen.getString(R.string.alert_try), ::tryOne))
    }

    private fun tryOne() {
        thread {
            val result = runCatching { alerts.show(AlertAsk(null, screen.getString(R.string.alert_sample)), 3_000) }
            screen.runOnUiThread { if (!screen.isDestroyed) explain(result) }
        }
    }

    private fun explain(result: Result<AlertShown>) {
        val message = result.fold(
            { shown -> shown.muted.joinToString("\n") { screen.getString(describe(it)) } },
            { screen.getString(if ((it as? LanException)?.code == "alert-denied") R.string.alert_denied else R.string.alert_failed) },
        )
        if (message.isEmpty()) return
        AlertDialog.Builder(screen).setMessage(message)
            .setPositiveButton(R.string.open_settings) { _, _ -> openSettings() }
            .setNegativeButton(R.string.cancel, null).show()
    }

    private fun describe(muted: AlertShown.Muted) = when (muted) {
        AlertShown.Muted.DND -> R.string.alert_dnd
        AlertShown.Muted.SILENT -> R.string.alert_silent
        AlertShown.Muted.CHANNEL -> R.string.alert_lowered
    }

    private fun openSettings() = screen.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, screen.packageName),
    )
}
