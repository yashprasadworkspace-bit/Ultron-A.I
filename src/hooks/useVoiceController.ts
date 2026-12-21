import { useCallback, useEffect, useState } from 'react';
import {
  preloadVoices,
  rateOffsetToPlaybackSpeed,
  speakCouncilSequence,
  speakSingleSegment,
  stopAllSpeech,
  subscribeSpeechState,
  type SpeechPlaybackState,
} from '../lib/voiceEngine';
import type { ChatMessage, CouncilMemberId, UserSettings } from '../types/ultron';

export interface UseVoiceControllerParams {
  settings: UserSettings;
  onVoiceError: (message: string) => void;
}

export function useVoiceController({ settings, onVoiceError }: UseVoiceControllerParams) {
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [speakingMemberId, setSpeakingMemberId] = useState<CouncilMemberId | null>(null);
  const [speakingTurnId, setSpeakingTurnId] = useState<string | null>(null);
  const [speechPlaybackState, setSpeechPlaybackState] = useState<SpeechPlaybackState>('idle');

  useEffect(() => {
    preloadVoices();
  }, []);

  useEffect(() => {
    return subscribeSpeechState((state) => {
      setSpeechPlaybackState(state);
      if (state === 'idle') {
        setSpeakingMessageId(null);
        setSpeakingMemberId(null);
        setSpeakingTurnId(null);
      }
    });
  }, []);

  const handleStopSpeaking = useCallback(() => {
    stopAllSpeech();
    setSpeakingMessageId(null);
    setSpeakingMemberId(null);
    setSpeakingTurnId(null);
  }, []);

  const speakMessage = useCallback(
    (msg: ChatMessage, includeDebateOverride?: boolean) => {
      const isDebate = msg.mode === 'debate';
      const includeDebate =
        includeDebateOverride !== undefined
          ? includeDebateOverride
          : isDebate && settings.autoVoiceMode === 'debate-and-judge';

      const playbackSpeed = rateOffsetToPlaybackSpeed(settings.voiceRateOffset);
      setSpeakingMessageId(msg.id);
      speakCouncilSequence({
        steps: msg.thinkingSteps || [],
        verdictText: msg.content,
        includeDebate,
        isDebateMode: isDebate,
        playbackSpeed,
        tuning: {
          playbackSpeed,
          rateOffset: settings.voiceRateOffset,
          pitchOffset: settings.voicePitchOffset,
        },
        onSpeakerChange: (memberId, turnId) => {
          setSpeakingMemberId(memberId);
          setSpeakingTurnId(turnId || null);
          if (!memberId) {
            setSpeakingMessageId(null);
            setSpeakingTurnId(null);
          }
        },
        onError: (err) => {
          setSpeakingMemberId(null);
          setSpeakingMessageId(null);
          setSpeakingTurnId(null);
          onVoiceError(err instanceof Error ? err.message : String(err));
        },
      });
    },
    [settings.autoVoiceMode, settings.voicePitchOffset, settings.voiceRateOffset, onVoiceError],
  );

  const handleSpeakSingleStep = useCallback(
    (messageId: string, memberId: CouncilMemberId, text: string, turnId?: string) => {
      const playbackSpeed = rateOffsetToPlaybackSpeed(settings.voiceRateOffset);
      setSpeakingMessageId(messageId);
      setSpeakingMemberId(memberId);
      setSpeakingTurnId(turnId || null);
      speakSingleSegment(
        text,
        memberId,
        {
          playbackSpeed,
          rateOffset: settings.voiceRateOffset,
          pitchOffset: settings.voicePitchOffset,
        },
        {
          onEnd: () => {
            setSpeakingMemberId(null);
            setSpeakingMessageId(null);
            setSpeakingTurnId(null);
          },
          onError: (err) => {
            setSpeakingMemberId(null);
            setSpeakingMessageId(null);
            setSpeakingTurnId(null);
            onVoiceError(err instanceof Error ? err.message : String(err));
          },
        },
      );
    },
    [settings.voicePitchOffset, settings.voiceRateOffset, onVoiceError],
  );

  return {
    speakingMessageId,
    setSpeakingMessageId,
    speakingMemberId,
    setSpeakingMemberId,
    speakingTurnId,
    setSpeakingTurnId,
    speechPlaybackState,
    handleStopSpeaking,
    speakMessage,
    handleSpeakSingleStep,
  };
}
