// HAVEN — conta, perfil com avatar, salas fixas, amigos, convites e
// histórico. Tudo fora do caminho do vídeo: o Supabase só é carregado
// quando a home precisa, e nada aqui roda durante a transmissão.

const SUPABASE_URL = 'https://wfndayncybtgfmcixtqg.supabase.co';
// Chave publishable: pública por design; a segurança vem do RLS.
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_iY6y_K20wqKWyQUx1HcVVg_gR5XtIeT';

let clientPromise = null;
export function supabase() {
  if (!clientPromise) {
    clientPromise = import('https://esm.sh/@supabase/supabase-js@2')
      .then((mod) => mod.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY));
  }
  return clientPromise;
}

// Avatar DiceBear: muitas opções, tipos variados. A imagem é SVG leve
// gerado pela API pública; miniatura pequena e inteira na grade.
export const AVATAR_CATEGORIES = [
  ['Pessoas', ['notionists', 'notionists-neutral', 'micah', 'personas', 'lorelei', 'lorelei-neutral', 'dylan', 'miniavs']],
  ['Personagens', ['adventurer', 'adventurer-neutral', 'avataaars', 'avataaars-neutral', 'open-peeps', 'croodles', 'croodles-neutral', 'big-smile', 'big-ears', 'big-ears-neutral']],
  ['Robôs e divertidos', ['bottts', 'bottts-neutral', 'fun-emoji', 'pixel-art', 'pixel-art-neutral', 'thumbs']],
  ['Abstratos e iniciais', ['shapes', 'rings', 'glass', 'identicon', 'initials']],
];
export const avatarUrl = (style, seed) =>
  `https://api.dicebear.com/9.x/${style}/svg?seed=${encodeURIComponent(seed || 'haven')}`;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function randomCode(len = 6) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export function translateAuthError(msg) {
  msg = String(msg || '');
  if (/invalid login credentials/i.test(msg)) return 'E-mail ou senha incorretos.';
  if (/already registered/i.test(msg)) return 'Esse e-mail já tem conta. Toca em Entrar.';
  if (/password should be at least/i.test(msg)) return 'A senha precisa ter pelo menos 6 caracteres.';
  if (/valid email|invalid email/i.test(msg)) return 'Confere o e-mail digitado.';
  if (/email not confirmed/i.test(msg)) return 'Confirma teu e-mail pelo link que foi enviado e tenta entrar de novo.';
  if (/rate limit|too many/i.test(msg)) return 'Muitas tentativas seguidas. Espera um pouco e tenta de novo.';
  if (/failed to fetch|network/i.test(msg)) return 'Sem conexão com o servidor de contas.';
  return msg || 'Algo deu errado. Tenta de novo.';
}

// Sessão + perfil garantido. Se a conta ainda não tem perfil HAVEN,
// cria um a partir do nome salvo no aparelho, com código de amigo.
export async function currentAccount(fallbackName = '') {
  const sb = await supabase();
  const { data } = await sb.auth.getSession();
  const user = data?.session?.user;
  if (!user) return null;
  let { data: profile } = await sb.from('haven_profiles').select('*').eq('id', user.id).maybeSingle();
  if (!profile) {
    const username = (fallbackName || user.email?.split('@')[0] || 'convidado')
      .trim().slice(0, 24) || 'convidado';
    for (let attempt = 0; attempt < 4 && !profile; attempt += 1) {
      const candidate = {
        id: user.id,
        username: attempt ? `${username}-${randomCode(3).toLowerCase()}` : username,
        friend_code: randomCode(8),
        avatar_style: 'notionists',
        avatar_seed: username,
        color: localStorage.getItem('haven.color') || '#f5a623',
      };
      const { data: inserted, error } = await sb.from('haven_profiles')
        .insert(candidate).select().single();
      if (!error) profile = inserted;
    }
  }
  return profile ? { user, profile } : null;
}

export async function signIn(email, password) {
  const sb = await supabase();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) throw new Error(translateAuthError(error.message));
}

export async function signUp(email, password) {
  const sb = await supabase();
  const { data, error } = await sb.auth.signUp({
    email, password,
    options: { emailRedirectTo: location.origin },
  });
  if (error) throw new Error(translateAuthError(error.message));
  // Sem sessão = confirmação por e-mail ligada no projeto.
  return { needsConfirmation: !data.session };
}

export async function signOut() {
  const sb = await supabase();
  await sb.auth.signOut();
}

export async function updateProfile(userId, fields) {
  const sb = await supabase();
  const { data, error } = await sb.from('haven_profiles')
    .update(fields).eq('id', userId).select().single();
  if (error) throw new Error(error.message);
  return data;
}

// ------------------------------------------------------------ salas fixas
export async function listFixedRooms(userId) {
  const sb = await supabase();
  const { data } = await sb.from('haven_rooms')
    .select('*').eq('owner', userId).order('created_at');
  return data || [];
}

export async function createFixedRoom(userId, name) {
  const sb = await supabase();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const { data, error } = await sb.from('haven_rooms')
      .insert({ owner: userId, code: randomCode(6), name: name.slice(0, 40) })
      .select().single();
    if (!error) return data;
    if (!/duplicate|unique/i.test(error.message)) throw new Error(error.message);
  }
  throw new Error('Não consegui gerar um código livre. Tenta de novo.');
}

export async function deleteFixedRoom(id) {
  const sb = await supabase();
  await sb.from('haven_rooms').delete().eq('id', id);
}

// ------------------------------------------------------------ amigos
export async function findProfile(query) {
  const sb = await supabase();
  const q = query.trim();
  if (!q) return null;
  const byCode = await sb.from('haven_profiles').select('*')
    .eq('friend_code', q.toUpperCase()).maybeSingle();
  if (byCode.data) return byCode.data;
  const byName = await sb.from('haven_profiles').select('*')
    .ilike('username', q).maybeSingle();
  return byName.data || null;
}

export async function listFriendships(userId) {
  const sb = await supabase();
  const { data } = await sb.from('haven_friendships').select('*')
    .or(`requester.eq.${userId},addressee.eq.${userId}`);
  const rows = data || [];
  const otherIds = rows.map((r) => (r.requester === userId ? r.addressee : r.requester));
  let profiles = new Map();
  if (otherIds.length) {
    const { data: people } = await sb.from('haven_profiles')
      .select('*').in('id', otherIds);
    profiles = new Map((people || []).map((p) => [p.id, p]));
  }
  return rows.map((r) => ({
    ...r,
    other: profiles.get(r.requester === userId ? r.addressee : r.requester) || null,
    incoming: r.addressee === userId,
  })).filter((r) => r.other);
}

export async function requestFriend(userId, otherId) {
  const sb = await supabase();
  const { error } = await sb.from('haven_friendships')
    .insert({ requester: userId, addressee: otherId });
  if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
}

export async function acceptFriend(requester, userId) {
  const sb = await supabase();
  await sb.from('haven_friendships').update({ status: 'accepted' })
    .eq('requester', requester).eq('addressee', userId);
}

export async function removeFriendship(a, b) {
  const sb = await supabase();
  await sb.from('haven_friendships').delete()
    .or(`and(requester.eq.${a},addressee.eq.${b}),and(requester.eq.${b},addressee.eq.${a})`);
}

// ------------------------------------------------------------ convites
export async function sendInvite(fromUser, toUser, roomCode, roomName = '') {
  const sb = await supabase();
  const { error } = await sb.from('haven_invites').insert({
    from_user: fromUser, to_user: toUser,
    room_code: roomCode, room_name: roomName,
  });
  if (error) throw new Error(error.message);
}

export async function listPendingInvites(userId) {
  const sb = await supabase();
  const { data } = await sb.from('haven_invites').select('*')
    .eq('to_user', userId).eq('status', 'pending')
    .order('created_at', { ascending: false }).limit(10);
  const rows = data || [];
  if (!rows.length) return [];
  const { data: people } = await sb.from('haven_profiles')
    .select('*').in('id', rows.map((r) => r.from_user));
  const profiles = new Map((people || []).map((p) => [p.id, p]));
  return rows.map((r) => ({ ...r, from: profiles.get(r.from_user) || null }));
}

export async function answerInvite(id, status) {
  const sb = await supabase();
  await sb.from('haven_invites').update({ status }).eq('id', id);
}

// ------------------------------------------------------------ histórico
export async function listSessions(userId) {
  const sb = await supabase();
  const { data } = await sb.from('haven_sessions').select('*')
    .eq('user_id', userId).order('started_at', { ascending: false }).limit(20);
  return data || [];
}

// Registra a sessão uma vez por transmissão e usuário (unique no banco).
// Falha aqui nunca pode atrapalhar a sala: quem chama ignora o erro.
export async function recordSession(userId, session) {
  const sb = await supabase();
  await sb.from('haven_sessions').upsert(
    { user_id: userId, ...session },
    { onConflict: 'user_id,stream_id', ignoreDuplicates: true },
  );
}
