const SUPABASE_URL = 'https://ywqwixrvglpmjeshaase.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_PQOxOJzC1RufAkLmFozx8A_SC1-AqYh';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Null-safe DOM event binder so missing/cached HTML elements never crash script execution
function bindEvent(id, prop, handler) {
  const el = document.getElementById(id);
  if (el) el[prop] = handler;
}

// Clockwise color palette (index corresponds to board corner/arm)
const COLORS_4 = [
  { name: 'Red', hex: '#dc2626', dot: '🔴' },
  { name: 'Green', hex: '#16a34a', dot: '🟢' },
  { name: 'Yellow', hex: '#eab308', dot: '🟡' },
  { name: 'Blue', hex: '#2563eb', dot: '🔵' }
];

const COLORS_6 = [
  { name: 'Red', hex: '#dc2626', dot: '🔴' },
  { name: 'Green', hex: '#16a34a', dot: '🟢' },
  { name: 'Blue', hex: '#2563eb', dot: '🔵' },
  { name: 'Purple', hex: '#9333ea', dot: '🟣' },
  { name: 'Olive', hex: '#65a30d', dot: '🫒' },
  { name: 'Pink', hex: '#db2777', dot: '🩷' }
];

const DICE_POSITIONS_4 = [
  { left: '8%', top: '8%' },
  { left: '92%', top: '8%' },
  { left: '92%', top: '92%' },
  { left: '8%', top: '92%' }
];

const DICE_POSITIONS_6 = [
  { left: '22%', top: '6%' },
  { left: '78%', top: '6%' },
  { left: '94%', top: '50%' },
  { left: '78%', top: '94%' },
  { left: '22%', top: '94%' },
  { left: '6%', top: '50%' }
];

const PIP_PATTERNS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8]
};

const SAFE_TILES = [0, 8, 13, 21, 26, 34, 39, 47, 52, 60, 65, 73];

let currentUser = null;
let allPlayers = [];
let activeRooms = [];
let boardMode = 4;
let activeRoomCode = null;
let roomHostId = null;
let activeRoomChannel = null;
let seats = [];
let gameState = null;
let loadedImages = {};
let heartbeatTimer = null;
let inviteChannel = null;
let pendingInviteRoomCode = new URLSearchParams(window.location.search).get('room');

// Animation & Watchdog states
let animLoopId = null;
let turnWatchdogTimer = null;
let jumpingToken = null;
let knifeStab = null;
let lastLandedTurnIdx = null;

// Turn sequencing (authoritative turnId, cancellable timers, deferred remote state)
let turnTimers = [];
let pendingRemoteState = null;
let syncInFlight = false;
let syncQueued = false;

// Chat & WebRTC Audio Call states
let unreadChatCount = 0;
let localAudioStream = null;
let isMicMuted = false;
let peerConnections = {};
const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

// One unique token per browser tab. Used to block the same account on two devices/tabs.
function getMySessionToken() {
  let t = sessionStorage.getItem('roast_session_token');
  if (!t) {
    t = (window.crypto && crypto.randomUUID)
      ? crypto.randomUUID()
      : 'tok_' + Date.now() + '_' + Math.random().toString(36).slice(2);
    sessionStorage.setItem('roast_session_token', t);
  }
  return t;
}

// Silent Pity-6 Mercy Rule: after 10 dry rolls while all 4 tokens are in home yard, 11th roll forces 6
function rollWithPityRule(player) {
  const allInYard = player.tokens.every(pos => pos === -1);
  if (allInYard && (player.dryYardRolls || 0) >= 10) {
    return 6;
  }
  const arr = new Uint32Array(1);
  window.crypto.getRandomValues(arr);
  return (arr[0] % 6) + 1;
}

function renderPipDieHTML(value, isRolling = false, justLanded = false) {
  const safeVal = (value >= 1 && value <= 6) ? value : 1;
  const dots = PIP_PATTERNS[safeVal] || [4];
  let cells = '';
  for (let i = 0; i < 9; i++) {
    if (dots.includes(i)) {
      const isRed = safeVal === 1 || safeVal === 6;
      cells += `<span class="pip ${isRed ? 'red-pip' : ''}"></span>`;
    } else {
      cells += `<span></span>`;
    }
  }
  const cls = isRolling ? 'rolling' : (justLanded ? 'landed-pop' : '');
  return `<div class="pip-die ${cls}">${cells}</div>`;
}

(function initPage() {
  if (pendingInviteRoomCode) {
    document.getElementById('pendingRoomNotice')?.classList.remove('hidden');
    const codeEl = document.getElementById('pendingRoomCode');
    if (codeEl) codeEl.textContent = pendingInviteRoomCode;
  }
})();

// --- 1. FRIENDS STORAGE HELPERS ---
function getSavedFriendIds() {
  if (!currentUser) return [];
  try {
    return JSON.parse(localStorage.getItem(`roast_friends_${currentUser.id}`) || '[]');
  } catch {
    return [];
  }
}

function addSavedFriendId(friendId) {
  if (!currentUser || !friendId || friendId === currentUser.id) return;
  const current = getSavedFriendIds();
  if (!current.includes(friendId)) {
    current.push(friendId);
    localStorage.setItem(`roast_friends_${currentUser.id}`, JSON.stringify(current));
    updateFriendsCountBadge();
  }
}

function getKnownFriendsList() {
  const ids = getSavedFriendIds();
  return allPlayers.filter(p => ids.includes(p.id));
}

function updateFriendsCountBadge() {
  const badge = document.getElementById('friendsCount');
  if (badge) badge.textContent = getKnownFriendsList().length;
}

// --- 2. AUTH & SELF-REGISTRATION ---
document.querySelectorAll('.tab').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const isLogin = btn.dataset.tab === 'login';
    document.getElementById('loginForm')?.classList.toggle('hidden', !isLogin);
    document.getElementById('registerForm')?.classList.toggle('hidden', isLogin);
  };
});

async function uploadAvatar(file, username) {
  const ext = file.name.split('.').pop();
  const path = `${username.toLowerCase().replace(/\s+/g, '_')}_${Date.now()}.${ext}`;
  const { error } = await sb.storage.from('avatars').upload(path, file, { upsert: true });
  if (error) throw error;
  const { data } = sb.storage.from('avatars').getPublicUrl(path);
  return data.publicUrl;
}

bindEvent('loginForm', 'onsubmit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('loginUser')?.value.trim() || '';
  const pin = document.getElementById('loginPin')?.value.trim() || '';
  const authMsg = document.getElementById('authMsg');

  const { data, error } = await sb
    .from('players')
    .select('*')
    .ilike('username', username)
    .eq('pin', pin)
    .single();

  if (error || !data) {
    if (authMsg) authMsg.textContent = 'Invalid name or 4-digit PIN.';
    return;
  }

  // Block duplicate login if session_token column exists and another live tab/device owns it
  const myToken = getMySessionToken();
  const otherSessionAlive =
    data.session_token &&
    data.session_token !== myToken &&
    data.last_seen &&
    (Date.now() - new Date(data.last_seen).getTime() < 60000);

  if (otherSessionAlive) {
    if (authMsg) {
      authMsg.textContent =
        `${data.username} is already logged in on another device/tab. Log out there, or wait a minute and retry.`;
    }
    return;
  }

  // Try updating session_token + last_seen; fall back to last_seen only if column isn't migrated yet
  const { error: tokErr } = await sb.from('players')
    .update({ session_token: myToken, last_seen: new Date().toISOString() })
    .eq('id', data.id);

  if (tokErr) {
    await sb.from('players')
      .update({ last_seen: new Date().toISOString() })
      .eq('id', data.id);
  } else {
    data.session_token = myToken;
  }

  enterApp(data);
});

bindEvent('registerForm', 'onsubmit', async (e) => {
  e.preventDefault();
  const username = document.getElementById('regUser')?.value.trim() || '';
  const pin = document.getElementById('regPin')?.value.trim() || '';
  const file = document.getElementById('regPhoto')?.files[0];
  const hunter_line = document.getElementById('regHunter')?.value.trim() || 'Back to spawn!';
  const victim_line = document.getElementById('regVictim')?.value.trim() || 'Pure luck!';
  const goal_line = document.getElementById('regGoal')?.value.trim() || 'Safe in the destination!';
  const win_line = document.getElementById('regWin')?.value.trim() || 'Bow down to the Ludo King!';
  const lose_line = document.getElementById('regLose')?.value.trim() || 'Rigged dice! Rematch now!';
  const authMsg = document.getElementById('authMsg');

  try {
    const avatar_url = await uploadAvatar(file, username);
    let { data, error } = await sb
      .from('players')
      .insert([{
        username, pin, avatar_url, hunter_line, victim_line, goal_line, win_line, lose_line,
        session_token: getMySessionToken(),
        last_seen: new Date().toISOString()
      }])
      .select()
      .single();

    if (error) {
      // Retry without session_token if column hasn't been created yet
      const retry = await sb
        .from('players')
        .insert([{
          username, pin, avatar_url, hunter_line, victim_line, goal_line, win_line, lose_line,
          last_seen: new Date().toISOString()
        }])
        .select()
        .single();
      if (retry.error) throw retry.error;
      data = retry.data;
    }

    enterApp(data);
  } catch (err) {
    if (authMsg) authMsg.textContent = err.message;
  }
});

async function enterApp(user) {
  currentUser = user;
  document.getElementById('authView')?.classList.add('hidden');
  document.getElementById('userBadge')?.classList.remove('hidden');
  const navAvatar = document.getElementById('navAvatar');
  const navName = document.getElementById('navName');
  if (navAvatar) navAvatar.src = user.avatar_url;
  if (navName) navName.textContent = user.username;

  if (user.is_admin) {
    document.getElementById('adminTag')?.classList.remove('hidden');
    document.getElementById('btnAdminPanel')?.classList.remove('hidden');
  }

  populateEditDrawerFields(user);
  await refreshPlayers();
  await refreshRooms();
  startPresenceHeartbeat();
  setupRealtimeInvites();
  updateFriendsCountBadge();
  showView('lobbyView');

  if (pendingInviteRoomCode) {
    const targetCode = pendingInviteRoomCode;
    pendingInviteRoomCode = null;
    window.history.replaceState({}, document.title, window.location.pathname);
    await joinExistingRoom(targetCode);
  }
}

function populateEditDrawerFields(user) {
  if (document.getElementById('updHunter')) document.getElementById('updHunter').value = user.hunter_line || '';
  if (document.getElementById('updVictim')) document.getElementById('updVictim').value = user.victim_line || '';
  if (document.getElementById('updGoal')) document.getElementById('updGoal').value = user.goal_line || '';
  if (document.getElementById('updWin')) document.getElementById('updWin').value = user.win_line || '';
  if (document.getElementById('updLose')) document.getElementById('updLose').value = user.lose_line || '';
}

function showView(viewId) {
  ['authView', 'adminView', 'lobbyView', 'gameView'].forEach(id => {
    document.getElementById(id)?.classList.toggle('hidden', id !== viewId);
  });
  const isGame = viewId === 'gameView';
  document.getElementById('btnExitGame')?.classList.toggle('hidden', !isGame);
  document.getElementById('btnLogout')?.classList.toggle('hidden', isGame);
  if (currentUser?.is_admin) {
    document.getElementById('btnAdminPanel')?.classList.toggle('hidden', isGame);
  }
  if (!isGame) {
    leaveVoiceCall();
  }
}

bindEvent('btnLogout', 'onclick', async () => {
  if (currentUser) {
    try {
      await sb.from('players')
        .update({ session_token: null })
        .eq('id', currentUser.id)
        .eq('session_token', getMySessionToken());
    } catch {}
  }
  location.reload();
});

// --- 3. HOME PAGE: SEARCH FRIEND & FRIENDS LIST ---
bindEvent('btnToggleSearchFriend', 'onclick', () => {
  const searchPanel = document.getElementById('searchFriendPanel');
  const friendsPanel = document.getElementById('friendsListPanel');
  friendsPanel?.classList.add('hidden');
  searchPanel?.classList.toggle('hidden');
  if (searchPanel && !searchPanel.classList.contains('hidden')) {
    const inp = document.getElementById('lobbyPlayerSearch');
    if (inp) {
      inp.value = '';
      renderLobbySquadSearch('');
      inp.focus();
    }
  }
});

bindEvent('btnCloseSearchPanel', 'onclick', () => {
  document.getElementById('searchFriendPanel')?.classList.add('hidden');
});

bindEvent('btnToggleFriendsList', 'onclick', () => {
  const friendsPanel = document.getElementById('friendsListPanel');
  const searchPanel = document.getElementById('searchFriendPanel');
  searchPanel?.classList.add('hidden');
  friendsPanel?.classList.toggle('hidden');
  if (friendsPanel && !friendsPanel.classList.contains('hidden')) {
    renderMyFriendsList();
  }
});

bindEvent('btnCloseFriendsPanel', 'onclick', () => {
  document.getElementById('friendsListPanel')?.classList.add('hidden');
});

bindEvent('lobbyPlayerSearch', 'oninput', (e) => {
  renderLobbySquadSearch(e.target.value.trim());
});

function renderLobbySquadSearch(query = '') {
  const grid = document.getElementById('lobbyRosterResults');
  if (!grid) return;
  grid.innerHTML = '';

  if (!query) {
    grid.innerHTML = `<p class="sub">Type a friend's name above to search.</p>`;
    return;
  }

  const filtered = allPlayers.filter(p =>
    p.id !== currentUser?.id &&
    p.username.toLowerCase().includes(query.toLowerCase())
  );

  if (filtered.length === 0) {
    grid.innerHTML = `<p class="sub">No player found matching "${escapeHtml(query)}". Share your invite link so they can create an account!</p>`;
    return;
  }

  const savedIds = getSavedFriendIds();

  filtered.forEach(p => {
    const avail = getPlayerAvailability(p);
    const isAlreadyFriend = savedIds.includes(p.id);
    const card = document.createElement('div');
    card.className = 'squad-member-card';
    card.innerHTML = `
      <div class="squad-member-left">
        <img src="${p.avatar_url}" alt="${p.username}" />
        <div style="overflow:hidden;">
          <div class="squad-member-name">${p.username}</div>
          <span class="status-pill ${avail.state === 'free' ? 'status-free' : avail.state === 'busy' ? 'status-busy' : 'status-offline'}">${avail.label}</span>
        </div>
      </div>
      <div class="member-card-actions">
        ${isAlreadyFriend ? '' : `<button type="button" class="btn-sm btn-add-friend">+ Friend</button>`}
        <button type="button" class="btn-sm btn-invite-friend">📨 Invite</button>
      </div>
    `;

    const addBtn = card.querySelector('.btn-add-friend');
    if (addBtn) {
      addBtn.onclick = () => {
        addSavedFriendId(p.id);
        renderLobbySquadSearch(query);
        renderSeats();
      };
    }

    const invBtn = card.querySelector('.btn-invite-friend');
    if (invBtn) {
      invBtn.onclick = async () => {
        addSavedFriendId(p.id);
        await handleInviteFriendAction(p);
      };
    }

    grid.appendChild(card);
  });
}

function renderMyFriendsList() {
  const grid = document.getElementById('myFriendsGrid');
  if (!grid) return;
  grid.innerHTML = '';

  const friends = getKnownFriendsList();
  if (friends.length === 0) {
    grid.innerHTML = `<p class="sub">No friends added yet. Click "🔍 Search Friend" to find and add friends!</p>`;
    return;
  }

  friends.forEach(p => {
    const avail = getPlayerAvailability(p);
    const card = document.createElement('div');
    card.className = 'squad-member-card';
    card.innerHTML = `
      <div class="squad-member-left">
        <img src="${p.avatar_url}" alt="${p.username}" />
        <div style="overflow:hidden;">
          <div class="squad-member-name">${p.username}</div>
          <span class="status-pill ${avail.state === 'free' ? 'status-free' : avail.state === 'busy' ? 'status-busy' : 'status-offline'}">${avail.label}</span>
        </div>
      </div>
      <div class="member-card-actions">
        <button type="button" class="btn-sm btn-invite-friend">📨 Invite</button>
      </div>
    `;

    const invBtn = card.querySelector('.btn-invite-friend');
    if (invBtn) invBtn.onclick = () => handleInviteFriendAction(p);
    grid.appendChild(card);
  });
}

async function handleInviteFriendAction(targetPlayer) {
  const avail = getPlayerAvailability(targetPlayer);

  if (!activeRoomCode) {
    await createNewRoom('Squad Room');
  }

  const existingSeat = seats.find(s => s.playerId === targetPlayer.id);
  if (!existingSeat) {
    const openSeat = seats.find(s => s.type === 'off');
    if (openSeat) {
      openSeat.type = avail.state === 'free' ? 'human' : 'bot';
      openSeat.playerId = targetPlayer.id;
      await syncRoomState();
      renderSeats();
    }
  }

  if (avail.state === 'free') {
    await inviteChannel?.send({
      type: 'broadcast',
      event: 'room_invite',
      payload: {
        targetId: targetPlayer.id,
        fromId: currentUser.id,
        fromName: currentUser.username,
        fromAvatar: currentUser.avatar_url,
        roomCode: activeRoomCode
      }
    });
    alert(`📨 Live room invite sent to ${targetPlayer.username} for ${activeRoomCode}!`);
  } else {
    const link = getInviteUrl();
    await navigator.clipboard.writeText(link);
    alert(`${targetPlayer.username} is offline right now (added as 🤖 Bot in your room, or share this copied invite link so they can join live):\n${link}`);
  }
}

function getInviteUrl() {
  const url = new URL(window.location.href);
  url.search = '';
  if (activeRoomCode) url.searchParams.set('room', activeRoomCode);
  return url.toString();
}

bindEvent('btnCopyInviteLink', 'onclick', async () => {
  const link = getInviteUrl();
  await navigator.clipboard.writeText(link);
  alert(activeRoomCode
    ? `Room ${activeRoomCode} invite link copied!\n${link}`
    : `Game invite link copied!\n${link}`);
});

bindEvent('btnWhatsappInvite', 'onclick', () => {
  const link = getInviteUrl();
  const msg = activeRoomCode
    ? `🎲 Join my Roast Ludo Royale room (${activeRoomCode})! Log in or create your token here: ${link}`
    : `🎲 Come play Roast Ludo Royale with our squad! Create your photo token & join here: ${link}`;
  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
});

function setupRealtimeInvites() {
  if (inviteChannel) sb.removeChannel(inviteChannel);
  inviteChannel = sb.channel('squad_invites');
  inviteChannel
    .on('broadcast', { event: 'room_invite' }, ({ payload }) => {
      if (!currentUser || payload.targetId !== currentUser.id) return;
      if (payload.fromId) addSavedFriendId(payload.fromId);
      showIncomingInviteBanner(payload);
    })
    .subscribe();
}

function showIncomingInviteBanner(payload) {
  const banner = document.getElementById('inviteAlert');
  if (!banner) return;
  const av = document.getElementById('invAlertAvatar');
  const title = document.getElementById('invAlertTitle');
  const text = document.getElementById('invAlertText');
  if (av) av.src = payload.fromAvatar;
  if (title) title.textContent = `${payload.fromName} invited you!`;
  if (text) text.textContent = `Join Ludo Room ${payload.roomCode} now?`;
  banner.classList.remove('hidden');

  bindEvent('btnAcceptInvite', 'onclick', async () => {
    banner.classList.add('hidden');
    await joinExistingRoom(payload.roomCode);
  });
  bindEvent('btnDismissInvite', 'onclick', () => {
    banner.classList.add('hidden');
  });
}

// --- 4. ADMIN CONTROL & SELF-UPDATE ---
async function refreshPlayers() {
  const { data } = await sb.from('players').select('*').order('created_at', { ascending: true });
  allPlayers = data || [];
  updateFriendsCountBadge();
  renderAdminRoster();
  if (activeRoomCode) renderSeats();
  if (!document.getElementById('friendsListPanel')?.classList.contains('hidden')) {
    renderMyFriendsList();
  }
}

bindEvent('btnAdminPanel', 'onclick', () => {
  if (!currentUser?.is_admin) return;
  showView('adminView');
});
bindEvent('btnBackToLobby', 'onclick', () => showView('lobbyView'));

bindEvent('adminAddForm', 'onsubmit', async (e) => {
  e.preventDefault();
  if (!currentUser?.is_admin) return;
  const username = document.getElementById('admName')?.value.trim() || '';
  const pin = document.getElementById('admPin')?.value.trim() || '';
  const file = document.getElementById('admPhoto')?.files[0];
  const hunter_line = document.getElementById('admHunter')?.value.trim() || '';
  const victim_line = document.getElementById('admVictim')?.value.trim() || '';
  const goal_line = document.getElementById('admGoal')?.value.trim() || 'Home sweet home!';
  const win_line = document.getElementById('admWin')?.value.trim() || 'Bow down to the King!';
  const lose_line = document.getElementById('admLose')?.value.trim() || 'Rigged dice! Rematch!';

  const avatar_url = await uploadAvatar(file, username);
  await sb.from('players').insert([{ username, pin, avatar_url, hunter_line, victim_line, goal_line, win_line, lose_line }]);
  e.target.reset();
  await refreshPlayers();
});

function renderAdminRoster() {
  const box = document.getElementById('adminRosterList');
  if (!box) return;
  box.innerHTML = '';
  allPlayers.forEach(p => {
    const div = document.createElement('div');
    div.className = 'roster-item';
    div.innerHTML = `
      <div class="row-between">
        <img src="${p.avatar_url}" alt="${p.username}" />
        <strong>${p.username} (PIN: ${p.pin})</strong>
        ${p.is_admin ? '<span class="admin-pill">ADMIN</span>' : `<button class="btn-sm danger" data-del="${p.id}">Remove</button>`}
      </div>
      <small>⚔️ "${p.hunter_line}"</small>
      <small>💀 "${p.victim_line}"</small>
      <small>🏁 "${p.goal_line || 'Home sweet home!'}"</small>
      <small>🏆 "${p.win_line || 'Bow down!'}"</small>
      <small>😭 "${p.lose_line || 'Rigged dice!'}"</small>
    `;
    const delBtn = div.querySelector('[data-del]');
    if (delBtn) {
      delBtn.onclick = async () => {
        await sb.from('players').delete().eq('id', p.id);
        await refreshPlayers();
      };
    }
    box.appendChild(div);
  });
}

bindEvent('selfUpdateForm', 'onsubmit', async (e) => {
  e.preventDefault();
  const updates = {};
  const file = document.getElementById('updPhoto')?.files[0];
  const h = document.getElementById('updHunter')?.value.trim();
  const v = document.getElementById('updVictim')?.value.trim();
  const g = document.getElementById('updGoal')?.value.trim();
  const w = document.getElementById('updWin')?.value.trim();
  const l = document.getElementById('updLose')?.value.trim();

  if (file) updates.avatar_url = await uploadAvatar(file, currentUser.username);
  if (h) updates.hunter_line = h;
  if (v) updates.victim_line = v;
  if (g) updates.goal_line = g;
  if (w) updates.win_line = w;
  if (l) updates.lose_line = l;

  const { data } = await sb.from('players').update(updates).eq('id', currentUser.id).select().single();
  if (data) {
    currentUser = data;
    const navAvatar = document.getElementById('navAvatar');
    if (navAvatar) navAvatar.src = data.avatar_url;
    populateEditDrawerFields(data);
    await refreshPlayers();
    alert('All sentences & photo saved!');
  }
});

// --- 5. PRESENCE HEARTBEAT & ROOM-FIRST LOBBY ---
function forceLogoutDuplicate() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  alert('This account was logged in from another device. Logging out here.');
  location.reload();
}

function startPresenceHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  let sessionColumnAvailable = true;

  const ping = async () => {
    if (!currentUser) return;
    if (sessionColumnAvailable) {
      const { data, error } = await sb.from('players').select('session_token').eq('id', currentUser.id).single();
      if (error) {
        sessionColumnAvailable = false;
      } else if (data?.session_token && data.session_token !== getMySessionToken()) {
        forceLogoutDuplicate();
        return;
      }
    }
    await sb.from('players').update({ last_seen: new Date().toISOString() }).eq('id', currentUser.id);
  };
  ping();
  heartbeatTimer = setInterval(ping, 25000);

  sb.channel('global_lobby')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'players' }, () => refreshPlayers())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'game_rooms' }, () => refreshRooms())
    .subscribe();
}

async function refreshRooms() {
  const { data } = await sb
    .from('game_rooms')
    .select('*')
    .in('status', ['lobby', 'playing'])
    .order('updated_at', { ascending: false });
  activeRooms = data || [];
  renderActiveRooms();
}

function getPlayerAvailability(player) {
  if (!player) return { state: 'offline', label: 'No profile' };
  if (player.active_room_code && player.active_room_code !== activeRoomCode) {
    return { state: 'busy', label: `🔴 Busy in ${player.active_room_code}` };
  }
  const isOnline = player.last_seen && (Date.now() - new Date(player.last_seen).getTime() < 60000);
  return isOnline
    ? { state: 'free', label: '🟢 Online' }
    : { state: 'offline', label: '⚪ Offline (Bot Ready)' };
}

function canDeleteRoom(hostId) {
  return !!currentUser && (hostId === currentUser.id || !!currentUser.is_admin);
}

function updateDeleteRoomButton() {
  document.getElementById('btnDeleteRoom')?.classList.toggle('hidden', !canDeleteRoom(roomHostId));
}

function renderActiveRooms() {
  const list = document.getElementById('activeRoomsList');
  if (!list) return;
  list.innerHTML = '';

  const myRooms = activeRooms.filter(room =>
    room.host_id === currentUser?.id ||
    (room.seats || []).some(s => s.playerId === currentUser?.id)
  );

  if (myRooms.length === 0) {
    list.innerHTML = '<p class="sub">No active room yet. Click "+ Create Room" to start a match with friends or friend bots!</p>';
    return;
  }

  myRooms.forEach(room => {
    const memberNames = (room.seats || [])
      .filter(s => s.type !== 'off')
      .map(s => {
        const p = allPlayers.find(pl => pl.id === s.playerId);
        return p ? `${p.username}${s.type === 'bot' ? ' 🤖' : ''}` : 'Seat';
      })
      .join(', ');

    const div = document.createElement('div');
    div.className = 'room-card';
    div.innerHTML = `
      <div class="row-between">
        <strong>${room.room_name} (${room.room_code})</strong>
        <span class="status-pill ${room.status === 'playing' ? 'status-busy' : 'status-free'}">
          ${room.status === 'playing' ? 'IN MATCH' : 'OPEN LOBBY'}
        </span>
      </div>
      <small>Players: ${memberNames || 'Empty'}</small>
      <button class="btn-sm" data-enter="${room.room_code}">
        ${room.status === 'playing' ? 'Rejoin Match' : 'Enter Room'}
      </button>
      ${canDeleteRoom(room.host_id) ? `<button class="btn-sm danger" data-del-room="${room.room_code}">🗑️ Delete Room</button>` : ''}
    `;
    const enterBtn = div.querySelector('[data-enter]');
    if (enterBtn) enterBtn.onclick = () => joinExistingRoom(room.room_code);
    const delBtn = div.querySelector('[data-del-room]');
    if (delBtn) delBtn.onclick = () => deleteRoom(room.room_code);
    list.appendChild(div);
  });
}

document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    boardMode = Number(btn.dataset.mode);
  };
});

bindEvent('btnNewRoomModal', 'onclick', async () => {
  const customName = prompt('Enter Room Name (e.g. Squad Room):', 'Squad Room') || 'Squad Room';
  await createNewRoom(customName);
});

async function createNewRoom(customName = 'Squad Room') {
  const code = 'RM-' + Math.floor(100 + Math.random() * 900);
  roomHostId = currentUser.id;

  await sb.from('players').update({ active_room_code: code }).eq('id', currentUser.id);
  initSeatsForNewRoom();

  await sb.from('game_rooms').insert([{
    room_code: code,
    room_name: customName,
    host_id: currentUser.id,
    board_mode: boardMode,
    status: 'lobby',
    seats
  }]);

  enterRoom(code, customName, currentUser.id);
}

async function joinExistingRoom(code) {
  const { data } = await sb.from('game_rooms').select('*').eq('room_code', code).single();
  if (!data) return alert('Room closed or not found.');
  boardMode = data.board_mode;
  seats = normalizeSeatsColors(data.seats || [], boardMode);
  roomHostId = data.host_id;

  seats.forEach(s => {
    if (s.playerId && s.playerId !== currentUser?.id) addSavedFriendId(s.playerId);
  });

  if (currentUser && !seats.some(s => s.playerId === currentUser.id && s.type === 'human')) {
    const existingBotSeat = seats.find(s => s.playerId === currentUser.id && s.type === 'bot');
    const openSeat = existingBotSeat || seats.find(s => s.type === 'off') || seats.find(s => s.type === 'bot');
    if (openSeat) {
      openSeat.type = 'human';
      openSeat.playerId = currentUser.id;
      await sb.from('players').update({ active_room_code: code }).eq('id', currentUser.id);
      await sb.from('game_rooms').update({ seats }).eq('room_code', code);
    }
  }

  enterRoom(data.room_code, data.room_name, data.host_id);

  if (data.status === 'playing' && data.game_state?.players) {
    gameState = data.game_state;
    gameState.turnId = gameState.turnId || 0;
    gameState.isRolling = false;
    gameState.isAnimatingMove = false;
    await initMatchArenaUI();
  }
}

function enterRoom(code, name, hostId) {
  activeRoomCode = code;
  roomHostId = hostId || roomHostId;
  document.getElementById('noRoomGateway')?.classList.add('hidden');
  document.getElementById('currentRoomPanel')?.classList.remove('hidden');
  const titleEl = document.getElementById('roomTitleDisplay');
  if (titleEl) titleEl.textContent = `${name} — Code: ${code}`;
  subscribeRoom(code);
  renderSeats();
  updateDeleteRoomButton();
}

// Local cleanup after leaving or after the room was deleted
async function exitRoomLocally() {
  leaveVoiceCall();
  clearTurnTimers();
  pendingRemoteState = null;
  if (animLoopId) cancelAnimationFrame(animLoopId);
  if (turnWatchdogTimer) clearInterval(turnWatchdogTimer);
  if (activeRoomChannel) {
    sb.removeChannel(activeRoomChannel);
    activeRoomChannel = null;
  }
  activeRoomCode = null;
  roomHostId = null;
  gameState = null;
  seats = [];
  document.getElementById('podiumOverlay')?.classList.add('hidden');
  document.getElementById('clashOverlay')?.classList.add('hidden');
  document.getElementById('currentRoomPanel')?.classList.add('hidden');
  document.getElementById('noRoomGateway')?.classList.remove('hidden');
  showView('lobbyView');
  await refreshPlayers();
  await refreshRooms();
}

// Tell everyone inside the room that it was deleted
async function announceRoomDeleted(code) {
  if (code === activeRoomCode && activeRoomChannel) {
    await activeRoomChannel.send({ type: 'broadcast', event: 'room_deleted', payload: {} });
    return;
  }
  const ch = sb.channel(`room_${code}`, { config: { broadcast: { self: false } } });
  await new Promise(resolve => {
    ch.subscribe(status => {
      if (['SUBSCRIBED', 'CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) resolve();
    });
  });
  await ch.send({ type: 'broadcast', event: 'room_deleted', payload: {} });
  sb.removeChannel(ch);
}

async function deleteRoom(code) {
  const room = activeRooms.find(r => r.room_code === code);
  const hostId = room?.host_id ?? (code === activeRoomCode ? roomHostId : null);
  if (!canDeleteRoom(hostId)) {
    return alert('Only the room host or an admin can delete this room.');
  }
  if (!confirm(`Delete room ${code}? Everyone inside will be removed.`)) return;

  try {
    await sb.rpc('release_room_players', { target_room: code });
  } catch {
    await sb.from('players').update({ active_room_code: null }).eq('active_room_code', code);
  }
  const { error } = await sb.from('game_rooms').delete().eq('room_code', code);
  if (error) return alert('Could not delete room: ' + error.message);

  try { await announceRoomDeleted(code); } catch {}

  if (code === activeRoomCode) {
    await exitRoomLocally();
  } else {
    await refreshPlayers();
    await refreshRooms();
  }
}

bindEvent('btnDeleteRoom', 'onclick', () => {
  if (activeRoomCode) deleteRoom(activeRoomCode);
});

bindEvent('btnLeaveRoom', 'onclick', async () => {
  if (!activeRoomCode) return;
  try {
    await sb.rpc('release_room_players', { target_room: activeRoomCode });
  } catch {
    await sb.from('players').update({ active_room_code: null }).eq('id', currentUser?.id);
  }
  await exitRoomLocally();
});

function subscribeRoom(code) {
  if (activeRoomChannel) sb.removeChannel(activeRoomChannel);

  activeRoomChannel = sb.channel(`room_${code}`, {
    config: { broadcast: { self: false } }
  });

  activeRoomChannel
    .on('broadcast', { event: 'match_started' }, async ({ payload }) => {
      clearTurnTimers();
      pendingRemoteState = null;
      gameState = payload.gameState;
      gameState.turnId = gameState.turnId || 0;
      gameState.players.forEach(pl => {
        if (pl.playerId && pl.playerId !== currentUser?.id) addSavedFriendId(pl.playerId);
      });
      document.getElementById('podiumOverlay')?.classList.add('hidden');
      await initMatchArenaUI();
    })
    .on('broadcast', { event: 'dice_rolled' }, ({ payload }) => {
      if (!gameState || payload.turnId < gameState.turnId) return;
      replayRemoteDiceRoll(payload.turnIdx, payload.roll, payload.dryYardRolls);
    })
    .on('broadcast', { event: 'token_moved' }, ({ payload }) => {
      if (!gameState || payload.turnId < gameState.turnId || gameState.isAnimatingMove) return;
      gameState.isRolling = false;
      gameState.turnIdx = payload.turnIdx;
      const p = gameState.players[payload.turnIdx];
      if (p) {
        p.lastDice = payload.roll;
        executeAnimatedMove(payload.tokenIdx, true);
      }
    })
    .on('broadcast', { event: 'turn_passed' }, ({ payload }) => {
      if (!gameState) return;
      applyRemoteState(payload.gameState);
    })
    .on('broadcast', { event: 'state_sync' }, ({ payload }) => {
      if (!gameState) return;
      applyRemoteState(payload.gameState);
    })
    .on('broadcast', { event: 'capture_clash' }, ({ payload }) => {
      if (!gameState) return;
      const hunter = gameState.players.find(pl => pl.seatIndex === payload.hunterSeat);
      const victim = gameState.players.find(pl => pl.seatIndex === payload.victimSeat);
      if (hunter && victim) triggerDualBanterClash(hunter, victim);
    })
    .on('broadcast', { event: 'room_deleted' }, async () => {
      alert('The host deleted this room.');
      await exitRoomLocally();
    })
    .on('broadcast', { event: 'room_chat' }, ({ payload }) => {
      receiveChatMessage(payload);
    })
    .on('broadcast', { event: 'rtc_signal' }, ({ payload }) => {
      handleRtcSignal(payload);
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'game_rooms', filter: `room_code=eq.${code}` }, async payload => {
      const room = payload.new;
      if (room.host_id) roomHostId = room.host_id;
      updateDeleteRoomButton();
      seats = normalizeSeatsColors(room.seats || [], room.board_mode || boardMode);
      seats.forEach(s => {
        if (s.playerId && s.playerId !== currentUser?.id) addSavedFriendId(s.playerId);
      });
      if (room.status === 'playing' && room.game_state?.players && !gameState) {
        gameState = room.game_state;
        gameState.turnId = gameState.turnId || 0;
        gameState.isRolling = false;
        gameState.isAnimatingMove = false;
        await initMatchArenaUI();
      } else if (!gameState) {
        renderSeats();
      }
    })
    .subscribe();
}

function broadcastRoomEvent(event, payload) {
  if (!activeRoomChannel) return;
  activeRoomChannel.send({ type: 'broadcast', event, payload });
}

// Serialized writes: only one DB write in flight, always sends the latest state
async function syncRoomState() {
  if (!activeRoomCode) return;
  if (syncInFlight) {
    syncQueued = true;
    return;
  }
  syncInFlight = true;
  try {
    await sb.from('game_rooms').update({
      board_mode: boardMode,
      seats,
      status: gameState ? 'playing' : 'lobby',
      game_state: gameState || {}
    }).eq('room_code', activeRoomCode);
  } finally {
    syncInFlight = false;
    if (syncQueued) {
      syncQueued = false;
      syncRoomState();
    }
  }
}

// --- 6. ROOM SEAT & EXCLUSIVE COLOR CONFIGURATOR ---
function normalizeSeatsColors(rawSeats, mode) {
  const used = new Set();
  return rawSeats.map((s, idx) => {
    let cIdx = typeof s.colorIndex === 'number' ? s.colorIndex : idx;
    if (cIdx < 0 || cIdx >= mode || used.has(cIdx)) {
      for (let i = 0; i < mode; i++) {
        if (!used.has(i)) { cIdx = i; break; }
      }
    }
    used.add(cIdx);
    return { ...s, seatIndex: idx, colorIndex: cIdx };
  });
}

function initSeatsForNewRoom() {
  const knownFriends = getKnownFriendsList();

  seats = Array.from({ length: boardMode }, (_, idx) => {
    if (idx === 0 && currentUser) {
      return { seatIndex: 0, colorIndex: 0, type: 'human', playerId: currentUser.id };
    }
    const friend = knownFriends[idx - 1];
    if (friend) {
      return {
        seatIndex: idx,
        colorIndex: idx,
        type: 'bot',
        playerId: friend.id
      };
    }
    return { seatIndex: idx, colorIndex: idx, type: 'off', playerId: null };
  });
}

function renderSeats() {
  const container = document.getElementById('seatsContainer');
  if (!container || !activeRoomCode) return;
  container.innerHTML = '';
  const palette = boardMode === 6 ? COLORS_6 : COLORS_4;

  const seatedIds = seats.map(s => s.playerId).filter(Boolean);
  const selectablePool = allPlayers.filter(p =>
    p.id === currentUser?.id ||
    getSavedFriendIds().includes(p.id) ||
    seatedIds.includes(p.id)
  );

  const takenColorMap = {};
  seats.forEach((s, i) => {
    if (s.type !== 'off') {
      takenColorMap[s.colorIndex] = i;
    }
  });

  seats.forEach((seat, idx) => {
    const color = palette[seat.colorIndex] || palette[idx];
    const selectedPlayer = allPlayers.find(p => p.id === seat.playerId);
    const avail = getPlayerAvailability(selectedPlayer);
    const isBusyConflict = seat.type === 'human' && selectedPlayer && avail.state === 'busy';

    const colorOptionsHtml = palette.map((c, cIdx) => {
      const takenBySeatIdx = takenColorMap[cIdx];
      const isTakenByOther = takenBySeatIdx !== undefined && takenBySeatIdx !== idx;
      if (isTakenByOther) {
        const owner = allPlayers.find(pl => pl.id === seats[takenBySeatIdx].playerId);
        return `<option value="${cIdx}" disabled>${c.dot} ${c.name} (Taken${owner ? ' by ' + owner.username : ''})</option>`;
      }
      return `<option value="${cIdx}" ${seat.colorIndex === cIdx ? 'selected' : ''}>${c.dot} ${c.name}</option>`;
    }).join('');

    const playerOptionsHtml = [
      `<option value="">-- Select Friend --</option>`,
      ...selectablePool.map(p => {
        const st = getPlayerAvailability(p);
        return `<option value="${p.id}" ${selectedPlayer?.id === p.id ? 'selected' : ''}>
          ${p.username} — ${st.label}
        </option>`;
      })
    ].join('');

    const card = document.createElement('div');
    card.className = 'seat-card';
    card.style.borderTop = `4px solid ${color.hex}`;

    card.innerHTML = `
      <div class="row-between">
        <strong>Seat ${idx + 1} ${idx === 0 ? '👑' : ''}</strong>
        <div class="seat-controls-row">
          <select class="seat-color" title="Choose exclusive color">${colorOptionsHtml}</select>
          <select class="seat-type">
            <option value="human" ${seat.type === 'human' ? 'selected' : ''}>👤 Human</option>
            <option value="bot" ${seat.type === 'bot' ? 'selected' : ''}>🤖 Bot</option>
            <option value="off" ${seat.type === 'off' ? 'selected' : ''}>🚫 Off</option>
          </select>
        </div>
      </div>
      ${seat.type === 'off' ? `<p class="sub" style="margin:6px 0;">Empty seat (Invite a friend or choose Bot)</p>` : `
        <div class="row-between">
          ${selectedPlayer ? `<img class="seat-preview" src="${selectedPlayer.avatar_url}" alt="" />` : ''}
          <select class="seat-player">${playerOptionsHtml}</select>
        </div>
        ${isBusyConflict ? `
          <div class="conflict-banner">
            ⚠️ <strong>${selectedPlayer.username}</strong> is in <strong>${selectedPlayer.active_room_code}</strong>!
            <div class="row-between" style="margin-top:6px;">
              <button type="button" class="btn-sm btn-use-bot">🤖 Use Bot</button>
            </div>
          </div>
        ` : `<small class="status-pill ${avail.state === 'free' ? 'status-free' : avail.state === 'busy' ? 'status-busy' : 'status-offline'}">${avail.label}</small>`}
      `}
    `;

    card.querySelector('.seat-color').onchange = async (e) => {
      const chosenColorIdx = Number(e.target.value);
      const conflictSeat = seats.find((s, i) => i !== idx && s.type !== 'off' && s.colorIndex === chosenColorIdx);
      if (conflictSeat) {
        alert('That color is already taken by another player!');
        renderSeats();
        return;
      }
      const offHolder = seats.find((s, i) => i !== idx && s.type === 'off' && s.colorIndex === chosenColorIdx);
      if (offHolder) {
        offHolder.colorIndex = seat.colorIndex;
      }
      seat.colorIndex = chosenColorIdx;
      await syncRoomState();
      renderSeats();
    };

    card.querySelector('.seat-type').onchange = async (e) => {
      seat.type = e.target.value;
      if (seat.type !== 'off') {
        const takenByOther = seats.some((s, i) => i !== idx && s.type !== 'off' && s.colorIndex === seat.colorIndex);
        if (takenByOther) {
          for (let c = 0; c < boardMode; c++) {
            if (!seats.some((s, i) => i !== idx && s.type !== 'off' && s.colorIndex === c)) {
              seat.colorIndex = c;
              break;
            }
          }
        }
        if (!seat.playerId && selectablePool[0]) {
          seat.playerId = selectablePool[0].id;
        }
      }
      await syncRoomState();
      renderSeats();
    };

    const playerSel = card.querySelector('.seat-player');
    if (playerSel) {
      playerSel.onchange = async (e) => {
        seat.playerId = e.target.value || null;
        await syncRoomState();
        renderSeats();
      };
    }

    const botBtn = card.querySelector('.btn-use-bot');
    if (botBtn) {
      botBtn.onclick = async () => {
        seat.type = 'bot';
        await syncRoomState();
        renderSeats();
      };
    }

    container.appendChild(card);
  });
}

// --- 7. LIVE WINNING PROBABILITY CALCULATOR ---
function renderWinProbabilities() {
  const hud = document.getElementById('winProbHud');
  if (!hud || !gameState) return;

  const homeGoal = gameState.trackTotal + 4;
  const maxTotalSteps = homeGoal * 4;

  const rawScores = gameState.players.map(p => {
    let score = 12;
    p.tokens.forEach(pos => {
      if (pos === -1) {
        score += 0;
      } else if (pos === homeGoal) {
        score += homeGoal * 1.45;
      } else if (pos >= gameState.trackTotal - 1) {
        score += (pos + 1) * 1.25;
      } else {
        score += (pos + 1);
        if (isTokenOnSafeStar(p, pos)) score += 6;
      }
    });
    return Math.max(4, (score / maxTotalSteps) * 100 + 8);
  });

  const sum = rawScores.reduce((a, b) => a + b, 0) || 1;
  const percents = rawScores.map(s => Math.round((s / sum) * 100));

  const diff = 100 - percents.reduce((a, b) => a + b, 0);
  if (percents.length > 0) percents[0] += diff;

  hud.innerHTML = gameState.players.map((p, idx) => `
    <div class="prob-chip" style="border-color:${p.color};">
      <img src="${p.avatar_url}" alt="${p.username}" />
      <span>${p.username}</span>
      <span class="prob-pct">${percents[idx]}%</span>
    </div>
  `).join('');
}

// --- 8. IN-GAME PUBLIC & PRIVATE CHAT ---
bindEvent('btnToggleComms', 'onclick', () => {
  const drawer = document.getElementById('commsDrawer');
  if (!drawer) return;
  drawer.classList.toggle('hidden');
  if (!drawer.classList.contains('hidden')) {
    unreadChatCount = 0;
    document.getElementById('chatUnreadBadge')?.classList.add('hidden');
    document.getElementById('chatTextInput')?.focus();
  }
});

bindEvent('btnCloseComms', 'onclick', () => {
  document.getElementById('commsDrawer')?.classList.add('hidden');
});

bindEvent('chatScopeSelect', 'onchange', (e) => {
  const isPrivate = e.target.value === 'private';
  document.getElementById('chatRecipientSelect')?.classList.toggle('hidden', !isPrivate);
});

function populateChatRecipients() {
  const sel = document.getElementById('chatRecipientSelect');
  if (!sel || !gameState) return;
  const humans = gameState.players.filter(p => !p.isBot && p.playerId !== currentUser?.id);
  if (humans.length === 0) {
    sel.innerHTML = `<option value="">No live humans</option>`;
    return;
  }
  sel.innerHTML = humans.map(h => `<option value="${h.playerId}">To: ${h.username}</option>`).join('');
}

bindEvent('chatSendForm', 'onsubmit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chatTextInput');
  const text = input?.value.trim() || '';
  if (!text || !currentUser) return;

  const scope = document.getElementById('chatScopeSelect')?.value || 'public';
  const recipientSel = document.getElementById('chatRecipientSelect');
  const toId = scope === 'private' ? recipientSel?.value : null;
  const toName = scope === 'private'
    ? (gameState?.players.find(p => p.playerId === toId)?.username || 'Friend')
    : 'Everyone';

  if (scope === 'private' && !toId) {
    alert('No live human friend in this match to whisper to!');
    return;
  }

  const msgPayload = {
    fromId: currentUser.id,
    fromName: currentUser.username,
    scope,
    toId,
    toName,
    text
  };

  broadcastRoomEvent('room_chat', msgPayload);
  appendChatMessageToUI(msgPayload, true);
  if (input) input.value = '';
});

function receiveChatMessage(payload) {
  if (payload.scope === 'private' && payload.toId !== currentUser?.id && payload.fromId !== currentUser?.id) {
    return;
  }
  appendChatMessageToUI(payload, false);

  const drawer = document.getElementById('commsDrawer');
  if (drawer && drawer.classList.contains('hidden')) {
    unreadChatCount += 1;
    const badge = document.getElementById('chatUnreadBadge');
    if (badge) {
      badge.textContent = unreadChatCount;
      badge.classList.remove('hidden');
    }
  }
}

function appendChatMessageToUI(payload, isSelf) {
  const box = document.getElementById('chatMessagesBox');
  if (!box) return;
  const div = document.createElement('div');
  const isPrivate = payload.scope === 'private';
  div.className = `chat-msg ${isPrivate ? 'private-msg' : ''}`;

  const headerLabel = isPrivate
    ? `🔒 ${isSelf ? `You → ${payload.toName}` : `${payload.fromName} → You`}`
    : `🌍 ${isSelf ? 'You' : payload.fromName}`;

  div.innerHTML = `
    <span class="chat-msg-meta">${escapeHtml(headerLabel)}</span>
    <span>${escapeHtml(payload.text)}</span>
  `;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// --- 9. LIVE WEBRTC AUDIO VOICE CALL ---
bindEvent('btnJoinVoice', 'onclick', async () => {
  if (!activeRoomCode) {
    alert('Voice call is available inside multiplayer rooms!');
    return;
  }
  try {
    localAudioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    isMicMuted = false;
    updateVoiceUI(true);

    broadcastRoomEvent('rtc_signal', {
      type: 'voice_join',
      fromId: currentUser.id
    });
  } catch (err) {
    alert('Microphone permission denied or unavailable: ' + err.message);
  }
});

bindEvent('btnMuteVoice', 'onclick', () => {
  if (!localAudioStream) return;
  isMicMuted = !isMicMuted;
  localAudioStream.getAudioTracks().forEach(track => { track.enabled = !isMicMuted; });
  const muteBtn = document.getElementById('btnMuteVoice');
  if (muteBtn) muteBtn.textContent = isMicMuted ? '🔇 Unmute' : '🔊 Mute';
});

bindEvent('btnLeaveVoice', 'onclick', () => {
  leaveVoiceCall();
});

function leaveVoiceCall() {
  if (localAudioStream) {
    localAudioStream.getTracks().forEach(t => t.stop());
    localAudioStream = null;
  }
  Object.values(peerConnections).forEach(pc => pc.close());
  peerConnections = {};
  const pool = document.getElementById('remoteAudioPool');
  if (pool) pool.innerHTML = '';
  updateVoiceUI(false);
}

function updateVoiceUI(isConnected) {
  const dot = document.getElementById('voiceDot');
  const txt = document.getElementById('voiceStatusText');
  const btnJoin = document.getElementById('btnJoinVoice');
  const btnMute = document.getElementById('btnMuteVoice');
  const btnLeave = document.getElementById('btnLeaveVoice');

  if (!dot) return;
  dot.className = `voice-dot ${isConnected ? 'live' : 'offline'}`;
  if (txt) txt.textContent = isConnected ? 'Voice Live' : 'Voice Off';
  btnJoin?.classList.toggle('hidden', isConnected);
  btnMute?.classList.toggle('hidden', !isConnected);
  btnLeave?.classList.toggle('hidden', !isConnected);
}

function createPeerConnection(remotePeerId) {
  if (peerConnections[remotePeerId]) return peerConnections[remotePeerId];

  const pc = new RTCPeerConnection(RTC_CONFIG);
  peerConnections[remotePeerId] = pc;

  if (localAudioStream) {
    localAudioStream.getTracks().forEach(track => pc.addTrack(track, localAudioStream));
  }

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      broadcastRoomEvent('rtc_signal', {
        type: 'ice',
        fromId: currentUser.id,
        targetId: remotePeerId,
        candidate: event.candidate
      });
    }
  };

  pc.ontrack = (event) => {
    let audioEl = document.getElementById(`audio_${remotePeerId}`);
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.id = `audio_${remotePeerId}`;
      audioEl.autoplay = true;
      document.getElementById('remoteAudioPool')?.appendChild(audioEl);
    }
    audioEl.srcObject = event.streams[0];
  };

  return pc;
}

async function handleRtcSignal(payload) {
  if (!currentUser || payload.fromId === currentUser.id) return;
  if (payload.targetId && payload.targetId !== currentUser.id) return;
  if (!localAudioStream) return;

  if (payload.type === 'voice_join') {
    const pc = createPeerConnection(payload.fromId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    broadcastRoomEvent('rtc_signal', {
      type: 'offer',
      fromId: currentUser.id,
      targetId: payload.fromId,
      sdp: offer
    });
  } else if (payload.type === 'offer') {
    const pc = createPeerConnection(payload.fromId);
    await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    broadcastRoomEvent('rtc_signal', {
      type: 'answer',
      fromId: currentUser.id,
      targetId: payload.fromId,
      sdp: answer
    });
  } else if (payload.type === 'answer') {
    const pc = peerConnections[payload.fromId];
    if (pc) await pc.setRemoteDescription(new RTCSessionDescription(payload.sdp));
  } else if (payload.type === 'ice') {
    const pc = peerConnections[payload.fromId];
    if (pc && payload.candidate) {
      try { await pc.addIceCandidate(new RTCIceCandidate(payload.candidate)); } catch {}
    }
  }
}

// --- 10. TURN SEQUENCING (turnId), MULTIPLAYER TURN LOCK, PITY-6, WATCHDOG & GAME ENGINE ---

function clearTurnTimers() {
  turnTimers.forEach(clearTimeout);
  turnTimers = [];
}

function afterDelay(ms, fn) {
  if (!gameState) return;
  const stamp = gameState.turnId;
  const id = setTimeout(() => {
    turnTimers = turnTimers.filter(t => t !== id);
    if (gameState && gameState.turnId === stamp) fn();
  }, ms);
  turnTimers.push(id);
}

function bumpTurnId() {
  gameState.turnId = (gameState.turnId || 0) + 1;
}

function applyRemoteState(incoming) {
  if (!incoming || !gameState) return;
  const incomingId = incoming.turnId || 0;
  if (incomingId < (gameState.turnId || 0)) return;

  if (gameState.isAnimatingMove) {
    if (!pendingRemoteState || incomingId >= (pendingRemoteState.turnId || 0)) {
      pendingRemoteState = incoming;
    }
    return;
  }

  clearTurnTimers();
  gameState = incoming;
  gameState.isRolling = false;
  gameState.isAnimatingMove = false;
  renderCornerDice();
  renderWinProbabilities();
  checkBotTurn();
}

function flushPendingRemoteState() {
  if (!pendingRemoteState) return;
  const s = pendingRemoteState;
  pendingRemoteState = null;
  applyRemoteState(s);
}

function isMyTurnToAct() {
  if (!gameState) return false;
  const active = gameState.players[gameState.turnIdx];
  if (!active || active.isBot) return false;
  if (activeRoomCode && currentUser) {
    return active.playerId === currentUser.id;
  }
  return true;
}

function amIHostOrOffline() {
  if (!activeRoomCode || !currentUser || !gameState) return true;
  if (roomHostId === currentUser.id) return true;
  const hostStillInMatch = gameState.players.some(p => !p.isBot && p.playerId === roomHostId);
  if (!hostStillInMatch) {
    const firstHuman = gameState.players.find(p => !p.isBot);
    return firstHuman?.playerId === currentUser.id;
  }
  return false;
}

function startTurnWatchdog() {
  if (turnWatchdogTimer) clearInterval(turnWatchdogTimer);
  let stuckTicks = 0;
  turnWatchdogTimer = setInterval(() => {
    if (!gameState) return;
    const active = gameState.players[gameState.turnIdx];

    if (gameState.isRolling || gameState.isAnimatingMove) {
      stuckTicks++;
      if (stuckTicks >= 3) {
        gameState.isRolling = false;
        gameState.isAnimatingMove = false;
        gameState.waitingForMove = false;
        stuckTicks = 0;
        renderCornerDice();
        flushPendingRemoteState();
        checkBotTurn();
      }
    } else if (active && active.isBot && amIHostOrOffline()) {
      stuckTicks++;
      if (stuckTicks >= 3) {
        stuckTicks = 0;
        if (gameState.waitingForMove) {
          const movable = getMovableTokens(active, active.lastDice);
          if (movable.length > 0) initiateTokenMove(chooseSmartBotToken(active, movable, active.lastDice));
          else nextTurn();
        } else {
          triggerDiceRoll(true);
        }
      }
    } else {
      stuckTicks = 0;
    }
  }, 2000);
}

async function initMatchArenaUI() {
  lastLandedTurnIdx = null;
  await preloadAvatars();
  populateChatRecipients();
  const chatBox = document.getElementById('chatMessagesBox');
  if (chatBox) chatBox.innerHTML = '';
  showView('gameView');
  renderCornerDice();
  renderWinProbabilities();
  startBoardAnimationLoop();
  startTurnWatchdog();
}

bindEvent('btnStartMatch', 'onclick', async () => {
  if (!activeRoomCode) {
    return alert('Create or enter a room first!');
  }
  const activeSeats = seats.filter(s => s.type !== 'off' && s.playerId);
  if (activeSeats.length < 2) {
    return alert('Activate at least 2 seats (invite a friend or pick a friend bot) before starting!');
  }

  activeSeats.forEach(s => {
    if (s.playerId && s.playerId !== currentUser?.id) addSavedFriendId(s.playerId);
  });

  activeSeats.sort((a, b) => (a.colorIndex ?? a.seatIndex) - (b.colorIndex ?? b.seatIndex));
  const palette = boardMode === 6 ? COLORS_6 : COLORS_4;
  const trackTotal = boardMode === 6 ? 78 : 52;
  const stepGap = 13;

  clearTurnTimers();
  pendingRemoteState = null;

  gameState = {
    boardMode,
    trackTotal,
    turnIdx: 0,
    turnId: 0,
    consecutiveSixes: 0,
    waitingForMove: false,
    isRolling: false,
    isAnimatingMove: false,
    players: activeSeats.map((s) => {
      const cIdx = typeof s.colorIndex === 'number' ? s.colorIndex : s.seatIndex;
      const profile = allPlayers.find(p => p.id === s.playerId) || allPlayers[0];
      return {
        seatIndex: cIdx,
        colorIndex: cIdx,
        playerId: profile.id,
        isBot: s.type === 'bot',
        colorName: palette[cIdx].name,
        color: palette[cIdx].hex,
        username: s.type === 'bot' ? `${profile.username} (BOT)` : profile.username,
        avatar_url: profile.avatar_url,
        hunter_line: profile.hunter_line || 'Back to spawn!',
        victim_line: profile.victim_line || 'Pure luck!',
        goal_line: profile.goal_line || 'Safe in the destination!',
        win_line: profile.win_line || 'Undisputed Ludo Champion!',
        lose_line: profile.lose_line || 'Rigged dice! Rematch!',
        startOffset: cIdx * stepGap,
        lastDice: 1,
        dryYardRolls: 0,
        tokens: [-1, -1, -1, -1]
      };
    })
  };

  document.getElementById('podiumOverlay')?.classList.add('hidden');
  await initMatchArenaUI();

  broadcastRoomEvent('match_started', { gameState });
  syncRoomState();
  checkBotTurn();
});

async function preloadAvatars() {
  for (const p of gameState.players) {
    if (!loadedImages[p.avatar_url]) {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = p.avatar_url;
      await new Promise(r => { img.onload = r; img.onerror = r; });
      loadedImages[p.avatar_url] = img;
    }
  }
}

function isTokenOnSafeStar(player, tokenPos) {
  if (tokenPos < 0 || tokenPos >= gameState.trackTotal - 1) return false;
  const globalTile = (player.startOffset + tokenPos) % gameState.trackTotal;
  return SAFE_TILES.includes(globalTile);
}

function handleCornerDieTap(playerIdx) {
  if (!gameState) return;
  if (playerIdx !== gameState.turnIdx) return;
  if (!isMyTurnToAct()) return;

  if (gameState.waitingForMove && !gameState.isRolling && !gameState.isAnimatingMove) {
    const p = gameState.players[gameState.turnIdx];
    const validMoves = getMovableTokens(p, p.lastDice);
    if (validMoves.length === 0) {
      gameState.waitingForMove = false;
      nextTurn();
    }
    return;
  }

  if (gameState.isRolling || gameState.isAnimatingMove) return;
  triggerDiceRoll(false);
}

function replayRemoteDiceRoll(turnIdx, finalRoll, dryYardRolls) {
  gameState.turnIdx = turnIdx;
  const p = gameState.players[turnIdx];
  if (!p) return;
  const stamp = gameState.turnId;

  lastLandedTurnIdx = null;
  gameState.isRolling = true;
  gameState.waitingForMove = false;
  renderCornerDice();

  const cycleInterval = setInterval(() => {
    p.lastDice = Math.floor(Math.random() * 6) + 1;
    renderCornerDice();
  }, 75);

  setTimeout(() => {
    clearInterval(cycleInterval);
    if (!gameState || gameState.turnId !== stamp) return;
    gameState.isRolling = false;
    p.lastDice = finalRoll;
    if (typeof dryYardRolls === 'number') p.dryYardRolls = dryYardRolls;
    lastLandedTurnIdx = turnIdx;
    renderCornerDice();
  }, 900);
}

function triggerDiceRoll(isBotAction = false) {
  if (!gameState || gameState.isRolling || gameState.isAnimatingMove || gameState.waitingForMove) return;

  const turnIdx = gameState.turnIdx;
  const turnId = gameState.turnId;
  const p = gameState.players[turnIdx];
  const roll = rollWithPityRule(p);

  const allInYardBeforeRoll = p.tokens.every(pos => pos === -1);
  if (roll === 6) {
    p.dryYardRolls = 0;
  } else if (allInYardBeforeRoll) {
    p.dryYardRolls = (p.dryYardRolls || 0) + 1;
  } else {
    p.dryYardRolls = 0;
  }

  broadcastRoomEvent('dice_rolled', { turnIdx, roll, dryYardRolls: p.dryYardRolls, turnId });

  lastLandedTurnIdx = null;
  gameState.isRolling = true;
  renderCornerDice();

  const cycleInterval = setInterval(() => {
    p.lastDice = Math.floor(Math.random() * 6) + 1;
    renderCornerDice();
  }, 75);

  setTimeout(() => {
    clearInterval(cycleInterval);
    if (!gameState || gameState.turnId !== turnId) return;
    gameState.isRolling = false;
    p.lastDice = roll;
    lastLandedTurnIdx = turnIdx;
    renderCornerDice();

    if (!isBotAction && !isMyTurnToAct()) return;
    if (isBotAction && !amIHostOrOffline()) return;

    if (roll === 6) {
      gameState.consecutiveSixes += 1;
      if (gameState.consecutiveSixes === 3) {
        gameState.consecutiveSixes = 0;
        afterDelay(700, nextTurn);
        return;
      }
    } else {
      gameState.consecutiveSixes = 0;
    }

    const movable = getMovableTokens(p, roll);
    if (movable.length === 0) {
      if (roll === 6) afterDelay(650, checkBotTurn);
      else afterDelay(700, nextTurn);
      return;
    }

    gameState.waitingForMove = true;
    renderCornerDice();

    const distinctMovablePositions = new Set(movable.map(idx => p.tokens[idx]));
    if ((allInYardBeforeRoll && roll === 6) || movable.length === 1 || distinctMovablePositions.size === 1) {
      afterDelay(280, () => {
        if (gameState.waitingForMove) initiateTokenMove(movable[0]);
      });
      return;
    }

    if (p.isBot) {
      afterDelay(550, () => {
        if (gameState.waitingForMove) {
          initiateTokenMove(chooseSmartBotToken(p, movable, roll));
        }
      });
    }
  }, 900);
}

function getMovableTokens(player, roll) {
  const homeGoal = gameState.trackTotal + 4;
  return player.tokens
    .map((pos, idx) => ({ pos, idx }))
    .filter(({ pos }) => {
      if (pos === -1) return roll === 6;
      return pos + roll <= homeGoal;
    })
    .map(t => t.idx);
}

function chooseSmartBotToken(bot, movable, roll) {
  const trackTotal = gameState.trackTotal;
  const homeGoal = trackTotal + 4;
  const activeCount = bot.tokens.filter(pos => pos >= 0 && pos < homeGoal).length;

  const enemyGlobalTiles = [];
  gameState.players.forEach(other => {
    if (other.seatIndex === bot.seatIndex) return;
    other.tokens.forEach(tPos => {
      if (tPos >= 0 && tPos < trackTotal - 1) {
        enemyGlobalTiles.push((other.startOffset + tPos) % trackTotal);
      }
    });
  });

  let bestIdx = movable[0];
  let bestScore = -9999;

  for (const idx of movable) {
    const curPos = bot.tokens[idx];
    const nextPos = curPos === -1 ? 0 : curPos + roll;
    let score = 0;

    if (nextPos === homeGoal) {
      score += 500;
    }

    if (curPos === -1 && roll === 6) {
      score += activeCount === 0 ? 450 : activeCount < 3 ? 240 : 120;
    }

    if (nextPos < trackTotal - 1) {
      const nextGlobal = (bot.startOffset + nextPos) % trackTotal;
      if (!SAFE_TILES.includes(nextGlobal) && enemyGlobalTiles.includes(nextGlobal)) {
        score += 1200;
      }

      for (const eTile of enemyGlobalTiles) {
        if (SAFE_TILES.includes(eTile)) continue;
        const distAhead = (eTile - nextGlobal + trackTotal) % trackTotal;
        if (distAhead >= 1 && distAhead <= 6) {
          score += (7 - distAhead) * 45;
        }
      }

      if (SAFE_TILES.includes(nextGlobal)) {
        score += 110;
      }
    }

    if (curPos >= 0 && curPos < trackTotal - 1) {
      const curGlobal = (bot.startOffset + curPos) % trackTotal;
      if (!SAFE_TILES.includes(curGlobal)) {
        const inDanger = enemyGlobalTiles.some(eTile => {
          const behindDist = (curGlobal - eTile + trackTotal) % trackTotal;
          return behindDist >= 1 && behindDist <= 6;
        });
        if (inDanger) score += 130;
      }
    }

    score += nextPos * 0.5;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}

function initiateTokenMove(tokenIdx) {
  if (!gameState || gameState.isAnimatingMove) return;
  const p = gameState.players[gameState.turnIdx];
  broadcastRoomEvent('token_moved', {
    turnIdx: gameState.turnIdx,
    tokenIdx,
    roll: p.lastDice,
    turnId: gameState.turnId
  });
  executeAnimatedMove(tokenIdx, false);
}

async function executeAnimatedMove(tokenIdx, isRemoteReplay = false) {
  if (!gameState || gameState.isAnimatingMove) return;
  gameState.waitingForMove = false;
  gameState.isAnimatingMove = true;

  const pIdx = gameState.turnIdx;
  const p = gameState.players[pIdx];
  const roll = p.lastDice;
  const startPos = p.tokens[tokenIdx];
  const stepsToHop = startPos === -1 ? 1 : roll;

  for (let s = 0; s < stepsToHop; s++) {
    const fromCoords = getBaseTileCoords(p, tokenIdx);
    const nextPos = p.tokens[tokenIdx] === -1 ? 0 : p.tokens[tokenIdx] + 1;
    const tempPlayer = { ...p, tokens: [...p.tokens] };
    tempPlayer.tokens[tokenIdx] = nextPos;
    const toCoords = getBaseTileCoords(tempPlayer, tokenIdx);

    await animateSingleHop(pIdx, tokenIdx, fromCoords, toCoords);
    p.tokens[tokenIdx] = nextPos;
  }

  gameState.isAnimatingMove = false;
  finalizeTokenLanding(gameState.players[pIdx], tokenIdx, roll, isRemoteReplay);
}

function animateSingleHop(playerIdx, tokenIdx, from, to) {
  return new Promise(resolve => {
    const duration = 140;
    const start = performance.now();
    function step(now) {
      const t = Math.min(1, (now - start) / duration);
      jumpingToken = {
        playerIdx,
        tokenIdx,
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
        progress: t
      };
      if (t < 1) {
        requestAnimationFrame(step);
      } else {
        jumpingToken = null;
        resolve();
      }
    }
    requestAnimationFrame(step);
  });
}

function finalizeTokenLanding(p, tokenIdx, roll, isRemoteReplay = false) {
  const hunterIdx = gameState.turnIdx;
  const homeGoal = gameState.trackTotal + 4;
  const newPos = p.tokens[tokenIdx];
  const enteredDestination = (newPos === homeGoal);
  const captured = [];

  if (newPos < gameState.trackTotal - 1) {
    const globalTile = (p.startOffset + newPos) % gameState.trackTotal;
    if (!SAFE_TILES.includes(globalTile)) {
      gameState.players.forEach((victim, victimPlayerIdx) => {
        if (victimPlayerIdx === hunterIdx || victim.seatIndex === p.seatIndex) return;
        victim.tokens.forEach((vPos, vIdx) => {
          if (vPos < 0 || vPos >= gameState.trackTotal - 1) return;
          const vGlobal = (victim.startOffset + vPos) % gameState.trackTotal;
          if (vGlobal !== globalTile) return;

          const coords = getBaseTileCoords(victim, vIdx);
          victim.tokens[vIdx] = -1;
          captured.push({ victim, coords });
        });
      });
    }
  }

  const capturedSomeone = captured.length > 0;

  if (capturedSomeone) {
    knifeStab = { x: captured[0].coords.x, y: captured[0].coords.y, startTime: performance.now() };
    setTimeout(() => { knifeStab = null; }, 600);

    if (!isRemoteReplay) {
      const victim = captured[0].victim;
      broadcastRoomEvent('capture_clash', { hunterSeat: p.seatIndex, victimSeat: victim.seatIndex });
      triggerDualBanterClash(p, victim);
    }
  }

  if (!isRemoteReplay) {
    bumpTurnId();
    broadcastRoomEvent('state_sync', { gameState });
    syncRoomState();
  }

  renderWinProbabilities();
  renderCornerDice();

  if (p.tokens.every(t => t === homeGoal)) {
    triggerVictoryPodium(p);
    flushPendingRemoteState();
    return;
  }

  if (enteredDestination) {
    showGoalToast(p);
  }

  if (isRemoteReplay) {
    flushPendingRemoteState();
    return;
  }

  afterDelay(capturedSomeone ? 700 : 150, () => {
    if (roll === 6 || capturedSomeone || enteredDestination) {
      checkBotTurn();
    } else {
      nextTurn();
    }
  });
}

function showGoalToast(player) {
  const toast = document.getElementById('goalToast');
  if (!toast) return;
  const img = document.getElementById('goalToastImg');
  const name = document.getElementById('goalToastName');
  const quote = document.getElementById('goalToastQuote');
  if (img) img.src = player.avatar_url;
  if (name) name.textContent = `🏁 ${player.username} reached Destination! (+1 Extra Throw)`;
  if (quote) quote.textContent = `"${player.goal_line}"`;
  toast.classList.remove('hidden');
  setTimeout(() => toast.classList.add('hidden'), 2600);
}

function triggerVictoryPodium(winner) {
  const winAv = document.getElementById('winAvatar');
  const winNm = document.getElementById('winName');
  const winQt = document.getElementById('winQuote');
  if (winAv) winAv.src = winner.avatar_url;
  if (winNm) winNm.textContent = `👑 ${winner.username} (${winner.colorName})`;
  if (winQt) winQt.textContent = `"${winner.win_line}"`;

  const losersBox = document.getElementById('losersList');
  if (losersBox) {
    losersBox.innerHTML = '';
    gameState.players.filter(pl => pl.seatIndex !== winner.seatIndex).forEach(loser => {
      const div = document.createElement('div');
      div.className = 'loser-item';
      div.innerHTML = `
        <img src="${loser.avatar_url}" alt="${loser.username}" />
        <strong>😭 ${loser.username}</strong>
        <small class="red-text">"${loser.lose_line}"</small>
      `;
      losersBox.appendChild(div);
    });
  }

  document.getElementById('podiumOverlay')?.classList.remove('hidden');
}

bindEvent('btnPodiumExit', 'onclick', () => {
  document.getElementById('podiumOverlay')?.classList.add('hidden');
  clearTurnTimers();
  pendingRemoteState = null;
  if (animLoopId) cancelAnimationFrame(animLoopId);
  if (turnWatchdogTimer) clearInterval(turnWatchdogTimer);
  gameState = null;
  showView('lobbyView');
});

function nextTurn() {
  if (!gameState) return;
  clearTurnTimers();
  lastLandedTurnIdx = null;
  gameState.consecutiveSixes = 0;
  gameState.turnIdx = (gameState.turnIdx + 1) % gameState.players.length;
  gameState.waitingForMove = false;
  gameState.isRolling = false;
  gameState.isAnimatingMove = false;
  bumpTurnId();
  renderCornerDice();
  renderWinProbabilities();
  broadcastRoomEvent('turn_passed', { nextTurnIdx: gameState.turnIdx, gameState });
  syncRoomState();
  checkBotTurn();
}

function checkBotTurn() {
  const p = gameState?.players[gameState.turnIdx];
  if (p && p.isBot && amIHostOrOffline()) {
    afterDelay(600, () => triggerDiceRoll(true));
  }
}

function triggerDualBanterClash(hunter, victim) {
  if (!hunter || !victim || hunter.seatIndex === victim.seatIndex) return;

  const hImg = document.getElementById('clashHunterImg');
  const hName = document.getElementById('clashHunterName');
  const hQuote = document.getElementById('clashHunterQuote');
  const vImg = document.getElementById('clashVictimImg');
  const vName = document.getElementById('clashVictimName');
  const vQuote = document.getElementById('clashVictimQuote');

  if (hImg) hImg.src = hunter.avatar_url;
  if (hName) hName.textContent = hunter.username;
  if (hQuote) hQuote.textContent = `"${hunter.hunter_line}"`;

  if (vImg) vImg.src = victim.avatar_url;
  if (vName) vName.textContent = victim.username;
  if (vQuote) vQuote.textContent = `"${victim.victim_line}"`;

  const headline = document.getElementById('clashHeadline');
  if (headline) headline.textContent = `${hunter.username} killed ${victim.username}!`;

  const overlay = document.getElementById('clashOverlay');
  if (overlay) {
    overlay.classList.remove('hidden');
    clearTimeout(triggerDualBanterClash._hideTimer);
    triggerDualBanterClash._hideTimer = setTimeout(() => overlay.classList.add('hidden'), 3000);
  }
}

// --- 11. DESIGNATED CORNER DICE SQUARES ---
function renderCornerDice() {
  const layer = document.getElementById('diceLayer');
  if (!layer || !gameState) return;
  layer.innerHTML = '';

  const coordsList = gameState.boardMode === 6 ? DICE_POSITIONS_6 : DICE_POSITIONS_4;

  gameState.players.forEach((p, idx) => {
    const cornerIdx = typeof p.colorIndex === 'number' ? p.colorIndex : (p.seatIndex ?? idx);
    const pos = coordsList[cornerIdx] || coordsList[idx % coordsList.length];
    const isTurn = idx === gameState.turnIdx;
    const canTap = isTurn && isMyTurnToAct() && !gameState.isRolling && !gameState.waitingForMove && !gameState.isAnimatingMove;
    const justLanded = isTurn && lastLandedTurnIdx === idx && !gameState.isRolling;

    const slot = document.createElement('div');
    slot.className = `corner-die-slot ${isTurn ? 'active-slot' : ''} ${canTap ? 'can-tap-slot' : ''}`;
    slot.style.left = pos.left;
    slot.style.top = pos.top;
    slot.style.borderColor = p.color;

    const dieVal = (p.lastDice >= 1 && p.lastDice <= 6) ? p.lastDice : 1;
    slot.innerHTML = renderPipDieHTML(dieVal, isTurn && gameState.isRolling, justLanded);

    if (isTurn) {
      if (canTap) {
        slot.onclick = () => handleCornerDieTap(idx);
      } else {
        slot.style.cursor = 'not-allowed';
      }
    } else {
      slot.style.cursor = 'default';
    }

    layer.appendChild(slot);
  });
}

// --- 12. BOARD DRAWING & GROUPED MULTI-TOKEN CLUSTERING ---
const canvas = document.getElementById('ludoCanvas');
const ctx = canvas ? canvas.getContext('2d') : null;

const TRACK_15x15 = [
  [1,6],[2,6],[3,6],[4,6],[5,6],
  [6,5],[6,4],[6,3],[6,2],[6,1],[6,0],
  [7,0],[8,0],
  [8,1],[8,2],[8,3],[8,4],[8,5],
  [9,6],[10,6],[11,6],[12,6],[13,6],[14,6],
  [14,7],[14,8],
  [13,8],[12,8],[11,8],[10,8],[9,8],
  [8,9],[8,10],[8,11],[8,12],[8,13],[8,14],
  [7,14],[6,14],
  [6,13],[6,12],[6,11],[6,10],[6,9],
  [5,8],[4,8],[3,8],[2,8],[1,8],[0,8],
  [0,7],[0,6]
];

const HOME_LANES_15x15 = {
  0: [[1,7],[2,7],[3,7],[4,7],[5,7],[6,7]],
  1: [[7,1],[7,2],[7,3],[7,4],[7,5],[7,6]],
  2: [[13,7],[12,7],[11,7],[10,7],[9,7],[8,7]],
  3: [[7,13],[7,12],[7,11],[7,10],[7,9],[7,8]]
};

const YARDS_15x15 = {
  0: [[1.8,1.8],[3.8,1.8],[1.8,3.8],[3.8,3.8]],
  1: [[10.8,1.8],[12.8,1.8],[10.8,3.8],[12.8,3.8]],
  2: [[10.8,10.8],[12.8,10.8],[10.8,12.8],[12.8,12.8]],
  3: [[1.8,10.8],[3.8,10.8],[1.8,12.8],[3.8,12.8]]
};

function drawClassic4Board() {
  if (!ctx) return;
  const S = 50;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 750, 750);

  const yards = [
    { x: 0, y: 0, color: '#dc2626' },
    { x: 9*S, y: 0, color: '#16a34a' },
    { x: 9*S, y: 9*S, color: '#eab308' },
    { x: 0, y: 9*S, color: '#2563eb' }
  ];
  yards.forEach(y => {
    ctx.fillStyle = y.color;
    ctx.fillRect(y.x, y.y, 6*S, 6*S);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(y.x + S*0.8, y.y + S*0.8, 4.4*S, 4.4*S, 24);
    ctx.fill();
  });

  Object.entries(HOME_LANES_15x15).forEach(([seatIdx, cells]) => {
    const col = COLORS_4[seatIdx].hex;
    cells.slice(0, 5).forEach(([gx, gy]) => {
      ctx.fillStyle = col;
      ctx.fillRect(gx*S, gy*S, S, S);
    });
    const [sx, sy] = TRACK_15x15[seatIdx * 13];
    ctx.fillStyle = col;
    ctx.fillRect(sx*S, sy*S, S, S);
  });

  const starCoords = [[6,2],[12,6],[8,12],[2,8]];
  for (let gx = 0; gx < 15; gx++) {
    for (let gy = 0; gy < 15; gy++) {
      const inYard = (gx < 6 && gy < 6) || (gx > 8 && gy < 6) || (gx > 8 && gy > 8) || (gx < 6 && gy > 8);
      const inCenter = gx >= 6 && gx <= 8 && gy >= 6 && gy <= 8;
      if (!inYard && !inCenter) {
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(gx*S, gy*S, S, S);
      }
    }
  }
  starCoords.forEach(([gx, gy]) => {
    ctx.fillStyle = '#64748b';
    ctx.font = 'bold 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('☆', gx*S + S/2, gy*S + S/2 + 2);
  });

  const cx = 375, cy = 375;
  const tris = [
    { pts: [[300,300],[300,450]], color: '#dc2626' },
    { pts: [[300,300],[450,300]], color: '#16a34a' },
    { pts: [[450,300],[450,450]], color: '#eab308' },
    { pts: [[300,450],[450,450]], color: '#2563eb' }
  ];
  tris.forEach(t => {
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(t.pts[0][0], t.pts[0][1]);
    ctx.lineTo(t.pts[1][0], t.pts[1][1]);
    ctx.closePath();
    ctx.fillStyle = t.color;
    ctx.fill();
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
  });
}

function getHexStarTrackPoints() {
  const cx = 375, cy = 375;
  const pts = [];
  for (let arm = 0; arm < 6; arm++) {
    const angle = (arm * 60 - 150) * Math.PI / 180;
    const perp = angle + Math.PI / 2;
    for (let step = 1; step <= 6; step++) {
      const r = 95 + step * 38;
      pts.push({ x: cx + Math.cos(angle)*r - Math.cos(perp)*24, y: cy + Math.sin(angle)*r - Math.sin(perp)*24 });
    }
    pts.push({ x: cx + Math.cos(angle)*345, y: cy + Math.sin(angle)*345 });
    for (let step = 6; step >= 1; step--) {
      const r = 95 + step * 38;
      pts.push({ x: cx + Math.cos(angle)*r + Math.cos(perp)*24, y: cy + Math.sin(angle)*r + Math.sin(perp)*24 });
    }
  }
  return pts;
}

const TRACK_HEX_78 = getHexStarTrackPoints();

function drawHex6Board() {
  if (!ctx) return;
  const cx = 375, cy = 375;
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 750, 750);

  for (let arm = 0; arm < 6; arm++) {
    const col = COLORS_6[arm].hex;
    const angle = (arm * 60 - 150) * Math.PI / 180;
    const yardAngle = angle + Math.PI / 6;
    const yx = cx + Math.cos(yardAngle) * 265;
    const yy = cy + Math.sin(yardAngle) * 265;

    ctx.beginPath();
    ctx.arc(yx, yy, 68, 0, Math.PI * 2);
    ctx.fillStyle = col;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(yx, yy, 50, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();

    for (let step = 1; step <= 5; step++) {
      const r = 75 + step * 42;
      const hx = cx + Math.cos(angle) * r;
      const hy = cy + Math.sin(angle) * r;
      ctx.beginPath();
      ctx.arc(hx, hy, 14, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.fill();
      ctx.strokeStyle = '#1e293b';
      ctx.stroke();
    }
  }

  TRACK_HEX_78.forEach((pt, i) => {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 13, 0, Math.PI * 2);
    const isStart = i % 13 === 1;
    const isStar = i % 13 === 9;
    ctx.fillStyle = isStart ? COLORS_6[Math.floor(i / 13)].hex : '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (isStar) {
      ctx.fillStyle = '#64748b';
      ctx.font = 'bold 16px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('☆', pt.x, pt.y + 1);
    }
  });

  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = (i * 60 - 120) * Math.PI / 180;
    const px = cx + Math.cos(a) * 62;
    const py = cy + Math.sin(a) * 62;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = '#0f172a';
  ctx.fill();
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 3;
  ctx.stroke();
}

function getBaseTileCoords(player, tokenIdx) {
  const pos = player.tokens[tokenIdx];
  const cornerIdx = typeof player.colorIndex === 'number' ? player.colorIndex : player.seatIndex;

  if (gameState.boardMode === 4) {
    const S = 50;
    if (pos === -1) {
      const [gx, gy] = YARDS_15x15[cornerIdx][tokenIdx];
      return { x: gx * S + S / 2, y: gy * S + S / 2 };
    }
    if (pos >= 51) {
      const laneStep = Math.min(5, pos - 51);
      const [gx, gy] = HOME_LANES_15x15[cornerIdx][laneStep];
      return { x: gx * S + S / 2, y: gy * S + S / 2 };
    }
    const globalTile = (player.startOffset + pos) % 52;
    const [gx, gy] = TRACK_15x15[globalTile];
    return { x: gx * S + S / 2, y: gy * S + S / 2 };
  } else {
    const cx = 375, cy = 375;
    const angle = (cornerIdx * 60 - 150) * Math.PI / 180;
    if (pos === -1) {
      const yardAngle = angle + Math.PI / 6;
      const yx = cx + Math.cos(yardAngle) * 265;
      const yy = cy + Math.sin(yardAngle) * 265;
      const offsets = [[-20,-20],[20,-20],[-20,20],[20,20]];
      return { x: yx + offsets[tokenIdx][0], y: yy + offsets[tokenIdx][1] };
    }
    if (pos >= 77) {
      const laneStep = Math.min(5, pos - 77);
      const r = 285 - laneStep * 42;
      return { x: cx + Math.cos(angle) * r, y: cy + Math.sin(angle) * r };
    }
    const globalTile = (player.startOffset + pos + 1) % 78;
    return TRACK_HEX_78[globalTile];
  }
}

function computeClusteredTokens() {
  const groups = {};
  const result = [];

  gameState.players.forEach((p, pIdx) => {
    p.tokens.forEach((tokenPos, tIdx) => {
      const base = getBaseTileCoords(p, tIdx);
      const item = {
        p,
        pIdx,
        tIdx,
        tokenPos,
        x: base.x,
        y: base.y,
        radius: 18
      };
      result.push(item);

      if (tokenPos >= 0) {
        const key = `${Math.round(base.x)}_${Math.round(base.y)}`;
        if (!groups[key]) groups[key] = [];
        groups[key].push(item);
      }
    });
  });

  Object.values(groups).forEach(group => {
    const count = group.length;
    if (count <= 1) return;

    const subRadius = count === 2 ? 13.5 : 11.5;
    const spread = count === 2 ? 11 : 11.5;

    group.forEach((item, i) => {
      item.radius = subRadius;
      if (count === 2) {
        item.x += (i === 0 ? -spread : spread);
      } else if (count === 3) {
        const angles = [-Math.PI / 2, Math.PI / 6, (5 * Math.PI) / 6];
        item.x += Math.cos(angles[i]) * spread;
        item.y += Math.sin(angles[i]) * spread;
      } else {
        const dx = (i % 2 === 0 ? -1 : 1) * spread;
        const dy = (i < 2 ? -1 : 1) * spread;
        item.x += dx;
        item.y += dy;
      }
    });
  });

  return result;
}

if (canvas) {
  canvas.onclick = (e) => {
    if (!gameState || !gameState.waitingForMove || gameState.isAnimatingMove) return;
    if (!isMyTurnToAct()) return;

    const p = gameState.players[gameState.turnIdx];
    const rect = canvas.getBoundingClientRect();
    const scale = canvas.width / rect.width;
    const mx = (e.clientX - rect.left) * scale;
    const my = (e.clientY - rect.top) * scale;

    const movable = getMovableTokens(p, p.lastDice);
    const clustered = computeClusteredTokens();

    for (const idx of movable) {
      const item = clustered.find(c => c.p === p && c.tIdx === idx);
      if (item && Math.hypot(mx - item.x, my - item.y) < 28) {
        initiateTokenMove(idx);
        break;
      }
    }
  };
}

function startBoardAnimationLoop() {
  if (!ctx) return;
  if (animLoopId) cancelAnimationFrame(animLoopId);

  function frame(now) {
    if (!gameState) return;

    if (gameState.boardMode === 6) drawHex6Board();
    else drawClassic4Board();

    const active = gameState.players[gameState.turnIdx];
    const movable = (gameState.waitingForMove && isMyTurnToAct())
      ? getMovableTokens(active, active.lastDice)
      : [];

    const clusteredTokens = computeClusteredTokens();

    clusteredTokens.forEach(({ p, tokenPos, x, y, radius }) => {
      if (!jumpingToken && isTokenOnSafeStar(p, tokenPos)) {
        const pulse = radius + 5 + Math.sin(now / 220) * 2;
        ctx.save();
        const grad = ctx.createRadialGradient(x, y, 4, x, y, pulse);
        grad.addColorStop(0, 'rgba(56, 189, 248, 0.05)');
        grad.addColorStop(0.75, 'rgba(56, 189, 248, 0.28)');
        grad.addColorStop(1, 'rgba(14, 165, 233, 0.75)');
        ctx.beginPath();
        ctx.arc(x, y, pulse, 0, Math.PI * 2);
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.translate(x, y);
        ctx.rotate(now / 900);
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(0, 0, pulse, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    });

    const orderedTokens = [...clusteredTokens].sort((a, b) => (a.p === active ? 1 : 0) - (b.p === active ? 1 : 0));

    orderedTokens.forEach(({ p, pIdx, tIdx, x, y, radius }) => {
      let drawX = x;
      let drawY = y;
      let scale = 1;
      let angle = 0;

      if (jumpingToken && jumpingToken.playerIdx === pIdx && jumpingToken.tokenIdx === tIdx) {
        const t = jumpingToken.progress;
        drawX = jumpingToken.fromX + (jumpingToken.toX - jumpingToken.fromX) * t;
        drawY = jumpingToken.fromY + (jumpingToken.toY - jumpingToken.fromY) * t - Math.sin(t * Math.PI) * 26;
        scale = 1 + Math.sin(t * Math.PI) * 0.25;
        radius = 18;
      } else if (p === active && !gameState.isAnimatingMove) {
        const isCandidate = !gameState.waitingForMove || movable.includes(tIdx);
        if (isCandidate) {
          angle = Math.sin(now / 180 + tIdx) * 0.16;
          scale = 1.05 + Math.sin(now / 220 + tIdx) * 0.04;
        }
      }

      ctx.save();
      ctx.translate(drawX, drawY);
      ctx.rotate(angle);
      ctx.scale(scale, scale);

      if (p === active && movable.includes(tIdx)) {
        ctx.beginPath();
        ctx.arc(0, 0, radius + 5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(250, 204, 21, 0.65)';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(0, 0, radius, 0, Math.PI * 2);
      ctx.lineWidth = radius < 15 ? 3 : 4;
      ctx.strokeStyle = p.color;
      ctx.stroke();
      ctx.clip();

      const img = loadedImages[p.avatar_url];
      if (img) ctx.drawImage(img, -radius, -radius, radius * 2, radius * 2);
      ctx.restore();
    });

    if (knifeStab) {
      const elapsed = now - knifeStab.startTime;
      const plunge = Math.min(1, elapsed / 220);
      const offset = (1 - plunge) * -45;

      ctx.save();
      ctx.beginPath();
      ctx.arc(knifeStab.x, knifeStab.y, 26, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(220, 38, 38, 0.55)';
      ctx.fill();

      ctx.font = '42px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🗡️', knifeStab.x + 12 - offset, knifeStab.y - 12 + offset);
      ctx.restore();
    }

    animLoopId = requestAnimationFrame(frame);
  }

  animLoopId = requestAnimationFrame(frame);
}

bindEvent('btnExitGame', 'onclick', () => {
  if (animLoopId) cancelAnimationFrame(animLoopId);
  if (turnWatchdogTimer) clearInterval(turnWatchdogTimer);
  clearTurnTimers();
  pendingRemoteState = null;
  leaveVoiceCall();
  gameState = null;
  showView('lobbyView');
});