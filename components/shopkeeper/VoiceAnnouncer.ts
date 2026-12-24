"use client";

const ANNOUNCED_STORAGE_KEY = "diu-smart-cafe-announced-ready-tokens";
const MAX_STORED_IDS = 300;

type SpeechQueueItem = {
  text: string;
};

class ShopkeeperVoiceQueue {
  private queue: SpeechQueueItem[] = [];
  private speaking = false;
  private muted = false;
  private announcedIds = new Set<string>();
  private initialized = false;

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
    if (muted && this.isSupported()) {
      this.queue = [];
      this.speaking = false;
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
   * Enqueues a token announcement once per orderId (deduplicated across polls/refreshes).
   * Pass force = true ONLY for explicit manual Re-announce button clicks.
   */
  announceTokenReady(
    orderId: string,
    tokenCode: string,
    options?: { force?: boolean }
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

    const spokenToken = tokenCode
      .replace(/-/g, " ")
      .split("")
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();

    this.queue.push({
      text: `Token ${spokenToken} is ready for pickup.`,
    });

    this.drain();
    return true;
  }

  private drain() {
    if (this.speaking || this.muted || !this.isSupported()) {
      return;
    }

    const next = this.queue.shift();
    if (!next) {
      return;
    }

    this.speaking = true;

    const utterance = new SpeechSynthesisUtterance(next.text);
    utterance.lang = "en-US";
    utterance.rate = 0.92;
    utterance.pitch = 1;

    const finish = () => {
      this.speaking = false;
      this.drain();
    };

    utterance.onend = finish;
    utterance.onerror = finish;

    window.speechSynthesis.speak(utterance);
  }
}

export const shopkeeperVoiceQueue = new ShopkeeperVoiceQueue();
