// Qualidade travada — a lição mais cara do LOGE, virada regra de nascimento.
//
// Como funciona:
// - Começa no alvo (1080p30) e calibra rápido, medindo o fps REAL
//   (quadros codificados por segundo, lidos das estatísticas do envio).
// - Fps codificado baixo, sozinho, NÃO é travamento: em cena parada,
//   filme pausado ou cena escura/estática o codificador pula quadros
//   legitimamente. Foi assim que a primeira versão despencou até o
//   piso 540p24 e travou lá com o filme pausado (print de 20/12/2026:
//   "recebendo 960×415 · 1 fps · 540p24 (travada)").
// - Só desce degrau com limitação real comprovada: o navegador
//   reportando limitação de CPU/banda (qualityLimitationReason), tempo
//   de codificação acima do intervalo do quadro, ou a fonte entregando
//   quadros que o codificador não acompanha.
// - Estável por alguns segundos seguidos: TRAVA ali pelo resto da
//   transmissão. Nunca sobe sozinho — era a subida que fazia oscilar
//   e dropar o fps de novo.
// - Travado, só desce em colapso grave e sustentado e retrava no
//   novo ponto. Cena parada nunca destrava nem desce.
// - SEM teto por número de espectadores, como no LOGE (que o Iego
//   confirma que entregava imagem ótima no mesmo cenário): com 2
//   iPhones o HAVEN forçava 720p24 antes de medir qualquer coisa, e
//   720p ampliado pelo Preencher no iPhone é o borrão relatado em
//   26/12/2026. Quem manda é o fps real medido: começa em 1080p30,
//   desce rápido com prova de sufoco e trava no melhor degrau.
// - Piso prático da calibração automática: 720p24. Abaixo dele há um
//   degrau intermediário (640p24) e o 540p24. Colapso de movimento
//   comprovado desce até lá rápido: fps estável vale mais que
//   resolução (21/12/2026: 720p travado caindo para 12/6 fps em cena
//   movimentada com 2 espectadores — imagem menor e fluida ganha).
// - Cena parada de verdade entrega quase nada (0–3 fps). Fps entre
//   4 e ~15 sustentado NÃO é cena parada: é a captura/codificação
//   sufocada pelo movimento, mesmo quando o navegador não reporta
//   limitação (quem satura é a captura da guia, não o codificador,
//   e a fonte passa a entregar só os quadros que sobram).
//
// Cada degrau tem bitrate folgado: o custo de CPU está na resolução e
// no fps codificados, não no bitrate. Degrau intermediário com bitrate
// generoso entrega imagem boa pelo mesmo esforço. Rede doméstica tem
// folga para isso (720p24 a 6 Mbps por espectador); se a banda
// apertar de verdade, a limitação reportada faz a trava descer degrau
// — bitrate alto não vira travamento silencioso.

export const STEPS = [
  { label: '1080p30', width: 1920, height: 1080, fps: 30, bitrate: 10_000_000, scale: 1 },
  { label: '1080p24', width: 1920, height: 1080, fps: 24, bitrate: 10_000_000, scale: 1 },
  { label: '864p24', width: 1536, height: 864, fps: 24, bitrate: 7_500_000, scale: 1.25 },
  { label: '720p24', width: 1280, height: 720, fps: 24, bitrate: 6_000_000, scale: 1.5 },
  { label: '640p24', width: 1138, height: 640, fps: 24, bitrate: 4_800_000, scale: 1.69 },
  { label: '540p24', width: 960, height: 540, fps: 24, bitrate: 3_600_000, scale: 2 },
];

// Último degrau da calibração automática. Abaixo dele (540p24) só em
// colapso real comprovado e sustentado, ou escolha manual.
const AUTO_FLOOR = 3; // 720p24

const STABLE_READINGS = 4; // segundos estáveis para travar

export class QualityLock {
  constructor() {
    this.reset();
  }

  reset(startIndex = 0) {
    this.stepIndex = Math.min(Math.max(startIndex, 0), STEPS.length - 1);
    this.viewers = 1;
    this.locked = false;
    this.manual = false;
    this.stableCount = 0;
    this.nearCount = 0;
    this.collapseCount = 0;
    this.stressCount = 0;
    this.zeroCount = 0; // segundos seguidos com 0 fps codificado + limitação
    this.grace = 2; // rampa do codificador/captura: leitura daqui não derruba
  }

  get step() { return STEPS[this.stepIndex]; }

  /** Trava manual num degrau escolhido por quem transmite. */
  setManual(stepIndex) {
    this.manual = true;
    this.locked = true;
    this.stepIndex = Math.min(Math.max(stepIndex, 0), STEPS.length - 1);
    this.stableCount = 0;
    this.collapseCount = 0;
    this.zeroCount = 0;
  }

  /** Volta para a calibração automática a partir do degrau atual. */
  setAuto() {
    this.manual = false;
    this.locked = false;
    this.stableCount = 0;
    this.nearCount = 0;
    this.collapseCount = 0;
    this.stressCount = 0;
    this.zeroCount = 0;
    this.grace = 1;
  }

  /**
   * Quantos espectadores: registra, mas NÃO impõe teto — paridade
   * com o LOGE ("sem desconto por espectador: quem manda é o fps
   * medido"). O teto de 720p24 com 2+ espectadores era o borrão:
   * a imagem nascia 720p e o Preencher ampliava no iPhone.
   * Espectador novo durante a trava só reabre a calibração no
   * degrau atual; descer exige fps desabando de verdade.
   * Retorna sempre false: nenhum degrau muda só por contagem.
   */
  setViewers(count) {
    const before = this.viewers;
    this.viewers = Math.max(1, count || 1);
    if (!this.manual && this.viewers > before && this.locked) {
      this.locked = false;
      this.stableCount = 0;
      this.collapseCount = 0;
      this.grace = 1;
    }
    return false;
  }

  #drop(emergency = false, steps = 1) {
    const floor = emergency ? STEPS.length - 1 : AUTO_FLOOR;
    const next = Math.min(this.stepIndex + steps, floor);
    if (next === this.stepIndex) {
      // Já está no piso (prático ou de emergência): trava aqui.
      this.locked = true;
      return 'locked';
    }
    this.stepIndex = next;
    this.locked = false;
    this.stableCount = 0;
    this.nearCount = 0;
    this.collapseCount = 0;
    this.stressCount = 0;
    this.zeroCount = 0;
    this.grace = 0; // codificador já andando: sem nova rampa a cada degrau
    return 'dropped';
  }

  /**
   * Alimenta uma leitura de envio (1 por segundo).
   *
   * @param {number} fps quadros codificados por segundo
   * @param {object} [signals] sinais que distinguem travamento de
   *   cena parada:
   *   - limitation: qualityLimitationReason do envio
   *     ('none' | 'cpu' | 'bandwidth' | 'other')
   *   - sourceFps: quadros por segundo que a fonte entrega (captura)
   *   - encodeMs: tempo médio de codificação por quadro, em ms
   *   - paused: fonte pausada (arquivo/link pausado ou guia pausada)
   * Sem sinais, mantém o comportamento antigo (fps baixo = estresse),
   * que é o que as simulações legadas exercitam.
   *
   * Retorna 'dropped' | 'locked' | 'stable' | 'waiting'.
   */
  feed(fps, signals = null) {
    if (this.manual) return 'locked';
    const target = this.step.fps;
    const ratio = target > 0 ? fps / target : 0;

    const hasSignals = Boolean(signals) && (
      signals.limitation !== undefined
      || signals.sourceFps !== undefined
      || signals.encodeMs !== undefined
      || signals.paused !== undefined
    );
    const limitation = signals?.limitation;
    const sourceFps = Number.isFinite(signals?.sourceFps) ? signals.sourceFps : null;
    const encodeMs = Number.isFinite(signals?.encodeMs) ? signals.encodeMs : null;

    // Estresse de verdade: limitação reportada, codificação mais lenta
    // que o intervalo do quadro, ou fonte entregando e o codificador
    // ficando para trás. Fps baixo sem nada disso é a fonte parada.
    const limited = limitation === 'cpu' || limitation === 'bandwidth';
    const encodeHeavy = encodeMs !== null && fps >= 3 && encodeMs > (1000 / target) * 1.15;
    // Fonte entregando e codificador atrás só prova sufoco com o
    // filme ANDANDO (fps >= 4). Com o filme pausado na guia, a
    // captura continua entregando o quadro parado na taxa da tela
    // (sourceFps alto) e o codificador pula os repetidos: 1 fps
    // codificado com sourceFps 30 é pausa, não colapso. Era essa
    // leitura que despencava a calibração até 540p24 travada com o
    // filme pausado (print de 27/12/2026: 580×272 · 1 fps).
    const encoderBehind = fps >= 4 && sourceFps !== null
      && sourceFps >= target * 0.75 && ratio < 0.75;
    // Quadros descartados / tempo em limitação de CPU no último
    // segundo: prova direta de sufoco, mesmo sem o reason acender.
    // Um quadro descartado isolado não prova nada.
    const discarded = signals?.discarded ?? 0;
    const cpuMs = signals?.cpuMs ?? 0;
    const discarding = discarded >= 3 || cpuMs > 200;
    // Colapso de movimento: fps intermediário sustentado. Cena parada
    // entrega 0–3 fps; 6–12 fps com o filme andando é a captura da
    // guia saturada (a fonte só entrega o que sobra, então sourceFps
    // cai junto e o reason fica 'none'). Sem isto a trava ficava
    // presa em 720p a 6 fps achando que era cena estática.
    const motionCollapse = fps >= 4 && ratio < 0.65;
    // Fps quase zero só é colapso com prova forte E combinada:
    // limitação reportada junto de codificação lenta/descartes, ou
    // descarte maciço. Limitação sozinha pode ser resíduo do
    // segundo anterior; quadro parado codifica barato e não descarta.
    const lowFpsCollapse = fps < 4 && (
      (limited && (encodeHeavy || discarding)) || discarded >= 10 || cpuMs > 600
    );
    const stressed = !hasSignals || motionCollapse || encoderBehind
      || (fps >= 4 && (limited || encodeHeavy || discarding))
      || lowFpsCollapse;

    // Codificador entregando ZERO quadro com limitação de CPU/banda
    // sustentada não é cena parada: cena parada/pausa ainda entrega
    // ~1 quadro/s (o quadro parado), zero é o envio sufocado no
    // degrau atual — tela preta nos iPhones com a calibração presa
    // no topo esperando uma cena "andar". Três segundos assim e
    // desce degrau, mesmo travado; é a rota de fuga do 1080p30
    // quando o notebook/rede não sustentam o degrau de partida.
    if (!signals?.paused && fps === 0 && limited) {
      this.zeroCount += 1;
      if (this.zeroCount >= 3) {
        this.zeroCount = 0;
        return this.stepIndex >= AUTO_FLOOR
          ? this.#drop(true)
          : this.#drop(false, Math.min(2, AUTO_FLOOR - this.stepIndex));
      }
      return this.locked ? 'locked' : 'waiting';
    }
    if (fps > 0) this.zeroCount = 0;

    // Fonte pausada/estática: o codificador pula quadro porque não há
    // quadro novo, não porque não aguenta — não importa o sourceFps
    // que a captura da guia reporta com o quadro parado. Não desce,
    // não trava, não destrava: só espera a cena voltar a andar.
    const reallyStill = fps < 4;
    if (signals?.paused || (hasSignals && reallyStill && !lowFpsCollapse)) {
      this.collapseCount = 0;
      this.nearCount = 0;
      this.stressCount = 0;
      return this.locked ? 'locked' : 'waiting';
    }

    if (this.locked) {
      // Só um colapso grave, sustentado e comprovado destrava — e só
      // para descer. Cena parada já saiu acima; queda sem estresse
      // (limitação nenhuma) também não mexe.
      if (!stressed) {
        this.collapseCount = 0;
        return 'locked';
      }
      if (ratio < 0.4) this.collapseCount += 2;
      else if (ratio < 0.6) this.collapseCount += 1; // limiar do LOGE
      else this.collapseCount = 0;
      // Prova curta e suficiente: ~2 s abaixo de 40% do alvo ou ~3 s
      // abaixo de 65%. Esperar 8 leituras a 6 fps é meio minuto de
      // filme travando antes de a trava reagir.
      const needed = 4;
      if (this.collapseCount >= needed) return this.#drop(this.stepIndex >= AUTO_FLOOR);
      return 'locked';
    }

    if (this.grace > 0) {
      // Respiro após começar/trocar de degrau: o codificador ainda está
      // assentando, leitura daqui não derruba ninguém.
      this.grace -= 1;
      return 'waiting';
    }

    if (ratio >= 0.85) {
      this.stableCount += 1;
      this.nearCount = 0;
      this.stressCount = 0;
      if (this.stableCount >= STABLE_READINGS) {
        this.locked = true;
        return 'locked';
      }
      return 'stable';
    }

    if (!stressed && ratio < 0.6 && fps < 4 && sourceFps === null) {
      // Fps muito baixo, sem limitação e sem medida da fonte: o mais
      // provável é cena parada. Não desce nem trava — espera andar.
      return 'waiting';
    }

    // Sem o atalho "sem estresse trava aqui": filme a 24 fps num
    // degrau de 30 desce para 1080p24 e trava lá, como no LOGE —
    // o degrau tem que dizer a verdade sobre o ritmo da fonte.

    this.stableCount = 0;
    // Calibração do LOGE, pela razão fps/alvo: desabando pula um
    // degrau, abaixo do alvo desce já — sem esperar leituras extras
    // com a imagem ruim no ar. A proteção de cena parada acima é o
    // que o HAVEN acrescentou e fica. Mas o salto nunca atravessa o
    // piso prático: abaixo de 720p só com colapso sustentado
    // comprovado, leitura a leitura — uma leitura ruim na rampa
    // não pode jogar a transmissão direto em 540p travada.
    if (ratio < 0.45) {
      if (this.stepIndex >= AUTO_FLOOR) {
        this.collapseCount += 2;
        if (this.collapseCount >= 4) return this.#drop(true);
        return 'waiting';
      }
      return this.#drop(false, Math.min(2, AUTO_FLOOR - this.stepIndex));
    }
    if (ratio < 0.75) {
      if (this.stepIndex >= AUTO_FLOOR) {
        this.collapseCount += ratio < 0.4 ? 2 : 1;
        if (this.collapseCount >= 4) return this.#drop(true);
        return 'waiting';
      }
      return this.#drop();
    }
    // Perto, mas sem estabilizar, com estresse: duas leituras assim e
    // desce para o degrau do ritmo que o aparelho sustenta.
    this.nearCount += 1;
    if (this.nearCount >= 2) return this.#drop();
    return 'waiting';
  }

  describe() {
    return this.locked
      ? `qualidade travada em ${this.step.label}`
      : `calibrando qualidade… (${this.step.label})`;
  }
}
