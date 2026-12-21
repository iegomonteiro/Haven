// Leitura das faixas direto do contêiner do arquivo (MKV/WebM e MP4).
//
// O Brave/Chrome muitas vezes NÃO expõe HTMLMediaElement.audioTracks
// para MKV — era por isso que o seletor ficava cego justamente no
// arquivo dual audio. Aqui a gente lê o cabeçalho do próprio arquivo
// no aparelho de quem transmite (só os primeiros trechos, via
// Blob.slice — o filme não sobe para lugar nenhum) e descobre as
// faixas de áudio com idioma e codec. É isso que permite pegar a
// faixa PT-BR direto, mesmo AC3/DTS que o navegador não toca.

const CODEC_NAMES = {
  A_AAC: 'aac', 'A_AAC/MPEG2/LC': 'aac', 'A_AAC/MPEG4/LC': 'aac',
  'A_AAC/MPEG4/LC/SBR': 'aac', A_AC3: 'ac3', A_EAC3: 'eac3',
  A_DTS: 'dts', A_VORBIS: 'vorbis', A_OPUS: 'opus', A_FLAC: 'flac',
  A_MP3: 'mp3', 'A_MPEG/L3': 'mp3', 'A_MPEG/L2': 'mp2',
  'A_PCM/INT/LIT': 'pcm', 'A_PCM/INT/BIG': 'pcm', 'A_PCM/FLOAT/IEEE': 'pcm',
  A_TRUEHD: 'truehd', A_MLP: 'truehd', A_ALAC: 'alac',
  mp4a: 'aac', 'ac-3': 'ac3', 'ec-3': 'eac3', dtsc: 'dts', dtsh: 'dts',
  Opus: 'opus', opus: 'opus', fLaC: 'flac', alac: 'alac', '.mp3': 'mp3',
};

/** Codec que o navegador toca sozinho no elemento de vídeo. */
export const NATIVE_CODECS = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm']);

export function codecLabel(codec) {
  return {
    aac: 'AAC', ac3: 'AC3', eac3: 'E-AC3', dts: 'DTS', opus: 'Opus',
    vorbis: 'Vorbis', flac: 'FLAC', mp3: 'MP3', truehd: 'TrueHD',
  }[codec] || (codec || '').toUpperCase();
}

async function readBytes(blob, offset, length) {
  if (offset >= blob.size || length <= 0) return new Uint8Array(0);
  const end = Math.min(blob.size, offset + length);
  return new Uint8Array(await blob.slice(offset, end).arrayBuffer());
}

// ------------------------------------------------------------- Matroska
// EBML: ID com bits de marca, tamanho sem a marca (tudo 1 = aberto).
function vintLength(firstByte) {
  for (let i = 0; i < 8; i += 1) if (firstByte & (0x80 >> i)) return i + 1;
  return 0;
}

async function readElementHeader(blob, offset, limit) {
  const head = await readBytes(blob, offset, 16);
  if (head.length < 2) return null;
  const idLen = vintLength(head[0]);
  if (!idLen || head.length <= idLen) return null;
  let id = 0;
  for (let i = 0; i < idLen; i += 1) id = id * 256 + head[i];
  const sizeLen = vintLength(head[idLen]);
  if (!sizeLen || head.length < idLen + sizeLen) return null;
  let size = head[idLen] & (0xff >> sizeLen);
  let unknown = size === (0xff >> sizeLen);
  for (let i = 1; i < sizeLen; i += 1) {
    size = size * 256 + head[idLen + i];
    if (head[idLen + i] !== 0xff) unknown = false;
  }
  const dataStart = offset + idLen + sizeLen;
  return {
    id,
    size: unknown ? Math.max(0, limit - dataStart) : size,
    unknown,
    dataStart,
    end: Math.min(limit, dataStart + (unknown ? limit - dataStart : size)),
  };
}

function parseUint(bytes) {
  let value = 0;
  for (const b of bytes) value = value * 256 + b;
  return value;
}

function parseFloat(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length === 4) return view.getFloat32(0);
  if (bytes.length === 8) return view.getFloat64(0);
  return 0;
}

const text = (bytes) => new TextDecoder('utf-8').decode(bytes).replace(/\0+$/, '');

async function parseTrackEntry(blob, entry) {
  const track = {
    trackNumber: 0, type: 0, codecId: '', language: '', label: '',
    default: false, enabled: true, channels: 0, sampleRate: 0,
  };
  let offset = entry.dataStart;
  while (offset < entry.end) {
    const el = await readElementHeader(blob, offset, entry.end);
    if (!el || el.end <= offset) break;
    if (el.id === 0xe1) { // Audio
      let inner = el.dataStart;
      while (inner < el.end) {
        const child = await readElementHeader(blob, inner, el.end);
        if (!child || child.end <= inner) break;
        const data = await readBytes(blob, child.dataStart, Math.min(child.size, 16));
        if (child.id === 0xb5) track.sampleRate = Math.round(parseFloat(data));
        if (child.id === 0x9f) track.channels = parseUint(data);
        inner = child.end;
      }
    } else if (el.size <= 4096) {
      const data = await readBytes(blob, el.dataStart, el.size);
      if (el.id === 0xd7) track.trackNumber = parseUint(data);
      else if (el.id === 0x83) track.type = parseUint(data);
      else if (el.id === 0x86) track.codecId = text(data);
      else if (el.id === 0x22b59c) track.language = text(data);
      else if (el.id === 0x22b59d) track.language = text(data); // IETF manda
      else if (el.id === 0x536e) track.label = text(data);
      else if (el.id === 0x88) track.default = parseUint(data) !== 0;
      else if (el.id === 0xb9) track.enabled = parseUint(data) !== 0;
    }
    offset = el.end;
  }
  return track;
}

async function parseTracksElement(blob, element) {
  const tracks = [];
  let offset = element.dataStart;
  while (offset < element.end) {
    const entry = await readElementHeader(blob, offset, element.end);
    if (!entry || entry.end <= offset) break;
    if (entry.id === 0xae) tracks.push(await parseTrackEntry(blob, entry)); // TrackEntry
    offset = entry.end;
  }
  return tracks;
}

async function parseSeekHead(blob, element) {
  const seeks = new Map();
  let offset = element.dataStart;
  while (offset < element.end) {
    const seek = await readElementHeader(blob, offset, element.end);
    if (!seek || seek.end <= offset) break;
    if (seek.id === 0x4dbb) { // Seek
      let seekId = null;
      let position = null;
      let inner = seek.dataStart;
      while (inner < seek.end) {
        const child = await readElementHeader(blob, inner, seek.end);
        if (!child || child.end <= inner) break;
        const data = await readBytes(blob, child.dataStart, Math.min(child.size, 16));
        if (child.id === 0x53ab) seekId = parseUint(data);
        if (child.id === 0x53ac) position = parseUint(data);
        inner = child.end;
      }
      if (seekId !== null && position !== null) seeks.set(seekId, position);
    }
    offset = seek.end;
  }
  return seeks;
}

async function probeMatroska(blob) {
  let offset = 0;
  let segmentStart = -1;
  let seeks = new Map();
  // Varre o começo do arquivo: EBML, Segment e os filhos de nível 1
  // até achar Tracks ou o primeiro Cluster (o filme em si).
  for (let guard = 0; guard < 64 && offset < blob.size; guard += 1) {
    const el = await readElementHeader(blob, offset, blob.size);
    if (!el || el.end <= offset) break;
    if (el.id === 0x18538067) { // Segment: entra nele
      segmentStart = el.dataStart;
      offset = el.dataStart;
      continue;
    }
    if (segmentStart >= 0 && el.id === 0x114d9b74) { // SeekHead
      seeks = await parseSeekHead(blob, el);
    } else if (segmentStart >= 0 && el.id === 0x1654ae6b) { // Tracks
      return finishMatroska(await parseTracksElement(blob, el));
    } else if (segmentStart >= 0 && el.id === 0x1f43b675) { // Cluster: filme começou
      break;
    }
    offset = el.end;
  }
  // Tracks depois do primeiro cluster: o SeekHead sabe onde fica.
  if (segmentStart >= 0 && seeks.has(0x1654ae6b)) {
    const at = segmentStart + seeks.get(0x1654ae6b);
    const el = await readElementHeader(blob, at, blob.size);
    if (el?.id === 0x1654ae6b) return finishMatroska(await parseTracksElement(blob, el));
  }
  return null;
}

function finishMatroska(tracks) {
  const audio = [];
  let videoCodec = '';
  for (const track of tracks) {
    if (track.type === 1) videoCodec = track.codecId;
    if (track.type !== 2) continue;
    audio.push({
      audioIndex: audio.length,
      trackNumber: track.trackNumber,
      language: (track.language || 'und').toLowerCase(),
      label: track.label,
      codec: CODEC_NAMES[track.codecId] || track.codecId.toLowerCase(),
      codecId: track.codecId,
      channels: track.channels,
      sampleRate: track.sampleRate,
      default: track.default,
      enabled: track.enabled,
    });
  }
  // Sem nenhuma marcada como padrão, o navegador usa a primeira.
  if (audio.length && !audio.some((t) => t.default)) audio[0].default = true;
  return { container: 'matroska', audioTracks: audio, videoCodec };
}

// ------------------------------------------------------------------ MP4
async function readBoxHeader(blob, offset, limit) {
  const head = await readBytes(blob, offset, 16);
  if (head.length < 8) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  let size = view.getUint32(0);
  const type = text(head.slice(4, 8));
  let headerSize = 8;
  if (size === 1) { // tamanho de 64 bits
    if (head.length < 16) return null;
    size = Number(view.getBigUint64(8));
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize) return null;
  return { type, dataStart: offset + headerSize, end: Math.min(limit, offset + size) };
}

async function findBox(blob, start, end, type) {
  let offset = start;
  for (let guard = 0; guard < 256 && offset < end; guard += 1) {
    const box = await readBoxHeader(blob, offset, end);
    if (!box || box.end <= offset) return null;
    if (box.type === type) return box;
    offset = box.end;
  }
  return null;
}

async function parseMp4Track(blob, trak) {
  const track = { handler: '', codec: '', language: 'und', enabled: true };
  const tkhd = await findBox(blob, trak.dataStart, trak.end, 'tkhd');
  if (tkhd) {
    const data = await readBytes(blob, tkhd.dataStart, 4);
    track.enabled = (data[3] & 1) !== 0; // flag track_enabled
  }
  const mdia = await findBox(blob, trak.dataStart, trak.end, 'mdia');
  if (!mdia) return track;
  const mdhd = await findBox(blob, mdia.dataStart, mdia.end, 'mdhd');
  if (mdhd) {
    const data = await readBytes(blob, mdhd.dataStart, 36);
    const version = data[0];
    const at = version === 1 ? 32 : 20;
    if (data.length >= at + 2) {
      const packed = (data[at] << 8) | data[at + 1];
      track.language = [10, 5, 0]
        .map((shift) => String.fromCharCode(((packed >> shift) & 31) + 0x60))
        .join('');
    }
  }
  const hdlr = await findBox(blob, mdia.dataStart, mdia.end, 'hdlr');
  if (hdlr) {
    const data = await readBytes(blob, hdlr.dataStart, 12);
    track.handler = text(data.slice(8, 12));
  }
  const minf = await findBox(blob, mdia.dataStart, mdia.end, 'minf');
  const stbl = minf && await findBox(blob, minf.dataStart, minf.end, 'stbl');
  const stsd = stbl && await findBox(blob, stbl.dataStart, stbl.end, 'stsd');
  if (stsd) {
    // versão/flags (4) + contagem (4) + tamanho da entrada (4) + formato (4)
    const data = await readBytes(blob, stsd.dataStart, 40);
    if (data.length >= 16) track.codec = text(data.slice(12, 16));
    if (track.handler === 'soun' && data.length >= 34) {
      track.channels = (data[32] << 8) | data[33];
    }
  }
  return track;
}

async function probeMp4(blob) {
  const moov = await findBox(blob, 0, blob.size, 'moov');
  if (!moov) return null;
  const audio = [];
  let videoCodec = '';
  let offset = moov.dataStart;
  for (let guard = 0; guard < 64 && offset < moov.end; guard += 1) {
    const box = await readBoxHeader(blob, offset, moov.end);
    if (!box || box.end <= offset) break;
    if (box.type === 'trak') {
      const track = await parseMp4Track(blob, box);
      if (track.handler === 'vide') videoCodec = track.codec;
      if (track.handler === 'soun') {
        audio.push({
          audioIndex: audio.length,
          trackNumber: audio.length + 1,
          language: track.language,
          label: '',
          codec: CODEC_NAMES[track.codec] || track.codec.toLowerCase(),
          codecId: track.codec,
          channels: track.channels || 0,
          sampleRate: 0,
          default: audio.length === 0,
          enabled: track.enabled,
        });
      }
    }
    offset = box.end;
  }
  return { container: 'mp4', audioTracks: audio, videoCodec };
}

/**
 * Faixas de áudio do arquivo, lidas do contêiner. Retorna null quando
 * o formato não é reconhecido (aí vale o caminho nativo do navegador).
 */
export async function probeFileTracks(file) {
  if (!file?.slice || !file.size) return null;
  const head = await readBytes(file, 0, 12);
  try {
    if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
      return await probeMatroska(file);
    }
    const brand = text(head.slice(4, 8));
    if (brand === 'ftyp' || brand === 'styp' || brand === 'moov' || brand === 'mdat' || brand === 'free') {
      return await probeMp4(file);
    }
  } catch { /* cabeçalho estranho: caminho nativo */ }
  return null;
}
