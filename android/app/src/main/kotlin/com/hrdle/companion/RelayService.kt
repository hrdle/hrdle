package com.hrdle.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import com.hrdle.companion.core.Approval
import com.hrdle.companion.core.Approvals
import com.hrdle.companion.core.Relay
import com.hrdle.companion.core.WifiLan
import java.util.concurrent.CopyOnWriteArraySet

/**
 * The relay while it is switched on. Started only by the switch: after a
 * reboot it stays off, since the phone may be on another network by then.
 */
class RelayService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private val notifications by lazy { getSystemService(NotificationManager::class.java) }
    private val wakeLock by lazy {
        getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$packageName:relay")
            .apply { setReferenceCounted(false) }
    }
    private var lan: AndroidLan? = null
    private val activity by lazy { AndroidActivity(this) }
    private var speaker: AndroidSpeaker? = null
    private val announced = HashSet<String>()

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == OFF) {
            stopSelf()
            return START_NOT_STICKY
        }
        // From the notification, where entering the foreground again could lose
        // the location type.
        if (intent?.action == SHOW && relay != null) {
            refresh()
            return START_STICKY
        }
        intent?.action?.takeIf { it in SPEAKER_ACTIONS }?.let {
            // From a notification that outlived its process: there is nothing to act on.
            if (relay == null) stopSelf() else speaker?.press(it)
            return if (relay == null) START_NOT_STICKY else START_STICKY
        }
        val server = Store(this).load()
        val couldLocate = locating
        // A null intent is the system bringing the service back by itself, where
        // the location type is not allowed.
        if (server == null || !enterForeground(mayLocate = intent != null)) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (relay == null) {
            val network = AndroidLan(this) { relay?.networkChanged() }
            val approvals = Approvals()
            approvals.onChange = ::refresh
            val sound = AndroidSpeaker(this, server, ::command)
            speaker = sound
            val started = Relay(
                server.url, server.token, BuildConfig.VERSION_NAME, network, activity, approvals,
                AndroidPosition(this) { locating }, sound, AndroidAlerts(this),
                onChange = ::refresh, stayAwake = { wakeLock.acquire(it) },
            )
            lan = network
            relay = started
            network.start()
            started.start()
            activity.listen()
        } else {
            if (locating && !couldLocate) lan?.askNameAgain()
            if (!Store(this).playsSound) speaker?.stop()
        }
        refresh()
        return START_STICKY
    }

    private val locating get() = foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION != 0

    private fun enterForeground(mayLocate: Boolean): Boolean {
        createChannels()
        val located = mayLocate && mayLocate()
        // Taken from the start, not when something plays: by then the app is in
        // the background, where entering the foreground again could lose the
        // location type.
        val sound = if (Store(this).playsSound) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0
        val plain = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE or sound
        val types = if (located) listOf(plain or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION, plain) else listOf(plain)
        return types.any { type -> runCatching { startForeground(ONGOING, ongoing(), type) }.isSuccess }
    }

    private fun createChannels() {
        notifications.createNotificationChannel(
            NotificationChannel(ONGOING_CHANNEL, getString(R.string.channel_relay), NotificationManager.IMPORTANCE_LOW),
        )
        notifications.createNotificationChannel(
            NotificationChannel(APPROVAL_CHANNEL, getString(R.string.channel_approval), NotificationManager.IMPORTANCE_HIGH),
        )
    }

    private fun refresh() {
        main.post {
            val relay = relay ?: return@post
            notifications.notify(ONGOING, ongoing())
            announce(relay.approvals.pending())
            listeners.forEach { it() }
        }
    }

    private fun ongoing(): Notification {
        val open = relay?.openForwards().orEmpty()
        val wifi = lan?.current()
        val text = if (open.isEmpty()) describe(this, wifi) else getString(R.string.notify_forwarding, open.joinToString { it.target })
        return Notification.Builder(this, ONGOING_CHANNEL)
            .setSmallIcon(R.drawable.ic_relay)
            .setContentTitle(getString(R.string.notify_on))
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(screen(MainActivity::class.java))
            // Android 14 lets this be swiped away; being on has to stay visible.
            .setDeleteIntent(command(SHOW))
            .addAction(Notification.Action.Builder(null, getString(R.string.turn_off), command(OFF)).build())
            .build()
    }

    /** No approve button here: what is being approved does not fit a notification. */
    private fun announce(pending: List<Approval>) {
        (announced - pending.map { it.id }.toSet()).forEach {
            notifications.cancel(it, APPROVAL)
            announced -= it
        }
        for (a in pending) {
            if (!announced.add(a.id)) continue
            notifications.notify(
                a.id, APPROVAL,
                Notification.Builder(this, APPROVAL_CHANNEL)
                    .setSmallIcon(R.drawable.ic_relay)
                    .setContentTitle(getString(R.string.notify_approval))
                    .setContentText(a.target)
                    .setCategory(Notification.CATEGORY_REMINDER)
                    .setContentIntent(screen(ApprovalActivity::class.java))
                    .setTimeoutAfter((a.expiresAt - System.currentTimeMillis()).coerceAtLeast(1))
                    .build(),
            )
        }
    }

    private fun screen(type: Class<*>): PendingIntent =
        PendingIntent.getActivity(this, 0, Intent(this, type), PendingIntent.FLAG_IMMUTABLE)

    private fun command(action: String): PendingIntent =
        PendingIntent.getService(this, 0, Intent(this, RelayService::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

    override fun onDestroy() {
        val stopping = relay
        relay = null
        activity.stop()
        speaker?.release()
        speaker = null
        lan?.stop()
        lan = null
        announce(emptyList())
        if (wakeLock.isHeld) wakeLock.release()
        // Closing sockets is network work, which the main thread may not do.
        stopping?.let { Thread(it::stop).start() }
        listeners.forEach { it() }
        super.onDestroy()
    }

    companion object {
        private const val OFF = "off"
        private const val SHOW = "show"
        private const val ON = "on"
        private val SPEAKER_ACTIONS = setOf(AndroidSpeaker.PAUSE, AndroidSpeaker.RESUME, AndroidSpeaker.STOP)
        private const val ONGOING = 1
        private const val APPROVAL = 2
        private const val ONGOING_CHANNEL = "relay"
        private const val APPROVAL_CHANNEL = "approval"

        /** The one relay of this process; null while it is off. */
        @Volatile
        var relay: Relay? = null
            private set

        /** Called on the main thread. */
        val listeners = CopyOnWriteArraySet<() -> Unit>()

        /** From a screen. Also what gives a running relay the location, once allowed. */
        fun turnOn(context: Context) {
            context.startForegroundService(Intent(context, RelayService::class.java).setAction(ON))
        }

        fun turnOff(context: Context) {
            context.stopService(Intent(context, RelayService::class.java))
        }

        fun describe(context: Context, wifi: WifiLan?): String = when {
            wifi == null -> context.getString(R.string.wifi_none)
            wifi.ssid == null -> context.getString(R.string.wifi_unnamed, wifi.address)
            else -> context.getString(R.string.wifi_named, wifi.ssid, wifi.address)
        }
    }
}
