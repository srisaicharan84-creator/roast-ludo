const SUPABASE_URL = 'https://ywqwixrvglpmjeshaase.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_PQOxOJzC1RufAkLmFozx8A_SC1-AqYh';
const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// Clockwise color order starting ALWAYS with Red
const COLORS_4 = [
  { name: 'Red', hex: '#dc2626' },
  { name: 'Green', hex: '#16a34a' },
  { name: 'Yellow', hex: '#eab308' },
  { name: 'Blue', hex: '#2563eb' }
];

const COLORS_6 = [
  { name: 'Red', hex: '#dc2626' },
  { name: 'Green', hex: '#16a34a' },
  { name: 'Blue', hex: '#2563eb' },
  { name: 'Purple', hex: '#9333ea' },
  { name: 'Olive', hex: '#65a30d' },
  { name: 'Pink', hex: '#db2777' }
];

const DICE_POSITIONS_4 = [
  { left: '-6%', top: '8%' },
  { left: '106%', top: '8%' },
  { left: '106%', top: '92%' },
  { left: '-6%', top: '92%' }
];

const DICE_POSITIONS_6 = [
  { left: '22%', top: '-5%' },
  { left: '78%', top: '-5%' },
  { left: '105%', top: '50%' },
  { left: '78%', top: '105%' },
  { left: '22%', top: '105%' },
  { left: '-5%', top: '50%' }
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

// Animation states
let animLoopId = null;
let jumpingToken = null;
let knifeStab = null;

function rollUnpredictableDie() {
  const arr = new Uint32Array(1);
  window.crypto.getRandomValues(arr);
  return (arr[0] % 6) + 1;
}

function renderPipDieHTML(value, isRolling = false) {
  const dots = PIP_PATTERNS[value] || [4];
  let cells = '';
  for (let i = 0; i < 9; i++) {
    if (dots.includes(i)) {
      const isRed = value === 1 || value === 6;
      cells += `<span class="pip ${isRed ? 'red-pip' : ''}"></span>`;
    } else {
      cells += `<span></span>`;
    }
  }
  return `<div class="pip-die ${isRolling ? 'rolling' : ''}">${cells}</div>`;
}

// Check URL invite parameter on initial page load & preload registered list
(async function initPage() {
  if (pendingInviteRoomCode) {
    document.getElementById('pendingRoomNotice')?.classList.remove('hidden');
    const codeEl = document.getElementById('pendingRoomCode');
    if (codeEl) codeEl.textContent = pendingInviteRoomCode;
  }
  await refreshPlayers();
})();

// --- 1. AUTH, SELF-REGISTRATION & PRE-LOGIN PLAYER SEARCH ---
document.querySelectorAll('.tab').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const isLogin = btn.dataset.tab === 'login';
    document.getElementById('loginForm').classList.toggle('hidden', !isLogin);
    document.getElementById('registerForm').classList.toggle('hidden', isLogin);
  };
});

const authSearchInput = document.getElementById('authPlayerSearch');
if (authSearchInput) {
  authSearchInput.oninput = (e) => renderAuthSearchResults(e.target.value.trim());
}

function renderAuthSearchResults(query = '') {
  const box = document.getElementById('authSearchResults');
  if (!box) return;
  box.innerHTML = '';

  const filtered = query
    ? allPlayers.filter(p => p.username.toLowerCase().includes(query.toLowerCase()))
    : allPlayers.slice(0, 6);

  if (filtered.length === 0) {
    box.innerHTML = `<small class="sub">No registered player matching "${query}". Switch to "Join Squad (New)" above!</small>`;
    return;
  }

  filtered.forEach(p => {
    const avail = getPlayerAvailability(p);
    const row = document.createElement('div');
    row.className = 'mini-player-row';
    row.innerHTML = `
      <div style="display:flex;align-items:center;gap:8px;">
        <img src="${p.avatar_url}" alt="${p.username}" />
        <div>
          <strong style="font-size:0.86rem;">${p.username}</strong>
          <span class="status-pill ${avail.state === 'free' ? 'status-free' : avail.state === 'busy' ? 'status-busy' : 'status-offline'}" style="margin-left:4px;">${avail.label}</span>
        </div>
      </div>
      <button type="button" class="btn-sm">Fill Login</button>
    `;
    row.querySelector('button').onclick = () => {
      document.querySelector('.tab[data-tab="login"]').click();
      document.getElementById('loginUser').value = p.username;
      document.getElementById('loginPin').focus();
    };
    box.appendChild(row);
  });
}

async function uploadAvatar(file, username) {
  const ext = file.name.split('.').pop();
  const path = `${username.toLowerCase().replace(/\s+/g, '_')}_${Date.now()}.${ext}`;
  const { error } = await sb.storage.from('avatars').upload(path, file, { upsert: true });
  if (error) throw error;
  const { data } = sb.storage.from('avatars').getPublicUrl(path);
  return data.publicUrl;
}

document.getElementById('loginForm').onsubmit = async (e) => {
  e.preventDefault();
  const username = document.getElementById('loginUser').value.trim();
  const pin = document.getElementById('loginPin').value.trim();

  const { data, error } = await sb
    .from('players')
    .select('*')
    .ilike('username', username)
    .eq('pin', pin)
    .single();

  if (error || !data) {
    document.getElementById('authMsg').textContent = 'Invalid name or 4-digit PIN.';
    return;
  }
  enterApp(data);
};

document.getElementById('registerForm').onsubmit = async (e) => {
  e.preventDefault();
  const username = document.getElementById('regUser').value.trim();
  const pin = document.getElementById('regPin').value.trim();
  const file = document.getElementById('regPhoto').files[0];
  const hunter_line = document.getElementById('regHunter').value.trim();
  const victim_line = document.getElementById('regVictim').value.trim();
  const goal_line = document.getElementById('regGoal')?.value.trim() || 'Safe in the destination!';
  const win_line = document.getElementById('regWin')?.value.trim() || 'Bow down to the Ludo King!';
  const lose_line = document.getElementById('regLose')?.value.trim() || 'Rigged dice! Rematch now!';

  try {
    const avatar_url = await uploadAvatar(file, username);
    const { data, error } = await sb
      .from('players')
      .insert([{ username, pin, avatar_url, hunter_line, victim_line, goal_line, win_line, lose_line }])
      .select()
      .single();

    if (error) throw error;
    enterApp(data);
  } catch (err) {
    document.getElementById('authMsg').textContent = err.message;
  }
};

async function enterApp(user) {
  currentUser = user;
  document.getElementById('authView').classList.add('hidden');
  document.getElementById('userBadge').classList.remove('hidden');
  document.getElementById('navAvatar').src = user.avatar_url;
  document.getElementById('navName').textContent = user.username;

  if (user.is_admin) {
    document.getElementById('adminTag').classList.remove('hidden');
    document.getElementById('btnAdminPanel').classList.remove('hidden');
  }

  populateEditDrawerFields(user);
  await refreshPlayers();
  await refreshRooms();
  startPresenceHeartbeat();
  setupRealtimeInvites();
  initSeats();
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
    document.getElementById(id).classList.toggle('hidden', id !== viewId);
  });
  const isGame = viewId === 'gameView';
  document.getElementById('btnExitGame').classList.toggle('hidden', !isGame);
  document.getElementById('btnLogout').classList.toggle('hidden', isGame);
  if (currentUser?.is_admin) {
    document.getElementById('btnAdminPanel').classList.toggle('hidden', isGame);
  }
}

document.getElementById('btnLogout').onclick = () => location.reload();

// --- 2. FIND & INVITE FRIENDS ---
function getInviteUrl() {
  const url = new URL(window.location.href);
  url.search = '';
  if (activeRoomCode) url.searchParams.set('room', activeRoomCode);
  return url.toString();
}

const btnCopyInvite = document.getElementById('btnCopyInviteLink');
if (btnCopyInvite) {
  btnCopyInvite.onclick = async () => {
    const link = getInviteUrl();
    await navigator.clipboard.writeText(link);
    alert(activeRoomCode
      ? `Room ${activeRoomCode} invite link copied!\n${link}`
      : `Game invite link copied!\n${link}`);
  };
}

const btnWhatsappInvite = document.getElementById('btnWhatsappInvite');
if (btnWhatsappInvite) {
  btnWhatsappInvite.onclick = () => {
    const link = getInviteUrl();
    const msg = activeRoomCode
      ? `🎲 Join my Roast Ludo Royale room (${activeRoomCode})! Log in or create your token here: ${link}`
      : `🎲 Come play Roast Ludo Royale with our squad! Create your photo token & join here: ${link}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank');
  };
}

const lobbySearchInput = document.getElementById('lobbyPlayerSearch');
if (lobbySearchInput) {
  lobbySearchInput.oninput = (e) => renderLobbySquadSearch(e.target.value.trim());
}

function renderLobbySquadSearch(query = '') {
  const grid = document.getElementById('lobbyRosterResults');
  const summary = document.getElementById('squadCountSummary');
  if (!grid) return;

  const onlineCount = allPlayers.filter(p => getPlayerAvailability(p).state === 'free').length;
  if (summary) {
    summary.textContent = `${allPlayers.length} registered players (${onlineCount} online right now)`;
  }

  grid.innerHTML = '';
  const filtered = query
    ? allPlayers.filter(p => p.username.toLowerCase().includes(query.toLowerCase()))
    : allPlayers;

  if (filtered.length === 0) {
    grid.innerHTML = `<p class="sub">No registered player named "${query}". Share the invite link so they can join!</p>`;
    return;
  }

  filtered.forEach(p => {
    const avail = getPlayerAvailability(p);
    const isMe = currentUser && p.id === currentUser.id;
    const card = document.createElement('div');
    card.className = 'squad-member-card';
    card.innerHTML = `
      <div class="squad-member-left">
        <img src="${p.avatar_url}" alt="${p.username}" />
        <div style="overflow:hidden;">
          <div class="squad-member-name">${p.username} ${isMe ? '(You)' : ''}</div>
          <span class="status-pill ${avail.state === 'free' ? 'status-free' : avail.state === 'busy' ? 'status-busy' : 'status-offline'}">${avail.label}</span>
        </div>
      </div>
      ${isMe ? '' : `<button type="button" class="btn-sm btn-invite-friend">${avail.state === 'free' ? '📨 Invite' : '📋 Link'}</button>`}
    `;

    const invBtn = card.querySelector('.btn-invite-friend');
    if (invBtn) {
      invBtn.onclick = async () => {
        if (avail.state === 'free') {
          await sendDirectLiveInvite(p);
        } else {
          const link = getInviteUrl();
          await navigator.clipboard.writeText(link);
          alert(`${p.username} is offline. Invite link copied so you can send it to them!`);
        }
      };
    }
    grid.appendChild(card);
  });
}

function setupRealtimeInvites() {
  if (inviteChannel) sb.removeChannel(inviteChannel);
  inviteChannel = sb.channel('squad_invites');
  inviteChannel
    .on('broadcast', { event: 'room_invite' }, ({ payload }) => {
      if (!currentUser || payload.targetId !== currentUser.id) return;
      showIncomingInviteBanner(payload);
    })
    .subscribe();
}

async function sendDirectLiveInvite(targetPlayer) {
  let roomCodeToUse = activeRoomCode;
  let roomNameToUse = 'Squad Room';

  if (!roomCodeToUse) {
    roomCodeToUse = 'RM-' + Math.floor(100 + Math.random() * 900);
    roomHostId = currentUser.id;
    await sb.from('players').update({ active_room_code: roomCodeToUse }).eq('id', currentUser.id);
    initSeats();
    await sb.from('game_rooms').insert([{
      room_code: roomCodeToUse,
      room_name: roomNameToUse,
      host_id: currentUser.id,
      board_mode: boardMode,
      status: 'lobby',
      seats
    }]);
    enterRoom(roomCodeToUse, roomNameToUse, currentUser.id);
  }

  await inviteChannel.send({
    type: 'broadcast',
    event: 'room_invite',
    payload: {
      targetId: targetPlayer.id,
      fromName: currentUser.username,
      fromAvatar: currentUser.avatar_url,
      roomCode: roomCodeToUse
    }
  });

  alert(`📨 Live invite sent to ${targetPlayer.username} for room ${roomCodeToUse}!`);
}

function showIncomingInviteBanner(payload) {
  const banner = document.getElementById('inviteAlert');
  if (!banner) return;
  document.getElementById('invAlertAvatar').src = payload.fromAvatar;
  document.getElementById('invAlertTitle').textContent = `${payload.fromName} invited you!`;
  document.getElementById('invAlertText').textContent = `Join Ludo Room ${payload.roomCode} now?`;
  banner.classList.remove('hidden');

  document.getElementById('btnAcceptInvite').onclick = async () => {
    banner.classList.add('hidden');
    await joinExistingRoom(payload.roomCode);
  };
  document.getElementById('btnDismissInvite').onclick = () => {
    banner.classList.add('hidden');
  };
}

// --- 3. ADMIN CONTROL & SELF-UPDATE ---
async function refreshPlayers() {
  const { data } = await sb.from('players').select('*').order('created_at', { ascending: true });
  allPlayers = data || [];
  renderAdminRoster();
  renderSeats();
  renderAuthSearchResults(document.getElementById('authPlayerSearch')?.value.trim() || '');
  renderLobbySquadSearch(document.getElementById('lobbyPlayerSearch')?.value.trim() || '');
}

document.getElementById('btnAdminPanel').onclick = () => {
  if (!currentUser?.is_admin) return;
  showView('adminView');
};
document.getElementById('btnBackToLobby').onclick = () => showView('lobbyView');

document.getElementById('adminAddForm').onsubmit = async (e) => {
  e.preventDefault();
  if (!currentUser?.is_admin) return;
  const username = document.getElementById('admName').value.trim();
  const pin = document.getElementById('admPin').value.trim();
  const file = document.getElementById('admPhoto').files[0];
  const hunter_line = document.getElementById('admHunter').value.trim();
  const victim_line = document.getElementById('admVictim').value.trim();
  const goal_line = document.getElementById('admGoal')?.value.trim() || 'Home sweet home!';
  const win_line = document.getElementById('admWin')?.value.trim() || 'Bow down to the King!';
  const lose_line = document.getElementById('admLose')?.value.trim() || 'Rigged dice! Rematch!';

  const avatar_url = await uploadAvatar(file, username);
  await sb.from('players').insert([{ username, pin, avatar_url, hunter_line, victim_line, goal_line, win_line, lose_line }]);
  e.target.reset();
  await refreshPlayers();
};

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

document.getElementById('selfUpdateForm').onsubmit = async (e) => {
  e.preventDefault();
  const updates = {};
  const file = document.getElementById('updPhoto').files[0];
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
    document.getElementById('navAvatar').src = data.avatar_url;
    populateEditDrawerFields(data);
    await refreshPlayers();
    alert('All sentences & photo saved!');
  }
};

// --- 4. PRESENCE HEARTBEAT & MULTI-ROOM REALTIME SYNC ---
function startPresenceHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  const ping = async () => {
    if (!currentUser) return;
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

function renderActiveRooms() {
  const list = document.getElementById('activeRoomsList');
  if (!list) return;
  list.innerHTML = '';

  if (activeRooms.length === 0) {
    list.innerHTML = '<p class="sub">No active rooms right now. Create one to reserve your squad!</p>';
    return;
  }

  activeRooms.forEach(room => {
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
        ${room.status === 'playing' ? 'Spectate / Rejoin' : 'Enter Room'}
      </button>
    `;
    div.querySelector('[data-enter]').onclick = () => joinExistingRoom(room.room_code);
    list.appendChild(div);
  });
}

document.getElementById('btnNewRoomModal').onclick = async () => {
  const customName = prompt('Enter Room Name (e.g. Squad Room 2):', 'Squad Room') || 'Squad Room';
  const code = 'RM-' + Math.floor(100 + Math.random() * 900);
  roomHostId = currentUser.id;

  await sb.from('players').update({ active_room_code: code }).eq('id', currentUser.id);
  initSeats();

  await sb.from('game_rooms').insert([{
    room_code: code,
    room_name: customName,
    host_id: currentUser.id,
    board_mode: boardMode,
    status: 'lobby',
    seats
  }]);

  enterRoom(code, customName, currentUser.id);
};

async function joinExistingRoom(code) {
  const { data } = await sb.from('game_rooms').select('*').eq('room_code', code).single();
  if (!data) return alert('Room closed.');
  boardMode = data.board_mode;
  seats = data.seats || [];
  roomHostId = data.host_id;

  // Auto-claim an empty or bot seat for the joining friend if not already seated as human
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

  // If match is already underway, jump straight into the live board
  if (data.status === 'playing' && data.game_state?.players) {
    gameState = data.game_state;
    await preloadAvatars();
    showView('gameView');
    renderCornerDice();
    startBoardAnimationLoop();
  }
}

function enterRoom(code, name, hostId) {
  activeRoomCode = code;
  roomHostId = hostId || roomHostId;
  document.getElementById('currentRoomPanel').classList.remove('hidden');
  document.getElementById('roomTitleDisplay').textContent = `${name} — Code: ${code}`;
  subscribeRoom(code);
  renderSeats();
}

document.getElementById('btnLeaveRoom').onclick = async () => {
  if (!activeRoomCode) return;
  await sb.rpc('release_room_players', { target_room: activeRoomCode });
  if (activeRoomChannel) {
    sb.removeChannel(activeRoomChannel);
    activeRoomChannel = null;
  }
  activeRoomCode = null;
  roomHostId = null;
  document.getElementById('currentRoomPanel').classList.add('hidden');
  await refreshPlayers();
  await refreshRooms();
};

function subscribeRoom(code) {
  if (activeRoomChannel) sb.removeChannel(activeRoomChannel);

  activeRoomChannel = sb.channel(`room_${code}`, {
    config: { broadcast: { self: false } }
  });

  activeRoomChannel
    // Instant low-lag WebSocket broadcast events for live turns
    .on('broadcast', { event: 'match_started' }, async ({ payload }) => {
      gameState = payload.gameState;
      document.getElementById('podiumOverlay').classList.add('hidden');
      await preloadAvatars();
      showView('gameView');
      renderCornerDice();
      startBoardAnimationLoop();
    })
    .on('broadcast', { event: 'dice_rolled' }, ({ payload }) => {
      if (!gameState) return;
      replayRemoteDiceRoll(payload.turnIdx, payload.roll);
    })
    .on('broadcast', { event: 'token_moved' }, ({ payload }) => {
      if (!gameState) return;
      gameState.turnIdx = payload.turnIdx;
      const p = gameState.players[payload.turnIdx];
      if (p) {
        p.lastDice = payload.roll;
        executeAnimatedMove(payload.tokenIdx, true);
      }
    })
    .on('broadcast', { event: 'turn_passed' }, ({ payload }) => {
      if (!gameState) return;
      gameState.turnIdx = payload.nextTurnIdx;
      gameState.consecutiveSixes = 0;
      gameState.waitingForMove = false;
      gameState.isRolling = false;
      renderCornerDice();
      checkBotTurn();
    })
    // Database fallback sync for lobby seats & late joiners
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'game_rooms', filter: `room_code=eq.${code}` }, async payload => {
      const room = payload.new;
      seats = room.seats;
      if (room.status === 'playing' && room.game_state?.players && !gameState) {
        gameState = room.game_state;
        await preloadAvatars();
        showView('gameView');
        renderCornerDice();
        startBoardAnimationLoop();
      } else if (!gameState) {
        renderSeats();
      }
    })
    .subscribe();
}

function broadcastRoomEvent(event, payload) {
  if (!activeRoomChannel) return;
  activeRoomChannel.send({
    type: 'broadcast',
    event,
    payload
  });
}

async function syncRoomState() {
  if (!activeRoomCode) return;
  await sb.from('game_rooms').update({
    board_mode: boardMode,
    seats,
    status: gameState ? 'playing' : 'lobby',
    game_state: gameState || {}
  }).eq('room_code', activeRoomCode);
}

// --- 5. SEAT CONFIGURATOR ---
document.querySelectorAll('.mode-btn').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    boardMode = Number(btn.dataset.mode);
    initSeats();
  };
});

function initSeats() {
  const otherPlayers = allPlayers.filter(p => p.id !== currentUser?.id);
  const uniquePool = currentUser ? [currentUser, ...otherPlayers] : [...allPlayers];

  seats = Array.from({ length: boardMode }, (_, idx) => {
    if (idx === 0 && uniquePool[0]) {
      return { seatIndex: 0, type: 'human', playerId: uniquePool[0].id };
    }
    if (uniquePool[idx]) {
      const st = getPlayerAvailability(uniquePool[idx]).state;
      return {
        seatIndex: idx,
        type: st === 'free' ? 'human' : 'bot',
        playerId: uniquePool[idx].id
      };
    }
    return { seatIndex: idx, type: 'off', playerId: null };
  });
  renderSeats();
}

function renderSeats() {
  const container = document.getElementById('seatsContainer');
  if (!container) return;
  container.innerHTML = '';
  const palette = boardMode === 6 ? COLORS_6 : COLORS_4;

  seats.forEach((seat, idx) => {
    const color = palette[idx];
    const selectedPlayer = allPlayers.find(p => p.id === seat.playerId);
    const avail = getPlayerAvailability(selectedPlayer);
    const isBusyConflict = seat.type === 'human' && selectedPlayer && avail.state === 'busy';

    const optionsHtml = [
      `<option value="">-- Select Friend --</option>`,
      ...allPlayers.map(p => {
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
        <strong>Seat ${idx + 1} (${color.name}) ${idx === 0 ? '👑 Starts' : ''}</strong>
        <select class="seat-type">
          <option value="human" ${seat.type === 'human' ? 'selected' : ''}>👤 Live Friend</option>
          <option value="bot" ${seat.type === 'bot' ? 'selected' : ''}>🤖 Friend's Bot</option>
          <option value="off" ${seat.type === 'off' ? 'selected' : ''}>🚫 Empty</option>
        </select>
      </div>
      ${seat.type === 'off' ? `<p class="sub" style="margin:6px 0;">Empty seat</p>` : `
        <div class="row-between">
          ${selectedPlayer ? `<img class="seat-preview" src="${selectedPlayer.avatar_url}" alt="" />` : ''}
          <select class="seat-player">${optionsHtml}</select>
        </div>
        ${isBusyConflict ? `
          <div class="conflict-banner">
            ⚠️ <strong>${selectedPlayer.username}</strong> is in <strong>${selectedPlayer.active_room_code}</strong>!
            <div class="row-between" style="margin-top:6px;">
              <button type="button" class="btn-sm btn-use-bot">🤖 Use Bot</button>
              <button type="button" class="btn-sm btn-pick-free">Pick Free</button>
            </div>
          </div>
        ` : `<small class="status-pill ${avail.state === 'free' ? 'status-free' : avail.state === 'busy' ? 'status-busy' : 'status-offline'}">${avail.label}</small>`}
      `}
    `;

    card.querySelector('.seat-type').onchange = async (e) => {
      seat.type = e.target.value;
      if (seat.type !== 'off' && !seat.playerId && allPlayers[0]) {
        seat.playerId = allPlayers[0].id;
      }
      await reserveSeatPlayer(seat);
      await syncRoomState();
      renderSeats();
    };

    const playerSel = card.querySelector('.seat-player');
    if (playerSel) {
      playerSel.onchange = async (e) => {
        seat.playerId = e.target.value || null;
        await reserveSeatPlayer(seat);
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

    const freeBtn = card.querySelector('.btn-pick-free');
    if (freeBtn) {
      freeBtn.onclick = async () => {
        const freeFriend = allPlayers.find(p => getPlayerAvailability(p).state === 'free' && !seats.some(s => s.playerId === p.id));
        if (!freeFriend) return alert('No other free friends online right now!');
        seat.playerId = freeFriend.id;
        await reserveSeatPlayer(seat);
        await syncRoomState();
        renderSeats();
      };
    }

    container.appendChild(card);
  });
}

async function reserveSeatPlayer(seat) {
  if (!activeRoomCode || !seat.playerId) return;
  const target = allPlayers.find(p => p.id === seat.playerId);
  if (!target) return;
  if (seat.type === 'human' && !target.active_room_code) {
    await sb.from('players').update({ active_room_code: activeRoomCode }).eq('id', target.id);
  }
}

// --- 6. MULTIPLAYER TURN LOCK & REAL-TIME GAME ENGINE ---
function isMyTurnToAct() {
  if (!gameState) return false;
  const active = gameState.players[gameState.turnIdx];
  if (!active || active.isBot) return false;
  // In an online room, strictly verify that currentUser owns this seat's playerId
  if (activeRoomCode && currentUser) {
    return active.playerId === currentUser.id;
  }
  return true;
}

function amIHostOrOffline() {
  if (!activeRoomCode || !roomHostId || !currentUser) return true;
  return roomHostId === currentUser.id;
}

document.getElementById('btnStartMatch').onclick = async () => {
  const activeSeats = seats.filter(s => s.type !== 'off' && s.playerId);
  if (activeSeats.length < 2) {
    return alert('Activate at least 2 seats (e.g., Seat 1 Red + Seat 2 Green) before starting!');
  }

  activeSeats.sort((a, b) => a.seatIndex - b.seatIndex);
  const palette = boardMode === 6 ? COLORS_6 : COLORS_4;
  const trackTotal = boardMode === 6 ? 78 : 52;
  const stepGap = 13;

  gameState = {
    boardMode,
    trackTotal,
    turnIdx: 0,
    consecutiveSixes: 0,
    waitingForMove: false,
    isRolling: false,
    isAnimatingMove: false,
    players: activeSeats.map((s) => {
      const profile = allPlayers.find(p => p.id === s.playerId) || allPlayers[0];
      return {
        seatIndex: s.seatIndex,
        playerId: profile.id,
        isBot: s.type === 'bot',
        colorName: palette[s.seatIndex].name,
        color: palette[s.seatIndex].hex,
        username: s.type === 'bot' ? `${profile.username} (BOT)` : profile.username,
        avatar_url: profile.avatar_url,
        hunter_line: profile.hunter_line || 'Back to spawn!',
        victim_line: profile.victim_line || 'Pure luck!',
        goal_line: profile.goal_line || 'Safe in the destination!',
        win_line: profile.win_line || 'Undisputed Ludo Champion!',
        lose_line: profile.lose_line || 'Rigged dice! Rematch!',
        startOffset: s.seatIndex * stepGap,
        lastDice: 1,
        tokens: [-1, -1, -1, -1]
      };
    })
  };

  document.getElementById('podiumOverlay').classList.add('hidden');
  await preloadAvatars();
  showView('gameView');
  renderCornerDice();
  startBoardAnimationLoop();

  broadcastRoomEvent('match_started', { gameState });
  syncRoomState();
  checkBotTurn();
};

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
  if (!gameState || gameState.waitingForMove || gameState.isRolling || gameState.isAnimatingMove) return;
  if (playerIdx !== gameState.turnIdx) return;
  // Block tapping another friend's die on your screen
  if (!isMyTurnToAct()) return;
  triggerDiceRoll(false);
}

function replayRemoteDiceRoll(turnIdx, finalRoll) {
  gameState.turnIdx = turnIdx;
  const p = gameState.players[turnIdx];
  if (!p) return;

  gameState.isRolling = true;
  renderCornerDice();

  const cycleInterval = setInterval(() => {
    p.lastDice = Math.floor(Math.random() * 6) + 1;
    renderCornerDice();
  }, 85);

  setTimeout(() => {
    clearInterval(cycleInterval);
    gameState.isRolling = false;
    p.lastDice = finalRoll;
    renderCornerDice();
  }, 1000);
}

function triggerDiceRoll(isBotAction = false) {
  const turnIdx = gameState.turnIdx;
  const p = gameState.players[turnIdx];
  const roll = rollUnpredictableDie();

  // Immediately broadcast the roll outcome so friend's device animates simultaneously
  broadcastRoomEvent('dice_rolled', { turnIdx, roll });

  gameState.isRolling = true;
  renderCornerDice();

  const cycleInterval = setInterval(() => {
    p.lastDice = Math.floor(Math.random() * 6) + 1;
    renderCornerDice();
  }, 85);

  setTimeout(() => {
    clearInterval(cycleInterval);
    gameState.isRolling = false;
    p.lastDice = roll;
    renderCornerDice();

    // Only the active turn's owner (or room host for bots) decides the move/pass
    if (!isBotAction && !isMyTurnToAct()) return;
    if (isBotAction && !amIHostOrOffline()) return;

    // Rule: Three 6s in a row = automatic pass
    if (roll === 6) {
      gameState.consecutiveSixes += 1;
      if (gameState.consecutiveSixes === 3) {
        gameState.consecutiveSixes = 0;
        setTimeout(nextTurn, 700);
        return;
      }
    } else {
      gameState.consecutiveSixes = 0;
    }

    const movable = getMovableTokens(p, roll);
    if (movable.length === 0) {
      if (roll === 6) setTimeout(checkBotTurn, 650);
      else setTimeout(nextTurn, 700);
      return;
    }

    // Rule: All tokens in home yard & 6 came -> auto pull 1 token out
    const allInYard = p.tokens.every(pos => pos === -1);
    if (allInYard && roll === 6) {
      setTimeout(() => initiateTokenMove(movable[0]), 250);
      return;
    }

    // Rule: Only 1 distinct token can move -> auto move steps
    const distinctMovablePositions = new Set(movable.map(idx => p.tokens[idx]));
    if (movable.length === 1 || distinctMovablePositions.size === 1) {
      setTimeout(() => initiateTokenMove(movable[0]), 250);
      return;
    }

    // Multiple distinct tokens available -> let owner tap their choice
    gameState.waitingForMove = true;
    if (p.isBot) {
      setTimeout(() => {
        const bestToken = chooseSmartBotToken(p, movable, roll);
        initiateTokenMove(bestToken);
      }, 600);
    }
  }, 1000);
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
  const homeGoal = gameState.trackTotal + 4;
  const goalToken = movable.find(idx => bot.tokens[idx] >= 0 && bot.tokens[idx] + roll === homeGoal);
  if (goalToken !== undefined) return goalToken;

  for (const idx of movable) {
    const nextPos = bot.tokens[idx] === -1 ? 0 : bot.tokens[idx] + roll;
    if (nextPos < gameState.trackTotal - 1) {
      const globalTile = (bot.startOffset + nextPos) % gameState.trackTotal;
      if (!SAFE_TILES.includes(globalTile)) {
        const canKill = gameState.players.some(other =>
          other !== bot && other.tokens.some(t => t >= 0 && t < gameState.trackTotal - 1 && ((other.startOffset + t) % gameState.trackTotal) === globalTile)
        );
        if (canKill) return idx;
      }
    }
  }
  const yardToken = movable.find(idx => bot.tokens[idx] === -1);
  if (yardToken !== undefined) return yardToken;
  return movable[0];
}

function initiateTokenMove(tokenIdx) {
  const p = gameState.players[gameState.turnIdx];
  broadcastRoomEvent('token_moved', {
    turnIdx: gameState.turnIdx,
    tokenIdx,
    roll: p.lastDice
  });
  executeAnimatedMove(tokenIdx, false);
}

async function executeAnimatedMove(tokenIdx, isRemoteReplay = false) {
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
  finalizeTokenLanding(p, tokenIdx, roll, isRemoteReplay);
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
  const newPos = p.tokens[tokenIdx];
  const homeGoal = gameState.trackTotal + 4;
  let capturedSomeone = false;
  let enteredDestination = (newPos === homeGoal);

  if (newPos < gameState.trackTotal - 1) {
    const globalTile = (p.startOffset + newPos) % gameState.trackTotal;
    if (!SAFE_TILES.includes(globalTile)) {
      gameState.players.forEach(victim => {
        if (victim === p) return;
        victim.tokens.forEach((vPos, vIdx) => {
          if (vPos >= 0 && vPos < gameState.trackTotal - 1) {
            const vGlobal = (victim.startOffset + vPos) % gameState.trackTotal;
            if (vGlobal === globalTile) {
              const hitCoords = getBaseTileCoords(victim, vIdx);
              knifeStab = { x: hitCoords.x, y: hitCoords.y, startTime: performance.now() };
              capturedSomeone = true;

              setTimeout(() => {
                victim.tokens[vIdx] = -1;
                knifeStab = null;
                triggerDualBanterClash(p, victim);
                if (!isRemoteReplay) syncRoomState();
              }, 600);
            }
          }
        });
      });
    }
  }

  if (!isRemoteReplay) syncRoomState();

  if (p.tokens.every(t => t === homeGoal)) {
    triggerVictoryPodium(p);
    return;
  }

  if (enteredDestination) {
    showGoalToast(p);
  }

  // Only the active device advances turns or triggers next bot roll
  if (isRemoteReplay) return;

  const delay = capturedSomeone ? 700 : 150;
  setTimeout(() => {
    if (roll === 6 || capturedSomeone || enteredDestination) {
      checkBotTurn();
    } else {
      nextTurn();
    }
  }, delay);
}

function showGoalToast(player) {
  const toast = document.getElementById('goalToast');
  if (!toast) return;
  document.getElementById('goalToastImg').src = player.avatar_url;
  document.getElementById('goalToastName').textContent = `🏁 ${player.username} reached Destination! (+1 Extra Throw)`;
  document.getElementById('goalToastQuote').textContent = `"${player.goal_line}"`;
  toast.classList.remove('hidden');
  setTimeout(() => toast.classList.add('hidden'), 2600);
}

function triggerVictoryPodium(winner) {
  document.getElementById('winAvatar').src = winner.avatar_url;
  document.getElementById('winName').textContent = `👑 ${winner.username} (${winner.colorName})`;
  document.getElementById('winQuote').textContent = `"${winner.win_line}"`;

  const losersBox = document.getElementById('losersList');
  losersBox.innerHTML = '';
  gameState.players.filter(pl => pl !== winner).forEach(loser => {
    const div = document.createElement('div');
    div.className = 'loser-item';
    div.innerHTML = `
      <img src="${loser.avatar_url}" alt="${loser.username}" />
      <strong>😭 ${loser.username}</strong>
      <small class="red-text">"${loser.lose_line}"</small>
    `;
    losersBox.appendChild(div);
  });

  document.getElementById('podiumOverlay').classList.remove('hidden');
}

document.getElementById('btnPodiumExit').onclick = () => {
  document.getElementById('podiumOverlay').classList.add('hidden');
  if (animLoopId) cancelAnimationFrame(animLoopId);
  gameState = null;
  showView('lobbyView');
};

function nextTurn() {
  gameState.consecutiveSixes = 0;
  gameState.turnIdx = (gameState.turnIdx + 1) % gameState.players.length;
  gameState.waitingForMove = false;
  renderCornerDice();
  broadcastRoomEvent('turn_passed', { nextTurnIdx: gameState.turnIdx });
  syncRoomState();
  checkBotTurn();
}

function checkBotTurn() {
  const p = gameState.players[gameState.turnIdx];
  if (p && p.isBot && amIHostOrOffline()) {
    setTimeout(() => triggerDiceRoll(true), 600);
  }
}

function triggerDualBanterClash(hunter, victim) {
  document.getElementById('clashHunterImg').src = hunter.avatar_url;
  document.getElementById('clashHunterName').textContent = hunter.username;
  document.getElementById('clashHunterQuote').textContent = `"${hunter.hunter_line}"`;

  document.getElementById('clashVictimImg').src = victim.avatar_url;
  document.getElementById('clashVictimName').textContent = victim.username;
  document.getElementById('clashVictimQuote').textContent = `"${victim.victim_line}"`;

  const overlay = document.getElementById('clashOverlay');
  overlay.classList.remove('hidden');
  setTimeout(() => overlay.classList.add('hidden'), 3000);
}

// --- 7. DESIGNATED CORNER DICE SQUARES ---
function renderCornerDice() {
  const layer = document.getElementById('diceLayer');
  if (!layer || !gameState) return;
  layer.innerHTML = '';

  const coordsList = gameState.boardMode === 6 ? DICE_POSITIONS_6 : DICE_POSITIONS_4;

  gameState.players.forEach((p, idx) => {
    const pos = coordsList[p.seatIndex];
    const isTurn = idx === gameState.turnIdx;
    const canTap = isTurn && isMyTurnToAct();

    const slot = document.createElement('div');
    slot.className = `corner-die-slot ${isTurn ? 'active-slot' : ''}`;
    slot.style.left = pos.left;
    slot.style.top = pos.top;
    slot.style.borderColor = p.color;

    if (isTurn) {
      slot.innerHTML = renderPipDieHTML(p.lastDice, gameState.isRolling);
      if (canTap) {
        slot.onclick = () => handleCornerDieTap(idx);
      } else {
        slot.style.cursor = 'not-allowed';
      }
    }

    layer.appendChild(slot);
  });
}

// --- 8. BOARD DRAWING & GROUPED MULTI-TOKEN CLUSTERING ---
const canvas = document.getElementById('ludoCanvas');
const ctx = canvas.getContext('2d');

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

  if (gameState.boardMode === 4) {
    const S = 50;
    if (pos === -1) {
      const [gx, gy] = YARDS_15x15[player.seatIndex][tokenIdx];
      return { x: gx * S + S / 2, y: gy * S + S / 2 };
    }
    if (pos >= 51) {
      const laneStep = Math.min(5, pos - 51);
      const [gx, gy] = HOME_LANES_15x15[player.seatIndex][laneStep];
      return { x: gx * S + S / 2, y: gy * S + S / 2 };
    }
    const globalTile = (player.startOffset + pos) % 52;
    const [gx, gy] = TRACK_15x15[globalTile];
    return { x: gx * S + S / 2, y: gy * S + S / 2 };
  } else {
    const cx = 375, cy = 375;
    const angle = (player.seatIndex * 60 - 150) * Math.PI / 180;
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

// Compute grouped cluster layout so multiple tokens in the same square sit side-by-side clearly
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

      // Only cluster tokens that are on the active track or home lane (not home yard)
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

function startBoardAnimationLoop() {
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

    // Draw Star Safe Protection Chambers first under grouped tokens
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

    // Draw all tokens (draw non-active tokens first, active player tokens on top)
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

document.getElementById('btnExitGame').onclick = () => {
  if (animLoopId) cancelAnimationFrame(animLoopId);
  gameState = null;
  showView('lobbyView');
};