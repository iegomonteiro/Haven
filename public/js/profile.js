// HAVEN — perfil salvo no aparelho, compartilhado entre home e sala.
// Nome e cor moram no localStorage: a home edita, a sala usa para entrar
// direto pelo link sem pedir de novo.

export const COLORS = ['#f5a623', '#ff7a59', '#ffd166', '#7bd88f', '#4cc9f0', '#b388ff', '#ff8fab', '#e8e3d9'];

export function loadProfile() {
  return {
    name: (localStorage.getItem('haven.name') || '').trim().slice(0, 24),
    color: localStorage.getItem('haven.color') || COLORS[0],
    avatarStyle: localStorage.getItem('haven.avatarStyle') || '',
    avatarSeed: localStorage.getItem('haven.avatarSeed') || '',
    userId: localStorage.getItem('haven.userId') || '',
  };
}

export function saveProfile({ name, color, avatarStyle, avatarSeed, userId }) {
  if (name) localStorage.setItem('haven.name', name);
  if (color) localStorage.setItem('haven.color', color);
  if (avatarStyle !== undefined) localStorage.setItem('haven.avatarStyle', avatarStyle);
  if (avatarSeed !== undefined) localStorage.setItem('haven.avatarSeed', avatarSeed);
  if (userId !== undefined) localStorage.setItem('haven.userId', userId);
}

// Liga o formulário de perfil (nome + cor + prévia do avatar) presente
// na home e na entrada pelo link. Devolve como ler a identidade atual.
export function initProfileForm() {
  const nameInput = document.getElementById('name-input');
  const colorRow = document.getElementById('color-row');
  const avatar = document.getElementById('profile-avatar');
  const previewName = document.getElementById('profile-preview-name');
  let chosenColor = loadProfile().color;
  nameInput.value = loadProfile().name;

  function renderPreview() {
    const name = nameInput.value.trim();
    if (avatar) {
      avatar.style.background = chosenColor;
      avatar.textContent = (name[0] || '?').toUpperCase();
    }
    if (previewName) previewName.textContent = name || 'Seu perfil';
  }

  for (const color of COLORS) {
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'color-dot';
    dot.style.background = color;
    dot.setAttribute('role', 'radio');
    dot.setAttribute('aria-label', `Cor ${color}`);
    dot.setAttribute('aria-checked', String(color === chosenColor));
    dot.addEventListener('click', () => {
      chosenColor = color;
      saveProfile({ color });
      for (const el of colorRow.children) el.setAttribute('aria-checked', String(el === dot));
      renderPreview();
    });
    colorRow.appendChild(dot);
  }

  nameInput.addEventListener('input', () => {
    saveProfile({ name: nameInput.value.trim().slice(0, 24) });
    renderPreview();
  });
  renderPreview();

  return {
    identity() {
      const name = nameInput.value.trim().slice(0, 24);
      saveProfile({ name, color: chosenColor });
      const saved = loadProfile();
      return {
        name, color: chosenColor,
        avatarStyle: saved.avatarStyle, avatarSeed: saved.avatarSeed,
        userId: saved.userId,
      };
    },
    focusName() { nameInput.focus(); },
  };
}
