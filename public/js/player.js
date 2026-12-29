// Controles essenciais do player de arquivo/link (pedido do Iego,
// 28/12/2026): play/pausa, voltar/avançar 10s e tempo atual/total.
//
// Só quem transmite arquivo ou link controla a reprodução. Quem
// assiste continua só com o próprio aparelho (mudo, volume,
// Preencher, tela cheia) e captura de tela/guia não ganha botão
// nenhum — lá quem manda é o reprodutor de origem. O servidor
// segue ignorando comando de quem não transmite.

/** Quem pode controlar a reprodução neste aparelho? */
export function canControlPlayback({ isStreamer, source } = {}) {
  return Boolean(isStreamer) && (source === 'file' || source === 'link');
}

/**
 * Ponto de destino de um avanço/retrocesso, preso ao filme:
 * voltar perto do começo pousa no 0, avançar perto do fim pousa
 * no fim (sem passar da duração). Duração desconhecida/infinita
 * (link ao vivo) só prende no começo.
 */
export function clampSeekTime(currentTime, delta, duration) {
  const current = Number.isFinite(currentTime) && currentTime > 0 ? currentTime : 0;
  const step = Number.isFinite(delta) ? delta : 0;
  const target = Math.max(0, current + step);
  return Number.isFinite(duration) && duration > 0
    ? Math.min(target, duration)
    : target;
}

/** Tempo legível do filme: 0:07, 12:34, 1:23:45. */
export function formatPlaybackTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}
