package com.hrdle.companion

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.graphics.drawable.Icon
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.HttpDataSource
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.ProgressiveMediaSource
import androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy
import androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy
import com.hrdle.companion.core.LanException
import com.hrdle.companion.core.SpeakerAsk
import com.hrdle.companion.core.SpeakerProvider
import com.hrdle.companion.core.SpeakerState
import com.hrdle.companion.core.SpeakerState.Phase
import okhttp3.OkHttpClient
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import kotlin.math.roundToInt

/**
 * Sound for the server, for as long as the relay is on.
 *
 * Two players: what was asked to play, and texts read aloud. The second asks
 * Android for the sound for a while only, so that whatever was playing, another
 * app's music included, stops and goes on by itself.
 */
@OptIn(UnstableApi::class)
class AndroidSpeaker(
    private val context: Context,
    private val server: Store.Server,
    /** The button in the notification for each of [PAUSE], [RESUME] and [STOP]. */
    private val command: (String) -> PendingIntent,
) : SpeakerProvider {
    private val main = Handler(Looper.getMainLooper())
    private val store = Store(context)
    private val audio = context.getSystemService(AudioManager::class.java)
    private val notifications = context.getSystemService(NotificationManager::class.java)
    private val voice = Voice(context)

    /** Asked for here, since ExoPlayer asks by itself only for good. */
    private val moment = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
            android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_ASSISTANT)
                .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH).build(),
        )
        .setOnAudioFocusChangeListener({ change ->
            // A text is not taken up again in the middle.
            if (change != AudioManager.AUDIOFOCUS_GAIN) {
                silence()
                show()
            }
        }, main)
        .build()

    // Below, on the main thread only.
    private var program: ExoPlayer? = null
    private var speech: ExoPlayer? = null
    private var session: MediaSession? = null
    private var playing: SpeakerAsk.Play? = null
    private var starting: CompletableFuture<Unit>? = null
    private var error: String? = null
    private var released = false
    /** The title and the button the notification has now. */
    private var notified: Pair<String, Boolean>? = null
    /** Counts what silences a text, for one still being made into speech. */
    private var silenced = 0

    init {
        notifications.cancel(NOTIFICATION)
        notifications.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(R.string.channel_speaker), NotificationManager.IMPORTANCE_LOW),
        )
    }

    override fun handle(ask: SpeakerAsk, timeoutMs: Long): SpeakerState {
        if (!store.playsSound) throw off()
        when (ask) {
            is SpeakerAsk.Play -> {
                val started = CompletableFuture<Unit>()
                onMain { play(ask, started) }
                try {
                    started.get(timeoutMs, TimeUnit.MILLISECONDS)
                } catch (_: TimeoutException) {
                    // Still loading, which is what the answer then says.
                } catch (e: ExecutionException) {
                    throw e.cause ?: e
                }
            }
            is SpeakerAsk.Say -> {
                val before = onMain { silenced }
                val file = voice.speak(ask.text, ask.lang, timeoutMs)
                onMain { if (before == silenced) say(file) else file.delete() }
            }
            is SpeakerAsk.Volume -> setVolume(ask.percent)
            SpeakerAsk.Pause -> onMain(::pause)
            SpeakerAsk.Resume -> onMain(::resume)
            SpeakerAsk.Stop -> onMain(::stop)
            SpeakerAsk.Status -> Unit
        }
        return onMain(::state)
    }

    private fun off() = LanException("speaker-off", "playing sound is off in the app")

    private fun <T> onMain(work: () -> T): T {
        val done = CompletableFuture<T>()
        main.post {
            runCatching {
                if (released || !store.playsSound) throw off()
                work()
            }.fold(done::complete, done::completeExceptionally)
        }
        try {
            return done.get(5, TimeUnit.SECONDS)
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun play(ask: SpeakerAsk.Play, started: CompletableFuture<Unit>) {
        val player = program ?: ExoPlayer.Builder(context)
            .setMediaSourceFactory(ProgressiveMediaSource.Factory(ownServer()).setLoadErrorHandlingPolicy(Patient))
            .setAudioAttributes(attributes(C.USAGE_MEDIA, C.AUDIO_CONTENT_TYPE_MUSIC), true)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_NETWORK)
            .build().also {
                it.addListener(ProgramListener())
                program = it
            }
        starting?.completeExceptionally(LanException("cannot-play", "something else was played instead"))
        starting = started
        playing = ask
        error = null
        player.setMediaItem(MediaItem.fromUri(SpeakerAsk.audioUrl(server.url, ask.audio)))
        player.prepare()
        player.play()
        show()
    }

    /** Follows no redirect, so that the server is the one place it reaches. */
    private fun ownServer(): OkHttpDataSource.Factory {
        val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
            .connectTimeout(10, TimeUnit.SECONDS).readTimeout(15, TimeUnit.SECONDS).build()
        return OkHttpDataSource.Factory(client).setDefaultRequestProperties(mapOf("Authorization" to "Bearer ${server.token}"))
    }

    private fun say(file: File) {
        if (!speaking && audio.requestAudioFocus(moment) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            file.delete()
            throw LanException("cannot-play", "a call or another app keeps the sound to itself")
        }
        val player = speech ?: ExoPlayer.Builder(context)
            .setMediaSourceFactory(ProgressiveMediaSource.Factory(DefaultDataSource.Factory(context)))
            .setAudioAttributes(attributes(C.USAGE_ASSISTANT, C.AUDIO_CONTENT_TYPE_SPEECH), false)
            .setHandleAudioBecomingNoisy(true)
            .setWakeMode(C.WAKE_MODE_LOCAL)
            .build().also {
                it.addListener(SpeechListener())
                speech = it
            }
        player.addMediaItem(MediaItem.fromUri(Uri.fromFile(file)))
        player.prepare()
        player.play()
        show()
    }

    private fun attributes(usage: Int, content: Int) = AudioAttributes.Builder().setUsage(usage).setContentType(content).build()

    /** Pausing ends a text: what plays under it would otherwise start instead. */
    fun pause() {
        silence()
        program?.takeIf { playing != null }?.let {
            it.pause()
            // Held open, a radio would go on using the phone's data.
            if (playing?.live == true) it.stop()
        }
        show()
    }

    fun resume() {
        val player = program
        if (player == null || playing == null) {
            if (speaking) return
            throw LanException("nothing-playing", "nothing was playing")
        }
        if (player.playbackState == Player.STATE_IDLE) {
            // From where it was, a radio would stay silent until it had caught up.
            player.seekToDefaultPosition()
            player.prepare()
        }
        player.play()
        show()
    }

    fun stop() {
        silence()
        error = null
        end()
    }

    private fun silence() {
        silenced++
        speech?.run {
            stop()
            clearMediaItems()
        }
        audio.abandonAudioFocusRequest(moment)
        voice.clear()
    }

    private fun end() {
        playing = null
        starting?.completeExceptionally(LanException("cannot-play", error ?: "stopped"))
        starting = null
        program?.run {
            stop()
            clearMediaItems()
        }
        show()
    }

    fun release() {
        stop()
        released = true
        program?.release()
        speech?.release()
        session?.release()
        voice.release()
    }

    private val speaking get() = (speech?.mediaItemCount ?: 0) > 0

    private fun phase(): Phase {
        val player = program
        return when {
            player == null || playing == null -> Phase.IDLE
            !player.playWhenReady -> Phase.PAUSED
            player.playbackSuppressionReason != Player.PLAYBACK_SUPPRESSION_REASON_NONE -> Phase.WAITING
            player.playbackState == Player.STATE_READY -> Phase.PLAYING
            else -> Phase.LOADING
        }
    }

    private fun state(): SpeakerState {
        val length = program?.duration?.takeIf { playing?.live == false && it != C.TIME_UNSET }
        return SpeakerState(
            phase(), playing?.title, playing?.live == true,
            program?.currentPosition?.takeIf { playing != null }, length, volume(), speaking, error,
        )
    }

    private fun volume(): Int {
        val most = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        return (audio.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f / most).roundToInt()
    }

    private fun setVolume(percent: Int) {
        if (audio.isVolumeFixed) throw LanException("failed", "the volume of this phone cannot be changed")
        val most = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        // Anything above 0 is heard.
        val step = (percent * most / 100f).roundToInt().coerceAtLeast(if (percent > 0) 1 else 0)
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, step, 0)
    }

    /** The lock screen and the notification, as things are now. */
    private fun show() {
        if (released) return
        if (playing == null && !speaking) {
            session?.isActive = false
            notifications.cancel(NOTIFICATION)
            notified = null
            return
        }
        val session = session ?: newSession().also { session = it }
        val title = if (speaking) context.getString(R.string.speaker_reading) else playing?.title.orEmpty()
        val on = speaking || phase().let { it != Phase.PAUSED && it != Phase.IDLE }
        val state = when {
            speaking -> PlaybackState.STATE_PLAYING
            phase() == Phase.LOADING -> PlaybackState.STATE_BUFFERING
            on -> PlaybackState.STATE_PLAYING
            else -> PlaybackState.STATE_PAUSED
        }
        val length = program?.duration?.takeIf { !speaking && playing?.live == false && it != C.TIME_UNSET }
        val position = if (length == null) PlaybackState.PLAYBACK_POSITION_UNKNOWN else program?.currentPosition ?: 0
        session.setMetadata(
            MediaMetadata.Builder().putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, context.getString(R.string.product))
                .putLong(MediaMetadata.METADATA_KEY_DURATION, length ?: -1).build(),
        )
        session.setPlaybackState(
            PlaybackState.Builder()
                .setState(state, position, if (state == PlaybackState.STATE_PLAYING && phase() != Phase.WAITING) 1f else 0f)
                .setActions(
                    PlaybackState.ACTION_PLAY or PlaybackState.ACTION_PAUSE or PlaybackState.ACTION_PLAY_PAUSE or
                        PlaybackState.ACTION_STOP or if (length == null) 0 else PlaybackState.ACTION_SEEK_TO,
                )
                // Android's own controls have no button for ACTION_STOP.
                .addCustomAction(STOP, context.getString(R.string.speaker_stop), R.drawable.ic_stop)
                .build(),
        )
        session.isActive = true
        // Android drops updates of a notification that come too fast.
        if (notified == title to on) return
        notified = title to on
        val toggle = if (on) {
            action(R.drawable.ic_pause, R.string.speaker_pause, PAUSE)
        } else {
            action(R.drawable.ic_play, R.string.speaker_resume, RESUME)
        }
        notifications.notify(
            NOTIFICATION,
            Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_relay)
                .setContentTitle(title)
                .setContentText(context.getString(R.string.product))
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setCategory(Notification.CATEGORY_TRANSPORT)
                .setOngoing(on)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setDeleteIntent(command(STOP))
                .addAction(toggle)
                .addAction(action(R.drawable.ic_stop, R.string.speaker_stop, STOP))
                .setStyle(Notification.MediaStyle().setMediaSession(session.sessionToken).setShowActionsInCompactView(0, 1))
                .build(),
        )
    }

    private fun action(icon: Int, label: Int, what: String) =
        Notification.Action.Builder(Icon.createWithResource(context, icon), context.getString(label), command(what)).build()

    /** Also what a car's own buttons reach. */
    private fun newSession() = MediaSession(context, "speaker").apply {
        setCallback(
            object : MediaSession.Callback() {
                override fun onPlay() = press(RESUME)
                override fun onPause() = press(PAUSE)
                override fun onStop() = press(STOP)
                override fun onSeekTo(pos: Long) {
                    program?.seekTo(pos)
                }
                override fun onCustomAction(action: String, extras: Bundle?) = press(action)
            },
            main,
        )
    }

    fun press(what: String) {
        when (what) {
            PAUSE -> pause()
            RESUME -> runCatching(::resume)
            STOP -> stop()
        }
    }

    private inner class ProgramListener : Player.Listener {
        override fun onEvents(player: Player, events: Player.Events) {
            if (playing == null) return
            if (player.playbackState == Player.STATE_READY) {
                starting?.complete(Unit)
                starting = null
            }
            if (player.playbackState == Player.STATE_ENDED) end() else show()
        }

        override fun onPlayerError(e: PlaybackException) {
            error = when ((e.cause as? HttpDataSource.InvalidResponseCodeException)?.responseCode) {
                null -> e.errorCodeName
                401 -> "the server no longer knows this phone"
                404 -> "the server no longer has it; play it again"
                else -> "the server cannot get it"
            }
            end()
        }
    }

    private inner class SpeechListener : Player.Listener {
        override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_ENDED) finish()
        }

        override fun onPlayerError(e: PlaybackException) {
            error = e.errorCodeName
            finish()
        }

        private fun finish() {
            silence()
            show()
        }
    }

    /** Through a tunnel, and not past what the server has said no to. */
    private object Patient : DefaultLoadErrorHandlingPolicy() {
        override fun getMinimumLoadableRetryCount(dataType: Int) = 100

        override fun getRetryDelayMsFor(info: LoadErrorHandlingPolicy.LoadErrorInfo): Long {
            val code = (info.exception as? HttpDataSource.InvalidResponseCodeException)?.responseCode
            return if (code != null && code in 400..499) C.TIME_UNSET else super.getRetryDelayMsFor(info)
        }
    }

    companion object {
        const val PAUSE = "speaker-pause"
        const val RESUME = "speaker-resume"
        const val STOP = "speaker-stop"
        private const val CHANNEL = "speaker"
        const val NOTIFICATION = 3
    }
}
