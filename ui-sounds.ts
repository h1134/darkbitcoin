/** Lightweight WebAudio cues — no external files required */

function getCtx(): AudioContext | null {
  try {
    const Ctx = window.AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return null;
    return new Ctx();
  } catch {
    return null;
  }
}

async function resume(ctx: AudioContext) {
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      /* ignore */
    }
  }
}

/** Success chime for internal transfer */
export function playInternalTransferSound() {
  try {
    const ctx = getCtx();
    if (!ctx) return;
    void resume(ctx);
    const notes = [523.25, 659.25, 783.99]; // C5 E5 G5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t0 = ctx.currentTime + i * 0.12;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.2, t0 + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.55);
      osc.start(t0);
      osc.stop(t0 + 0.6);
    });
    setTimeout(() => ctx.close().catch(() => {}), 2000);
  } catch {
    /* ignore */
  }
}

/** Deeper confirmation for external withdrawal */
export function playExternalTransferSound() {
  try {
    const ctx = getCtx();
    if (!ctx) return;
    void resume(ctx);
    const notes = [392.0, 493.88, 587.33, 784.0]; // G4 B4 D5 G5
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = i === 3 ? "triangle" : "sine";
      osc.frequency.value = freq;
      gain.gain.value = 0;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t0 = ctx.currentTime + i * 0.14;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.22, t0 + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.65);
      osc.start(t0);
      osc.stop(t0 + 0.7);
    });
    setTimeout(() => ctx.close().catch(() => {}), 2500);
  } catch {
    /* ignore */
  }
}
