package com.hrdle.companion

import android.Manifest
import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import com.google.android.gms.location.ActivityRecognition
import com.google.android.gms.location.ActivityRecognitionResult
import com.google.android.gms.location.ActivityTransition
import com.google.android.gms.location.ActivityTransitionRequest
import com.google.android.gms.location.ActivityTransitionResult
import com.google.android.gms.location.DetectedActivity
import com.hrdle.companion.core.ActivityProvider
import com.hrdle.companion.core.ActivityReading
import com.hrdle.companion.core.LanException
import com.hrdle.companion.core.Movement
import com.hrdle.companion.core.MovementChange
import com.hrdle.companion.core.MovementGuess
import com.hrdle.companion.core.MovementHistory
import com.hrdle.companion.core.Shaking
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CopyOnWriteArraySet
import java.util.concurrent.TimeUnit
import kotlin.math.sqrt

fun Context.mayKnowActivity(): Boolean =
    checkSelfPermission(Manifest.permission.ACTIVITY_RECOGNITION) == PackageManager.PERMISSION_GRANTED

/** The switch, and what Android reported while it was on. Nothing else is kept. */
class ActivityStore(context: Context) {
    private val prefs = context.getSharedPreferences("activity", Context.MODE_PRIVATE)

    val shares: Boolean get() = prefs.getBoolean("shares", false)

    fun switchOn() = prefs.edit().putBoolean("shares", true).apply()

    fun forget() = synchronized(LOCK) { prefs.edit().clear().apply() }

    fun history(): MovementHistory = MovementHistory.of(prefs.getString("history", null))

    /** Does nothing once switched off: a report may still be on its way then. */
    fun update(change: (MovementHistory) -> MovementHistory) = synchronized(LOCK) {
        if (shares) prefs.edit().putString("history", change(history()).toJson().toString()).apply()
    }

    private companion object {
        val LOCK = Any()
    }
}

private fun movement(type: Int) = when (type) {
    DetectedActivity.STILL -> Movement.STILL
    DetectedActivity.WALKING -> Movement.WALKING
    DetectedActivity.RUNNING -> Movement.RUNNING
    DetectedActivity.ON_BICYCLE -> Movement.CYCLING
    DetectedActivity.IN_VEHICLE -> Movement.VEHICLE
    DetectedActivity.ON_FOOT -> Movement.ON_FOOT
    else -> Movement.UNKNOWN
}

/**
 * How the phone is moving, as Google Play services makes it out. It watches the
 * sensors for every app on the phone at once and wakes this one on a change.
 */
class AndroidActivity(private val context: Context) : ActivityProvider {
    private val store = ActivityStore(context)
    private val client = ActivityRecognition.getClient(context)

    /** Follow the switch and the permission. Safe to repeat: the same intent replaces the last. */
    @SuppressLint("MissingPermission") // mayKnowActivity
    fun listen() {
        if (!store.shares || !context.mayKnowActivity()) return stop()
        // The intent is gone after a reboot, a force stop or switching off, and
        // the changes in between with it.
        if (existing() == null) store.update { it.interrupted() }
        val changes = WATCHED.map {
            ActivityTransition.Builder().setActivityType(it)
                .setActivityTransition(ActivityTransition.ACTIVITY_TRANSITION_ENTER).build()
        }
        client.requestActivityTransitionUpdates(ActivityTransitionRequest(changes), intent(CHANGED, 0)!!)
            // Without it the next start would take the silence for no change.
            .addOnFailureListener { stop() }
    }

    @SuppressLint("MissingPermission") // Removing asks for none that was not there to add.
    fun stop() {
        existing()?.let {
            runCatching { client.removeActivityTransitionUpdates(it) }
            it.cancel()
        }
        store.update { it.interrupted() }
    }

    override fun read(timeoutMs: Long, accelMs: Long): ActivityReading {
        if (!store.shares) throw LanException("activity-off", "sharing the activity is off in the app")
        val allowed = context.mayKnowActivity()
        if (!allowed && accelMs == 0L) throw LanException("activity-denied", "activity permission not granted")
        val until = SystemClock.elapsedRealtime() + timeoutMs
        val guess = if (allowed) Guess() else null
        val (shaking, found) = try {
            val shaking = if (accelMs > 0) shake(accelMs) else null
            shaking to guess?.await(until - SystemClock.elapsedRealtime())
        } finally {
            guess?.close()
        }
        // Switched off while it was looking.
        if (!store.shares) throw LanException("activity-off", "sharing the activity is off in the app")
        val history = if (allowed) store.history() else MovementHistory()
        val missing = when {
            !allowed -> "activity-denied"
            history.current == null && found == null -> "no-activity"
            else -> null
        }
        if (missing != null && shaking == null) throw LanException(missing, "Android has not reported the activity")
        return ActivityReading(history, found, shaking, missing)
    }

    /** One reading from the sampling API, which is what gives a confidence. */
    @SuppressLint("MissingPermission") // Made only when mayKnowActivity.
    private inner class Guess {
        private val answer = CompletableFuture<MovementGuess?>()
        private val updates = intent(GUESSED, 0)!!

        init {
            waiting += answer
            client.requestActivityUpdates(0, updates).addOnFailureListener { answer.complete(null) }
        }

        fun await(ms: Long): MovementGuess? =
            runCatching { answer.get(ms.coerceAtLeast(0), TimeUnit.MILLISECONDS) }.getOrNull()

        fun close() {
            waiting -= answer
            // The registration is one for all requests.
            if (waiting.isEmpty()) stopGuessing()
        }
    }

    @SuppressLint("MissingPermission") // Removing asks for none that was not there to add.
    private fun stopGuessing() {
        client.removeActivityUpdates(intent(GUESSED, 0)!!)
    }

    private fun shake(ms: Long): Shaking {
        val sensors = context.getSystemService(SensorManager::class.java)
        val sensor = sensors.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) ?: throw LanException("failed", "the phone has no accelerometer")
        val lengths = ArrayList<Double>()
        val listener = object : SensorEventListener {
            override fun onSensorChanged(event: SensorEvent) {
                val (x, y, z) = event.values
                synchronized(lengths) { lengths += sqrt((x * x + y * y + z * z).toDouble()) }
            }

            override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) {}
        }
        val thread = HandlerThread("accelerometer").apply { start() }
        try {
            sensors.registerListener(listener, sensor, SAMPLE_US, Handler(thread.looper))
            Thread.sleep(ms)
        } finally {
            sensors.unregisterListener(listener)
            thread.quitSafely()
        }
        return Shaking.of(synchronized(lengths) { lengths.toList() }, ms)
    }

    private fun existing(): PendingIntent? = intent(CHANGED, PendingIntent.FLAG_NO_CREATE)

    /** Mutable, since Play services puts what it found into the intent. */
    private fun intent(action: String, flags: Int): PendingIntent? = PendingIntent.getBroadcast(
        context, 0, Intent(context, ActivityReceiver::class.java).setAction(action), PendingIntent.FLAG_MUTABLE or flags,
    )

    companion object {
        private const val CHANGED = "changed"
        private const val GUESSED = "guessed"

        /** 50 Hz: steps and road are well below 25. */
        private const val SAMPLE_US = 20_000
        private val WATCHED = listOf(
            DetectedActivity.STILL, DetectedActivity.WALKING, DetectedActivity.RUNNING,
            DetectedActivity.ON_BICYCLE, DetectedActivity.IN_VEHICLE,
        )

        private val waiting = CopyOnWriteArraySet<CompletableFuture<MovementGuess?>>()

        internal fun receive(context: Context, intent: Intent) {
            if (intent.action == GUESSED) {
                // Left behind by a process that ended while it waited, it would go on for good.
                if (waiting.isEmpty()) return AndroidActivity(context).stopGuessing()
                val best = ActivityRecognitionResult.extractResult(intent)?.mostProbableActivity ?: return
                // The phone was picked up, which says nothing of the person. The next one may.
                if (best.type == DetectedActivity.TILTING) return
                waiting.forEach { it.complete(MovementGuess(movement(best.type), best.confidence)) }
                return
            }
            val events = ActivityTransitionResult.extractResult(intent)?.transitionEvents ?: return
            // Events are dated by the time since the phone started.
            val started = System.currentTimeMillis() - SystemClock.elapsedRealtime()
            ActivityStore(context).update { history ->
                events.fold(history) { h, e ->
                    h.plus(MovementChange(movement(e.activityType), started + e.elapsedRealTimeNanos / 1_000_000))
                }
            }
        }
    }
}

class ActivityReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = AndroidActivity.receive(context, intent)
}
