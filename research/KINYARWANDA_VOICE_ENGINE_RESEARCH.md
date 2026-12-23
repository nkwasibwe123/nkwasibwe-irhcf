# Kinyarwanda-first voice engine research and implementation plan

Updated: 2026-12-23

## Product requirements

General Chat voice should:
- Start speaking as soon as a safe, meaningful response segment is ready; do not wait for an entire long response.
- Preserve conversation state across short network interruptions, reconnect with bounded retries, and clearly disclose when offline operation is unavailable.
- Detect the spoken language when the user chooses Auto; respect an explicit language choice.
- Treat Kinyarwanda as a first-class language: natural pronunciation, ordinary spoken vocabulary, correct names, number reading, sentence rhythm and regional variation.
- Support other languages with voices that match the selected language, rather than silently speaking with an unrelated voice.
- Preserve every explicit user requirement through transcription, planning, execution and final verification.

## Current implementation facts

- `voice-client.js` uses WebRTC for live voice when configured and browser SpeechRecognition as a fallback.
- `app.js` uses browser `speechSynthesis` for spoken assistant replies and authenticated audio transcription for uploaded/recorded audio.
- `backend/server.js` exposes authenticated `/api/voice/realtime`, `/api/media/transcribe`, and `/api/media/speech`.
- The local transcription path uses whisper.cpp when configured. The phone's currently verified Qwen3-0.6B model is text-only; it is not a speech recognizer or speech synthesizer.
- Browser SpeechRecognition and SpeechSynthesis availability, installed voices, language coverage and network dependence vary by browser/device. They cannot be treated as a guaranteed offline multilingual engine.

## Candidate models found in public model cards

### Kinyarwanda ASR

1. `akera/whisper-large-v3-kin-full`
   - Model card says it is fine-tuned for Kinyarwanda using about 1,400 hours of speech.
   - On its stated 300-sample dev subset, reported WER is 7.14% and CER is 1.88%; the card reports 10.90% WER for its 100-hour variant and 12.51% for the 50-hour variant.
   - It is a 2B-parameter model, MIT-licensed, and not listed as deployed by an inference provider. It is a strong server/research benchmark candidate, not a sensible first install on a constrained Android phone.
   - Model card: https://huggingface.co/akera/whisper-large-v3-kin-1000h-v2
   - Evaluation project: https://github.com/SunbirdAI/kinyarwanda-whisper-eval

2. `benax-rw/KinyaWhisper`
   - A smaller research baseline fine-tuned from Whisper, but its model card says it used 102 manually labelled WAV files. Treat it as an experimental comparison, not evidence of broad accent/noise robustness.
   - Model card: https://huggingface.co/benax-rw/KinyaWhisper

### Multilingual TTS including Kinyarwanda

1. `Sunbird/sunflower-pocket-tts-multilingual-6l`
   - Its model card lists 20 languages including Kinyarwanda, English, French, Swahili, Luganda, Lugbara and others.
   - The card reports CPU synthesis several times faster than real time and approximately one to two seconds per sentence with eight threads on the described CPU setup.
   - It uses a 3–10 second clean reference clip to set speaker and language; a reference clip in a different language can pull pronunciation toward that language.
   - The card reports WER 0.33 for the 6-layer student vs 0.41 for its teacher on its own ASR evaluation; original recordings score 0.30. This is not directly comparable to ASR WER from another benchmark.
   - License: CC-BY-4.0. The repository is gated and requires Hugging Face access approval/login. Do not download, deploy or depend on it until access and the license/attribution obligations are reviewed.
   - Model card: https://huggingface.co/Sunbird/sunflower-pocket-tts-multilingual-6l

2. `Professor/MiraTTS-Kinyarwanda-Phase1`
   - Kinyarwanda/English, Apache-2.0 according to its model card; 0.5B Qwen2.5 backbone and 28,629 audio-text pairs.
   - Phase 1 is explicitly described as a foundational checkpoint with synthetic-data mixture and occasional artifacts; its suggested inference stack expects a modern NVIDIA GPU. Do not treat it as ready for low-cost Android inference.
   - Model card: https://huggingface.co/Professor/MiraTTS-Kinyarwanda-Phase1

3. `facebook/mms-tts-kin`
   - A compact 36.3M-parameter Kinyarwanda VITS checkpoint and straightforward Transformers inference example.
   - License is CC-BY-NC-4.0, which is non-commercial. It must not be used in a commercial Nkwasibwe service unless licensing permission changes.
   - Model card: https://huggingface.co/facebook/mms-tts-kin

## Recommended staged architecture

1. Keep WebRTC live voice as the low-latency online path, but keep provider credentials server-side and make provider/billing availability explicit.
2. Keep local whisper.cpp transcription as the no-paid-provider offline transcription fallback. Benchmark the actual configured model against Kinyarwanda, English, French and Swahili test recordings before claiming accuracy.
3. Add an optional TTS adapter boundary so browser speech, local TTS and configured server TTS can be selected without changing chat orchestration.
4. Prototype Pocket-TTS 6-layer behind an opt-in adapter only after gated access, dependencies, resource use, attribution and model behavior are checked. Benchmark CPU real-time factor on the actual Render plan and the user's Android device; do not assume the model-card 8-thread timing applies to either.
5. Use the Kinyarwanda Whisper large model as an accuracy reference on a capable test machine. Quantized/smaller variants require their own evaluation before any phone deployment.
6. Stream speech in short sentence-aligned chunks. Keep chunk ordering, cancellation, interruption/barge-in, duplicate prevention and transcript-to-audio alignment tested.
7. Maintain an explicit requirement manifest through the request lifecycle. Before completion, compare requested requirements against delivered artifacts and report omissions or blockers rather than silently dropping them.

## Required benchmark before claiming native-level speech

Create a consented, representative test set with speakers who explicitly agree to recording and use. Include multiple regions/accents, ages (adults only for this test), genders, quiet and noisy environments, phone microphones, code-switching, names, dates, currency, numbers, fast speech and ordinary conversational phrases.

Measure:
- ASR WER/CER by speaker, accent, environment and language.
- TTS listener-rated pronunciation, naturalness, intelligibility and prosody with native Kinyarwanda listeners.
- Time to first audio, real-time factor, reconnect time, dropped/duplicated chunks, battery, RAM and CPU.
- Task success after voice transcription, including whether all user requirements survive.

Never claim “native speaker quality”, “best in the world” or superiority to every AI system without a fair, reproducible, current comparison. Report model version, dataset, sample count, hardware and confidence intervals.

## Current status

- Implemented: assistant speech cleanup on playback error and selection of an installed browser voice matching the requested language where available.
- Implemented: bounded automatic retry after live WebRTC disconnect/failure, online/offline status handling, request timeout and browser-recognition fallback after retries are exhausted.
- Added source-level tests for the voice playback lifecycle and reconnect behavior.
- Not yet implemented: true chunked TTS from streamed General Chat tokens, dedicated local Kinyarwanda TTS integration, Kinyarwanda-specific ASR model deployment, and native-listener benchmark.
- No production configuration, paid service, gated model or external account has been enabled by this research.
