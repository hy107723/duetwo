// ▼ Supabase 프로젝트 값으로 바꾸세요 (anon 키는 공개해도 되는 키입니다)
const SUPABASE_URL = 'https://nwcjtnynjyijlkmwgzmz.supabase.co';
const SUPABASE_KEY = 'sb_publishable_iF7X0YYy6ixGL9ksOJzA-g_B9UTscqM';
const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids);
  return e;
};
const btn = (text, onclick, className = '') => el('button', { type: 'button', textContent: text, onclick, className });
const toast = t => {
  $('toast').textContent = t; $('toast').hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => $('toast').hidden = true, 3000);
};

let me, signup = false, tab = 'home', peer = null, links = [], names = {}, unread = [], channel;

/* ---------- 가입 / 로그인 ---------- */
$('swap').onclick = () => {
  signup = !signup;
  $('nick').hidden = !signup; $('nick').required = signup;
  $('submit').textContent = signup ? '가입하기' : '로그인';
  $('swap').textContent = signup ? '로그인으로 돌아가기' : '회원가입하기';
  $('authMsg').textContent = '';
};

$('authForm').onsubmit = async ev => {
  ev.preventDefault();
  const email = $('email').value.trim(), password = $('pw').value, nickname = $('nick').value.trim();
  const say = t => $('authMsg').textContent = t;
  $('submit').disabled = true;
  try {
    if (!signup) {
      const { error } = await db.auth.signInWithPassword({ email, password });
      if (error) say(/confirm/i.test(error.message) ? '이메일 인증을 먼저 완료해 주세요.' : '가입되지 않았거나 비밀번호가 틀렸습니다.');
      return;
    }
    if (nickname.length < 2) return say('닉네임은 2자 이상이어야 합니다.');
    const taken = await db.rpc('nickname_taken', { n: nickname });
    if (taken.error) return say('서버에 연결할 수 없습니다.');
    if (taken.data) return say('이미 사용 중인 닉네임입니다.');
    const { data, error } = await db.auth.signUp({
      email, password,
      options: { data: { nickname }, emailRedirectTo: location.origin + location.pathname }
    });
    if (error) return say('가입 실패: ' + error.message);
    if (data.user && data.user.identities?.length === 0) return say('이미 등록된 이메일입니다.');
    say('인증 메일을 보냈습니다. 메일의 링크를 누른 뒤 로그인하세요.');
  } finally { $('submit').disabled = false; }
};

db.auth.onAuthStateChange((_, session) => setTimeout(() => start(session?.user), 0));

async function start(user) {
  if (user?.id === me?.id) return;
  if (!user) return location.reload();
  me = user;
  $('auth').hidden = true; $('app').hidden = false;
  channel = db.channel('me')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'friendships' }, refresh)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, ({ new: m }) => {
      if (m.to_id === me.id) {
        if (m.from_id === peer) addBubble(m);
        loadNames([m.from_id]).then(() => notify(names[m.from_id], m.body));
      }
      refresh();
    })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'signals', filter: `to_id=eq.${me.id}` },
      p => queue = queue.then(() => onSignal(p.new)).catch(() => endCall('통화 연결에 실패했습니다.')))
    .subscribe();
  await loadNames([me.id]);
  $('myName').textContent = names[me.id]; $('myFace').src = face(me.id);
  await refresh();
}

/* ---------- 데이터 ---------- */
const photos = {};
const face = id => photos[id] || 'data:image/svg+xml,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#ddd"/><text x="64" y="86" font-size="60" text-anchor="middle">${(names[id] || '?')[0].replace(/[<&]/, '?')}</text></svg>`);
$('me').onclick = () => $('photo').click();
$('photo').onchange = async () => {
  const file = $('photo').files[0];
  if (!file) return;
  try {
    const img = await createImageBitmap(file), side = Math.min(img.width, img.height);
    const c = el('canvas', { width: 160, height: 160 });
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 160, 160);
    const avatar = c.toDataURL('image/jpeg', .8);
    const { error } = await db.from('profiles').update({ avatar }).eq('id', me.id);
    if (error) return toast('사진 저장 실패: ' + error.message);
    photos[me.id] = avatar; $('myFace').src = avatar; toast('프로필 사진을 바꿨어요.');
  } catch { toast('이 사진은 사용할 수 없어요.'); }
  $('photo').value = '';
};

async function loadNames(ids) {
  const need = [...new Set(ids)].filter(i => !names[i]);
  if (!need.length) return;
  const { data } = await db.from('profiles').select('*').in('id', need);
  data?.forEach(p => { names[p.id] = p.nickname; photos[p.id] = p.avatar; });
}
const other = r => r.from_id === me.id ? r.to_id : r.from_id;

async function refresh() {
  const [f, u] = await Promise.all([
    db.from('friendships').select('*'),
    db.from('messages').select('id,from_id').eq('to_id', me.id).is('read_at', null)
  ]);
  links = f.data || []; unread = u.data || [];
  await loadNames([...links.map(other), ...unread.map(m => m.from_id)]);
  badges();
  render();
  if (!$('search').hidden && $('q').value) $('q').oninput();
}

// 확인한 친구 요청은 이 브라우저에 기억합니다
const seenKey = () => 'seenReq:' + me.id;
const seenReq = () => { try { return JSON.parse(localStorage.getItem(seenKey())) || []; } catch { return []; } };
const incoming = () => links.filter(r => r.status === 'pending' && r.to_id === me.id);
function badges() {
  const seen = seenReq();
  for (const [id, n] of [['reqCount', incoming().filter(r => !seen.includes(r.id)).length], ['recentCount', unread.length], ['bellCount', incoming().length + unread.length]]) {
    $(id).textContent = n; $(id).hidden = !n;
  }
}

/* ---------- 화면 ---------- */
const row = (name, ...actions) => el('div', { className: 'row' }, el('span', { textContent: name }), ...actions);
const friends = () => links.filter(r => r.status === 'accepted').map(other);
const requestRows = () => incoming().map(r =>
  row(`${names[r.from_id]}님의 친구 요청`,
    btn('수락', async () => { await db.from('friendships').update({ status: 'accepted' }).eq('id', r.id); refresh(); }, 'ok'),
    btn('거부', async () => { await db.from('friendships').delete().eq('id', r.id); refresh(); }, 'bad')));

let version = 0;
async function render() {
  if (peer) return renderChat();
  const v = ++version;
  let title, items, empty;
  if (tab === 'home') {
    title = 'Due Two'; empty = ''; items = [];
  } else if (tab === 'alerts') {
    title = '알림'; empty = '새 알림이 없어요.';
    items = [...requestRows(), ...[...new Set(unread.map(m => m.from_id))].map(id =>
      row(`${names[id]}님의 새 메시지 ${unread.filter(m => m.from_id === id).length}개`, btn('열기', () => openChat(id), 'alt')))];
  } else if (tab === 'friends') {
    title = '친구'; empty = '아직 친구가 없어요. 하단 검색에서 닉네임을 찾아보세요.';
    items = friends().map(id => row(names[id], btn('메시지', () => openChat(id)), btn('📞 전화', () => call(id))));
  } else if (tab === 'requests') {
    title = '친구 요청'; empty = '받은 요청이 없어요.';
    items = requestRows();
    try { localStorage.setItem(seenKey(), JSON.stringify(incoming().map(r => r.id))); } catch {}
    badges();
  } else {
    title = '최근 기록'; empty = '받은 전화나 메시지가 없어요.';
    const { data } = await db.from('messages').select('*').eq('to_id', me.id).order('id', { ascending: false }).limit(100);
    await loadNames((data || []).map(m => m.from_id));
    if (v !== version || peer || tab !== 'recent') return;
    items = (data || []).map(m =>
      row(`${m.read_at ? '' : '🔴 '}${names[m.from_id]}: ${m.body.startsWith('📞') ? '📞 음성 전화가 왔어요' : m.body.slice(0, 40)}`,
        el('small', { textContent: new Date(m.created_at).toLocaleString('ko', { dateStyle: 'short', timeStyle: 'short' }) }),
        btn('열기', () => openChat(m.from_id), 'alt')));
    const fresh = (data || []).filter(m => !m.read_at).map(m => m.id);
    if (unread.length) {
      // 최근 기록을 열면 모두 확인한 것으로 처리합니다
      const { error } = await db.from('messages').update({ read_at: new Date().toISOString() })
        .eq('to_id', me.id).is('read_at', null).lte('id', Math.max(0, ...fresh, ...unread.map(m => m.id)));
      if (!error) { unread = []; badges(); }
    }
  }
  if (v !== version || peer) return;
  $('view').replaceChildren(el('h2', { textContent: title, className: tab === 'home' ? 'brand' : '' }), ...(items.length ? items : [el('p', { textContent: empty })]));
}

function openChat(id) {
  peer = id;
  const input = el('input', { placeholder: '메시지 입력', maxLength: 2000, ariaLabel: '메시지' });
  const form = el('form', {}, input, el('button', { textContent: '보내기' }));
  form.onsubmit = async e => {
    e.preventDefault();
    const body = input.value.trim();
    if (!body) return;
    input.value = '';
    const sent = addBubble({ from_id: me.id, body });
    const { error } = await db.from('messages').insert({ to_id: id, body });
    if (error) { sent?.remove(); input.value = body; toast('전송하지 못했습니다.'); }
  };
  $('view').replaceChildren(el('div', { className: 'chat' },
    row(names[id], btn('📞 전화', () => call(id)), btn('닫기', () => { peer = null; render(); }, 'alt')),
    el('div', { id: 'log' }), form));
  renderChat();
}

const bubble = m => el('div', { className: m.from_id === me.id ? 'msg me' : 'msg' },
  el('small', { textContent: names[m.from_id] || '' }), m.body);
function addBubble(m) {
  if (!$('log')) return;
  const b = bubble(m);
  $('log').append(b); $('log').scrollTop = $('log').scrollHeight;
  return b;
}

async function renderChat() {
  const id = peer;
  const { data } = await db.from('messages').select('*')
    .or(`from_id.eq.${id},to_id.eq.${id}`).order('id', { ascending: false }).limit(100);
  if (peer !== id || !$('log') || !data) return;
  $('log').replaceChildren(...data.reverse().map(bubble));
  $('log').scrollTop = $('log').scrollHeight;
  if (data.some(m => m.to_id === me.id && !m.read_at)) {
    await db.from('messages').update({ read_at: new Date().toISOString() }).eq('from_id', id).is('read_at', null);
    refresh();
  }
}

/* ---------- 하단 바 / 검색 ---------- */
$('dock').onclick = async e => {
  const t = e.target.closest('[data-tab]')?.dataset.tab;
  if (!t) return $('dock').classList.toggle('open');
  $('dock').classList.remove('open'); document.activeElement.blur();
  $('search').hidden = t !== 'search';
  if (t === 'search') return $('q').focus();
  tab = t; peer = null; render();
};

$('bell').onclick = () => { tab = 'alerts'; peer = null; $('search').hidden = true; render(); };
$('dock').onpointermove = e => {
  const t = document.querySelector('.tray'), r = t.getBoundingClientRect();
  t.style.setProperty('--x', e.clientX - r.left + 'px'); t.style.setProperty('--y', e.clientY - r.top + 'px');
};
const ring = new Audio('ring.mp3'); ring.loop = true;
const playRing = () => { ring.currentTime = 0; ring.play().catch(() => {}); };
document.addEventListener('click', () => window.Notification?.permission === 'default' && Notification.requestPermission(), { once: true });
function notify(title, body) {
  if (!document.hidden || window.Notification?.permission !== 'granted') return;
  try { const n = new Notification(title, { body, requireInteraction: body === '전화가 왔어요' }); n.onclick = () => { window.focus(); n.close(); }; } catch {}
}
$('gear').onclick = () => {
  $('menu').hidden = !$('menu').hidden;
  $('gear').setAttribute('aria-expanded', !$('menu').hidden);
};
$('logout').onclick = () => db.auth.signOut();
let leaving;
$('leave').onclick = async () => {
  // 실수 방지: 5초 안에 한 번 더 눌러야 탈퇴합니다
  if (!leaving) {
    $('leave').textContent = '한 번 더 누르면 영구 삭제';
    leaving = setTimeout(() => { leaving = null; $('leave').textContent = '회원 탈퇴'; }, 5000);
    return;
  }
  clearTimeout(leaving); leaving = null; $('leave').textContent = '회원 탈퇴';
  if (callPeer) hangup();
  const { error } = await db.rpc('delete_account');
  if (error) return toast('탈퇴 실패: ' + error.message);
  try { localStorage.removeItem(seenKey()); } catch {}
  await db.auth.signOut({ scope: 'local' });
};

let timer;
$('q').oninput = () => {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const q = $('q').value.trim();
    if (!q) return $('results').replaceChildren();
    const { data, error } = await db.from('profiles').select('id,nickname')
      .ilike('nickname', `%${q.replace(/[\\%_]/g, '\\$&')}%`).neq('id', me.id).limit(20);
    if (q !== $('q').value.trim()) return;
    if (error) return $('results').replaceChildren(row('검색 오류: ' + error.message));
    $('results').replaceChildren(...(data?.length ? data.map(p => {
      const b = btn('친구 요청', async () => {
        const { error } = await db.from('friendships').insert({ to_id: p.id });
        toast(!error ? '친구 요청을 보냈습니다.' : error.code === '23505' ? '이미 요청했거나 친구입니다.' : '요청에 실패했습니다.');
        refresh();
      });
      const l = links.find(r => other(r) === p.id);
      const state = l && (l.status === 'accepted' ? '수락됨' : l.from_id === me.id ? '요청됨' : '받은 요청');
      return row(p.nickname, state ? el('b', { className: 'state', textContent: state }) : b);
    }) : [row('일치하는 닉네임이 없어요.')]));
  }, 300);
};

/* ---------- 음성 통화 (WebRTC) ---------- */
let pc, stream, callPeer, callId, ice = [], queue = Promise.resolve(), ringTimer;
const send = (to, type, data = {}, id = callId) => db.from('signals').insert({ to_id: to, type, data: { ...data, callId: id } }).then();

let dc, vsender, vtrack, vmode;
const share = () => dc?.readyState === 'open' && dc.send(JSON.stringify({ v: !!vtrack, m: stream?.getAudioTracks()[0].enabled === false }));
const tile = (id, key) => el('div', { className: 'tile', id: key },
  el('img', { src: face(id), alt: '' }), el('video', { autoplay: true, muted: true, playsInline: true }), el('b', { textContent: names[id] }));
function paint() {
  if (!$('mic')) return;
  const muted = stream?.getAudioTracks()[0].enabled === false;
  $('mic').textContent = muted ? '🔇 음소거 중' : '🎤 마이크';
  $('cam').textContent = vmode === 'cam' ? '📷 카메라 끄기' : '📷 카메라 켜기';
  $('screen').textContent = vmode === 'screen' ? '🖥️ 공유 중지' : '🖥️ 화면 공유';
  $('mine').classList.toggle('on', !!vtrack);
  $('mine').querySelector('video').srcObject = vtrack ? new MediaStream([vtrack]) : null;
}
async function setVideo(mode) {
  if (!vsender) return;
  let t = null;
  if (vmode !== mode) {
    try {
      const s = mode === 'cam' ? await navigator.mediaDevices.getUserMedia({ video: true }) : await navigator.mediaDevices.getDisplayMedia({ video: true });
      t = s.getVideoTracks()[0];
    } catch { return toast(mode === 'cam' ? '카메라를 사용할 수 없어요.' : '화면을 공유할 수 없어요.'); }
    if (!vsender) return t.stop();
  }
  vtrack?.stop(); vtrack = t; vmode = t ? mode : null;
  await vsender.replaceTrack(t);
  if (t) t.onended = () => vtrack === t && setVideo(mode);
  paint(); share();
}
function callScreen(status) {
  const b = (id, text, fn, cls = 'alt') => Object.assign(btn(text, fn, cls), { id });
  $('call').hidden = false; $('call').className = 'full';
  $('call').replaceChildren(el('h2', { id: 'status', textContent: status }),
    el('div', { className: 'tiles' }, tile(me.id, 'mine'), tile(callPeer, 'them')),
    el('div', { className: 'controls' },
      b('mic', '🎤 마이크', () => { const a = stream?.getAudioTracks()[0]; if (a) { a.enabled = !a.enabled; paint(); share(); } }),
      b('cam', '📷 카메라 켜기', () => setVideo('cam')),
      b('screen', '🖥️ 화면 공유', () => setVideo('screen')),
      b('end', '📞 끊기', hangup, 'bad')));
}

function callBox(text, ...actions) {
  $('call').className = '';
  $('call').hidden = false;
  $('call').replaceChildren(el('b', { textContent: text }), ...actions);
}
const hangup = () => { send(callPeer, 'bye'); endCall(); };

async function setup() {
  stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  // 일부 회사/모바일망에서는 TURN 서버를 여기에 추가해야 연결됩니다.
  pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
  stream.getTracks().forEach(t => pc.addTrack(t, stream));
  pc.onicecandidate = e => e.candidate && send(callPeer, 'ice', { candidate: e.candidate.toJSON() });
  pc.ontrack = e => {
    const media = new MediaStream([e.track]);
    if (e.track.kind === 'audio') $('remote').srcObject = media;
    else if ($('them')) $('them').querySelector('video').srcObject = media;
  };
  dc = pc.createDataChannel('state', { negotiated: true, id: 0 });
  dc.onopen = share;
  dc.onmessage = e => {
    const { v, m } = JSON.parse(e.data);
    $('them')?.classList.toggle('on', v);
    if ($('them')) $('them').querySelector('b').textContent = names[callPeer] + (m ? ' 🔇' : '');
  };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === 'connected') { clearTimeout(ringTimer); if ($('status')) $('status').textContent = '통화 중'; }
    if (pc.connectionState === 'failed') endCall('통화 연결이 끊겼습니다.');
  };
}

function endCall(msg) {
  ring.pause();
  clearTimeout(ringTimer);
  stream?.getTracks().forEach(t => t.stop()); vtrack?.stop(); pc?.close();
  vtrack = vmode = vsender = dc = null; $('remote').srcObject = null; $('call').className = '';
  pc = stream = callPeer = callId = null; ice = [];
  $('call').hidden = true;
  if (msg) toast(msg);
}

async function call(id) {
  if (callPeer) return toast('이미 통화 중입니다.');
  callPeer = id; callId = crypto.randomUUID();
  callScreen(`${names[id]}님에게 거는 중…`);
  playRing();
  try {
    await setup();
    vsender = pc.addTransceiver('video').sender;
    await pc.setLocalDescription(await pc.createOffer());
    await send(id, 'offer', { sdp: pc.localDescription.toJSON() });
    await db.from('messages').insert({ to_id: id, body: '📞 음성 통화를 걸었습니다' });
    ringTimer = setTimeout(() => { hangup(); toast('응답이 없습니다.'); }, 30000);
  } catch { endCall('마이크를 사용할 수 없습니다.'); }
}

async function onSignal({ id, from_id, type, data }) {
  db.from('signals').delete().eq('id', id).then();
  if (type === 'offer') {
    if (callPeer) return send(from_id, 'bye', {}, data.callId);
    await loadNames([from_id]);
    callPeer = from_id; callId = data.callId;
    ringTimer = setTimeout(() => endCall('부재중 전화가 있습니다.'), 30000);
    playRing(); notify(names[from_id], '전화가 왔어요');
    callBox(`${names[from_id]}님의 전화`,
      btn('받기', async () => {
        clearTimeout(ringTimer); ring.pause();
        callScreen('연결 중…');
        try {
          await setup();
          await pc.setRemoteDescription(data.sdp);
          const vt = pc.getTransceivers().find(t => t.receiver.track.kind === 'video');
          if (vt) { vt.direction = 'sendrecv'; vsender = vt.sender; }
          for (const c of ice.splice(0)) await pc.addIceCandidate(c);
          await pc.setLocalDescription(await pc.createAnswer());
          await send(callPeer, 'answer', { sdp: pc.localDescription.toJSON() });
        } catch { if (callPeer) send(callPeer, 'bye'); endCall('통화를 받을 수 없습니다.'); }
      }, 'ok'),
      btn('거절', () => { send(callPeer, 'bye', { rejected: true }); endCall('통화가 거절되었습니다.'); }, 'bad'));
  } else if (from_id === callPeer && data.callId === callId) {
    if (type === 'bye') return endCall(data.rejected ? '통화가 거절되었습니다.' : '통화가 종료되었습니다.');
    if (type === 'answer') {
      ring.pause();
      await pc.setRemoteDescription(data.sdp);
      for (const c of ice.splice(0)) await pc.addIceCandidate(c);
    }
    if (type === 'ice') pc?.remoteDescription ? await pc.addIceCandidate(data.candidate) : ice.push(data.candidate);
  }
}
