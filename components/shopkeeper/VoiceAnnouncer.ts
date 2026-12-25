"use client";

const ANNOUNCED_STORAGE_KEY = "diu-smart-cafe-announced-ready-tokens";
const MAX_STORED_IDS = 300;

/**
 * Configurable closing phrase spoken after the token digits.
 * Edit this single constant to change the announcement message later.
 */
export const ANNOUNCEMENT_FINAL_MESSAGE = "Please come to the counter.";

/** Natural, moderate speech settings (consistent across every segment). */
export const SPEECH_RATE = 0.95;
export const SPEECH_PITCH = 1.0;
export const SPEECH_VOLUME = 1.0;

/** Pleasant, natural two-strike "Ting... Tong!" notification bell (Web Audio API). */
const CHIME_VOLUME = 0.55;
const CHIME_START_DELAY_SEC = 0.04;
const CHIME_LOWPASS_HZ = 3600;
const CHIME_ATTACK_SEC = 0.01;
const CHIME_MIN_GAIN = 0.0001;

type BellPartial = {
  ratio: number;
  gain: number;
  decaySec: number;
};

type BellStrike = {
  offsetSec: number;
  fundamentalHz: number;
  partials: BellPartial[];
};

const BELL_STRIKES: readonly BellStrike[] = [
  {
    // Strike 1: "Ting" — soft, clear, slightly higher-pitched bell (E5)
    offsetSec: 0,
    fundamentalHz: 659.25,
    partials: [
      { ratio: 1.0, gain: 0.62, decaySec: 0.78 },
      { ratio: 2.0, gain: 0.26, decaySec: 0.48 },
      { ratio: 2.76, gain: 0.11, decaySec: 0.24 },
      { ratio: 4.0, gain: 0.05, decaySec: 0.14 },
    ],
  },
  {
    // Strike 2: "Tong" — warm, resonant, lower-pitched bell (C5)
    offsetSec: 0.38,
    fundamentalHz: 523.25,
    partials: [
      { ratio: 0.5, gain: 0.1, decaySec: 0.55 },
      { ratio: 1.0, gain: 0.72, decaySec: 0.95 },
      { ratio: 2.0, gain: 0.22, decaySec: 0.55 },
      { ratio: 2.76, gain: 0.08, decaySec: 0.28 },
    ],
  },
];

// Total duration covers start delay + strike 2 offset + longest decay + safety tail
const CHIME_TOTAL_MS = Math.round(
  (CHIME_START_DELAY_SEC +
    Math.max(
      ...BELL_STRIKES.map(
        (strike) =>
          strike.offsetSec +
          Math.max(...strike.partials.map((partial) => partial.decaySec))
      )
    ) +
    0.03) *
    1000
);

/** Controlled silence gaps (milliseconds) matching segmented announcement cadence. */
export const PAUSE_TIMINGS_MS = {
  afterChime: 220,
  afterIntro: 180,
  afterLetter: 260,
  afterDigit: 140,
  beforeFinal: 180,
  betweenOrders: 350,
} as const;

const DIGIT_WORDS: Record<string, string> = {
  "0": "zero",
  "1": "one",
  "2": "two",
  "3": "three",
  "4": "four",
  "5": "five",
  "6": "six",
  "7": "seven",
  "8": "eight",
  "9": "nine",
};

const PREFERRED_VOICE_NAMES = [
  "microsoft jenny",
  "microsoft aria",
  "google us english",
  "samantha",
  "microsoft guy",
  "ava",
  "emma",
  "google uk english female",
  "google uk english male",
  "daniel",
  "karen",
  "moira",
];

function normalizeVoiceLang(lang: string | null | undefined): string {
  if (typeof lang !== "string") return "";
  return lang.trim().toLowerCase().replaceAll("_", "-");
}

/**
 * Returns true only for valid English BCP-47 language codes
 * (e.g., "en", "en-US", "en-GB", "en-AU", "en-CA", "en_US").
 */
export function isEnglishVoiceLang(lang: string | null | undefined): boolean {
  const normalized = normalizeVoiceLang(lang);
  return normalized === "en" || normalized.startsWith("en-");
}

/**
 * Selects a single consistent English voice from the browser voice list.
 * Strictly filters to English language codes BEFORE matching preferred names
 * so non-English voices (e.g., ja-JP, zh-CN, bn-BD) are NEVER selected.
 * Returns null if no English voice is available.
 */
export function selectConsistentEnglishVoice(
  voices: SpeechSynthesisVoice[]
): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) {
    return null;
  }

  const englishVoices = voices.filter((v) => isEnglishVoiceLang(v?.lang));
  if (englishVoices.length === 0) {
    return null;
  }

  for (const target of PREFERRED_VOICE_NAMES) {
    const matches = englishVoices.filter((v) =>
      (v?.name ?? "").toLowerCase().includes(target)
    );
    if (matches.length > 0) {
      return (
        matches.find((v) => normalizeVoiceLang(v.lang) === "en-us") ??
        matches.find((v) => normalizeVoiceLang(v.lang) === "en-gb") ??
        matches[0]
      );
    }
  }

  return (
    englishVoices.find((v) => normalizeVoiceLang(v.lang) === "en-us") ??
    englishVoices.find((v) => normalizeVoiceLang(v.lang) === "en-gb") ??
    englishVoices[0] ??
    null
  );
}

export type SpeechSegment = {
  text: string;
  pauseAfterMs: number;
};

type QueuedAnnouncement = {
  orderId: string;
  tokenCode: string;
  finalMessage: string;
};

/**
 * Parses a token code into separate speech segments with controlled silence gaps.
 * - Letters are spoken individually (e.g., "A", "A").
 * - Digits are spoken individually as English words (e.g., "two", "eight", "two").
 * - Separators such as "-" or spaces are ignored cleanly.
 */
export function buildAnnouncementSegments(
  tokenCode: string,
  finalMessage: string = ANNOUNCEMENT_FINAL_MESSAGE
): SpeechSegment[] {
  const cleaned = tokenCode.trim().toUpperCase();
  const tokenParts: Array<{ text: string; kind: "letter" | "digit" }> = [];

  for (const ch of cleaned) {
    if (ch >= "A" && ch <= "Z") {
      tokenParts.push({ text: ch, kind: "letter" });
    } else if (ch in DIGIT_WORDS) {
      tokenParts.push({ text: DIGIT_WORDS[ch], kind: "digit" });
    }
  }

  const segments: SpeechSegment[] = [
    {
      text: "Token number",
      pauseAfterMs:
        tokenParts.length > 0
          ? PAUSE_TIMINGS_MS.afterIntro
          : PAUSE_TIMINGS_MS.beforeFinal,
    },
  ];

  for (let i = 0; i < tokenParts.length; i++) {
    const part = tokenParts[i];
    const isLastPart = i === tokenParts.length - 1;
    segments.push({
      text: part.text,
      pauseAfterMs: isLastPart
        ? PAUSE_TIMINGS_MS.beforeFinal
        : part.kind === "letter"
          ? PAUSE_TIMINGS_MS.afterLetter
          : PAUSE_TIMINGS_MS.afterDigit,
    });
  }

  const closing = finalMessage.trim();
  if (closing.length > 0) {
    segments.push({ text: closing, pauseAfterMs: 0 });
  }

  return segments;
}

class ShopkeeperVoiceQueue {
  private queue: QueuedAnnouncement[] = [];
  private speaking = false;
  private muted = false;
  private announcedIds = new Set<string>();
  private initialized = false;
  private playbackGeneration = 0;
  private audioCtx: AudioContext | null = null;
  private unlockBound = false;
  private unlockHandler: (() => void) | null = null;
  private activeTimer: number | null = null;
  private activeBellStop: (() => void) | null = null;

  constructor() {
    // Bind audio unlock eagerly in the browser so the very first click
    // (including clicking "Mark Ready & Announce") unlocks Web Audio immediately.
    if (typeof window !== "undefined") {
      this.bindAudioUnlock();
    }
  }

  private ensureInitialized() {
    if (this.initialized || typeof window === "undefined") {
      return;
    }
    this.initialized = true;

    try {
      const raw = window.localStorage.getItem(ANNOUNCED_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === "string") {
              this.announcedIds.add(id);
            }
          }
        }
      }
    } catch {
      // Ignore storage access errors in restricted browsers.
    }

    this.bindAudioUnlock();
  }

  private removeUnlockListeners() {
    if (!this.unlockHandler || typeof window === "undefined") {
      return;
    }
    const events = ["pointerdown", "click", "keydown", "touchend"] as const;
    for (const evt of events) {
      window.removeEventListener(evt, this.unlockHandler, true);
    }
    this.unlockBound = false;
    this.unlockHandler = null;
  }

  /**
   * Unlocks the browser AudioContext on user interaction and keeps listening
   * until the context is genuinely running so automatic Ding-Dong bells work
   * reliably when orders are marked ready.
   */
  private bindAudioUnlock() {
    if (this.unlockBound || typeof window === "undefined") {
      return;
    }
    this.unlockBound = true;

    const events = ["pointerdown", "click", "keydown", "touchend"] as const;

    const unlock = () => {
      const ctx = this.getAudioContext();
      if (!ctx) {
        this.removeUnlockListeners();
        return;
      }

      if (ctx.state === "running") {
        this.removeUnlockListeners();
        return;
      }

      if (ctx.state === "suspended") {
        void ctx
          .resume()
          .then(() => {
            if (ctx.state === "running") {
              this.removeUnlockListeners();
            }
          })
          .catch(() => {
            // Keep listeners attached so the next user gesture retries unlock.
          });
      }
    };

    this.unlockHandler = unlock;
    for (const evt of events) {
      window.addEventListener(evt, unlock, { passive: true, capture: true });
    }
  }

  private getAudioContext(): AudioContext | null {
    if (typeof window === "undefined") {
      return null;
    }
    if (this.audioCtx && this.audioCtx.state !== "closed") {
      return this.audioCtx;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      return null;
    }
    try {
      const ctx = new AudioCtx();
      // Detach unlock listeners once running; re-arm if the browser suspends audio later.
      ctx.onstatechange = () => {
        if (ctx.state === "running") {
          this.removeUnlockListeners();
        } else if (ctx.state === "suspended") {
          this.bindAudioUnlock();
        }
      };
      this.audioCtx = ctx;
      return ctx;
    } catch {
      return null;
    }
  }

  private persistAnnounced() {
    if (typeof window === "undefined") {
      return;
    }
    try {
      const list = Array.from(this.announcedIds).slice(-MAX_STORED_IDS);
      window.localStorage.setItem(ANNOUNCED_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // Ignore quota/storage errors.
    }
  }

  isSupported(): boolean {
    return (
      typeof window !== "undefined" &&
      "speechSynthesis" in window &&
      typeof window.SpeechSynthesisUtterance !== "undefined"
    );
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (muted) {
      this.cancel();
    }
  }

  /** Stops current chime/speech immediately and clears queued announcements. */
  cancel() {
    this.playbackGeneration += 1;
    this.queue = [];
    this.speaking = false;

    if (this.activeBellStop) {
      this.activeBellStop();
      this.activeBellStop = null;
    }

    if (this.activeTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }

    if (this.isSupported()) {
      window.speechSynthesis.cancel();
    }
  }

  hasAnnounced(orderId: string): boolean {
    this.ensureInitialized();
    return this.announcedIds.has(orderId);
  }

  /**
   * Marks an order ID as already announced (e.g., for orders already 'ready'
   * on initial page load so refreshing never replays old announcements).
   */
  markSeenSilent(orderIds: string[]) {
    this.ensureInitialized();
    let changed = false;
    for (const id of orderIds) {
      if (!this.announcedIds.has(id)) {
        this.announcedIds.add(id);
        changed = true;
      }
    }
    if (changed) {
      this.persistAnnounced();
    }
  }

  /**
   * Enqueues a segmented token announcement once per orderId (deduplicated
   * across polls/refreshes). Pass force = true ONLY for explicit manual
   * Re-announce button clicks.
   */
  announceTokenReady(
    orderId: string,
    tokenCode: string,
    options?: { force?: boolean; finalMessage?: string }
  ): boolean {
    this.ensureInitialized();

    const force = options?.force === true;
    if (!force && this.announcedIds.has(orderId)) {
      return false;
    }

    this.announcedIds.add(orderId);
    this.persistAnnounced();

    if (this.muted || !this.isSupported()) {
      return false;
    }

    const cleanToken = tokenCode.trim();
    if (!cleanToken) {
      return false;
    }

    // Attempt to wake AudioContext inside the user click gesture (when applicable).
    const ctx = this.getAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    this.queue.push({
      orderId,
      tokenCode: cleanToken,
      finalMessage: options?.finalMessage ?? ANNOUNCEMENT_FINAL_MESSAGE,
    });

    void this.drain();
    return true;
  }

  private delay(ms: number, generation: number): Promise<boolean> {
    if (ms <= 0) {
      return Promise.resolve(generation === this.playbackGeneration && !this.muted);
    }
    return new Promise((resolve) => {
      this.activeTimer = window.setTimeout(() => {
        this.activeTimer = null;
        resolve(generation === this.playbackGeneration && !this.muted);
      }, ms);
    });
  }

  private async ensureAudioRunning(
    ctx: AudioContext,
    timeoutMs: number
  ): Promise<boolean> {
    if (ctx.state === "running") {
      return true;
    }

    if (ctx.state === "closed") {
      return false;
    }

    let timer: number | null = null;
    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, timeoutMs);
        }),
      ]);
    } catch {
      // Fall through and inspect state below.
    } finally {
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    }

    return (ctx.state as AudioContextState) === "running";
  }

  /**
   * Plays a pleasant, resonant two-strike "Ting... Tong!" notification bell
   * using additive sine-wave harmonics, gentle low-pass warmth, and smooth
   * mallet-attack / natural-decay envelopes.
   * Resolves safely even if audio playback is unavailable or blocked.
   */
  private async playDingDong(generation: number): Promise<boolean> {
    if (generation !== this.playbackGeneration || this.muted) {
      return false;
    }

    const ctx = this.getAudioContext();
    if (!ctx) {
      if (typeof console !== "undefined") {
        console.warn("[VoiceAnnouncer] Web Audio API is unavailable; bell could not play.");
      }
      return true;
    }

    try {
      let running = await this.ensureAudioRunning(ctx, 600);
      if (!running && generation === this.playbackGeneration && !this.muted) {
        // Retry once in case the OS audio device was still waking up.
        running = await this.ensureAudioRunning(ctx, 450);
      }

      if (generation !== this.playbackGeneration || this.muted) {
        return false;
      }

      if (!running) {
        this.bindAudioUnlock();
        if (typeof console !== "undefined") {
          console.warn(
            `[VoiceAnnouncer] AudioContext is "${ctx.state}" (waiting for user gesture); Ding-Dong bell could not play yet.`
          );
        }
        return true;
      }

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(CHIME_VOLUME, ctx.currentTime);

      // Gentle low-pass warmth & soft limiting so the bell sounds natural and never clips.
      let outputNode: AudioNode = masterGain;
      if (typeof ctx.createBiquadFilter === "function") {
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(CHIME_LOWPASS_HZ, ctx.currentTime);
        filter.Q.setValueAtTime(0.7, ctx.currentTime);
        masterGain.connect(filter);
        outputNode = filter;
      }

      if (typeof ctx.createDynamicsCompressor === "function") {
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.setValueAtTime(-12, ctx.currentTime);
        compressor.knee.setValueAtTime(18, ctx.currentTime);
        compressor.ratio.setValueAtTime(4, ctx.currentTime);
        compressor.attack.setValueAtTime(0.005, ctx.currentTime);
        compressor.release.setValueAtTime(0.15, ctx.currentTime);
        outputNode.connect(compressor);
        outputNode = compressor;
      }

      outputNode.connect(ctx.destination);

      const activeOscillators: OscillatorNode[] = [];
      const stopBell = () => {
        try {
          masterGain.gain.cancelScheduledValues(ctx.currentTime);
          masterGain.gain.setValueAtTime(CHIME_MIN_GAIN, ctx.currentTime);
        } catch {
          // Ignore teardown errors on already-stopped nodes.
        }
        for (const osc of activeOscillators) {
          try {
            osc.stop();
          } catch {
            // Oscillator may have already ended.
          }
          try {
            osc.disconnect();
          } catch {
            // Ignore disconnect errors.
          }
        }
        try {
          outputNode.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      };

      this.activeBellStop = stopBell;

      const baseStartAt = ctx.currentTime + CHIME_START_DELAY_SEC;

      for (const strike of BELL_STRIKES) {
        const strikeStartAt = baseStartAt + strike.offsetSec;

        for (const partial of strike.partials) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(
            strike.fundamentalHz * partial.ratio,
            strikeStartAt
          );

          const peak = Math.max(partial.gain, CHIME_MIN_GAIN * 2);
          gain.gain.setValueAtTime(CHIME_MIN_GAIN, strikeStartAt);
          gain.gain.linearRampToValueAtTime(
            peak,
            strikeStartAt + CHIME_ATTACK_SEC
          );
          gain.gain.exponentialRampToValueAtTime(
            CHIME_MIN_GAIN,
            strikeStartAt + partial.decaySec
          );

          osc.connect(gain);
          gain.connect(masterGain);

          osc.start(strikeStartAt);
          osc.stop(strikeStartAt + partial.decaySec + 0.02);
          activeOscillators.push(osc);
        }
      }

      const completed = await this.delay(CHIME_TOTAL_MS, generation);
      if (this.activeBellStop === stopBell) {
        this.activeBellStop = null;
      }
      try {
        outputNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      return completed;
    } catch (err) {
      this.activeBellStop = null;
      if (typeof console !== "undefined") {
        console.warn("[VoiceAnnouncer] Ding-Dong bell error:", err);
      }
      return generation === this.playbackGeneration && !this.muted;
    }
  }

  /**
   * Waits briefly for browser voices to load (Chromium populates voices asynchronously)
   * so every segment within an announcement uses the exact same voice instance.
   */
  private waitForVoices(timeoutMs = 800): Promise<SpeechSynthesisVoice[]> {
    if (!this.isSupported()) {
      return Promise.resolve([]);
    }

    const existing = window.speechSynthesis.getVoices();
    if (existing.length > 0) {
      return Promise.resolve(existing);
    }

    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        window.speechSynthesis.removeEventListener("voiceschanged", done);
        window.clearTimeout(timer);
        resolve(window.speechSynthesis.getVoices());
      };

      window.speechSynthesis.addEventListener("voiceschanged", done);
      const timer = window.setTimeout(done, timeoutMs);
    });
  }

  private selectConsistentVoice(
    voices: SpeechSynthesisVoice[]
  ): SpeechSynthesisVoice | null {
    const selected = selectConsistentEnglishVoice(voices);
    if (
      !selected &&
      process.env.NODE_ENV !== "production" &&
      typeof console !== "undefined"
    ) {
      console.warn(
        "[VoiceAnnouncer] No English speech synthesis voice available; leaving voice unset with lang=\"en-US\"."
      );
    }
    return selected;
  }

  /**
   * Speaks one segment and resolves when playback ends, errors, or hits a
   * safety timeout so the FIFO queue can never stall on a dropped event.
   */
  private speakSegment(
    text: string,
    voice: SpeechSynthesisVoice | null,
    generation: number
  ): Promise<boolean> {
    if (generation !== this.playbackGeneration || this.muted || !this.isSupported()) {
      return Promise.resolve(false);
    }

    return new Promise((resolve) => {
      let settled = false;
      const utterance = new SpeechSynthesisUtterance(text);
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else {
        utterance.lang = "en-US";
      }
      utterance.rate = SPEECH_RATE;
      utterance.pitch = SPEECH_PITCH;
      utterance.volume = SPEECH_VOLUME;

      const safetyMs = Math.max(4000, text.length * 250);
      const timer = window.setTimeout(() => finish(), safetyMs);

      const finish = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        utterance.onend = null;
        utterance.onerror = null;
        resolve(generation === this.playbackGeneration && !this.muted);
      };

      utterance.onend = finish;
      utterance.onerror = finish;

      window.speechSynthesis.speak(utterance);
    });
  }

  private async drain() {
    if (this.speaking || this.muted || !this.isSupported()) {
      return;
    }

    const next = this.queue.shift();
    if (!next) {
      return;
    }

    this.speaking = true;
    const generation = this.playbackGeneration;

    try {
      // 1. Play pleasant two-tone Ding-Dong chime first.
      const afterChimeOk = await this.playDingDong(generation);
      if (!afterChimeOk) return;

      // 2. Wait 220ms after chime before speaking.
      const readyToSpeak = await this.delay(PAUSE_TIMINGS_MS.afterChime, generation);
      if (!readyToSpeak) return;

      // 3. Resolve ONE consistent English voice for all segments of this announcement.
      const voices = await this.waitForVoices();
      if (generation !== this.playbackGeneration || this.muted) return;
      const voice = this.selectConsistentVoice(voices);

      // 4. Speak each segment sequentially with exact controlled pauses.
      const segments = buildAnnouncementSegments(
        next.tokenCode,
        next.finalMessage
      );

      for (const segment of segments) {
        const spokeOk = await this.speakSegment(segment.text, voice, generation);
        if (!spokeOk) return;

        if (segment.pauseAfterMs > 0) {
          const pauseOk = await this.delay(segment.pauseAfterMs, generation);
          if (!pauseOk) return;
        }
      }

      // Brief natural gap before starting the next queued order.
      if (this.queue.length > 0) {
        await this.delay(PAUSE_TIMINGS_MS.betweenOrders, generation);
      }
    } finally {
      if (generation === this.playbackGeneration) {
        this.speaking = false;
        if (!this.muted && this.queue.length > 0) {
          void this.drain();
        }
      }
    }
  }
}

export const shopkeeperVoiceQueue = new ShopkeeperVoiceQueue();
