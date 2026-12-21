# HAVEN

Watch party do zero: o refúgio para assistir a filmes e streamings junto.
Sucessor do LOGE, construído limpo, com uma arquitetura só.

## Rodar

```bash
npm install
npm start        # http://localhost:3000
npm test         # trava de qualidade + regra de controle no servidor
```

No Render: web service Node, build `npm install`, start `npm start`.
A porta vem de `PORT`.

## Como funciona

- **Salas por código** (6 caracteres), presença, chat, reações e voz.
- **Transmissão** de guia/tela, arquivo local ou link direto de vídeo,
  via WebRTC direto entre os aparelhos. O servidor só entrega
  sinalização, presença e chat — nunca toca no vídeo.
- **Só quem transmite controla** pause, avanço, encerrar e qualidade.
  A regra é reforçada no servidor: comando de espectador é ignorado,
  mesmo forjado. Quem assiste controla só o próprio aparelho
  (volume, mudo, tela cheia, chat, voz, reações).
- **Qualidade travada**: calibra a partir de 1080p medindo o fps real
  codificado, desce degraus enquanto não estabiliza e trava no melhor
  ponto estável — nunca sobe sozinho durante a transmissão. Degraus:
  1080p30/8 Mbps → 1080p24/7 → 864p24/5,5 → 720p24/4,5 → 540p24/2,5.
- **Tela cheia no iPhone** com modo imersivo próprio (safe-area,
  vídeo inteiro sem cortar legenda); onde o navegador permite,
  usa a tela cheia nativa com trava de rotação.
- Codec preferido **H.264**: o iPhone decodifica por hardware e um
  notebook fraco codifica com menos CPU que VP9/AV1.

## Decisões e limites da v1

- Projetado para o elo fraco: notebook fraco transmitindo a guia do
  navegador, iPhones assistindo. Cada espectador é uma codificação a
  mais no aparelho que transmite (malha WebRTC) — salas pequenas são
  o alvo. Um servidor de mídia (SFU) é o caminho se a turma crescer.
- Salas vivem **em memória**: reinício/deploy apaga as salas abertas.
  Contas, login e salas fixas persistentes ficam para uma próxima etapa.
- Sem TURN por enquanto: só STUN. Em redes difíceis a conexão direta
  pode falhar; TURN é o próximo passo de infraestrutura.
- Streaming com DRM pode entregar a guia preta ao capturar — limitação
  do navegador, sem contorno.

## Estrutura

```
server.js              salas, presença, chat e a regra de controle
public/index.html      home + sala
public/css/style.css   refúgio noturno (âmbar sobre azul-noite)
public/js/app.js       interface e fluxo da sala
public/js/rtc.js       malha WebRTC, H.264, estatísticas de envio
public/js/quality.js   calibração e trava de qualidade
test/                  testes da trava e do servidor
```

Logo oficial: **Tela sob o Telhado** — tela de cinema sob o telhado da cabana.

Desenvolvido por Iego.
