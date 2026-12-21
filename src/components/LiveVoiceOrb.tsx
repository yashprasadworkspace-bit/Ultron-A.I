import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Mic, MicOff, Send, Volume2, VolumeX, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  classifyVoiceCaptureError,
  cleanTextForSpeech,
  MAX_RECORDING_BYTES,
  MAX_RECORDING_DURATION_MS,
  pickSupportedAudioRecorderMimeType,
  sanitizeSpokenTranscript,
  stopAllSpeech,
  TRANSCRIBE_FETCH_TIMEOUT_MS,
} from '../lib/voiceEngine';
import { auth } from '../lib/firebase';
import { buildAuthApiHeaders } from '../lib/storage';
import {
  EASE_PANEL,
  TACTILE_HOVER,
  TACTILE_TAP,
  TACTILE_TRANSITION,
} from '../lib/motionPresets';

interface LiveVoiceOrbProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmitVoicePrompt: (text: string) => void;
  onStopSpeaking: () => void;
  isGenerating: boolean;
  isSpeaking: boolean;
  latestReplyPreview: string;
  coreGlowColor: string;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    [index: number]: {
      [index: number]: { transcript: string };
      isFinal: boolean;
    };
    length: number;
  };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart?: (() => void) | null;
  onaudiostart?: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

const AUTO_SEND_SILENCE_MS = 1200;
const METER_BAR_COUNT = 15;
const EMPTY_METER_BANDS = Array.from({ length: METER_BAR_COUNT }, () => 0);

export const LiveVoiceOrb: React.FC<LiveVoiceOrbProps> = ({
  isOpen,
  onClose,
  onSubmitVoicePrompt,
  onStopSpeaking,
  isGenerating,
  isSpeaking,
  latestReplyPreview,
  coreGlowColor,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [phase, setPhase] = useState<
    'idle' | 'listening' | 'sending' | 'recording-fallback' | 'transcribing'
  >('idle');
  const [transcript, setTranscript] = useState('');
  const [lastSentPrompt, setLastSentPrompt] = useState('');
  const [statusMessage, setStatusMessage] = useState('Tap the orb to speak hands-free.');
  const [amplitude, setAmplitude] = useState(0);
  const [meterBands, setMeterBands] = useState<number[]>(EMPTY_METER_BANDS);
  const [meterActive, setMeterActive] = useState(false);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTextRef = useRef('');
  const latestTranscriptRef = useRef('');
  const hasSubmittedTurnRef = useRef(false);
  const watchdogRef = useRef<number | null>(null);
  const silenceTimerRef = useRef<number | null>(null);
  const autoResumeTimerRef = useRef<number | null>(null);
  const maxDurationTimerRef = useRef<number | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const fallbackStreamRef = useRef<MediaStream | null>(null);
  const discardFallbackRef = useRef(false);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const orbSessionIdRef = useRef(0);
  const audioChunksRef = useRef<Blob[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const mediaSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const meterOwnedStreamRef = useRef<MediaStream | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const meterSessionRef = useRef(0);
  const smoothedAmplitudeRef = useRef(0);
  const wasSpeakingRef = useRef(false);
  const wasGeneratingRef = useRef(false);
  const isOpenRef = useRef(isOpen);

  useEffect(() => {
    isOpenRef.current = isOpen;
  }, [isOpen]);

  const clearTimers = useCallback(() => {
    if (watchdogRef.current) {
      window.clearTimeout(watchdogRef.current);
      watchdogRef.current = null;
    }
    if (silenceTimerRef.current) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
    if (autoResumeTimerRef.current) {
      window.clearTimeout(autoResumeTimerRef.current);
      autoResumeTimerRef.current = null;
    }
    if (maxDurationTimerRef.current) {
      window.clearTimeout(maxDurationTimerRef.current);
      maxDurationTimerRef.current = null;
    }
  }, []);

  const stopAmplitudeMeter = useCallback(() => {
    meterSessionRef.current += 1;

    if (meterRafRef.current !== null) {
      window.cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }

    if (mediaSourceRef.current) {
      try {
        mediaSourceRef.current.disconnect();
      } catch {
        // ignore
      }
      mediaSourceRef.current = null;
    }

    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // ignore
      }
      analyserRef.current = null;
    }

    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      if (ctx.state !== 'closed') {
        void ctx.close().catch(() => {});
      }
    }

    if (meterOwnedStreamRef.current) {
      meterOwnedStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      meterOwnedStreamRef.current = null;
    }

    smoothedAmplitudeRef.current = 0;
    setAmplitude(0);
    setMeterBands(EMPTY_METER_BANDS);
    setMeterActive(false);
  }, []);

  const startAmplitudeMeter = useCallback(
    async (existingStream?: MediaStream) => {
      stopAmplitudeMeter();
      if (typeof window === 'undefined' || !isOpenRef.current) return;

      const win = window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      };
      const AudioContextCtor = win.AudioContext || win.webkitAudioContext;
      if (!AudioContextCtor) return;

      const sessionId = meterSessionRef.current;
      let stream = existingStream || null;
      const ownsStream = !existingStream;

      if (!stream) {
        if (!navigator.mediaDevices?.getUserMedia) return;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
          return;
        }
      }

      // Bail out if recording stopped or modal closed while awaiting mic permission
      if (sessionId !== meterSessionRef.current || !isOpenRef.current) {
        if (ownsStream) {
          stream.getTracks().forEach((track) => track.stop());
        }
        return;
      }

      if (ownsStream) {
        meterOwnedStreamRef.current = stream;
      }

      try {
        const audioCtx = new AudioContextCtor();
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }

        if (sessionId !== meterSessionRef.current || !isOpenRef.current) {
          void audioCtx.close().catch(() => {});
          if (ownsStream && meterOwnedStreamRef.current) {
            meterOwnedStreamRef.current.getTracks().forEach((track) => track.stop());
            meterOwnedStreamRef.current = null;
          }
          return;
        }

        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.72;

        const source = audioCtx.createMediaStreamSource(stream);
        source.connect(analyser);

        audioContextRef.current = audioCtx;
        analyserRef.current = analyser;
        mediaSourceRef.current = source;
        setMeterActive(true);

        const timeData = new Uint8Array(analyser.fftSize);
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const halfCount = Math.floor(METER_BAR_COUNT / 2);
        let lastFrameTs = 0;

        const tick = (ts: number) => {
          if (sessionId !== meterSessionRef.current || !analyserRef.current) return;

          if (ts - lastFrameTs >= 32) {
            lastFrameTs = ts;
            analyserRef.current.getByteTimeDomainData(timeData);
            analyserRef.current.getByteFrequencyData(freqData);

            let sumSquares = 0;
            for (let i = 0; i < timeData.length; i++) {
              const centered = (timeData[i] - 128) / 128;
              sumSquares += centered * centered;
            }
            const rms = Math.sqrt(sumSquares / timeData.length);
            const targetLevel = Math.min(1, Math.pow(rms * 3.8, 0.85));
            const nextSmoothed = smoothedAmplitudeRef.current * 0.62 + targetLevel * 0.38;
            smoothedAmplitudeRef.current = nextSmoothed < 0.008 ? 0 : nextSmoothed;

            const nextBands = new Array<number>(METER_BAR_COUNT);
            for (let i = 0; i < METER_BAR_COUNT; i++) {
              const distFromCenter = Math.abs(i - halfCount);
              // Map center bars to richer vocal mid-low bins, outer bars to higher bins
              const binStart = Math.min(freqData.length - 4, 2 + distFromCenter * 4);
              const binAvg =
                (freqData[binStart] + freqData[binStart + 1] + freqData[binStart + 2]) / (3 * 255);
              const centerBias = 1 - (distFromCenter / (halfCount + 1)) * 0.32;
              const combined = Math.min(
                1,
                Math.max(binAvg * 1.15, smoothedAmplitudeRef.current * 0.92) * centerBias,
              );
              nextBands[i] = Number(combined.toFixed(3));
            }

            setAmplitude(Number(smoothedAmplitudeRef.current.toFixed(3)));
            setMeterBands(nextBands);
          }

          meterRafRef.current = window.requestAnimationFrame(tick);
        };

        meterRafRef.current = window.requestAnimationFrame(tick);
      } catch {
        stopAmplitudeMeter();
      }
    },
    [stopAmplitudeMeter],
  );

  const cleanup = useCallback((discardFallback = true) => {
    orbSessionIdRef.current += 1;
    clearTimers();
    stopAmplitudeMeter();

    if (transcribeAbortRef.current) {
      try {
        transcribeAbortRef.current.abort();
      } catch {
        // ignore
      }
      transcribeAbortRef.current = null;
    }

    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      // Detach handlers before stop so no trailing interim/punctuation/end event leaks
      rec.onstart = null;
      rec.onaudiostart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        try {
          rec.abort?.();
        } catch {
          // ignore
        }
      }
    }

    discardFallbackRef.current = discardFallback;
    const recorder = mediaRecorderRef.current;
    if (recorder) {
      if (discardFallback) {
        recorder.ondataavailable = null;
        recorder.onstart = null;
        recorder.onerror = null;
        recorder.onstop = null;
        mediaRecorderRef.current = null;
        audioChunksRef.current = [];
      }
      if (recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // ignore
        }
      } else if (discardFallback) {
        mediaRecorderRef.current = null;
      }
    }

    if (discardFallback && fallbackStreamRef.current) {
      fallbackStreamRef.current.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      fallbackStreamRef.current = null;
    }
  }, [clearTimers, stopAmplitudeMeter]);

  const onSubmitVoicePromptRef = useRef(onSubmitVoicePrompt);
  onSubmitVoicePromptRef.current = onSubmitVoicePrompt;

  const submitVoiceTurn = useCallback(
    (rawText: string) => {
      const cleaned = sanitizeSpokenTranscript(rawText);
      if (!cleaned || hasSubmittedTurnRef.current) {
        return;
      }
      hasSubmittedTurnRef.current = true;
      latestTranscriptRef.current = '';
      finalTextRef.current = '';
      cleanup(true);
      setTranscript('');
      setLastSentPrompt(cleaned);
      setPhase('sending');
      setStatusMessage('Sending to ULTRON A.I.…');
      onSubmitVoicePromptRef.current(cleaned);
    },
    [cleanup],
  );

  const startAudioFallback = useCallback(async () => {
    cleanup(true);
    const mySessionId = orbSessionIdRef.current;
    discardFallbackRef.current = false;
    hasSubmittedTurnRef.current = false;
    latestTranscriptRef.current = '';
    finalTextRef.current = '';
    setTranscript('');
    setStatusMessage('Recording audio clip for Gemini transcription…');

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      setPhase('idle');
      setStatusMessage('Audio recording is not supported in this browser environment.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!isOpenRef.current || mySessionId !== orbSessionIdRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      const audioTracks = stream.getAudioTracks();
      if (audioTracks.length === 0 || audioTracks.every((t) => t.readyState === 'ended')) {
        stream.getTracks().forEach((t) => t.stop());
        setPhase('idle');
        setStatusMessage('No active microphone audio track available. Check your audio input.');
        return;
      }

      fallbackStreamRef.current = stream;
      void startAmplitudeMeter(stream);

      const preferredMime = pickSupportedAudioRecorderMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      const resolvedMime = recorder.mimeType || preferredMime || 'audio/webm';

      audioChunksRef.current = [];
      let totalRecordedBytes = 0;

      // Detect hardware disconnect mid-recording
      audioTracks.forEach((track) => {
        track.onended = () => {
          if (mediaRecorderRef.current === recorder && recorder.state !== 'inactive') {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
          }
        };
      });

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          totalRecordedBytes += e.data.size;
          audioChunksRef.current.push(e.data);
          if (totalRecordedBytes >= MAX_RECORDING_BYTES && recorder.state === 'recording') {
            try {
              recorder.stop();
            } catch {
              // ignore
            }
          }
        }
      };

      recorder.onerror = () => {
        if (maxDurationTimerRef.current) {
          window.clearTimeout(maxDurationTimerRef.current);
          maxDurationTimerRef.current = null;
        }
        stopAmplitudeMeter();
        stream.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        if (fallbackStreamRef.current === stream) {
          fallbackStreamRef.current = null;
        }
        if (mediaRecorderRef.current === recorder) {
          mediaRecorderRef.current = null;
          setPhase('idle');
          setStatusMessage('Microphone recording was interrupted — tap the orb to try again.');
        }
      };

      recorder.onstop = async () => {
        if (maxDurationTimerRef.current) {
          window.clearTimeout(maxDurationTimerRef.current);
          maxDurationTimerRef.current = null;
        }
        stopAmplitudeMeter();
        stream.getTracks().forEach((t) => {
          t.onended = null;
          t.stop();
        });
        if (fallbackStreamRef.current === stream) {
          fallbackStreamRef.current = null;
        }

        const wasActiveRecorder = mediaRecorderRef.current === recorder;
        if (wasActiveRecorder) {
          mediaRecorderRef.current = null;
        }

        if (
          discardFallbackRef.current ||
          !wasActiveRecorder ||
          !isOpenRef.current ||
          mySessionId !== orbSessionIdRef.current
        ) {
          audioChunksRef.current = [];
          return;
        }

        const blob = new Blob(audioChunksRef.current, { type: resolvedMime });
        audioChunksRef.current = [];

        if (blob.size < 200) {
          setPhase('idle');
          setStatusMessage('Recording was too short. Tap the orb to try again.');
          return;
        }
        if (blob.size > MAX_RECORDING_BYTES) {
          setPhase('idle');
          setStatusMessage('Recording exceeded the 5MB size limit. Please record a shorter clip.');
          return;
        }

        setPhase('transcribing');
        setStatusMessage('Transcribing via Gemini…');

        const controller = new AbortController();
        transcribeAbortRef.current = controller;
        const timeoutTimer = window.setTimeout(() => {
          try {
            controller.abort();
          } catch {
            // ignore
          }
        }, TRANSCRIBE_FETCH_TIMEOUT_MS);

        try {
          const base64 = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const res = String(reader.result || '');
              resolve(res.includes(',') ? res.split(',')[1] : res);
            };
            reader.onerror = () => reject(new Error('Could not read recorded audio clip.'));
            reader.readAsDataURL(blob);
          });

          if (!isOpenRef.current || mySessionId !== orbSessionIdRef.current || controller.signal.aborted) {
            return;
          }
          if (base64.length > 3_800_000) {
            setPhase('idle');
            setStatusMessage('Audio clip exceeds the 4 MB cloud limit. Tap the orb for a shorter turn.');
            return;
          }

          const headers = await buildAuthApiHeaders(auth.currentUser);
          const res = await fetch('/api/transcribe', {
            method: 'POST',
            headers,
            signal: controller.signal,
            body: JSON.stringify({ audioBase64: base64, mimeType: resolvedMime }),
          });
          if (res.status === 401) {
            throw new Error('Sign in with Google to use Live Voice transcription.');
          }
          if (res.status === 413) {
            throw new Error('Audio clip exceeds the 4 MB cloud limit. Tap the orb for a shorter turn.');
          }
          const data = (await res.json().catch(() => ({}))) as {
            transcript?: string;
            error?: string;
          };
          if (!res.ok) {
            throw new Error(data.error || `Transcription failed (HTTP ${res.status}).`);
          }
          if (!isOpenRef.current || mySessionId !== orbSessionIdRef.current) return;

          const text = sanitizeSpokenTranscript(String(data.transcript || ''));
          if (text) {
            submitVoiceTurn(text);
          } else {
            setPhase('idle');
            setStatusMessage('No clear speech heard in clip. Tap the orb to try again.');
          }
        } catch (err) {
          if (!isOpenRef.current || mySessionId !== orbSessionIdRef.current) return;
          setPhase('idle');
          if (err instanceof DOMException && err.name === 'AbortError') {
            setStatusMessage('Audio transcription timed out. Tap the orb to try again.');
          } else {
            setStatusMessage(err instanceof Error ? err.message : 'Transcription failed.');
          }
        } finally {
          window.clearTimeout(timeoutTimer);
          if (transcribeAbortRef.current === controller) {
            transcribeAbortRef.current = null;
          }
        }
      };

      recorder.onstart = () => {
        if (mediaRecorderRef.current === recorder && isOpenRef.current && mySessionId === orbSessionIdRef.current) {
          setPhase('recording-fallback');
        }
      };

      mediaRecorderRef.current = recorder;
      setPhase('recording-fallback');
      recorder.start(1000);

      // Enforce maximum clip recording duration (2 minutes) so mic cannot stay open indefinitely
      maxDurationTimerRef.current = window.setTimeout(() => {
        if (mediaRecorderRef.current === recorder && recorder.state === 'recording') {
          try {
            recorder.stop();
          } catch {
            // ignore
          }
        }
      }, MAX_RECORDING_DURATION_MS);
    } catch (err) {
      stopAmplitudeMeter();
      if (mySessionId === orbSessionIdRef.current) {
        const diagnosis = classifyVoiceCaptureError(err);
        setPhase('idle');
        setStatusMessage(diagnosis.userMessage);
      }
    }
  }, [cleanup, startAmplitudeMeter, stopAmplitudeMeter, submitVoiceTurn]);

  const startLiveSpeech = useCallback(
    (lang = 'en-IN') => {
      if (!isOpenRef.current) return;
      onStopSpeaking();
      stopAllSpeech();
      cleanup(true);
      const mySessionId = orbSessionIdRef.current;

      hasSubmittedTurnRef.current = false;
      finalTextRef.current = '';
      latestTranscriptRef.current = '';
      setTranscript('');

      const win = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike;
        webkitSpeechRecognition?: new () => SpeechRecognitionLike;
      };
      const RecognitionCtor = win.SpeechRecognition || win.webkitSpeechRecognition;

      if (!RecognitionCtor) {
        void startAudioFallback();
        return;
      }

      const recognition = new RecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = lang;

      let heardAnything = false;

      recognition.onstart = () => {
        if (
          recognitionRef.current !== recognition ||
          hasSubmittedTurnRef.current ||
          mySessionId !== orbSessionIdRef.current
        ) {
          return;
        }
        setPhase('listening');
      };

      recognition.onaudiostart = () => {
        if (
          recognitionRef.current !== recognition ||
          hasSubmittedTurnRef.current ||
          mySessionId !== orbSessionIdRef.current
        ) {
          return;
        }
        setPhase('listening');
      };

      recognition.onresult = (event) => {
        if (
          recognitionRef.current !== recognition ||
          hasSubmittedTurnRef.current ||
          mySessionId !== orbSessionIdRef.current
        ) {
          return;
        }

        let finalPart = '';
        let interimPart = '';
        for (let i = 0; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || '';
          if (event.results[i].isFinal) {
            finalPart += `${piece} `;
          } else {
            interimPart += piece;
          }
        }

        const cleanFinal = sanitizeSpokenTranscript(finalPart);
        const cleanInterim = sanitizeSpokenTranscript(interimPart);
        finalTextRef.current = cleanFinal;

        const combined = sanitizeSpokenTranscript(
          [cleanFinal, cleanInterim].filter(Boolean).join(' '),
        );

        if (!combined) return;

        heardAnything = true;
        if (watchdogRef.current) {
          window.clearTimeout(watchdogRef.current);
          watchdogRef.current = null;
        }

        latestTranscriptRef.current = combined;
        setTranscript(combined);
        setStatusMessage('Listening… pause briefly to auto-send.');

        // Reset ~1.2s silence auto-send timer on every new speech update
        if (silenceTimerRef.current) {
          window.clearTimeout(silenceTimerRef.current);
        }
        silenceTimerRef.current = window.setTimeout(() => {
          const ready = sanitizeSpokenTranscript(latestTranscriptRef.current);
          if (
            ready &&
            !hasSubmittedTurnRef.current &&
            isOpenRef.current &&
            mySessionId === orbSessionIdRef.current
          ) {
            submitVoiceTurn(ready);
          }
        }, AUTO_SEND_SILENCE_MS);
      };

      recognition.onerror = (ev) => {
        if (recognitionRef.current !== recognition || mySessionId !== orbSessionIdRef.current) return;
        const code = ev.error || '';
        if (code === 'aborted') return;
        if (code === 'language-not-supported' && lang === 'en-IN') {
          startLiveSpeech('en-US');
          return;
        }
        const diagnosis = classifyVoiceCaptureError({ error: code });
        if (diagnosis.category === 'permission_denied') {
          recognitionRef.current = null;
          stopAmplitudeMeter();
          setStatusMessage(diagnosis.userMessage);
          setPhase('idle');
        } else if (diagnosis.category === 'network_error' || code === 'audio-capture') {
          recognitionRef.current = null;
          stopAmplitudeMeter();
          setStatusMessage('Browser speech unavailable — switching to Gemini Audio Capture…');
          void startAudioFallback();
        } else if (diagnosis.category === 'no_speech') {
          recognitionRef.current = null;
          stopAmplitudeMeter();
          const ready = sanitizeSpokenTranscript(latestTranscriptRef.current);
          if (ready && !hasSubmittedTurnRef.current) {
            submitVoiceTurn(ready);
          } else {
            setStatusMessage('No speech detected yet. Tap the orb to speak again.');
            setPhase('idle');
          }
        } else {
          recognitionRef.current = null;
          stopAmplitudeMeter();
          setStatusMessage(diagnosis.userMessage);
          setPhase('idle');
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition || mySessionId !== orbSessionIdRef.current) return;
        recognitionRef.current = null;
        stopAmplitudeMeter();
        if (silenceTimerRef.current) {
          window.clearTimeout(silenceTimerRef.current);
          silenceTimerRef.current = null;
        }
        // If browser ended naturally after a pause with valid words captured, auto-send now
        const ready = sanitizeSpokenTranscript(latestTranscriptRef.current || finalTextRef.current);
        if (ready && !hasSubmittedTurnRef.current && isOpenRef.current) {
          submitVoiceTurn(ready);
          return;
        }
        setPhase((current) => (current === 'listening' ? 'idle' : current));
      };

      recognitionRef.current = recognition;
      setPhase('listening');
      setStatusMessage('Listening… speak naturally, pause ~1.2s to auto-send.');

      try {
        recognition.start();
        void startAmplitudeMeter();
        watchdogRef.current = window.setTimeout(() => {
          if (
            !heardAnything &&
            recognitionRef.current === recognition &&
            mySessionId === orbSessionIdRef.current
          ) {
            setStatusMessage('No browser transcript after 5s — tap Gemini Audio Capture below.');
          }
        }, 5000);
      } catch {
        recognitionRef.current = null;
        void startAudioFallback();
      }
    },
    [cleanup, onStopSpeaking, startAmplitudeMeter, startAudioFallback, stopAmplitudeMeter, submitVoiceTurn],
  );

  // Auto-start hands-free listening when Live Voice Orb opens; full cleanup on close
  useEffect(() => {
    if (!isOpen) {
      cleanup(true);
      hasSubmittedTurnRef.current = false;
      latestTranscriptRef.current = '';
      finalTextRef.current = '';
      wasSpeakingRef.current = false;
      wasGeneratingRef.current = false;
      setPhase('idle');
      setTranscript('');
      setLastSentPrompt('');
      setStatusMessage('Tap the orb to speak hands-free.');
      return;
    }

    if (!isGenerating && !isSpeaking) {
      autoResumeTimerRef.current = window.setTimeout(() => {
        if (isOpenRef.current) {
          startLiveSpeech('en-IN');
        }
      }, 160);
    }

    return () => {
      cleanup(true);
    };
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Track Speaking -> Done transition to automatically resume hands-free listening
  useEffect(() => {
    if (!isOpen) return;

    if (isSpeaking) {
      wasSpeakingRef.current = true;
      setPhase('idle');
      setStatusMessage('Speaking… tap the orb anytime to interrupt.');
      return;
    }

    if (wasSpeakingRef.current && !isSpeaking && !isGenerating) {
      wasSpeakingRef.current = false;
      autoResumeTimerRef.current = window.setTimeout(() => {
        if (isOpenRef.current) {
          startLiveSpeech('en-IN');
        }
      }, 450);
    }
  }, [isOpen, isSpeaking, isGenerating, startLiveSpeech]);

  // Clear 'sending' state if generation finishes without starting speech (e.g. error/abort)
  useEffect(() => {
    if (!isOpen) return;
    if (isGenerating) {
      wasGeneratingRef.current = true;
    } else if (wasGeneratingRef.current && !isGenerating) {
      wasGeneratingRef.current = false;
      if (!isSpeaking) {
        setPhase((prev) => (prev === 'sending' ? 'idle' : prev));
        setStatusMessage('Ready — tap the orb to speak.');
      }
    }
  }, [isOpen, isGenerating, isSpeaking]);

  const handleOrbTap = () => {
    if (isSpeaking) {
      wasSpeakingRef.current = false;
      onStopSpeaking();
      stopAllSpeech();
      startLiveSpeech('en-IN');
      return;
    }
    if (phase === 'listening') {
      const ready = sanitizeSpokenTranscript(latestTranscriptRef.current || transcript);
      if (ready) {
        submitVoiceTurn(ready);
      } else {
        cleanup(true);
        setPhase('idle');
        setTranscript('');
        setStatusMessage('Paused. Tap the orb to speak hands-free.');
      }
      return;
    }
    if (phase === 'recording-fallback') {
      discardFallbackRef.current = false;
      try {
        mediaRecorderRef.current?.stop();
      } catch {
        cleanup(true);
        setPhase('idle');
      }
      return;
    }
    startLiveSpeech('en-IN');
  };

  const handleOrbTapRef = useRef(handleOrbTap);
  handleOrbTapRef.current = handleOrbTap;
  const cleanupRef = useRef(cleanup);
  cleanupRef.current = cleanup;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onStopSpeakingRef = useRef(onStopSpeaking);
  onStopSpeakingRef.current = onStopSpeaking;

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanupRef.current();
        onStopSpeakingRef.current();
        stopAllSpeech();
        onCloseRef.current();
        return;
      }
      if (e.code === 'Space' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
        e.preventDefault();
        handleOrbTapRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen]);

  // Clear, prominent live status label
  const liveBadgeLabel = isSpeaking
    ? 'Speaking'
    : phase === 'sending' || isGenerating
      ? 'Processing'
      : phase === 'transcribing'
        ? 'Transcribing'
        : phase === 'recording-fallback'
          ? 'Recording'
          : phase === 'listening'
            ? 'Listening'
            : 'Standby';

  const isRecordingActive = phase === 'listening' || phase === 'recording-fallback';
  const isThinkingActive = phase === 'sending' || phase === 'transcribing' || isGenerating;
  const orbVisualState: 'listening' | 'thinking' | 'speaking' | 'idle' = isSpeaking
    ? 'speaking'
    : isThinkingActive
      ? 'thinking'
      : isRecordingActive
        ? 'listening'
        : 'idle';

  const amplitudePercent = Math.round(amplitude * 100);
  const orbGlowScale =
    orbVisualState === 'listening'
      ? 1.06 + amplitude * 0.42
      : orbVisualState === 'speaking'
        ? 1.28
        : orbVisualState === 'thinking'
          ? 1.18
          : 0.96;
  const orbGlowOpacity =
    orbVisualState === 'listening'
      ? 0.34 + amplitude * 0.52
      : orbVisualState === 'speaking'
        ? 0.64
        : orbVisualState === 'thinking'
          ? 0.54
          : 0.3;
  const orbCoreScale =
    orbVisualState === 'listening'
      ? 1 + amplitude * 0.1
      : orbVisualState === 'speaking'
        ? 1.05
        : orbVisualState === 'thinking'
          ? 1.02
          : 1;

  const cleanedReplyText = cleanTextForSpeech(latestReplyPreview).slice(0, 260);
  const displayBoxText = isSpeaking
    ? cleanedReplyText || 'Speaking Ultron’s response…'
    : phase === 'sending' || isGenerating
      ? lastSentPrompt
        ? `“${lastSentPrompt}”`
        : 'Sending to Ultron AI…'
      : transcript || statusMessage;

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0.08 : 0.2, ease: EASE_PANEL }}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md"
        >
          <motion.div
            initial={prefersReducedMotion ? { opacity: 0 } : { scale: 0.95, opacity: 0, y: 12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 0 } : { scale: 0.96, opacity: 0, y: 8 }}
            transition={{ duration: prefersReducedMotion ? 0.08 : 0.26, ease: EASE_PANEL }}
            className="w-full max-w-md rounded-3xl border p-6 text-center space-y-5 relative shadow-2xl"
            style={{
              backgroundColor: 'var(--bg-surface-solid)',
              borderColor: 'var(--border-strong)',
              willChange: 'transform, opacity',
            }}
          >
            <button
              type="button"
              onClick={() => {
                cleanup();
                onStopSpeaking();
                stopAllSpeech();
                onClose();
              }}
              aria-label="Close Live Voice Orb"
              className="absolute top-4 right-4 p-2 rounded-xl ultron-press hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--text-muted)' }}
            >
              <X className="w-4 h-4" />
            </button>

            <div className="space-y-2 pt-1">
              <h2
                className="font-display text-lg font-semibold"
                style={{ color: 'var(--text-primary)' }}
              >
                Live Voice Orb
              </h2>

              {/* Prominent Live Status Label */}
              <div className="flex justify-center">
                <span
                  className="inline-flex items-center gap-2 px-3 py-1 rounded-lg border text-xs font-medium tracking-wide"
                  style={{
                    backgroundColor:
                      isSpeaking || phase === 'listening' || phase === 'sending' || isGenerating
                        ? 'var(--accent-soft)'
                        : 'var(--bg-input)',
                    borderColor:
                      isSpeaking || phase === 'listening' || phase === 'sending' || isGenerating
                        ? 'var(--accent-border)'
                        : 'var(--border-subtle)',
                    color:
                      isSpeaking || phase === 'listening' || phase === 'sending' || isGenerating
                        ? 'var(--accent-primary)'
                        : 'var(--text-muted)',
                  }}
                >
                  {liveBadgeLabel}
                </span>
              </div>
            </div>

            {/* Interactive Animated Neural Voice Orb */}
            <div className="py-2 flex flex-col items-center gap-4">
              <motion.button
                type="button"
                onClick={handleOrbTap}
                disabled={phase === 'transcribing' || phase === 'sending' || isGenerating}
                whileHover={
                  prefersReducedMotion || isThinkingActive ? undefined : TACTILE_HOVER
                }
                whileTap={
                  prefersReducedMotion || isThinkingActive ? undefined : TACTILE_TAP
                }
                transition={TACTILE_TRANSITION}
                className="relative w-36 h-36 rounded-full flex items-center justify-center focus:outline-none group disabled:cursor-wait cursor-pointer"
                style={{ willChange: 'transform' }}
              >
                {/* Live audio-reactive & state-breathing outer halo (GPU transform + opacity + filter only) */}
                <motion.span
                  aria-hidden="true"
                  animate={{
                    scale: prefersReducedMotion ? 1 : orbGlowScale,
                    opacity: orbGlowOpacity,
                  }}
                  transition={{
                    duration: orbVisualState === 'listening' ? 0.09 : 0.42,
                    ease: EASE_PANEL,
                  }}
                  className={`absolute inset-0 rounded-full blur-2xl pointer-events-none ${
                    !prefersReducedMotion &&
                    (orbVisualState === 'speaking' || orbVisualState === 'thinking')
                      ? 'ultron-orb-halo-breathe'
                      : ''
                  }`}
                  style={{
                    backgroundColor: coreGlowColor,
                    willChange: 'transform, opacity',
                  }}
                />

                {/* Smooth Cross-Fading Concentric Rings for Listening, Thinking & Speaking States */}
                <AnimatePresence mode="sync">
                  {orbVisualState === 'listening' && (
                    <motion.span
                      key="orb-state-listening"
                      aria-hidden="true"
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.92 }}
                      transition={{ duration: 0.28, ease: EASE_PANEL }}
                      className="absolute inset-0 pointer-events-none flex items-center justify-center"
                    >
                      {!prefersReducedMotion && (
                        <span
                          className="absolute inset-2 rounded-full border ultron-orb-ring-listening"
                          style={{ borderColor: coreGlowColor }}
                        />
                      )}
                      <span
                        className="absolute inset-2 rounded-full border transition-transform duration-75"
                        style={{
                          borderColor: coreGlowColor,
                          transform: prefersReducedMotion
                            ? 'scale(1)'
                            : `scale(${(1 + amplitude * 0.28).toFixed(3)})`,
                          opacity: Math.max(0.2, Math.min(0.85, 0.24 + amplitude * 0.66)),
                          willChange: 'transform, opacity',
                        }}
                      />
                    </motion.span>
                  )}

                  {orbVisualState === 'thinking' && (
                    <motion.span
                      key="orb-state-thinking"
                      aria-hidden="true"
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.92 }}
                      transition={{ duration: 0.28, ease: EASE_PANEL }}
                      className="absolute inset-0 pointer-events-none flex items-center justify-center"
                    >
                      <span
                        className={`absolute inset-1 rounded-full border-2 border-transparent ${
                          prefersReducedMotion ? '' : 'ultron-orb-ring-thinking'
                        }`}
                        style={{
                          borderTopColor: coreGlowColor,
                          borderRightColor: `${coreGlowColor}66`,
                        }}
                      />
                      <span
                        className={`absolute inset-3 rounded-full border border-transparent ${
                          prefersReducedMotion ? '' : 'ultron-orb-ring-thinking-reverse'
                        }`}
                        style={{
                          borderBottomColor: coreGlowColor,
                          borderLeftColor: `${coreGlowColor}44`,
                        }}
                      />
                    </motion.span>
                  )}

                  {orbVisualState === 'speaking' && (
                    <motion.span
                      key="orb-state-speaking"
                      aria-hidden="true"
                      initial={{ opacity: 0, scale: 0.9 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.94 }}
                      transition={{ duration: 0.28, ease: EASE_PANEL }}
                      className="absolute inset-0 pointer-events-none flex items-center justify-center"
                    >
                      {!prefersReducedMotion && (
                        <>
                          <span
                            className="absolute inset-2 rounded-full border-2 ultron-orb-ring-speaking"
                            style={{ borderColor: coreGlowColor }}
                          />
                          <span
                            className="absolute inset-2 rounded-full border ultron-orb-ring-speaking-delay"
                            style={{ borderColor: coreGlowColor }}
                          />
                        </>
                      )}
                    </motion.span>
                  )}
                </AnimatePresence>

                <motion.span
                  animate={{
                    scale: prefersReducedMotion ? 1 : orbCoreScale,
                  }}
                  transition={{
                    duration: orbVisualState === 'listening' ? 0.09 : 0.34,
                    ease: EASE_PANEL,
                  }}
                  className="relative z-10 w-28 h-28 rounded-full border-2 flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: coreGlowColor,
                    boxShadow: `0 0 ${Math.round(32 + (isRecordingActive ? amplitude * 34 : 4))}px ${coreGlowColor}${
                      isRecordingActive && amplitude > 0.35 ? '88' : '55'
                    }`,
                    willChange: 'transform',
                  }}
                >
                  <AnimatePresence mode="wait" initial={false}>
                    {isThinkingActive ? (
                      <motion.span
                        key="orb-icon-thinking"
                        initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.8 }}
                        transition={{ duration: 0.16, ease: EASE_PANEL }}
                      >
                        <Loader2 className="w-8 h-8 animate-spin" style={{ color: coreGlowColor }} />
                      </motion.span>
                    ) : isSpeaking ? (
                      <motion.span
                        key="orb-icon-speaking"
                        initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.8 }}
                        transition={{ duration: 0.16, ease: EASE_PANEL }}
                      >
                        <Volume2 className="w-8 h-8" style={{ color: coreGlowColor }} />
                      </motion.span>
                    ) : isRecordingActive ? (
                      <motion.span
                        key="orb-icon-listening"
                        initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.8 }}
                        transition={{ duration: 0.16, ease: EASE_PANEL }}
                      >
                        <Mic className="w-8 h-8" style={{ color: coreGlowColor }} />
                      </motion.span>
                    ) : (
                      <motion.span
                        key="orb-icon-idle"
                        initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={prefersReducedMotion ? undefined : { opacity: 0, scale: 0.8 }}
                        transition={{ duration: 0.16, ease: EASE_PANEL }}
                      >
                        <MicOff className="w-8 h-8 opacity-75" style={{ color: 'var(--text-muted)' }} />
                      </motion.span>
                    )}
                  </AnimatePresence>
                </motion.span>
              </motion.button>

              {/* Real-Time Microphone Amplitude Meter */}
              <div
                role="meter"
                aria-label="Microphone input intensity"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={isRecordingActive ? amplitudePercent : 0}
                className="w-full rounded-2xl border px-3.5 py-2.5 space-y-2 transition-opacity duration-200"
                style={{
                  backgroundColor: 'var(--bg-input)',
                  borderColor: isRecordingActive ? 'var(--accent-border)' : 'var(--border-subtle)',
                  opacity: isRecordingActive ? 1 : 0.55,
                }}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span
                    className="inline-flex items-center gap-1.5 font-medium tracking-wide uppercase"
                    style={{ color: isRecordingActive ? 'var(--text-primary)' : 'var(--text-muted)' }}
                  >
                    Mic Input
                  </span>
                  <span
                    className="font-mono tabular-nums"
                    style={{
                      color:
                        isRecordingActive && amplitude > 0.05
                          ? 'var(--accent-primary)'
                          : 'var(--text-muted)',
                    }}
                  >
                    {isRecordingActive
                      ? meterActive
                        ? `${amplitudePercent}%`
                        : 'Connecting…'
                      : 'Idle'}
                  </span>
                </div>

                {/* Symmetrical Real-Time Amplitude Bars (GPU scaleY only) */}
                <div
                  className="h-8 flex items-center justify-center gap-1.5"
                  aria-hidden="true"
                >
                  {meterBands.map((band, idx) => {
                    const scaleY = isRecordingActive
                      ? Math.max(0.14, Math.min(1, 0.14 + band * 0.86))
                      : 0.16;
                    return (
                      <span
                        key={idx}
                        className="w-1.5 h-full rounded-full origin-center transition-[transform,opacity] duration-75"
                        style={{
                          transform: `scaleY(${scaleY.toFixed(3)})`,
                          backgroundColor: isRecordingActive ? coreGlowColor : 'var(--text-muted)',
                          opacity: isRecordingActive ? Math.max(0.28, 0.3 + band * 0.7) : 0.25,
                          willChange: 'transform, opacity',
                        }}
                      />
                    );
                  })}
                </div>

                {/* Continuous Peak Level Bar (GPU scaleX only) */}
                <div
                  className="h-1 w-full rounded-full overflow-hidden"
                  style={{ backgroundColor: 'var(--bg-elevated)' }}
                  aria-hidden="true"
                >
                  <div
                    className="h-full w-full rounded-full origin-left transition-transform duration-75"
                    style={{
                      transform: `scaleX(${(isRecordingActive ? amplitude : 0).toFixed(3)})`,
                      backgroundColor: coreGlowColor,
                      willChange: 'transform',
                    }}
                  />
                </div>
              </div>
            </div>

            {/* Live Transcript / Response Preview Box */}
            <div
              className="min-h-[72px] p-3.5 rounded-2xl border text-sm leading-relaxed text-left"
              style={{
                backgroundColor: 'var(--bg-input)',
                borderColor: 'var(--border-subtle)',
                color:
                  transcript || isSpeaking || lastSentPrompt
                    ? 'var(--text-primary)'
                    : 'var(--text-muted)',
              }}
            >
              {displayBoxText}
            </div>

            {/* Quick Controls */}
            <div className="flex flex-wrap items-center justify-center gap-2">
              {isSpeaking && (
                <button
                  type="button"
                  onClick={() => {
                    wasSpeakingRef.current = false;
                    onStopSpeaking();
                    stopAllSpeech();
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-medium ultron-press cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-border)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <VolumeX className="w-3.5 h-3.5" />
                  Stop Speaking
                </button>
              )}

              {transcript.trim() && phase === 'listening' && (
                <button
                  type="button"
                  onClick={() => submitVoiceTurn(transcript)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold ultron-press cursor-pointer"
                  style={{ backgroundColor: 'var(--cta-bg)', color: 'var(--cta-text)' }}
                >
                  <Send className="w-3.5 h-3.5" />
                  Send Now
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  if (phase === 'recording-fallback') {
                    discardFallbackRef.current = false;
                    mediaRecorderRef.current?.stop();
                  } else {
                    void startAudioFallback();
                  }
                }}
                disabled={phase === 'transcribing' || phase === 'sending' || isGenerating}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border text-xs font-medium ultron-press cursor-pointer disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                <Mic className="w-3.5 h-3.5" style={{ color: coreGlowColor }} />
                {phase === 'recording-fallback' ? 'Finish & Transcribe' : 'Gemini Audio Capture'}
              </button>
            </div>

            <p className="text-[11px] font-mono" style={{ color: 'var(--text-muted)' }}>
              Space to speak or interrupt · Esc to close
            </p>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
