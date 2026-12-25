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

- **Home e sala em páginas separadas** (formato do LOGE): a home (`/`)
  é perfil, criar sala ou entrar com código; a sala (`/sala/CODIGO`)
  é só a transmissão. Link direto entra na sala, pedindo nome/cor antes
  se o aparelho ainda não tiver perfil salvo.
- **Salas por código** (6 caracteres), presença, chat, reações e voz.
- **Transmissão** de guia/tela, arquivo local ou link direto de vídeo,
  via WebRTC direto entre os aparelhos. O servidor só entrega
  sinalização, presença e chat — nunca toca no vídeo.
- **Só quem transmite controla** pause, avanço, encerrar e qualidade.
  A regra é reforçada no servidor: comando de espectador é ignorado,
  mesmo forjado. Quem assiste controla só o próprio aparelho
  (volume, mudo, tela cheia, chat, voz, reações).
- **Qualidade travada**: calibra a partir de 1080p medindo o fps real
  codificado e trava no melhor ponto estável — nunca sobe sozinho
  durante a transmissão. Fps baixo sozinho não derruba degrau: em
  cena parada/filme pausado o codificador pula quadros legitimamente,
  então a descida exige limitação real comprovada (CPU/banda
  reportada pelo navegador, tempo de codificação alto ou fonte
  entregando quadros que o codificador não acompanha). Piso prático
  da calibração automática é 720p24; 540p24 só em colapso sustentado
  comprovado. Degraus:
  1080p30/8 Mbps → 1080p24/7 → 864p24/5,5 → 720p24/4,5 → 540p24/2,5.
- **Tela cheia no iPhone** com modo imersivo próprio (safe-area,
  vídeo inteiro sem cortar legenda); onde o navegador permite,
  usa a tela cheia nativa com trava de rotação. O espectador tem
  **Ajustar / Preencher**: filme 2.39:1 dentro da guia 16:9 chega
  com barras pretas gravadas no quadro; Preencher dá zoom no
  próprio aparelho (barras detectadas no vídeo recebido, ajuste
  fino +/−) até preencher a tela, sem tocar na transmissão. Se a
  legenda estiver queimada na barra, Ajustar volta num toque.
- **Áudio do filme como música, não como chamada**: captura sem
  cancelamento de eco, supressão de ruído nem ganho automático
  (isso destacava as vozes e comia trilha/fundo), Opus estéreo a
  160 kbps sem DTX. O microfone da sala mantém o processamento de
  voz dele, separado. Sem ducking: voz da sala não abaixa o filme.
- Codec preferido **H.264**: o iPhone decodifica por hardware e um
  notebook fraco codifica com menos CPU que VP9/AV1.
- **MKV dual audio sem converter nada fora**: as faixas são lidas do
  próprio contêiner (`container.js`, MKV/WebM e MP4) e a faixa em
  português nasce selecionada. Se ela não toca no navegador
  (AC3/DTS) ou não é a padrão, o HAVEN decodifica só esse áudio em
  trechos de ~24s à frente do ponto atual (`filmaudio.js`,
  FFmpeg.wasm no aparelho de quem transmite, arquivo montado sem
  upload) e agenda sincronizado com o vídeo, que segue intacto.
  Pausar congela os dois relógios; buscar ou trocar de faixa
  ressincroniza sem derrubar a sala. Falha de trecho, decodificador
  travado ou contexto de áudio suspenso se recuperam sozinhos em
  segundos (nova tentativa, worker reiniciado, contexto retomado ou
  recriado) — sem encerrar a transmissão para o áudio voltar. O núcleo do decodificador
  (~31 MB) baixa uma vez, só quando um arquivo precisa dele, e fica
  em cache do navegador. A biblioteca `@ffmpeg/ffmpeg` (MIT) vai
  embutida em `public/vendor/ffmpeg/`.

## Decisões e limites da v1

- Projetado para o elo fraco: notebook fraco transmitindo a guia do
  navegador, iPhones assistindo. Cada espectador é uma codificação a
  mais no aparelho que transmite (malha WebRTC) — salas pequenas são
  o alvo. Um servidor de mídia (SFU) é o caminho se a turma crescer.
- Salas temporárias vivem **em memória**: reinício/deploy apaga as
  salas abertas. Salas fixas moram no banco e sobrevivem.
- Sem TURN por enquanto: só STUN. Em redes difíceis a conexão direta
  pode falhar; TURN é o próximo passo de infraestrutura.
- Streaming com DRM pode entregar a guia preta ao capturar — limitação
  do navegador, sem contorno.

## Contas e o pacote que não pesa na transmissão

Tudo isto roda fora do caminho do vídeo (nada de efeito sobre o filme,
polling agressivo ou animação pesada):

- **Conta e perfil com avatar** (Supabase, mesmo projeto do LOGE,
  tabelas `haven_*` com RLS em `setup-supabase.sql`; só a chave
  publishable no código). Avatar DiceBear com muitas opções em
  categorias; visitante sem conta continua entrando rápido. Conta
  nova confirma o e-mail pelo link (confirmação ligada no projeto);
  quem já tem conta nesse projeto entra com o mesmo e-mail/senha.
- **Salas fixas persistentes** vinculadas à conta: o código é sempre
  o mesmo e o servidor reconhece a sala pelo banco após restart
  (leitura pública de código/nome, sem segredo no servidor).
- **Amigos e convites**: código de amigo, pedidos, convite para a
  sala que aparece na home de quem recebe (checagem leve só na home).
- **Histórico de sessões**: sala, título/fonte, participantes e data,
  registrado uma vez por transmissão e usuário.
- **GIFs no chat**: seleção curada (CDN do Giphy) + link colado do
  Giphy/Tenor — busca externa exigiria chave de API. O servidor só
  aceita GIF de CDN conhecida.
- **Enquetes na sala**: criar, votar e ver resultado ao vivo; quem
  criou (ou quem transmite) encerra. Não mexe no controle do filme.

## Estrutura

```
server.js              rotas, salas, presença, chat e a regra de controle
public/index.html      home: perfil, criar sala, entrar com código
public/room.html       sala: só a transmissão (palco, pessoas, chat)
public/css/style.css   refúgio noturno (âmbar sobre azul-noite)
public/js/home.js      fluxo da home
public/js/profile.js   perfil salvo no aparelho (home e sala)
public/js/app.js       interface e fluxo da sala
public/js/rtc.js       malha WebRTC, H.264, estatísticas de envio
public/js/quality.js   calibração e trava de qualidade
public/js/audio.js     áudio do filme (música) x microfone (voz)
public/js/account.js   conta, avatar, salas fixas, amigos, convites, histórico
setup-supabase.sql     tabelas haven_* com RLS (idempotente)
test/                  testes da trava e do servidor
```

Logo oficial: **Tela sob o Telhado** — tela de cinema sob o telhado da cabana.

Desenvolvido por Iego.
