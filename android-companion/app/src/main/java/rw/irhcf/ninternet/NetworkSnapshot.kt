package rw.irhcf.ninternet

/** Transport reported by Android for the currently observed network. */
enum class NetworkTransport { WIFI, CELLULAR, ETHERNET, OTHER, NONE, UNKNOWN }

/** Conservative state exposed to the N-Internet UI. */
enum class InternetState { CONNECTED_VALIDATED, CONNECTED_UNVALIDATED, DISCONNECTED, UNKNOWN }

data class NetworkSnapshot(
    val transport: NetworkTransport = NetworkTransport.UNKNOWN,
    val state: InternetState = InternetState.UNKNOWN,
    val metered: Boolean? = null,
    val observedAtEpochMillis: Long? = null,
) {
    val mayAttemptInternet: Boolean
        get() = state == InternetState.CONNECTED_VALIDATED
}

/**
 * Converts Android network facts into a conservative user-facing snapshot.
 * Missing capabilities are never interpreted as a validated internet path.
 */
object NetworkSnapshotReducer {
    fun reduce(
        hasActiveNetwork: Boolean,
        hasInternetCapability: Boolean,
        isValidated: Boolean,
        isNotMetered: Boolean?,
        transport: NetworkTransport,
        observedAtEpochMillis: Long,
    ): NetworkSnapshot {
        val state = when {
            !hasActiveNetwork -> InternetState.DISCONNECTED
            !hasInternetCapability -> InternetState.CONNECTED_UNVALIDATED
            isValidated -> InternetState.CONNECTED_VALIDATED
            else -> InternetState.CONNECTED_UNVALIDATED
        }
        return NetworkSnapshot(
            transport = if (hasActiveNetwork) transport else NetworkTransport.NONE,
            state = state,
            metered = isNotMetered?.not(),
            observedAtEpochMillis = observedAtEpochMillis,
        )
    }
}
