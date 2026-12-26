// HAVEN — modo de exibição do espectador (Ajustar / Preencher).
//
// O filme de streaming costuma ser 2.39:1 dentro da guia 16:9 do
// notebook: as barras pretas vêm GRAVADAS no quadro capturado. Com
// object-fit: contain, no iPhone (tela mais larga que 16:9) sobra
// preto dos quatro lados. O modo Preencher dá zoom no elemento de
// vídeo até o conteúdo (sem as barras) cobrir a tela — é só CSS no
// aparelho de quem assiste: não toca na transmissão, na qualidade,
// na voz nem na presença. Se a legenda estiver queimada na barra,
// ela sai do quadro nesse modo; voltar para Ajustar é um toque.

export const DISPLAY_MODES = ['ajustar', 'preencher'];

/**
 * Barras assumidas quando a detecção ainda não leu o quadro:
 * filme 2.39:1 dentro de um quadro 16:9 (o caso Disney+ na guia).
 * Para quadros de outra proporção, nenhuma barra assumida.
 */
export function assumedBars(videoWidth, videoHeight) {
  if (!videoWidth || !videoHeight) return { top: 0, bottom: 0, left: 0, right: 0 };
  const aspect = videoWidth / videoHeight;
  if (Math.abs(aspect - 16 / 9) > 0.06) return { top: 0, bottom: 0, left: 0, right: 0 };
  const contentFraction = (16 / 9) / 2.39; // altura útil do filme no quadro
  const bar = (1 - contentFraction) / 2;
  return { top: bar, bottom: bar, left: 0, right: 0 };
}

/**
 * Zoom (e deslocamento) para o conteúdo sem barras cobrir o palco.
 * O vídeo está em object-fit: contain ocupando o palco inteiro;
 * devolve o transform CSS a aplicar no elemento.
 */
export function fillTransform({ stageWidth, stageHeight, videoWidth, videoHeight, bars, adjust = 1 }) {
  if (!stageWidth || !stageHeight || !videoWidth || !videoHeight) return null;
  const { top = 0, bottom = 0, left = 0, right = 0 } = bars ?? {};
  const contentW = videoWidth * Math.max(0.1, 1 - left - right);
  const contentH = videoHeight * Math.max(0.1, 1 - top - bottom);

  // Retângulo do quadro como o contain desenha hoje.
  const containScale = Math.min(stageWidth / videoWidth, stageHeight / videoHeight);
  const frameW = videoWidth * containScale;
  const frameH = videoHeight * containScale;
  const frameX = (stageWidth - frameW) / 2;
  const frameY = (stageHeight - frameH) / 2;

  // Retângulo do conteúdo (filme sem barras) dentro do palco.
  const shownContentW = contentW * containScale;
  const shownContentH = contentH * containScale;
  const contentCenterX = frameX + (left * videoWidth + contentW / 2) * containScale;
  const contentCenterY = frameY + (top * videoHeight + contentH / 2) * containScale;

  const zoom = Math.max(stageWidth / shownContentW, stageHeight / shownContentH)
    * Math.min(1.2, Math.max(0.85, adjust || 1));
  // Centraliza o conteúdo: o deslocamento é aplicado depois da
  // escala no transform, então já vai multiplicado pelo zoom.
  const dx = (stageWidth / 2 - contentCenterX) * zoom;
  const dy = (stageHeight / 2 - contentCenterY) * zoom;
  return { zoom, dx, dy, css: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${zoom.toFixed(4)})` };
}

function isDarkPixel(data, i) {
  // Barra preta comprimida: quase preto e sem cor. Legenda branca
  // na barra quebra a linha — de propósito, para não cortá-la.
  return data[i] < 22 && data[i + 1] < 22 && data[i + 2] < 26;
}

/**
 * Detecta as barras pretas nas bordas de um quadro amostrado
 * (ImageData reduzido). Devolve frações de cada lado (0–0.3).
 * Linha/coluna só conta como barra se for praticamente toda preta;
 * cena escura comum não passa nesse critério na linha inteira.
 */
export function detectBars(data, width, height) {
  if (!data || width < 8 || height < 8) return { top: 0, bottom: 0, left: 0, right: 0 };
  const rowIsBar = (y) => {
    let dark = 0;
    let sampled = 0;
    for (let x = 0; x < width; x += 2) {
      sampled += 1;
      if (isDarkPixel(data, (y * width + x) * 4)) dark += 1;
    }
    return dark / sampled > 0.985;
  };
  const colIsBar = (x) => {
    let dark = 0;
    let sampled = 0;
    for (let y = 0; y < height; y += 2) {
      sampled += 1;
      if (isDarkPixel(data, (y * width + x) * 4)) dark += 1;
    }
    return dark / sampled > 0.985;
  };

  const maxY = Math.floor(height * 0.3);
  const maxX = Math.floor(width * 0.3);
  let top = 0;
  while (top < maxY && rowIsBar(top)) top += 1;
  let bottom = 0;
  while (bottom < maxY && rowIsBar(height - 1 - bottom)) bottom += 1;
  let left = 0;
  while (left < maxX && colIsBar(left)) left += 1;
  let right = 0;
  while (right < maxX && colIsBar(width - 1 - right)) right += 1;

  // Letterbox/pillarbox de verdade é simétrico. Se um lado destoa
  // muito do outro, é cena escura, não barra: fica o menor lado.
  const sym = (a, b) => {
    const min = Math.min(a, b);
    return Math.abs(a - b) > Math.max(2, min * 0.6) ? [min, min] : [a, b];
  };
  const [t, b] = sym(top, bottom);
  const [l, r] = sym(left, right);
  return { top: t / height, bottom: b / height, left: l / width, right: r / width };
}

/**
 * Combina amostras recentes: a barra real é constante, cena escura
 * é passageira — vale o MENOR valor da janela em cada lado. Assim
 * um quadro escuro não aumenta o zoom, e trocar de filme adapta
 * quando as amostras antigas saem da janela.
 */
export function mergeBarSamples(samples) {
  if (!samples?.length) return null;
  const merged = { top: 1, bottom: 1, left: 1, right: 1 };
  for (const sample of samples) {
    for (const side of ['top', 'bottom', 'left', 'right']) {
      merged[side] = Math.min(merged[side], sample[side] ?? 0);
    }
  }
  return merged;
}

/**
 * Quadro praticamente todo preto? Reprodutor de mídia com aceleração
 * de hardware (VLC, reprodutor do Windows) desenha o filme numa
 * superfície que a captura de janela não enxerga: quem transmite vê
 * o filme, quem assiste recebe preto. Detectar na prévia permite
 * avisar na hora, em vez de a sala descobrir assistindo ao nada.
 * Cena escura de filme não é 98,5% preto puro; captura morta é.
 */
export function isBlackFrame(data, threshold = 0.985) {
  if (!data?.length) return false;
  let black = 0;
  let pixels = 0;
  for (let i = 0; i + 2 < data.length; i += 16) { // amostra 1 a cada 4 pixels
    pixels += 1;
    if (data[i] < 16 && data[i + 1] < 16 && data[i + 2] < 16) black += 1;
  }
  return pixels > 0 && black / pixels >= threshold;
}
