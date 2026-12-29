package com.hrdle.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import com.hrdle.companion.core.AlertAsk
import com.hrdle.companion.core.AlertProvider
import com.hrdle.companion.core.AlertShown
import com.hrdle.companion.core.AlertShown.Muted
import com.hrdle.companion.core.LanException
import java.util.UUID

/** Alerts as notifications that sound, vibrate and drop down over the screen. */
class AndroidAlerts(private val context: Context) : AlertProvider {
    private val notifications = context.getSystemService(NotificationManager::class.java)

    /** Android keeps what the person changed about a channel that exists. */
    fun createChannel() = notifications.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.channel_alert), NotificationManager.IMPORTANCE_HIGH).apply {
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 400, 200, 400, 200, 400)
        },
    )

    fun allowed(): Boolean = notifications.areNotificationsEnabled() &&
        notifications.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE

    override fun show(ask: AlertAsk, timeoutMs: Long): AlertShown {
        if (!Store(context).showsAlerts) throw LanException("alert-off", "alerts are switched off in the companion app")
        createChannel()
        if (!allowed()) throw LanException("alert-denied", "Android does not let the companion app show alerts; they are allowed in its notification settings")
        // One of its own each time: an update of an earlier one can stay silent.
        val tag = UUID.randomUUID().toString()
        val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        notifications.notify(
            tag, ID,
            Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_relay)
                .setContentTitle(ask.title ?: context.getString(R.string.product))
                .setContentText(ask.text)
                .setStyle(Notification.BigTextStyle().bigText(ask.text))
                .setCategory(Notification.CATEGORY_REMINDER)
                .setContentIntent(open)
                .setAutoCancel(true)
                .build(),
        )
        // notify() reports nothing, and Android drops one past its limits. The
        // list also holds one still on its way, for about 200 ms.
        val until = System.nanoTime() + timeoutMs * 1_000_000
        Thread.sleep(500)
        while (notifications.activeNotifications.none { it.tag == tag }) {
            if (System.nanoTime() > until) throw LanException("failed", "Android did not show the notification")
            Thread.sleep(50)
        }
        return AlertShown(muted())
    }

    private fun muted(): List<Muted> {
        val channel = notifications.getNotificationChannel(CHANNEL)
        return listOfNotNull(
            Muted.DND.takeIf {
                notifications.currentInterruptionFilter > NotificationManager.INTERRUPTION_FILTER_ALL && channel?.canBypassDnd() != true
            },
            Muted.SILENT.takeIf { context.getSystemService(AudioManager::class.java).ringerMode == AudioManager.RINGER_MODE_SILENT },
            Muted.CHANNEL.takeIf { channel != null && channel.importance < NotificationManager.IMPORTANCE_HIGH },
        )
    }

    companion object {
        const val CHANNEL = "alert"
        private const val ID = 4
    }
}
