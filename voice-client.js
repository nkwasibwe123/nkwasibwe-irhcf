"use strict";

/**
 * Live voice conversation module.
 * Voice-note recording/transcription remains in the existing app.js composer
 * so only one handler owns #voiceButton and its MediaRecorder state.
 */
(() => {
  const liveButton = document.getElementById("liveVoiceButton");
  if (!liveButton) return;

  const API_BASE = String(window.IRHCF_API_BASE_URL || "").replace(/\/$/, "");
  const getToken = () => localStorage.getItem("nkwasibwe_auth_token") || "";
  const authHeaders = () => {
    const token = getToken();
    return token ? { Authorization: "Bearer " + token } : {};
  };
  const setStatus = message => {
    const status = document.getElementById("status");
    if (status) status.textContent = message;
    const connection = document.getElementById("connectionStatus");
    if (connection) connection.textContent = message;
  };
  const setBusy = busy => {
    liveButton.classList.toggle("recording", busy);
    liveButton.setAttribute("aria-pressed", String(busy));
    liveButton.textContent = busy ? "⏹" : "🔊";
    liveButton.title = busy ? "End live voice conversation" : "Start live voice conversation";
  };

  let peer = null;
  let micStream = null;
  let dataChannel = null;
  let remoteAudio = null;
  let live = false;
  let starting = false;
  let fallbackRecognition = null;
  let assistantSpeaking = false;
  let networkRetryTimer = null;
  let networkRetryCount = 0;
  let userEndedVoice = false;
  const MAX_NETWORK_RETRIES = 3;

  const clearNetworkRetry = () => {
    if (networkRetryTimer) clearTimeout(networkRetryTimer);
    networkRetryTimer = null;
  };

  const scheduleRealtimeReconnect = (reason) => {
    if (userEndedVoice || !micStream || networkRetryTimer) return;
    if (networkRetryCount >= MAX_NETWORK_RETRIES) {
      cleanupLive("Live voice could not reconnect after repeated network attempts.");
      userEndedVoice = false;
      startBrowserFallback("Realtime connection could not be restored.");
      return;
    }
    const delay = Math.min(1000 * (2 ** networkRetryCount), 8000);
    networkRetryCount += 1;
    setStatus(reason + " Reconnecting automatically (" + networkRetryCount + "/" + MAX_NETWORK_RETRIES + ")…");
    networkRetryTimer = setTimeout(async () => {
      networkRetryTimer = null;
      if (userEndedVoice || !micStream) return;
      try {
        await establishRealtimeConnection();
        networkRetryCount = 0;
      } catch (error) {
        scheduleRealtimeReconnect("Voice connection interrupted.");
      }
    }, delay);
  };

  // Never let browser speech recognition transcribe IRHCF's own spoken reply.
  // Abort the active recognition segment during playback, then resume listening.
  window.addEventListener("irhcf:assistant-speech-start", () => {
    assistantSpeaking = true;
    if (fallbackRecognition) {
      try { fallbackRecognition.abort(); } catch (_) {}
    }
  });
  window.addEventListener("irhcf:assistant-speech-end", () => {
    assistantSpeaking = false;
    const recognition = fallbackRecognition;
    if (!recognition) return; // User explicitly stopped voice mode.
    setTimeout(() => {
      if (fallbackRecognition !== recognition || assistantSpeaking) return;
      try { recognition.start(); }
      catch (_) { /* onend will retry if the browser requires a fresh segment */ }
    }, 350);
  });

  const cleanupLive = (message = "Live voice conversation ended.") => {
    userEndedVoice = true;
    clearNetworkRetry();
    live = false;
    starting = false;
    if (fallbackRecognition) { try { fallbackRecognition.stop(); } catch (_) {} fallbackRecognition = null; }
    if (dataChannel && dataChannel.readyState !== "closed") dataChannel.close();
    dataChannel = null;
    if (peer) peer.close();
    peer = null;
    if (micStream) micStream.getTracks().forEach(track => track.stop());
    micStream = null;
    if (remoteAudio) {
      remoteAudio.pause();
      remoteAudio.srcObject = null;
      remoteAudio.remove();
    }
    remoteAudio = null;
    setBusy(false);
    setStatus(message);
  };

  function startBrowserFallback(reason) {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) {
      setBusy(false);
      setStatus(reason + " Browser speech recognition is unavailable. Use the regular chat microphone.");
      return;
    }
    const recognition = new Recognition();
    fallbackRecognition = recognition;
    // Respect an explicitly selected app language; otherwise follow the
    // device/browser locale instead of hard-coding Kinyarwanda. Hard-coding
    // rw-RW caused short English utterances such as "hi hi" to be misheard.
    const savedLanguage = String(localStorage.getItem("nkwasibwe_language_preference") || "auto").trim().toLowerCase();
    const browserLanguage = String(navigator.languages?.[0] || navigator.language || "en-US").trim();
    const selectedLanguage = savedLanguage && savedLanguage !== "auto" ? savedLanguage : browserLanguage;
    const languageTag = selectedLanguage.includes("-")
      ? selectedLanguage
      : ({ rw: "rw-RW", en: "en-US", fr: "fr-FR", sw: "sw-KE" }[selectedLanguage] || selectedLanguage);
    recognition.lang = languageTag;
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    let lastProcessedResultIndex = -1;
    setBusy(true);
    setStatus("Live voice fallback is listening continuously. Speak naturally; tap ⏹ to finish or switch to typing.");
    recognition.onresult = event => {
      if (assistantSpeaking) return;
      const startIndex = Math.max(event.resultIndex || 0, lastProcessedResultIndex + 1);
      const finalResults = [];
      for (let i = startIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result?.isFinal) continue;
        lastProcessedResultIndex = i;
        finalResults.push(result);
      }
      const text = finalResults.map(r => r[0]?.transcript || "").join(" ").trim();
      if (!text) return;
      const input = document.getElementById("userInput");
      const send = document.getElementById("sendButton");
      if (!input || !send) { setStatus("Chat input was not found."); return; }
      input.value = text;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      try { sessionStorage.setItem("irhcf_reply_in_voice", "1"); } catch (_) {}
      setStatus("Heard: “" + text.slice(0, 100) + "” — sending to IRHCF…");
      send.click();
    };
    recognition.onerror = event => {
      if (assistantSpeaking || event.error === "aborted") return;
      // no-speech is recoverable in continuous mode; let onend restart it.
      if (event.error === "no-speech") return;
      setBusy(false);
      fallbackRecognition = null;
      setStatus("Browser voice error: " + (event.error || "microphone error") + ". You can use the normal chat.");
    };
    recognition.onend = () => {
      // Some mobile browsers end a continuous recognition segment after a pause.
      // Restart it while this conversation is still active, but never after the
      // user taps Stop or switches away from voice.
      if (fallbackRecognition !== recognition || assistantSpeaking) return;
      setTimeout(() => {
        if (fallbackRecognition !== recognition || assistantSpeaking) return;
        try { lastProcessedResultIndex = -1; recognition.start(); }
        catch (_) { setStatus("Voice listening paused. Tap 🔊 to resume or type your message."); }
      }, 250);
    };
    try { recognition.start(); } catch (error) {
      fallbackRecognition = null;
      setBusy(false);
      setStatus("Browser voice could not start: " + (error.message || "microphone unavailable"));
    }
  }

  async function establishRealtimeConnection() {
    if (userEndedVoice || !micStream) throw new Error("Voice session was stopped.");
    if (peer) peer.close();
    if (dataChannel && dataChannel.readyState !== "closed") dataChannel.close();
    peer = new RTCPeerConnection();
    const currentPeer = peer;
    currentPeer.ontrack = event => {
      if (!remoteAudio) return;
      remoteAudio.srcObject = event.streams[0];
      remoteAudio.play().catch(() => setStatus("Tap the page once to allow voice playback."));
    };
    currentPeer.addEventListener("connectionstatechange", () => {
      if (peer !== currentPeer || userEndedVoice) return;
      if (currentPeer.connectionState === "connected") {
        networkRetryCount = 0;
        clearNetworkRetry();
        setStatus("Live voice is ready. Speak naturally; tap ⏹ to end.");
      } else if (currentPeer.connectionState === "disconnected") {
        live = false;
        scheduleRealtimeReconnect("Network changed or voice connection was interrupted.");
      } else if (currentPeer.connectionState === "failed") {
        live = false;
        scheduleRealtimeReconnect("Voice network connection failed.");
      }
    });

    dataChannel = currentPeer.createDataChannel("oai-events");
    const currentChannel = dataChannel;
    currentChannel.addEventListener("open", () => {
      if (peer !== currentPeer || userEndedVoice) return;
      live = true;
      starting = false;
      networkRetryCount = 0;
      clearNetworkRetry();
      setStatus("Live voice is ready. Speak naturally; tap ⏹ to end.");
    });
    currentChannel.addEventListener("message", event => {
      if (peer !== currentPeer) return;
      try {
        const item = JSON.parse(event.data);
        if (item.type === "error") {
          setStatus(item.error?.message || "Live voice returned an error.");
        } else if (item.type === "response.output_audio_transcript.done") {
          setStatus("IRHCF: " + String(item.transcript || "").slice(0, 180));
        } else if (item.type === "input_audio_buffer.speech_started") {
          setStatus("Listening…");
        }
      } catch (_) {}
    });

    micStream.getTracks().forEach(track => currentPeer.addTrack(track, micStream));
    const offer = await currentPeer.createOffer();
    await currentPeer.setLocalDescription(offer);
    await waitForIceGathering(currentPeer);
    const localSdp = String(currentPeer.localDescription?.sdp || offer.sdp || "").trim();
    if (!localSdp.startsWith("v=0")) throw new Error("The browser did not create a valid WebRTC offer.");
    const response = await fetch(API_BASE + "/api/voice/realtime", {
      method: "POST",
      headers: { "Content-Type": "application/sdp", ...authHeaders() },
      body: localSdp,
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || "Could not create live voice session.");
    }
    await currentPeer.setRemoteDescription({ type: "answer", sdp: await response.text() });
  }

  function waitForIceGathering(connection, timeoutMs = 4000) {
    if (!connection || connection.iceGatheringState === "complete") return Promise.resolve();
    return new Promise(resolve => {
      let settled = false;
      let timer;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        connection.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = () => {
        if (connection.iceGatheringState === "complete") finish();
      };
      connection.addEventListener("icegatheringstatechange", check);
      timer = setTimeout(finish, timeoutMs);
      check();
    });
  }

  liveButton.addEventListener("click", async () => {
    // The button also controls browser fallback recording. Stop it on the
    // next tap rather than launching a second recognition session.
    if (live || starting || fallbackRecognition || micStream || networkRetryTimer) {
      cleanupLive("Live voice conversation ended.");
      return;
    }
    if (!getToken()) {
      setStatus("Please sign in before starting live voice.");
      return;
    }
    // WebRTC may be missing even when the browser's SpeechRecognition works.
    // Fall back instead of making Live Voice unavailable in that browser.
    if (!window.RTCPeerConnection || !navigator.mediaDevices?.getUserMedia) {
      startBrowserFallback("Realtime voice is unavailable in this browser.");
      return;
    }

    starting = true;
    setBusy(true);
    setStatus("Connecting live voice…");
    try {
      remoteAudio = document.createElement("audio");
      remoteAudio.autoplay = true;
      remoteAudio.playsInline = true;
      remoteAudio.setAttribute("aria-label", "IRHCF voice response");
      remoteAudio.style.display = "none";
      document.body.appendChild(remoteAudio);

      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      await establishRealtimeConnection();
    } catch (error) {
      const reason = error.message || "Live voice could not start.";
      // Keep the microphone session alive for bounded retries when permission
      // was granted. A transient first-request timeout should not immediately
      // force the user onto a less capable browser fallback.
      if (micStream && !userEndedVoice) {
        starting = false;
        live = false;
        setBusy(true);
        scheduleRealtimeReconnect("Realtime connection could not start: " + reason + ".");
        return;
      }
      cleanupLive(reason);
      userEndedVoice = false;
      startBrowserFallback("Realtime unavailable: " + reason);
    }
  });

  window.addEventListener("offline", () => {
    if (live || starting || micStream) setStatus("Internet connection lost. Keeping voice session ready and waiting to reconnect…");
  });
  window.addEventListener("online", () => {
    if (userEndedVoice || !micStream || live || starting) return;
    clearNetworkRetry();
    scheduleRealtimeReconnect("Internet connection restored.");
  });

  window.addEventListener("beforeunload", () => {
    if (live || starting) cleanupLive("Live voice session closed.");
  });
})();
