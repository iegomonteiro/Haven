// Qualidade travada — a lição mais cara do LOGE, virada regra de nascimento.
//
// Como funciona:
// - Começa no alvo (1080p30) e calibra rápido, medindo o fps REAL
//   (quadros codificados por segundo, lidos das estatísticas do envio).
// - Enquanto o fps não estabiliza, desce degraus depressa.
// - Estável por alguns segundos seguidos: TRAVA ali pelo resto da
//   transmissão. Nunca sobe sozinho — era a subida que fazia oscilar
//   e dropar o fps de novo.
// - Travado, só desce em colapso grave e sustentado (ex.: entrou outro
//   espectador, que é outra codificação no notebook fraco) e retrava
//   no novo ponto.
//
// Cada degrau tem bitrate folgado: o custo de CPU está na resolução e
// no fps codificados, não no bitrate. Degrau intermediário com bitrate
// generoso entrega imagem boa pelo mesmo esforço.

export const STEPS = [
  { label: '1080p30', width: 1920, height: 1080, fps: 30, bitrate: 8_000_000, scale: 1 },
  { label: '1080p24', width: 1920, height: 1080, fps: 24, bitrate: 7_000_000, scale: 1 },
  { label: '864p24', width: 1536, height: 864, fps: 24, bitrate: 5_500_000, scale: 1.25 },
  { label: '720p24', width: 1280, height: 720, fps: 24, bitrate: 4_500_000, scale: 1.5 },
  { label: '540p24', width: 960, height: 540, fps: 24, bitrate: 2_500_000, scale: 2 },
];

const STABLE_READINGS = 4; // segundos estáveis para travar

export class QualityLock {
  constructor() {
    this.reset();
  }

  reset() {
    this.stepIndex = 0;
    this.locked = false;
    this.manual = false;
    this.stableCount = 0;
    this.nearCount = 0;
    this.collapseCount = 0;
    this.grace = 2; // leituras de respiro após começar/trocar de degrau
  }

  get step() { return STEPS[this.stepIndex]; }

  /** Trava manual num degrau escolhido por quem transmite. */
  setManual(stepIndex) {
    this.manual = true;
    this.locked = true;
    this.stepIndex = Math.min(Math.max(stepIndex, 0), STEPS.length - 1);
    this.stableCount = 0;
    this.collapseCount = 0;
  }

  /** Volta para a calibração automática a partir do degrau atual. */
  setAuto() {
    this.manual = false;
    this.locked = false;
    this.stableCount = 0;
    this.nearCount = 0;
    this.collapseCount = 0;
    this.grace = 1;
  }

  #drop(count) {
    const next = Math.min(this.stepIndex + count, STEPS.length - 1);
    if (next === this.stepIndex) {
      // Já está no piso: trava aqui, é o melhor que o aparelho aguenta.
      this.locked = true;
      return 'locked';
    }
    this.stepIndex = next;
    this.locked = false;
    this.stableCount = 0;
    this.nearCount = 0;
    this.collapseCount = 0;
    this.grace = 1;
    return 'dropped';
  }

  /**
   * Alimenta uma leitura de fps real (1 por segundo).
   * Retorna 'dropped' | 'locked' | 'stable' | 'waiting'.
   */
  feed(fps) {
    if (this.manual) return 'locked';
    const target = this.step.fps;
    const ratio = target > 0 ? fps / target : 0;

    if (this.locked) {
      // Só um colapso grave e sustentado destrava — e só para descer.
      if (ratio < 0.4) this.collapseCount += 2;
      else if (ratio < 0.6) this.collapseCount += 1;
      else this.collapseCount = 0;
      if (this.collapseCount >= 4) return this.#drop(1);
      return 'locked';
    }

    if (this.grace > 0) {
      this.grace -= 1;
      // Nem no respiro a gente aceita slideshow: queda brutal desce já.
      if (ratio < 0.45 && fps > 0) return this.#drop(2);
      return 'waiting';
    }

    if (ratio >= 0.85) {
      this.stableCount += 1;
      this.nearCount = 0;
      if (this.stableCount >= STABLE_READINGS) {
        this.locked = true;
        return 'locked';
      }
      return 'stable';
    }

    this.stableCount = 0;
    if (ratio < 0.45) return this.#drop(2); // slideshow: pula dois degraus
    if (ratio < 0.75) return this.#drop(1); // queda clara: desce já
    // Perto, mas sem estabilizar (ex.: filme 24 fps num degrau de 30):
    // duas leituras assim e desce para o degrau do ritmo da fonte.
    this.nearCount += 1;
    if (this.nearCount >= 2) return this.#drop(1);
    return 'waiting';
  }

  describe() {
    return this.locked
      ? `qualidade travada em ${this.step.label}`
      : `calibrando qualidade… (${this.step.label})`;
  }
}
