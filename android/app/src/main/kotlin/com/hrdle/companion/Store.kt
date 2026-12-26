package com.hrdle.companion

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Which server, and the token for it under a key that cannot leave the phone. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("server", Context.MODE_PRIVATE)

    data class Server(val url: String, val token: String)

    fun load(): Server? {
        val url = prefs.getString("url", null) ?: return null
        val sealed = prefs.getString("token", null)?.let { Base64.decode(it, Base64.NO_WRAP) } ?: return null
        // A key lost with a restore or a reset leaves nothing to read; the
        // person pairs again.
        return runCatching {
            val cipher = Cipher.getInstance(ALGORITHM)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, sealed, 0, 12))
            Server(url, String(cipher.doFinal(sealed, 12, sealed.size - 12)))
        }.getOrNull()
    }

    fun save(server: Server) {
        val cipher = Cipher.getInstance(ALGORITHM).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = cipher.iv + cipher.doFinal(server.token.toByteArray())
        prefs.edit().putString("url", server.url).putString("token", Base64.encodeToString(sealed, Base64.NO_WRAP)).apply()
    }

    fun clear() = prefs.edit().clear().apply()

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    private companion object {
        const val ALIAS = "relay-token"
        const val ALGORITHM = "AES/GCM/NoPadding"
    }
}
