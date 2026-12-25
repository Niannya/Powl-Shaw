package com.powlshaw.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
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

    private fun decrypt(encoded: String, key: String, aad: String?): String {
        val parts = encoded.split('\u0010')
        require(parts.size == 2)
        val cipher = Cipher.getInstance(transform)
        cipher.init(Cipher.DECRYPT_MODE, store.getKey(key, null) as SecretKey,
            GCMParameterSpec(128, Base64.decode(parts[1], Base64.DEFAULT)))
        aad?.let { cipher.updateAAD(it.toByteArray()) }
        return cipher.doFinal(Base64.decode(parts[0], Base64.DEFAULT)).decodeToString()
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
                return try {
                    decrypt(encoded, old, null)
                } catch (_: javax.crypto.AEADBadTagException) {
                    null
                } catch (_: android.security.keystore.KeyPermanentlyInvalidatedException) {
                    null
                } catch (_: IllegalArgumentException) {
                    null
                }
            }
            "get" -> return current.getString(key, null)?.let { decrypt(it, alias, key) }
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