import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, PhoneOff, Radio, Send } from 'lucide-react';
import type { SearchRunRecord } from '../types/search.ts';

interface VoiceLiveViewProps {
  activeRun: SearchRunRecord | null;
}

interface TranscriptEntry {
  id: string;
  speaker: 'user' | 'model';
  text: string;
  timestamp: string;
}

const VOICES = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir'] as const;

function float32ToPcm16Base64(float32: Float32Array): string {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32.length; i++) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(base64: string): Float32Array<ArrayBuffer> {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const sampleCount = Math.floor(bytes.byteLength / 2);
  const float32 = new Float32Array(new ArrayBuffer(sampleCount * 4));
  for (let i = 0; i < sampleCount; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

export function VoiceLiveView({ activeRun }: VoiceLiveViewProps) {
  const [voice, setVoice] = useState<(typeof VOICES)[number]>('Zephyr');
  const [systemInstruction, setSystemInstruction] = useState(
    'You are a concise, technically sharp Gemini Live voice engineering partner inside Grounding Lab. Help the user brainstorm search queries, review findings, and refine LLM tool contracts conversationally.'
  );
  const [injectRunContext, setInjectRunContext] = useState(true);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [textTurn, setTextTurn] = useState('');

  // Refs to avoid stale closures inside onaudioprocess and WS callbacks
  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const isMutedRef = useRef(false);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const transcriptBottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    isMutedRef.current = isMuted;
  }, [isMuted]);

  useEffect(() => {
    transcriptBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [transcripts]);

  const stopPlaybackQueue = () => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    activeSourcesRef.current = [];
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  };

  const playPcmChunk = (base64Audio: string) => {
    const outCtx = outputCtxRef.current;
    if (!outCtx) return;
    if (outCtx.state === 'suspended') {
      outCtx.resume().catch(() => {});
    }
    const samples = base64Pcm16ToFloat32(base64Audio);
    if (samples.length === 0) return;

    const audioBuffer = outCtx.createBuffer(1, samples.length, 24000);
    audioBuffer.copyToChannel(samples, 0);

    const source = outCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(outCtx.destination);

    const now = outCtx.currentTime;
    const startAt = Math.max(now + 0.015, nextStartTimeRef.current);
    source.start(startAt);
    nextStartTimeRef.current = startAt + audioBuffer.duration;

    activeSourcesRef.current.push(source);
    source.onended = () => {
      activeSourcesRef.current = activeSourcesRef.current.filter((s) => s !== source);
    };
  };

  const appendTranscript = (speaker: 'user' | 'model', text: string) => {
    if (!text.trim()) return;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.speaker === speaker) {
        return [
          ...prev.slice(0, -1),
          { ...last, text: `${last.text}${text}` },
        ];
      }
      return [
        ...prev,
        {
          id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          speaker,
          text,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ];
    });
  };

  const cleanupSession = () => {
    stopPlaybackQueue();

    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }

    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      try {
        if (wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ type: 'stop' }));
        }
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }

    setMicLevel(0);
    setStatus('idle');
  };

  useEffect(() => {
    return () => cleanupSession();
  }, []);

  const handleStartLive = async () => {
    setError(null);
    setStatus('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const inputCtx = new AudioContext({ sampleRate: 16000 });
      const outputCtx = new AudioContext({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProtocol}//${window.location.host}/ws/live?voice=${encodeURIComponent(voice)}`);
      wsRef.current = ws;

      ws.onopen = () => {
        const contextAddendum =
          injectRunContext && activeRun
            ? `\n\nActive Grounding Lab Search Run:\nTitle: ${activeRun.title}\nQueries: ${activeRun.executedQueries.join(', ')}\nStructured Summary: ${JSON.stringify(activeRun.structuredOutput).slice(0, 1800)}`
            : '';

        ws.send(
          JSON.stringify({
            type: 'start',
            systemInstruction: `${systemInstruction}${contextAddendum}`,
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'ready') {
            setStatus('live');
            // Wire microphone PCM capture once session is ready
            if (!processorRef.current && inputCtxRef.current && mediaStreamRef.current) {
              const source = inputCtxRef.current.createMediaStreamSource(mediaStreamRef.current);
              const processor = inputCtxRef.current.createScriptProcessor(4096, 1, 1);
              processorRef.current = processor;

              processor.onaudioprocess = (e) => {
                const channel = e.inputBuffer.getChannelData(0);
                // Real RMS amplitude meter
                let sum = 0;
                for (let i = 0; i < channel.length; i++) {
                  sum += channel[i] * channel[i];
                }
                const rms = Math.sqrt(sum / channel.length);
                setMicLevel(isMutedRef.current ? 0 : Math.min(100, Math.round(rms * 420)));

                if (
                  !isMutedRef.current &&
                  wsRef.current &&
                  wsRef.current.readyState === WebSocket.OPEN
                ) {
                  const base64 = float32ToPcm16Base64(channel);
                  wsRef.current.send(JSON.stringify({ type: 'audio', data: base64 }));
                }
              };

              source.connect(processor);
              processor.connect(inputCtxRef.current.destination);
            }
          } else if (msg.type === 'audio' && msg.data) {
            playPcmChunk(msg.data);
          } else if (msg.type === 'interrupted') {
            stopPlaybackQueue();
          } else if (msg.type === 'inputTranscript' && msg.text) {
            appendTranscript('user', msg.text);
          } else if (msg.type === 'outputTranscript' && msg.text) {
            appendTranscript('model', msg.text);
          } else if (msg.type === 'error') {
            setError(msg.message || 'Live API session encountered an error.');
            cleanupSession();
          } else if (msg.type === 'closed') {
            cleanupSession();
          }
        } catch {
          // ignore malformed event
        }
      };

      ws.onerror = () => {
        setError('WebSocket connection to Live API failed.');
        cleanupSession();
      };

      ws.onclose = () => {
        if (status !== 'idle') {
          cleanupSession();
        }
      };
    } catch (err: any) {
      setError(
        err?.name === 'NotAllowedError'
          ? 'Microphone permission was denied. Allow microphone access to start a real-time voice session.'
          : err?.message || 'Unable to initialize audio devices.'
      );
      cleanupSession();
    }
  };

  const handleSendTextTurn = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = textTurn.trim();
    if (!trimmed || status !== 'live' || !wsRef.current) return;
    wsRef.current.send(JSON.stringify({ type: 'text', text: trimmed }));
    appendTranscript('user', trimmed);
    setTextTurn('');
  };

  return (
    <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[320px_1fr] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 bg-white dark:bg-slate-950 overflow-hidden">
      {/* Left: Live Voice Session Controls */}
      <aside className="p-4 space-y-4 overflow-y-auto bg-slate-50/50 dark:bg-slate-900/30">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Real-Time Voice (Live API)
          </h2>
          <p className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
            gemini-3.8-live · 16kHz in / 24kHz out
          </p>
        </div>

        <div>
          <label
            htmlFor="voice-select"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            Voice Persona
          </label>
          <select
            id="voice-select"
            value={voice}
            disabled={status !== 'idle'}
            onChange={(e) => setVoice(e.target.value as (typeof VOICES)[number])}
            className="w-full px-2.5 py-2 text-xs bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50"
          >
            {VOICES.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="voice-sys-inst"
            className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1"
          >
            Voice System Instruction
          </label>
          <textarea
            id="voice-sys-inst"
            rows={5}
            disabled={status !== 'idle'}
            value={systemInstruction}
            onChange={(e) => setSystemInstruction(e.target.value)}
            className="w-full px-2.5 py-2 text-xs leading-relaxed bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-200 disabled:opacity-50"
          />
        </div>

        <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
          <input
            type="checkbox"
            checked={injectRunContext}
            disabled={!activeRun || status !== 'idle'}
            onChange={(e) => setInjectRunContext(e.target.checked)}
            className="rounded border-slate-300 dark:border-slate-700 text-blue-600 mt-0.5"
          />
          <span>
            Share active search run with voice session
            {activeRun && (
              <span className="block text-[11px] font-mono text-slate-500 truncate max-w-[220px]">
                {activeRun.title}
              </span>
            )}
          </span>
        </label>

        <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          {status === 'idle' ? (
            <button
              type="button"
              onClick={handleStartLive}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded transition-colors"
            >
              <Radio className="w-4 h-4" />
              Start Live Voice Session
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setIsMuted(!isMuted)}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900"
              >
                {isMuted ? <MicOff className="w-3.5 h-3.5 text-amber-600" /> : <Mic className="w-3.5 h-3.5" />}
                {isMuted ? 'Unmute' : 'Mute'}
              </button>
              <button
                type="button"
                onClick={cleanupSession}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                End Call
              </button>
            </div>
          )}

          {/* Real Input Signal Level Bar */}
          {status === 'live' && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                <span>Microphone input</span>
                <span className="tabular-nums">{isMuted ? 'Muted' : `${micLevel}%`}</span>
              </div>
              <div className="h-1.5 w-full bg-slate-200 dark:bg-slate-800 rounded overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-transform duration-75 origin-left"
                  style={{ transform: `scaleX(${micLevel / 100})` }}
                />
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Right: Real-Time Bidirectional Transcript & Text Interjection */}
      <div className="flex flex-col min-h-0">
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
            Live Conversation Transcript
          </div>
          <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
            State:{' '}
            <span
              className={
                status === 'live'
                  ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                  : status === 'connecting'
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-500'
              }
            >
              {status === 'live' ? 'Connected (Streaming Audio)' : status === 'connecting' ? 'Connecting...' : 'Disconnected'}
            </span>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {error && (
            <div className="p-3 border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 rounded text-xs text-red-700 dark:text-red-300">
              {error}
            </div>
          )}

          {transcripts.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center py-12 px-6">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Real-Time Voice with Gemini 3.8 Live
              </p>
              <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 max-w-md leading-relaxed">
                Start a live voice session on the left to speak directly with Gemini in real time. Spoken questions and responses stream at low latency with barge-in interruption and live transcripts.
              </p>
            </div>
          ) : (
            transcripts.map((entry) => (
              <div
                key={entry.id}
                className={`max-w-2xl ${entry.speaker === 'user' ? 'ml-auto' : 'mr-auto'}`}
              >
                <div className="text-[11px] font-mono text-slate-400 mb-1">
                  {entry.speaker === 'user' ? 'You (Voice)' : `Gemini (${voice})`} · {entry.timestamp}
                </div>
                <div
                  className={`p-3 rounded-md border text-sm leading-relaxed ${
                    entry.speaker === 'user'
                      ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600 dark:border-blue-600'
                      : 'bg-slate-50 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {entry.text}
                </div>
              </div>
            ))
          )}
          <div ref={transcriptBottomRef} />
        </div>

        <form
          onSubmit={handleSendTextTurn}
          className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-center gap-2.5"
        >
          <input
            type="text"
            value={textTurn}
            disabled={status !== 'live'}
            onChange={(e) => setTextTurn(e.target.value)}
            placeholder={
              status === 'live'
                ? 'Optional: type a quick prompt into the active voice session...'
                : 'Start a live voice session to speak or send text turns...'
            }
            className="flex-1 px-3 py-2 text-xs bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 disabled:opacity-50 focus:outline-none focus:border-blue-600"
          />
          <button
            type="submit"
            disabled={status !== 'live' || !textTurn.trim()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-40 rounded whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            Send
          </button>
        </form>
      </div>
    </div>
  );
}
