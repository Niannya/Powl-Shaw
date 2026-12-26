package com.powlshaw.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyNotYetValidException
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import android.util.Base64
import java.security.InvalidKeyException
import java.security.KeyStore
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class LegacySecureStorageBridge(context: Context) {
    private val legacy = context.getSharedPreferences("WSSecureStorageSharedPreferences", Context.MODE_PRIVATE)
    private val current = context.getSharedPreferences("powlshaw_v3", Context.MODE_PRIVATE)
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private val alias = "com.powlshaw.app.v3"
    private val transform = "AES/GCM/NoPadding"

    // Null means the stored ciphertext cannot be recovered. Let provider,
    // keystore and I/O failures reach the caller so a later read can retry.
    private fun decrypt(encoded: String, key: String, aad: String?): String? {
        val parts = encoded.split('\u0010', limit = 3)
        if (parts.size != 2) return null
        val ciphertext: ByteArray
        val iv: ByteArray
        try {
            ciphertext = Base64.decode(parts[0], Base64.DEFAULT)
            iv = Base64.decode(parts[1], Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return null
        }
        // AndroidKeyStore AES-GCM uses a 96-bit IV and our 128-bit tag.
        if (iv.size != 12 || ciphertext.size < 16) return null
        return try {
            val secret = store.getKey(key, null) as? SecretKey ?: return null
            val cipher = Cipher.getInstance(transform)
            cipher.init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, iv))
            aad?.let { cipher.updateAAD(it.toByteArray()) }
            cipher.doFinal(ciphertext).decodeToString()
        } catch (_: AEADBadTagException) {
            null
        } catch (_: KeyPermanentlyInvalidatedException) {
            null
        } catch (error: InvalidKeyException) {
            // Authentication, clock and wrapped provider errors may resolve on retry.
            if (error is UserNotAuthenticatedException || error is KeyNotYetValidException ||
                error.cause != null) throw error
            null
        }
    }

    @Synchronized
    fun access(args: VaultArgs): String? {
        val key = args.key
        require(key.matches(Regex("[a-zA-Z0-9_-]{1,180}")))
        when (args.op) {
            "legacy" -> {
                require(key.startsWith("device_token_") || key.startsWith("byos_refresh_"))
                val old = "capacitor-storage_$key"
                val encoded = legacy.getString(old, null) ?: return null
                if (!store.containsAlias(old)) return null
                return decrypt(encoded, old, null)
            }
            "get" -> {
                val encoded = try {
                    current.getString(key, null) ?: return null
                } catch (_: ClassCastException) {
                    // A non-string preference cannot be a V3 ciphertext.
                    null
                }
                val value = encoded?.let { decrypt(it, alias, key) }
                if (value == null) current.edit().remove(key).apply()
                return value
            }
            "remove" -> check(current.edit().remove(key).commit())
            "set" -> {
                val secret = store.getKey(alias, null) as? SecretKey ?: KeyGenerator
                    .getInstance("AES", "AndroidKeyStore").apply {
                        init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or
                            KeyProperties.PURPOSE_DECRYPT).setBlockModes("GCM")
                            .setEncryptionPaddings("NoPadding").build())
                    }.generateKey()
                val cipher = Cipher.getInstance(transform)
                cipher.init(Cipher.ENCRYPT_MODE, secret)
                cipher.updateAAD(key.toByteArray())
                val data = cipher.doFinal(requireNotNull(args.value).toByteArray())
                val encoded = Base64.encodeToString(data, Base64.NO_WRAP) + '\u0010' +
                    Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
                check(current.edit().putString(key, encoded).commit())
            }
            else -> error("Unknown operation")
        }
        return null
    }
}
