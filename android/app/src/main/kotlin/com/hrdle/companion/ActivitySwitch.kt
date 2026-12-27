package com.hrdle.companion

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.widget.LinearLayout
import android.widget.Switch

/** The part of the main screen about the activity. [redraw] shows that screen again. */
class ActivitySwitch(private val screen: Activity, private val redraw: () -> Unit) {
    private val store = ActivityStore(screen)
    private val product = screen.getString(R.string.product)

    @SuppressLint("UseSwitchCompatOrMaterialCode") // No AppCompat here.
    fun addTo(column: LinearLayout, relayOn: Boolean) {
        column.addView(
            Switch(screen).apply {
                text = screen.getString(R.string.activity_switch, product)
                textSize = 18f
                minHeight = screen.dp(56)
                isChecked = store.shares
                setOnCheckedChangeListener { _, on -> if (on) explain() else off() }
            },
        )
        val state = when {
            !store.shares -> R.string.activity_off
            !screen.mayKnowActivity() -> R.string.activity_denied
            !relayOn -> R.string.activity_relay_off
            else -> R.string.activity_on
        }
        column.addView(screen.text(screen.getString(state, product), 14f))
        if (state == R.string.activity_denied) column.addView(screen.button(screen.getString(R.string.activity_allow), ::ask))
    }

    /** Before Android's own question, which says nothing of what it is for. */
    private fun explain() {
        AlertDialog.Builder(screen).setTitle(R.string.activity_title)
            .setMessage(screen.getString(R.string.activity_why, product))
            .setPositiveButton(R.string.share_agree) { _, _ -> if (screen.mayKnowActivity()) on() else ask() }
            .setNegativeButton(R.string.cancel) { _, _ -> redraw() }
            .setOnCancelListener { redraw() }
            .show()
    }

    private fun ask() = screen.requestPermissions(arrayOf(Manifest.permission.ACTIVITY_RECOGNITION), REQUEST)

    fun answered() {
        if (screen.mayKnowActivity()) return on()
        redraw()
        // Once refused twice, Android refuses by itself without showing anything.
        AlertDialog.Builder(screen).setMessage(R.string.need_activity)
            .setPositiveButton(R.string.open_settings) { _, _ ->
                screen.startActivity(
                    Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${screen.packageName}")),
                )
            }
            .setNegativeButton(R.string.cancel, null).show()
    }

    private fun on() {
        store.switchOn()
        if (RelayService.relay != null) AndroidActivity(screen).listen()
        redraw()
    }

    private fun off() {
        forget()
        redraw()
    }

    fun forget() {
        AndroidActivity(screen).stop()
        store.forget()
    }

    companion object {
        const val REQUEST = 10
    }
}
